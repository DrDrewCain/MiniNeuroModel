const {chromium} = require(process.env.PLAYWRIGHT ?? "playwright");
const fs = require("node:fs");
const path = require("node:path");

const out = process.argv[2], port = process.argv[3] ?? "7466", tag = process.argv[4] ?? "pickup", watchSeconds = +(process.argv[5] ?? 90), kind = process.argv[6] ?? "pickup";
const origin = "http://127.0.0.1:" + port;
fs.mkdirSync(out, {recursive: true});

const install = kind => {
  const lab = window.lab, T = lab.T, site = lab.site;
  const rows = new Map();
  const collect = () => {
    let list = [];
    try { list = JSON.parse(document.getElementById("flightLog").textContent || "[]"); } catch { list = []; }
    for (const row of list) rows.set([row.time, row.event, row.command, row.drone, row.vehicle].join("|"), row);
  };
  setInterval(collect, 500);
  const aimAt = (sx, sy) => {
    const host = document.getElementById("scene").getBoundingClientRect(), ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2(2 * (sx - host.left) / host.width - 1, 1 - 2 * (sy - host.top) / host.height), lab.camera);
    const ground = ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 1, 0), 0), new T.Vector3());
    const reach = ground ? ray.ray.origin.distanceTo(ground) + .5 : Infinity;
    const hit = ray.intersectObjects(lab.scene.children, true).find(h => h.object.visible && h.distance <= reach && (h.object.userData.boxIds || h.object.userData.pick));
    if (!hit) return null;
    return hit.object.userData.boxIds ? hit.object.userData.boxIds[hit.instanceId] : -1;
  };
  const pickups = kind === "charger" ? (site.chargers ?? []).map(c => ({box: c.box, name: c.id, id: c.id})) : (site.points ?? []).filter(p => p.role === kind);
  const screenOf = index => {
    const box = site.boxes[pickups[index].box], host = document.getElementById("scene").getBoundingClientRect();
    const v = new T.Vector3(box[0], 0, box[1]).project(lab.camera);
    return v.z < 1 ? {x: host.left + (v.x + 1) / 2 * host.width, y: host.top + (1 - v.y) / 2 * host.height} : null;
  };
  const findPickup = only => {
    const host = document.getElementById("scene").getBoundingClientRect();
    const avoid = [...document.querySelectorAll("#bar,#views,#command,#fleetView,#credit,#inspection,button")].filter(e => !e.hidden && e.offsetParent !== null).map(e => e.getBoundingClientRect());
    for (const point of pickups.filter((_, i) => only === undefined || i === only)) {
      const box = site.boxes[point.box];
      for (const lift of [.5, .8, .3, .1]) for (const [ox, oz] of [[0, 0], [.25, 0], [-.25, 0], [0, .25], [0, -.25]]) {
        const v = new T.Vector3(box[0] + ox * box[2], box[4] * lift, box[1] + oz * box[3]).project(lab.camera);
        if (v.z >= 1) continue;
        const sx = Math.round(host.left + (v.x + 1) / 2 * host.width), sy = Math.round(host.top + (1 - v.y) / 2 * host.height);
        if (sx < host.left + 60 || sx > host.right - 60 || sy < host.top + 90 || sy > host.bottom - 180) continue;
        if (avoid.some(r => sx > r.left - 20 && sx < r.right + 20 && sy > r.top - 20 && sy < r.bottom + 20)) continue;
        if ([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dy]) => aimAt(sx + dx, sy + dy) === point.box)) return {sx, sy, name: point.name, id: point.id, centre: [box[0], box[1]]};
      }
    }
    return null;
  };
  const view = () => ({
    title: document.getElementById("sendTitle")?.textContent ?? null,
    detail: document.getElementById("sendDetail")?.textContent ?? null,
    note: document.getElementById("sendNote")?.textContent ?? null,
    item: document.getElementById("itemName")?.textContent ?? null,
    source: document.getElementById("itemSource")?.textContent ?? null,
    pinShown: !(document.getElementById("clickPin")?.hidden ?? true),
    rows: [...rows.values()]
  });
  const probe = index => {
    const at = screenOf(index);
    if (!at) return null;
    const host = document.getElementById("scene").getBoundingClientRect(), ray = new T.Raycaster(), box = site.boxes[pickups[index].box];
    ray.setFromCamera(new T.Vector2(2 * (at.x - host.left) / host.width - 1, 1 - 2 * (at.y - host.top) / host.height), lab.camera);
    const hits = ray.intersectObjects(lab.scene.children, true).slice(0, 4).map(h => ({name: h.object.name || h.object.type, visible: h.object.visible, box: h.object.userData.boxIds?.[h.instanceId] ?? null, pick: Boolean(h.object.userData.pick), distance: +h.distance.toFixed(1)}));
    return {index, box: pickups[index].box, size: box.slice(2).map(v => +v.toFixed(2)), screen: at, hits};
  };
  window.__pickup = {findPickup, view, collect, screenOf, probe, count: pickups.length};
};

