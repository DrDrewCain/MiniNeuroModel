const {chromium} = require(process.env.PLAYWRIGHT ?? "playwright");
const fs = require("node:fs");
const path = require("node:path");

const out = process.argv[2], port = process.argv[3] ?? "7466", origin = "http://127.0.0.1:" + port, tag = process.argv[4] ?? "after", pageFile = process.argv[5] ?? null;
fs.mkdirSync(out, {recursive: true});

const pageHelpers = () => {
  const lab = window.lab, T = lab.T;
  const isFleet = group => group.isGroup && group.children.some(child => child.isGroup && child.children.length === 6 && child.children.every(c => c.isGroup)) &&
    group.children.some(child => child.isGroup && child.children.length === 6 && child.children.every(c => c.isMesh && c.geometry.type === "RingGeometry"));
  const bodies = () => lab.scene.children.find(isFleet).children.find(child => child.isGroup && child.children.length === 6 && child.children.every(c => c.isGroup)).children;
  const poses = () => bodies().map(b => ({x: b.position.x, y: b.position.y, z: b.position.z}));
  const pin = () => {
    const element = document.getElementById("clickPin");
    if (!element) return null;
    const box = element.getBoundingClientRect(), host = document.getElementById("scene").getBoundingClientRect();
    return {visible: !element.hidden, state: element.dataset.state ?? null, sx: +(box.left + box.width / 2 - host.left).toFixed(1), sy: +(box.top + box.height / 2 - host.top).toFixed(1)};
  };
  const screenOf = point => {
    const host = document.getElementById("scene"), v = new lab.T.Vector3(point.x, point.y, point.z).project(lab.camera);
    return {sx: +((v.x + 1) / 2 * host.clientWidth).toFixed(1), sy: +((1 - v.y) / 2 * host.clientHeight).toFixed(1)};
  };
  const records = () => { try { return JSON.parse(document.getElementById("flightLog").textContent || "[]"); } catch { return []; } };
  const card = () => document.getElementById("inspection").hidden ? null : document.getElementById("inspection").innerText.replace(/\s+/g, " ").trim();
  const pickAt = (sx, sy) => {
    const host = document.getElementById("scene").getBoundingClientRect(), ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2(2 * (sx - host.left) / host.width - 1, 1 - 2 * (sy - host.top) / host.height), lab.camera);
    const ground = ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 1, 0), 0), new T.Vector3());
    const reach = ground ? ray.ray.origin.distanceTo(ground) + .5 : Infinity;
    const skip = new Set();
    for (const b of bodies()) b.traverse(o => skip.add(o));
    const hit = ray.intersectObjects(lab.scene.children, true).find(h => h.object.visible && h.distance <= reach && h.object.isMesh && !skip.has(h.object) && !["RingGeometry", "CylinderGeometry"].includes(h.object.geometry?.type));
    const surface = hit ? hit.point : ground;
    const upward = hit?.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).y : 1;
    return surface ? {x: surface.x, y: surface.y, z: surface.z, upward, item: Boolean(hit?.object.userData.boxIds), kind: lab.site.city.at(surface.x, surface.z)} : null;
  };
  const aimAt = (sx, sy, camera) => {
    const host = document.getElementById("scene").getBoundingClientRect(), ray = new T.Raycaster(), site = lab.site;
    ray.setFromCamera(new T.Vector2(2 * (sx - host.left) / host.width - 1, 1 - 2 * (sy - host.top) / host.height), camera);
    const ground = ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 1, 0), 0), new T.Vector3());
    const reach = ground ? ray.ray.origin.distanceTo(ground) + .5 : Infinity;
    const hit = ray.intersectObjects(lab.scene.children, true).find(h => h.object.visible && h.distance <= reach && (h.object.userData.boxIds || h.object.userData.pick));
    if (hit?.object.userData.pick) return {what: "building", x: hit.point.x, z: hit.point.z};
    if (hit) {
      const index = hit.object.userData.boxIds[hit.instanceId], box = site.boxes[index];
      const what = (site.chargers ?? []).some(c => c.box === index) ? "charger" : (site.points ?? []).some(c => c.box === index) ? "drop box" : "object";
      return {what, x: box[0], z: box[1]};
    }
    return ground ? {what: "ground", x: ground.x, z: ground.z} : null;
  };
  return {poses, pin, screenOf, records, card, pickAt, aimAt};
};

