// Requires locally installed Playwright, Chrome and the MiniMac-13 web package. Uses only the loopback simulator.
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const origin = "http://127.0.0.1:" + (process.env.PORT || "7465") + "/";
const shot = process.env.SHOT || "";

async function openPage(context, url, errors) {
  const page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.goto(url);
  await page.waitForFunction(() => window.lab?.live?.() != null, null, {timeout: 60000});
  return page;
}

const live = page => page.evaluate(() => window.lab.live());

async function card(page, machine) {
  await page.click('button[data-view="observatory"]');
  await page.locator('#observatory button.obs-row[aria-label^="' + machine + ',"]').first().click();
  await page.waitForTimeout(600);
  return page.locator("#observatory").innerText();
}

async function verify(browser) {
  const errors = [];
  const context = await browser.newContext({viewport: {width: 1400, height: 900}});
  let page = await openPage(context, origin, errors);
  assert.equal(await page.evaluate(() => navigator.webdriver), false, "the page must see a visitor, not an automated browser");
  const drawn = await page.evaluate(() => ({kind: window.lab.site.kind, size: window.lab.site.size, seed: window.lab.site.seed, pickups: (window.lab.site.points ?? []).filter(point => point.role === "pickup").length}));
  if (!drawn.pickups) {
    console.error(JSON.stringify({noOrders: drawn, reason: "this site has no pickup point, so no order comes; going on with a camp"}));
    await page.close();
    page = await openPage(context, origin + "?kind=camp", errors);
  }
  await page.waitForFunction(() => window.lab.live().answered >= 1, null, {timeout: 90000});
  const answered = await live(page);
  const place = answered.place;
  assert.ok(answered.lastAnswered, "a real order was answered by a pass");
  await page.waitForFunction(() => { const m = window.lab.model(); return m.state === "ready" && m.expertTotal === 101 && m.experts === 101; }, null, {timeout: 120000});
  const model = await page.evaluate(() => window.lab.model());
  assert.ok(model.bytes > 1_000_000_000, "the full package is in memory: " + model.bytes);
  await page.waitForFunction(() => window.lab.live().saved >= 1, null, {timeout: 150000});
  const taught = await live(page);
  const before = await card(page, taught.lastAnswered.machine);
  assert.match(before, /The route planner still gives out the orders/);
  if (shot) await page.screenshot({path: shot});
  const kind = await page.evaluate(() => window.lab.site.kind);
  await page.close();
  assert.equal(place, kind, "a generated site keeps its lessons under its kind, so the next one of that kind finds them");
  const again = await openPage(context, origin + "?kind=" + encodeURIComponent(kind), errors);
  await again.waitForFunction(() => window.lab.live().ready, null, {timeout: 60000});
  const restored = await live(again);
  assert.equal(restored.place, place);
  assert.ok(restored.lessons >= taught.saved, "the lessons came back after the reload: " + restored.lessons + " of " + taught.saved);
  const after = await card(again, "D1");
  assert.match(after, /Learned from \d+ drone deliver(y|ies), shared by all drones/);
  assert.deepEqual(errors, []);
  await context.close();
  return {place, answered: answered.answered, passMs: Math.round(answered.passMs), saved: taught.saved, restored: restored.lessons};
}

(async () => {
  const browser = await chromium.launch({channel: "chrome", headless: true,
    args: ["--use-angle=metal", "--enable-gpu", "--disable-background-networking", "--ignore-gpu-blocklist", "--num-raster-threads=1", "--renderer-process-limit=1", "--disable-blink-features=AutomationControlled"]});
  try { console.log(JSON.stringify(await verify(browser))); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
