const {chromium} = require(process.env.PLAYWRIGHT ?? "playwright");
const port = process.argv[2] ?? process.env.PORT ?? "7466", origin = "http://127.0.0.1:" + port;
(async () => {
  const browser = await chromium.launch({channel: "chrome", headless: true, args: ["--disable-background-networking", "--ignore-gpu-blocklist"]});
  const errors = [];
  try {
    const page = await browser.newPage({viewport: {width: 900, height: 600}});
    page.on("pageerror", e => errors.push("pageerror " + e.message));
    page.on("console", m => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text().slice(0, 400)); });
    await page.route("**/*", r => r.request().url().startsWith(origin + "/") ? r.continue() : r.abort());
    await page.goto(origin + "/");
    await page.waitForFunction(() => window.lab?.frameTimes.length > 3, null, {timeout: 120000});
    await page.evaluate(() => { location.href = "/?place=Chicago"; });
    await page.waitForTimeout(1500);
    await page.waitForFunction(() => window.lab?.frameTimes.length > 6 && lab.site?.city && !document.querySelector("#halt")?.disabled, null, {timeout: 180000});
    await page.click("#halt").catch(() => null);
    const out = await page.evaluate(async () => {
      lab.world.set({over: {sky: {hour: 10.5, condition: "clear", intensity: 1}}});
      await new Promise(r => setTimeout(r, 800));
      const {T, renderer, scene, sun} = lab, S = await import("/sun_shadow.js");
      const types = {}, sample = [];
      scene.traverse(o => { if (S.isCityCaster(o)) { const m = Array.isArray(o.material) ? o.material[0] : o.material; types[m.type] = (types[m.type] ?? 0) + 1; if (sample.length < 3) sample.push({name: o.name, type: m.type, custom: Boolean(m.onBeforeCompile && m.onBeforeCompile.toString().length > 30), receive: o.receiveShadow, layers: o.layers.mask, frustumCulled: o.frustumCulled}); } });
      const gl0 = renderer.getContext(), probe = new T.PerspectiveCamera(50, 1.5, 0.3, 2400); probe.position.set(40, 170, 160); probe.lookAt(-140, 0, -40); probe.updateMatrixWorld();
      const mean = () => { renderer.render(scene, probe); const w = renderer.domElement.width, h = renderer.domElement.height, px = new Uint8Array(w * h * 4); gl0.readPixels(0, 0, w, h, gl0.RGBA, gl0.UNSIGNED_BYTE, px); let sum = 0; for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2]; return +(sum / (w * h * 3)).toFixed(2); };
      const brightness = {off: mean()};
      const savedSun = sun.intensity; sun.intensity = 0; brightness.noSun = mean(); sun.intensity = savedSun;
      const installed = S.installCityShadow(T), casters = S.cityCasters(scene);
      const city = S.createCityShadow(T, {renderer, scene, sun, quality: "high"});
      const eye = new T.PerspectiveCamera(50, 1.5, 0.3, 2400); eye.position.set(40, 170, 160); eye.lookAt(-140, 0, -40); eye.updateMatrixWorld();
      renderer.shadowMap.needsUpdate = true;
      const step = city.step({now: 1e7, camera: eye, daylight: 1, tiles: casters.length, casters});
      renderer.render(scene, eye);
      brightness.on = mean();
      city.light.color.set(0xff0000); city.light.intensity = 1; brightness.farRed = mean(); city.light.color.set(0x000000); city.light.intensity = 0;
      const far = city.light, map = far.shadow.map;
      let depth = null;
      if (map) { const px = new Uint8Array(4 * 64 * 64); renderer.readRenderTargetPixels(map, map.width / 2 - 32, map.height / 2 - 32, 64, 64, px); let ones = 0; for (let i = 0; i < px.length; i += 4) if (px[i] === 255 && px[i + 1] === 255 && px[i + 2] === 255) ones++; depth = {w: map.width, notCleared: 4096 - ones, first: [...px.slice(0, 8)]}; }
      const gl = renderer.getContext(), programs = renderer.info.programs.map(p => p.program);
      let patched = 0, withTwo = 0;
      for (const program of programs) { const shaders = gl.getAttachedShaders(program); for (const s of shaders) { const src = gl.getShaderSource(s); if (src.includes("directionalShadowMap[ 1 ]")) patched++; if (src.includes("#define NUM_DIR_LIGHT_SHADOWS 2")) withTwo++; } }
      const lights = renderer.properties ? null : null;
      return {brightness, types, sample, installed, casters, step, sun: {pos: sun.position.toArray().map(v => +v.toFixed(1)), target: sun.target.position.toArray().map(v => +v.toFixed(1)), intensity: sun.intensity, cast: sun.castShadow},
        far: {pos: far.position.toArray().map(v => +v.toFixed(1)), target: far.target.position.toArray().map(v => +v.toFixed(1)), cam: [far.shadow.camera.left, far.shadow.camera.near, far.shadow.camera.far], map: Boolean(map)}, depth, programs: programs.length, patched, withTwo,
        chunkHas: T.ShaderChunk.lights_fragment_begin.includes("directionalShadowMap[ 1 ]"), hemi: lab.hemi.intensity};
    });
    console.log(JSON.stringify(out));
  } catch (e) { errors.push("fail " + e.message); }
  finally { console.log(JSON.stringify(errors.slice(0, 8))); await browser.close(); }
})();