(async () => {
  const browser = await chromium.launch({channel: "chrome", headless: true, args: ["--disable-background-networking", "--ignore-gpu-blocklist"]});
  const report = {tag, errors: [], clicks: [], gestures: [], shots: []};
  try {
    const context = await browser.newContext({viewport: {width: 1280, height: 800}, hasTouch: true});
    const page = await context.newPage();
    page.on("pageerror", e => report.errors.push("pageerror " + e.message));
    page.on("console", m => { if (m.type() === "error") report.errors.push(m.text().slice(0, 600)); });
    await page.route("**/*", r => {
      const url = r.request().url();
      if (!url.startsWith(origin + "/")) return r.abort();
      if (pageFile && new URL(url).pathname === "/") return r.fulfill({status: 200, contentType: "text/html; charset=utf-8", body: fs.readFileSync(pageFile, "utf8")});
      return r.continue();
    });
    report.pageFile = pageFile;
    await page.goto(origin + "/?place=Chicago");
    await page.waitForFunction(() => window.lab?.site?.city && document.querySelectorAll("#flightLabels > button").length === 6 && !document.querySelector("#halt")?.disabled && window.lab.frameTimes.length > 10, null, {timeout: 150000});
    await page.evaluate(`window.__help = (${pageHelpers.toString()})()`);
    await page.evaluate(async () => {
      const F = await import("/flight.js");
      window.__space = F.airspace(lab.site, F.packagesFor(lab.site, lab.LW.rng(lab.LW.hash(lab.site.seed, "parcels"))));
      window.__F = F;
      window.__longTasks = [];
      new PerformanceObserver(list => { for (const e of list.getEntries()) window.__longTasks.push({start: e.startTime, duration: e.duration}); }).observe({type: "longtask", buffered: true});
      window.__events = [];
      new PerformanceObserver(list => { for (const e of list.getEntries()) if (/^(pointerup|pointerdown|click)$/.test(e.name)) window.__events.push({name: e.name, start: e.startTime, duration: e.duration, processing: +(e.processingEnd - e.processingStart).toFixed(1)}); }).observe({type: "event", durationThreshold: 16, buffered: true});
      window.__ups = [];
      window.__frames = [];
      const tick = stamp => { window.__frames.push({stamp, cpu: lab.cpuTimes.at(-1) ?? null}); if (window.__frames.length > 4000) window.__frames.shift(); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      addEventListener("pointerup", e => { window.__up = {stamp: e.timeStamp, began: performance.now(), x: e.clientX, y: e.clientY}; }, true);
      addEventListener("pointerup", () => {
        const up = window.__up;
        up.ended = performance.now();
        up.card = window.__help.card();
        up.camera = lab.camera.clone();
        up.at = [up.x, up.y];
        requestAnimationFrame(stamp => { up.frame = stamp; });
        window.__ups.push(up);
      });
    });
    await page.waitForTimeout(1500);

    const findSpot = async (wanted, limit) => page.evaluate(({wanted, limit}) => {
      const help = window.__help, avoid = [...document.querySelectorAll("#bar,#views,#command,#fleetView,#credit,#inspection,button")].filter(e => !e.hidden && e.offsetParent !== null).map(e => e.getBoundingClientRect());
      const host = document.getElementById("scene").getBoundingClientRect(), cx = host.left + host.width / 2, cy = host.top + host.height * .45;
      const pixels = [];
      for (let sy = host.top + 120; sy < host.bottom - 240; sy += 16) for (let sx = host.left + 100; sx < host.right - 100; sx += 16) pixels.push([sx, sy]);
      pixels.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
      for (const [sx, sy] of pixels.slice(0, limit)) {
        if (avoid.some(r => sx > r.left - 30 && sx < r.right + 30 && sy > r.top - 30 && sy < r.bottom + 30)) continue;
        const pick = help.pickAt(sx, sy);
        if (!pick) continue;
        const kind = pick.kind?.kind, roofTop = lab.site.city.roofAt(pick.x, pick.z, 0);
        if (pick.y > roofTop + 2) continue;
        const ok = wanted === "roof" ? (kind === "building" || kind === "part") && pick.upward > .9 && pick.y > roofTop - 1 && roofTop / lab.site.city.scale > 40 :
          wanted === "river" ? kind === "water" && /river/i.test(pick.kind?.name ?? "") :
          kind === "street" && pick.y < 0.6;
        if (ok) return {sx, sy, pick, aim: {x: pick.x, z: pick.z}};
      }
      return null;
    }, {wanted, limit});

    const judge = async ({spot, poses, since}) => page.evaluate(({spot, poses, since}) => {
      const label = document.getElementById("itemName").textContent;
      const F = window.__F, space = window.__space, scale = lab.site.city.scale;
      const fresh = window.__help.records().filter(r => r.time > since);
      const dispatch = fresh.find(r => r.event === "dispatch" && Math.hypot(r.to[0] - spot.aim.x, r.to[2] - spot.aim.z) < 9) ?? null, waiting = fresh.find(r => r.event === "waiting") ?? null;
      const target = F.destination(space, spot.aim.x, spot.aim.z, "check").to;
      const routes = poses.map((p, index) => {
        const way = F.detour(space, p, target);
        return {id: "D" + (index + 1), route: way ? F.routeLength(p, way) / scale : null, straight: Math.hypot(p.x - target.x, p.z - target.z) / scale};
      });
      const offered = new Map((dispatch?.bids ?? []).map(b => [b.vehicle, b]));
      const least = list => list.filter(r => r.route !== null).sort((a, b) => a.route - b.route)[0]?.id ?? null;
      return {label, sent: dispatch?.vehicle ?? null, waiting: waiting?.message ?? null, bids: dispatch?.bids ?? [], passed: dispatch?.passed ?? [],
        nearestAbleByRoute: least(routes.filter(r => offered.get(r.id)?.value != null)), nearestFreeByRoute: least(routes.filter(r => offered.has(r.id))), nearestOfAll: least(routes),
        sentTo: dispatch ? {x: dispatch.to[0], z: dispatch.to[2]} : null, sentTo3: dispatch ? {x: dispatch.to[0], y: dispatch.to[1], z: dispatch.to[2]} : null, offsetMetres: dispatch ? +(Math.hypot(dispatch.to[0] - spot.aim.x, dispatch.to[2] - spot.aim.z) / scale).toFixed(1) : null, routes};
    }, {spot, poses, since});

    const holdCamera = async () => {
      await page.mouse.move(640, 300);
      await page.mouse.down();
      await page.mouse.move(652, 300, {steps: 3});
      await page.mouse.up();
      await page.waitForTimeout(500);
      report.cameraDriftPx = await page.evaluate(async () => {
        const at = () => { const v = new lab.T.Vector3(0, 0, 0).project(lab.camera); return [v.x * 640, v.y * 400]; };
        const a = at();
        await new Promise(done => setTimeout(done, 400));
        const b = at();
        return +Math.hypot(a[0] - b[0], a[1] - b[1]).toFixed(2);
      });
    };
    const plan = [["street", 2600], ["roof", 2600], ["river", 2600]];
    for (const [wanted, limit] of plan) {
      if (wanted === "roof") await holdCamera();
      let spot = await findSpot(wanted, limit);
      if (!spot && wanted === "river") {
        await page.evaluate(() => lab.setCam("overview"));
        await page.waitForTimeout(800);
        spot = await findSpot(wanted, 4000);
      }
      if (!spot) { report.clicks.push({wanted, missing: true}); continue; }
      const clickOnce = async target => {
        const prior = await page.evaluate(() => ({poses: window.__help.poses(), since: window.__help.records()[0]?.time ?? "", ups: window.__ups.length, now: performance.now()}));
        await page.mouse.move(target.sx, target.sy);
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForTimeout(600);
        const timing = await page.evaluate(n => { const up = window.__ups[n]; if (!up) return null; const {camera, ...kept} = up; return {...kept, aim: window.__help.aimAt(up.x, up.y, camera)}; }, prior.ups);
        return {prior, timing};
      };
      const {prior, timing} = await clickOnce(spot);
      const frameGaps = await page.evaluate(stamp => {
        const frames = window.__frames, gaps = side => {
          const list = frames.filter(f => side ? f.stamp >= stamp && f.stamp < stamp + 500 : f.stamp < stamp && f.stamp >= stamp - 500);
          const steps = list.slice(1).map((f, i) => f.stamp - list[i].stamp);
          return {frames: list.length, maxGapMs: steps.length ? +Math.max(...steps).toFixed(1) : null, maxFrameCpuMs: list.length ? +Math.max(...list.map(f => f.cpu ?? 0)).toFixed(1) : null};
        };
        return {before: gaps(false), after: gaps(true)};
      }, timing?.stamp ?? 0);
      if (timing?.aim) spot.aim = timing.aim;
      let judged = await judge({spot, poses: prior.poses, since: prior.since});
      const sentByClick = Boolean(judged.sent || judged.waiting);
      const fly = await page.$("#visit");
      const oldButton = fly ? await fly.isVisible() : false;
      if (!sentByClick && oldButton) {
        await fly.click();
        await page.waitForTimeout(600);
        judged = await judge({spot, poses: prior.poses, since: prior.since});
      }
      const after = await page.evaluate(({t, to}) => ({card: window.__help.card(), pin: window.__help.pin(), target: to ? window.__help.screenOf(to) : null, frameGapMs: (() => { const f = lab.frameTimes.slice(-60).slice().sort((a, b) => a - b); return f.length ? +f[f.length >> 1].toFixed(1) : null; })(), longTasks: window.__longTasks.filter(e => e.start + e.duration >= t), slowEvents: window.__events.filter(e => e.start >= t)}), {t: prior.now, to: judged.sentTo3});
      const shot = path.join(out, tag + "-" + wanted + ".png");
      await page.screenshot({path: shot});
      report.shots.push(shot);
      const {routes, ...kept} = judged;
      report.clicks.push({wanted, screen: [spot.sx, spot.sy], picked: {x: +spot.pick.x.toFixed(2), y: +spot.pick.y.toFixed(2), z: +spot.pick.z.toFixed(2), place: spot.pick.kind?.name, kind: spot.pick.kind?.kind},
        aimAtClick: timing?.aim ? {what: timing.aim.what, x: +timing.aim.x.toFixed(2), z: +timing.aim.z.toFixed(2)} : null, sentByClick, oldButton, ...kept, card: after.card, pin: after.pin && {...after.pin, pixelsFromStop: after.target && after.pin.visible ? +Math.hypot(after.pin.sx - after.target.sx, after.pin.sy - after.target.sy).toFixed(1) : null}, medianFrameMs: after.frameGapMs,
        inputDelayMs: timing ? +(timing.began - timing.stamp).toFixed(1) : null, handlerMs: timing ? +(timing.ended - timing.began).toFixed(2) : null, flightHeight: judged.sentTo3 ? +judged.sentTo3.y.toFixed(2) : null, clickToNextFrameStartMs: timing?.frame ? +(timing.frame - timing.stamp).toFixed(1) : null, handlerEndToNextFrameStartMs: timing?.frame ? +(timing.frame - timing.ended).toFixed(1) : null, frameGaps,
        readoutInClickTask: timing ? Boolean(timing.card && (judged.sent ? timing.card.includes(judged.sent) : true)) : null,
        clickStamp: timing?.stamp ?? null, longTasks: after.longTasks.map(e => ({startFromClickMs: timing ? +(e.start - timing.stamp).toFixed(1) : null, duration: e.duration})), slowEvents: after.slowEvents, routes});
    }

    const gesture = async (name, act) => {
      const before = await page.evaluate(() => ({card: window.__help.card(), since: window.__help.records()[0]?.time ?? ""}));
      await act();
      await page.waitForTimeout(600);
      const after = await page.evaluate(since => ({card: window.__help.card(), clicks: window.__help.records().filter(r => r.time > since && r.event === "command" && r.agents === 1).map(r => r.command)}), before.since);
      report.gestures.push({name, cardChanged: before.card !== after.card, clickCommands: after.clicks, actedAsClick: before.card !== after.card || after.clicks.length > 0});
    };
    const centre = await page.evaluate(() => {
      const host = document.getElementById("scene"), box = host.getBoundingClientRect();
      for (let r = 0; r < 300; r += 12) for (let k = 0; k < 16; k++) {
        const x = Math.round(box.left + box.width / 2 + r * Math.cos(k * Math.PI / 8)), y = Math.round(box.top + box.height * .45 + r * Math.sin(k * Math.PI / 8));
        const clear = [[0, 0], [130, 50], [-130, 50], [90, 0], [-90, 0], [60, -70]].every(([dx, dy]) => host.contains(document.elementFromPoint(x + dx, y + dy)));
        if (clear) return {x, y};
      }
      return {x: 640, y: 430};
    });
    report.gestureCentre = centre;
    await gesture("slow drag, 1 px every 20 ms", async () => { await page.mouse.move(centre.x, centre.y); await page.mouse.down(); for (let k = 1; k <= 30; k++) { await page.mouse.move(centre.x + k, centre.y); await page.waitForTimeout(20); } await page.mouse.up(); });
    await gesture("fast drag", async () => { await page.mouse.move(centre.x, centre.y); await page.mouse.down(); await page.mouse.move(centre.x - 120, centre.y + 40, {steps: 4}); await page.mouse.up(); });
    await gesture("shift-drag", async () => { await page.keyboard.down("Shift"); await page.mouse.move(centre.x, centre.y); await page.mouse.down(); await page.mouse.move(centre.x + 80, centre.y, {steps: 6}); await page.mouse.up(); await page.keyboard.up("Shift"); });
    await gesture("wheel", async () => { await page.mouse.move(centre.x, centre.y); await page.mouse.wheel(0, 240); });
    await gesture("pinch", async () => {
      const cdp = await context.newCDPSession(page);
      const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", {type, touchPoints: points.map(([x, y], id) => ({x, y, id}))});
      await touch("touchStart", [[centre.x - 40, centre.y]]);
      await touch("touchStart", [[centre.x - 40, centre.y], [centre.x + 40, centre.y]]);
      for (let k = 1; k <= 6; k++) { await touch("touchMove", [[centre.x - 40 - 6 * k, centre.y], [centre.x + 40 + 6 * k, centre.y]]); await page.waitForTimeout(20); }
      await touch("touchEnd", []);
    });
    await gesture("touch tap (should act as a click)", async () => { await page.touchscreen.tap(centre.x + 60, centre.y - 70); });
  } catch (error) {
    report.errors.push("check " + (error.stack ?? error.message));
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(out, tag + "-report.json"), JSON.stringify(report, null, 1));
    console.log(JSON.stringify({tag, errors: report.errors, clicks: report.clicks.map(({routes, slowEvents, longTasks, bids, ...c}) => ({...c, longTasks: longTasks?.length ?? null, slowPointerEvents: slowEvents?.filter(e => e.name === "pointerup").map(e => e.processing) ?? null})), gestures: report.gestures}, null, 1));
  }
})();
