const {chromium} = require(process.env.PLAYWRIGHT ?? "playwright");
const fs = require("node:fs");
const out = process.argv[2], port = process.argv[3] ?? process.env.PORT ?? "7466", origin = "http://127.0.0.1:" + port;
const spots = JSON.parse(process.argv[4] ?? "null") ?? [
  ["michigan-street", -108.9, 0.4, -6.4, -108.9, 3, -80],
  ["michigan-above", -40, 70, 40, -108.9, 0, -50],
  ["loop-high", 40, 170, 160, -140, 0, -40]
];
fs.mkdirSync(out, {recursive: true});
(async () => {
  const browser = await chromium.launch({channel: "chrome", headless: true, args: ["--disable-background-networking", "--ignore-gpu-blocklist", "--disable-gpu-vsync", "--disable-frame-rate-limit"]});
  const report = {errors: [], shots: []};
  try {
    const page = await browser.newPage({viewport: {width: 1360, height: 800}});
    page.on("pageerror", e => report.errors.push("pageerror " + e.message));
    page.on("console", m => { if (m.type() === "error") report.errors.push(m.text().slice(0, 900)); });
    await page.route("**/*", r => r.request().url().startsWith(origin + "/") ? r.continue() : r.abort());
    await page.goto(origin + "/");
    await page.waitForFunction(() => window.lab?.frameTimes.length > 3, null, {timeout: 120000});
    await page.evaluate(() => { location.href = "/?place=Chicago"; });
    await page.waitForTimeout(1500);
    await page.waitForFunction(() => window.lab?.frameTimes.length > 6 && lab.site?.city && !document.querySelector("#halt")?.disabled, null, {timeout: 180000});
    await page.click("#halt").catch(() => null);
    report.hour = await page.evaluate(async () => {
      for (let hour = 6; hour < 11; hour += 0.05) {
        lab.world.set({over: {sky: {hour, condition: "clear", intensity: 1}}});
        await new Promise(r => setTimeout(r, 30));
        if (lab.world.look?.sky?.sun?.elevation > 0.2) return {hour: +hour.toFixed(2), elevation: lab.world.look.sky.sun.elevation, azimuth: lab.world.look.sky.sun.azimuth ?? null};
      }
      return null;
    });
    await page.waitForTimeout(1500);
    report.setup = await page.evaluate(async () => {
      const S = await import("/sun_shadow.js");
      const installed = S.installCityShadow(lab.T);
      const suns = [];
      lab.scene.traverse(o => { if (o.isDirectionalLight && o.castShadow) suns.push(o.name || "sun"); });
      window.__S = S;
      return {installed, suns, quality: lab.world.state().quality};
    });
    for (const [name, x, y, z, tx, ty, tz] of spots) {
      for (const state of ["off", "on"]) {
        const shot = await page.evaluate(async ([x, y, z, tx, ty, tz, state]) => {
          const {T, renderer, scene, site, sun} = lab, S = window.__S, gl = renderer.getContext();
          if (state === "on" && !window.__city) { window.__casters = S.cityCasters(scene); window.__city = S.createCityShadow(T, {renderer, scene, sun, quality: lab.world.state().quality}); }
          if (state === "off" && window.__city) { window.__city.dispose(); window.__city = null; }
          const eye = new T.PerspectiveCamera(50, renderer.domElement.width / renderer.domElement.height, 0.3, 2400);
          eye.position.set(x, y, z); eye.lookAt(tx, ty, tz); eye.updateMatrixWorld();
          const until = performance.now() + 1800;
          while (performance.now() < until) { site.city.focus([{x, y, z}]); await new Promise(r => requestAnimationFrame(r)); }
          const look = S.groundFocus(eye.position, eye.getWorldDirection(new T.Vector3()), 20);
          lab.world.focus(look.x, look.z);
          const steps = [], times = [];
          for (let k = 0; k < 3; k++) {
            renderer.shadowMap.needsUpdate = true;
            if (window.__city) steps.push(window.__city.step({now: performance.now() + 2000 * k + (window.__t = (window.__t ?? 0) + 5000), camera: eye, daylight: 1, tiles: window.__casters.length, casters: window.__casters}));
            const t0 = performance.now();
            renderer.render(scene, eye);
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
            times.push(+(performance.now() - t0).toFixed(1));
            renderer.shadowMap.needsUpdate = false;
          }
          const t1 = performance.now();
          renderer.render(scene, eye);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
          const plain = +(performance.now() - t1).toFixed(1);
          return {png: renderer.domElement.toDataURL("image/png"), steps: steps.map(s => (s.far ? "F" : "") + (s.near ? "N" : "") || "-"), times, plain, calls: renderer.info.render.calls, casters: window.__casters?.length ?? 0, window: window.__city?.window ?? null};
        }, [x, y, z, tx, ty, tz, state]);
        fs.writeFileSync(out + "/" + name + "-" + state + ".png", Buffer.from(shot.png.split(",")[1], "base64"));
        delete shot.png;
        report.shots.push({name, state, ...shot});
        console.log(JSON.stringify({name, state, ...shot}));
      }
    }
  } catch (error) {
    report.failure = String(error && error.stack || error);
  } finally {
    await browser.close();
  }
  fs.writeFileSync(out + "/report.json", JSON.stringify(report, null, 1));
  console.log(JSON.stringify({hour: report.hour, setup: report.setup, errors: report.errors.slice(0, 6), failure: report.failure}));
})();