(async () => {
  const browser = await chromium.launch({channel: "chrome", headless: true, args: ["--disable-background-networking", "--ignore-gpu-blocklist"]});
  const report = {tag, rate: 4, watchSeconds, errors: [], pickup: null, samples: []};
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 800}});
    page.on("pageerror", e => report.errors.push("pageerror " + e.message));
    await page.route("**/*", r => r.request().url().startsWith(origin + "/") ? r.continue() : r.abort());
    await page.goto(origin + "/?place=Chicago&rate=4");
    await page.waitForFunction(() => window.lab?.site?.city && document.querySelectorAll("#flightLabels > button").length === 6 && !document.querySelector("#halt")?.disabled && window.lab.frameTimes.length > 10, null, {timeout: 120000});
    await page.evaluate(`(${install.toString()})(${JSON.stringify(kind)})`);
    await page.mouse.move(640, 300);
    await page.mouse.down();
    await page.mouse.move(652, 300, {steps: 3});
    await page.mouse.up();
    await page.waitForTimeout(500);
    if (kind !== "pickup") {
      await page.keyboard.down("Shift");
      await page.mouse.move(640, 300);
      await page.mouse.down();
      await page.mouse.move(640, 520, {steps: 10});
      await page.mouse.up();
      await page.keyboard.up("Shift");
      await page.waitForTimeout(500);
    }
    let spot = await page.evaluate(() => window.__pickup.findPickup());
    const count = await page.evaluate(() => window.__pickup.count);
    report.panning = [];
    for (let index = 0; index < count && !spot; index++) {
      for (let step = 0; step < 12; step++) {
        const at = await page.evaluate(i => window.__pickup.screenOf(i), index);
        if (!at) break;
        const dx = 640 - at.x, dy = 400 - at.y, far = Math.hypot(dx, dy);
        report.panning.push({index, step, far: Math.round(far)});
        if (far < 15) break;
        const part = Math.min(1, 280 / far);
        await page.mouse.move(640, 400);
        await page.mouse.down();
        await page.mouse.move(640 + dx * part, 400 + dy * part, {steps: 8});
        await page.mouse.up();
        await page.waitForTimeout(250);
      }
      for (const wheel of [0, -250, -250, -250, -250, -250]) {
        if (wheel) { await page.mouse.move(640, 400); await page.mouse.wheel(0, wheel); await page.waitForTimeout(500); }
        spot = await page.evaluate(i => window.__pickup.findPickup(i), index);
        if (spot) break;
      }
    }
    if (!spot) { report.errors.push("no " + kind + " clickable on screen"); report.probes = []; for (let i = 0; i < Math.min(count, 3); i++) report.probes.push(await page.evaluate(k => window.__pickup.probe(k), i)); return; }
    report.pickup = spot;
    const clickedAt = Date.now();
    await page.mouse.move(spot.sx, spot.sy);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(300);
    report.afterClick = await page.evaluate(() => window.__pickup.view());
    await page.screenshot({path: path.join(out, tag + "-clicked.png")});
    let arrivedShot = false;
    while (Date.now() - clickedAt < watchSeconds * 1000) {
      await page.waitForTimeout(2000);
      const {rows, ...now} = await page.evaluate(() => window.__pickup.view());
      report.samples.push({wallSeconds: Math.round((Date.now() - clickedAt) / 1000), ...now});
      if (!arrivedShot && / is there$/.test(now.title ?? "")) { await page.screenshot({path: path.join(out, tag + "-arrived.png")}); arrivedShot = true; }
    }
    await page.evaluate(() => window.__pickup.collect());
    const rows = (await page.evaluate(() => window.__pickup.view())).rows;
    const taker = /^(D\d+) /.exec(report.afterClick?.title ?? "")?.[1] ?? null, since = new Date(clickedAt - 1000).toISOString();
    const click = rows.find(row => row.event === "dispatch" && row.vehicle === taker && row.time >= since) ?? null;
    report.clickOffsetMetres = click ? +(Math.hypot(click.to[0] - spot.centre[0], click.to[2] - spot.centre[1]) / 0.25).toFixed(1) : null;
    const clickTime = click?.time ?? null;
    const later = row => clickTime === null || row.time > clickTime;
    report.click = click && {time: click.time, vehicle: click.vehicle, command: click.command, to: click.to};
    report.pickupsHere = rows.filter(row => row.event === "pickup" && row.from === spot.name && later(row)).map(row => ({time: row.time, drone: row.drone, command: row.command}));
    report.ordersFromHere = rows.filter(row => row.event === "order" && row.from === spot.name && later(row)).length;
    report.deliveredAfter = rows.filter(row => row.event === "delivered" && later(row)).length;
    report.rowsSeen = rows.length;
  } catch (error) {
    report.errors.push("check " + (error.stack ?? error.message));
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(out, tag + "-report.json"), JSON.stringify(report, null, 1));
    const last = report.samples.at(-1) ?? null;
    console.log(JSON.stringify({errors: report.errors, pickup: report.pickup, afterClick: report.afterClick && {title: report.afterClick.title, detail: report.afterClick.detail, note: report.afterClick.note, item: report.afterClick.item, source: report.afterClick.source, pinShown: report.afterClick.pinShown},
      firstThere: report.samples.find(s => / is there$/.test(s.title ?? ""))?.wallSeconds ?? null, visitEnded: report.samples.find(s => / got there$/.test(s.title ?? ""))?.wallSeconds ?? null, pinClearedAt: report.samples.find(s => !s.pinShown)?.wallSeconds ?? null,
      last, click: report.click, clickOffsetMetres: report.clickOffsetMetres, pickupsHere: report.pickupsHere, ordersFromHere: report.ordersFromHere, deliveredAfter: report.deliveredAfter, rowsSeen: report.rowsSeen}, null, 1));
  }
})();
