const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {chromium} = require("playwright");

const origin = "http://127.0.0.1:" + (process.env.PORT || "7465") + "/";
const visit = origin + (process.env.QUERY || "?place=Chicago&rate=4");
const kept = process.env.THOUGHTS || "";
const shots = process.env.SHOTS || "";
const deadline = Number(process.env.TRIP_MS || 170000);

async function openPage(context, url, errors) {
  const page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.goto(url);
  await page.waitForFunction(() => window.lab?.decisions?.() != null, null, {timeout: 60000});
  return page;
}

const decisions = page => page.evaluate(() => window.lab.decisions());

function serverLines(id) {
  if (!kept) return [];
  return fs.readdirSync(kept).filter(name => name.endsWith(".jsonl"))
    .flatMap(name => fs.readFileSync(path.join(kept, name), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)))
    .filter(record => record.id === id);
}

async function until(check, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await check();
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error("timed out waiting for " + what);
}

async function shoot(page, name) {
  if (shots) await page.screenshot({path: path.join(shots, name)});
}

async function verify(browser) {
  const errors = [];
  const context = await browser.newContext({viewport: {width: 1400, height: 900}});
  const page = await openPage(context, visit, errors);
  assert.equal(await page.evaluate(() => navigator.webdriver), false, "the page must see a visitor, not an automated browser");
  await page.waitForFunction(() => window.lab.decisions().written >= 1, null, {timeout: 90000});
  await page.click('button[data-view="observatory"]');
  const opener = page.locator("#observatory ol.obs-feed button.obs-open").first();
  await opener.waitFor({timeout: 20000});
  assert.equal(await page.locator("#observatory .obs-board h2:not([hidden])").last().textContent(), "Latest decisions");
  const line = await opener.innerText();
  assert.match(line, /^[A-Z]+\d+ · .+ · (route planner|MiniMac)/, line);
  await opener.click();
  const sheet = page.locator("#observatory .dv-sheet:not([hidden])");
  await sheet.waitFor({timeout: 10000});
  const id = await sheet.getAttribute("data-decision");
  const before = await sheet.innerText();
  assert.match(before, /^Back\s+Why \S+ took this order/, before.slice(0, 200));
  assert.match(before, /What settled it[\s\S]*How it went[\s\S]*Machines compared[\s\S]*Order text/i);
  const opened = (await decisions(page)).latest.find(entry => entry.id === id) ?? null;
  assert.ok(opened, "the open sheet shows a decision the page holds: " + id);
  const decided = serverLines(id);
  await until(async () => (await decisions(page)).latest.find(entry => entry.id === id)?.ended || null, deadline, "the trip of " + id + " to end");
  await until(async () => !(await sheet.innerText()).includes("The trip has not ended yet.") || null, 10000, "the outcome on the open sheet");
  const after = await sheet.innerText();
  assert.match(after, /Took .+|The trip ended without a measured time\./);
  await shoot(page, "decision.png");
  const lines = kept ? await until(() => { const found = serverLines(id); return found.some(r => r.type === "outcome") && found.some(r => r.type === "decision") ? found : null; }, 30000, "both lines in the server's file") : [];
  const state = await decisions(page);
  assert.equal(state.failure, null, "nothing failed: " + state.failure);
  const model = await page.evaluate(() => ({state: window.lab.model()?.state ?? null, reason: window.lab.model()?.reason ?? "", answered: window.lab.live()?.answered ?? null}));
  assert.notEqual(model.state, "failed", "the model package loads: " + model.reason);
  await sheet.locator("button", {hasText: "Back"}).first().click();
  await page.locator("#observatory .obs-board").waitFor({timeout: 5000});
  const machine = line.split(" · ")[0];
  await page.locator('#observatory button.obs-row[aria-label^="' + machine + ',"]').first().click();
  const fromCard = page.locator("#observatory .obs-orders button.obs-open").first();
  await fromCard.waitFor({timeout: 10000});
  await fromCard.click();
  await sheet.waitFor({timeout: 5000});
  const cardId = await sheet.getAttribute("data-decision");
  assert.equal((await decisions(page)).latest.find(entry => entry.id === cardId)?.machine, machine, "a card's order opens that machine's decision");
  await page.keyboard.press("Escape");
  await page.locator("#observatory .obs-orders").waitFor({timeout: 5000});
  assert.equal(await page.locator("#observatory").isHidden(), false, "Escape leaves the decision, not the Observatory");
  assert.equal(await page.locator("#halt").textContent(), "Stop", "Escape on a decision does not stop the fleet");
  await page.locator("#observatory .obs-back").click();
  await until(async () => { const now = await decisions(page); return now.written > 10 && now.latest.filter(entry => entry.ended).length >= 3 || null; }, 120000, "more than one piece of decisions, three of them ended");
  await page.waitForTimeout(600);
  await page.locator("#observatory ol.obs-feed button.obs-open").last().scrollIntoViewIfNeeded();
  await shoot(page, "board.png");
  const board = await page.locator("#observatory ol.obs-feed button.obs-open").allInnerTexts();
  const written = (await decisions(page)).written;
  await page.reload();
  await page.waitForFunction(() => window.lab?.decisions?.() != null, null, {timeout: 60000});
  await page.click('button[data-view="record"]');
  const stored = page.locator("#decisionRecord .dv-record li button").first();
  await stored.waitFor({timeout: 20000});
  const listed = await page.locator("#decisionRecord .dv-record li button").allInnerTexts();
  assert.equal(listed.length, 10, "the Flight Record loads its first piece of ten");
  const mine = page.locator("#decisionRecord .dv-record li button", {hasText: line.split(" · ").slice(0, 2).join(" · ")});
  const older = page.locator("#decisionRecord .dv-older");
  let pieces = 0;
  for (; pieces < 6 && await mine.count() === 0 && await older.isVisible(); pieces++) {
    const shown = await page.locator("#decisionRecord .dv-record li").count();
    await older.click();
    await page.waitForFunction(count => document.querySelectorAll("#decisionRecord .dv-record li").length > count, shown, {timeout: 5000});
  }
  assert.ok(pieces >= 1, "the first decision lies beyond the first piece, so Older was needed");
  assert.ok(await mine.count() >= 1, "the opened decision is in the Flight Record after the reload: " + listed.slice(0, 4).join(" | "));
  await shoot(page, "record.png");
  await mine.first().click();
  const again = page.locator("#decisionRecord .dv-sheet:not([hidden])");
  await again.waitFor({timeout: 5000});
  const shownIds = await page.locator("#decisionRecord .dv-sheet").getAttribute("data-decision");
  const reread = await again.innerText();
  assert.doesNotMatch(reread, /The trip has not ended yet\./, "the outcome came back with the decision");
  await shoot(page, "record-open.png");
  await page.keyboard.press("Escape");
  await page.locator("#decisionRecord .dv-record").waitFor({timeout: 5000});
  assert.equal(await page.locator("#record").isHidden(), false, "Escape leaves the decision, not the Flight Record");
  assert.deepEqual(errors, []);
  await context.close();
  return {id, line, cardId, model, written, missed: state.missed, board, pieces, first: listed[0], reopened: shownIds, serverDecisionLines: decided.length, serverLines: lines.map(r => r.type), result: after.split(/How it went/i)[1]?.split(/Machines compared/i)[0]?.trim()};
}

(async () => {
  const browser = await chromium.launch({channel: "chrome", headless: true,
    args: ["--use-angle=metal", "--enable-gpu", "--disable-background-networking", "--ignore-gpu-blocklist", "--num-raster-threads=1", "--renderer-process-limit=1", "--disable-blink-features=AutomationControlled"]});
  try { console.log(JSON.stringify(await verify(browser))); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
