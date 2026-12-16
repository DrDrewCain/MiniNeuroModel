const {chromium} = require(process.env.PLAYWRIGHT ?? "playwright");
const fs = require("node:fs");
const out = process.argv[2], port = process.argv[3] ?? process.env.PORT ?? "7466", origin = "http://127.0.0.1:" + port, rounds = Number(process.argv[4] ?? 3);
const place = process.argv[5] ?? "Chicago", quality = process.argv[6] ?? "high";
fs.mkdirSync(out, {recursive: true});
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; };
(async () => {
  const browser = await chromium.launch({channel: "chrome", headless: true, args: ["--disable-background-networking", "--ignore-gpu-blocklist", "--disable-gpu-vsync", "--disable-frame-rate-limit"]});
  const report = {errors: [], rows: []};
  try {
    const page = await browser.newPage({viewport: {width: 1360, height: 800}});
    page.on("pageerror", e => report.errors.push("pageerror " + e.message));
    page.on("console", m => { if (m.type() === "error") report.errors.push(m.text().slice(0, 400)); });
    await page.route("**/*", r => r.request().url().startsWith(origin + "/") ? r.continue() : r.abort());
    await page.goto(origin + "/");
    await page.waitForFunction(() => window.lab?.frameTimes.length > 3, null, {timeout: 120000});
    await page.evaluate(p => { location.href = "/?place=" + p + "&sync=1"; }, place);
    await page.waitForTimeout(1500);
    await page.waitForFunction(() => window.lab?.frameTimes.length > 6 && lab.site?.city, null, {timeout: 180000});
    await page.evaluate(async () => {
      const S = await import("/sun_shadow.js");
      S.installCityShadow(lab.T);
      window.__S = S;
      window.__log = [];
      const original = lab.renderer.render.bind(lab.renderer), gl = lab.renderer.getContext(), pixel = new Uint8Array(4);
      lab.renderer.render = (scene, camera) => {
        if (camera !== lab.camera) return original(scene, camera);
        const t0 = performance.now();
        const step = window.__city ? window.__city.step({now: performance.now(), camera, daylight: lab.world.state().daylight, tiles: window.__casters.length + Math.floor(performance.now() / 1000), casters: window.__casters}) : {far: false, near: lab.renderer.shadowMap.needsUpdate};
        original(scene, camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        window.__log.push({far: step.far, near: step.near, ms: performance.now() - t0, on: Boolean(window.__city), triangles: lab.renderer.info.render.triangles});
      };
      window.__switch = (on, quality) => {
        const {T, renderer, scene, sun} = lab;
        if (window.__city) { window.__city.dispose(); window.__city = null; }
        if (!on) return;
        window.__casters = S.cityCasters(scene);
        window.__city = S.createCityShadow(T, {renderer, scene, sun, quality});
      };
    });
    await page.waitForTimeout(3000);
    report.hours = await page.evaluate(async () => {
      const elevation = () => lab.world.look?.sky?.sun?.elevation ?? -1, set = hour => lab.world.set({over: {sky: {hour, condition: "clear", intensity: 1}}});
      const pause = () => new Promise(r => setTimeout(r, 25));
      let dawn = null, dusk = null;
      for (let hour = 5; hour < 11 && dawn === null; hour += 0.05) { set(hour); await pause(); if (elevation() > 0.06) dawn = +hour.toFixed(2); }
      for (let hour = 19; hour > 13 && dusk === null; hour -= 0.05) { set(hour); await pause(); if (elevation() > 0.06) dusk = +hour.toFixed(2); }
      return {dawn, dusk};
    });
    for (const [label, hour] of Object.entries(report.hours)) {
      await page.evaluate(h => lab.world.set({over: {sky: {hour: h, condition: "clear", intensity: 1}}}), hour);
      const runs = {on: [], off: []}, p95 = {on: [], off: []}, plain = {on: [], off: []}, farMs = [], farTriangles = [], plainTriangles = [], nearOn = [], nearOff = [], worst = {on: 0, off: 0};
      for (let r = 0; r < rounds; r++) {
        for (const state of r % 2 ? ["on", "off"] : ["off", "on"]) {
          await page.evaluate(([on, q]) => window.__switch(on, q), [state === "on", quality]);
          await page.waitForTimeout(3000);
          await page.evaluate(() => { window.__log = []; });
          await page.waitForTimeout(4500);
          const log = await page.evaluate(() => window.__log);
          const frames = await page.evaluate(() => lab.frameTimes.slice(-120));
          runs[state].push(median(frames)); p95[state].push(pct(frames, 0.95)); worst[state] = Math.max(worst[state], ...frames);
          plain[state].push(...log.filter(f => !f.far && !f.near).map(f => f.ms));
          if (state === "on") { farMs.push(...log.filter(f => f.far).map(f => f.ms)); farTriangles.push(...log.filter(f => f.far).map(f => f.triangles)); plainTriangles.push(...log.filter(f => !f.far && !f.near).map(f => f.triangles)); nearOn.push(...log.filter(f => f.near && !f.far).map(f => f.ms)); }
          else nearOff.push(...log.filter(f => f.near).map(f => f.ms));
          if (r === 0) await page.screenshot({path: out + "/" + place + "-" + label + "-" + state + ".png"});
        }
      }
      const ratios = runs.on.map((v, i) => v / runs.off[i]);
      const casters = await page.evaluate(() => window.__casters?.length ?? 0);
      const row = {place, label, hour, quality, casters, offMedian: median(runs.off), onMedian: median(runs.on), offP95: median(p95.off), onP95: median(p95.on), pairedRatio: +median(ratios).toFixed(3), ratioRange: [+Math.min(...ratios).toFixed(3), +Math.max(...ratios).toFixed(3)], worstOn: +worst.on.toFixed(1), worstOff: +worst.off.toFixed(1),
        farRefreshes: farMs.length, farMedian: +median(farMs).toFixed(1), farMax: +Math.max(...farMs).toFixed(1), plainOn: +median(plain.on).toFixed(1), plainOff: +median(plain.off).toFixed(1), nearFrameOn: +median(nearOn).toFixed(1), nearFrameOff: +median(nearOff).toFixed(1)};
      report.rows.push(row);
      console.log(JSON.stringify(row));
    }
    await page.evaluate(() => window.__switch(false));
  } catch (error) {
    report.failure = String(error && error.stack || error);
  } finally {
    await browser.close();
  }
  fs.writeFileSync(out + "/report.json", JSON.stringify(report, null, 1));
  console.log(JSON.stringify({errors: report.errors.slice(0, 5), failure: report.failure}));
})();
