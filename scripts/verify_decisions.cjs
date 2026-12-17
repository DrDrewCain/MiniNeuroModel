const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {chromium} = require("playwright");

const origin = "http://127.0.0.1:" + (process.env.PORT || "7465") + "/";
const visit = origin + (process.env.QUERY || "?place=Chicago&rate=4");
const kept = process.env.THOUGHTS || "";
const shots = process.env.SHOTS || "";
const UNDER_WAY = /(MiniMac|The route planner) expects [^\n]+?\.(?=\s|$)|MiniMac (is reading|has not read) this order( yet)?\.[^\n]*/;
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

const focusOf = page => page.evaluate(() => {
  const at = document.activeElement;
  return {tag: at?.tagName ?? null, decision: at?.dataset?.decision ?? null, list: Boolean(at?.matches?.("ol.obs-decided, ol.obs-orders, .dv-record ol"))};
});

function focusBack(focus, id, where) {
  assert.notEqual(focus.tag, "BODY", where + ": the focus does not fall to the page");
  assert.ok(focus.decision === id || focus.list, where + ": the focus goes to the decision's line or its list " + JSON.stringify(focus));
}

const openNow = page => page.evaluate(() => ["record", "diagnostics", "observatory", "inspection", "notice"].filter(id => !document.getElementById(id).hidden));

async function clickedPlaces(page) {
  await page.waitForFunction(() => window.lab.decisions().written > 0, null, {timeout: 90000});
  const visits = async () => (await page.evaluate(() => window.lab.decisions(200))).latest.filter(entry => entry.order.startsWith("O"));
  const clickPlace = async (points, known) => {
    for (const [x, y] of points) {
      await page.mouse.click(x, y);
      const found = await until(async () => (await visits()).find(entry => !known.includes(entry.id)) ?? null, 4000, "a decision for a clicked place").catch(() => null);
      if (found) return {...found, point: [x, y]};
    }
    await shoot(page, "no-visit.png");
    const seen = await page.evaluate(() => ({mission: document.getElementById("mission").textContent, inspection: document.getElementById("inspection").innerText.slice(0, 160),
      written: window.lab.decisions().written, missed: window.lab.decisions().missed, at: document.elementFromPoint(640, 470)?.tagName}));
    throw new Error("no clicked place became a decision: " + JSON.stringify(seen));
  };
  const endOf = (one, ms) => until(async () => (await visits()).find(entry => entry.id === one.id && entry.ended) ?? null, ms, "a clicked place to end");
  const points = [[640, 470], [700, 300], [900, 600], [560, 380], [820, 420], [780, 560]];
  let current = await clickPlace(points, []);
  const seen = [current.id], ended = [];
  for (let tries = 0; tries < 5 && !ended.some(entry => entry.why === "called off"); tries++) {
    await page.waitForTimeout(1000);
    const next = await clickPlace([...points.slice(tries + 1), ...points.slice(0, tries + 1)], seen);
    seen.push(next.id);
    ended.push(await endOf(current, 20000));
    current = next;
  }
  ended.push(await endOf(current, 120000));
  const calledOff = ended.find(entry => entry.why === "called off"), reached = ended.filter(entry => entry.why === "placed by hand").at(-1);
  assert.ok(calledOff, "a click is called off by the next one: " + JSON.stringify(ended.map(entry => entry.why)));
  assert.ok(reached, "a clicked place is reached: " + JSON.stringify(ended.map(entry => entry.why)));
  const ends = [calledOff, reached];
  await page.click('button[data-view="record"]');
  const said = [];
  for (const entry of ends) {
    const line = page.locator("#decisionRecord .dv-record li button[data-decision=\"" + entry.id + "\"]");
    await page.locator("#decisionRecord .dv-record li button").first().waitFor({timeout: 10000});
    for (let more = 0; more < 4 && await line.count() === 0 && await page.locator("#decisionRecord .dv-older").isVisible(); more++) {
      const shown = await page.locator("#decisionRecord .dv-record li").count();
      await page.locator("#decisionRecord .dv-older").click();
      await page.waitForFunction(count => document.querySelectorAll("#decisionRecord .dv-record li").length > count, shown, {timeout: 5000});
    }
    await line.waitFor({timeout: 10000});
    const text = await line.innerText();
    await line.click();
    const sheet = page.locator("#decisionRecord .dv-sheet:not([hidden])");
    await sheet.waitFor({timeout: 5000});
    const result = (await sheet.locator(".dv-result").innerText()).split("\n");
    said.push({why: entry.why, line: text, title: await sheet.locator("h1").innerText(), result});
    await shoot(page, entry.why === "called off" ? "visit-called-off.png" : "visit.png");
    await page.keyboard.press("Escape");
    await page.locator("#decisionRecord .dv-record").waitFor({timeout: 5000});
  }
  for (const {why, line, title, result} of said) {
    assert.match(title, /^Why [A-Z]+\d+ was sent there$/);
    if (why === "called off") {
      assert.match(line, / · called off$/);
      assert.equal(result[0], "Called off before it arrived.");
      continue;
    }
    const took = / · arrived after (.+)$/.exec(line)?.[1];
    assert.ok(took, "the line says when the place was reached: " + line);
    assert.ok(result[0].startsWith("Arrived after " + took.replace(/\u00a0/g, " ") + " "), result[0]);
    assert.equal(result.at(-1), "MiniMac did not learn from it: the place was chosen by hand.");
  }
  for (const entry of ends) assert.deepEqual(serverLines(entry.id).map(record => record.type), ["decision", "outcome"], "the server keeps the visit's decision and its end");
  await page.keyboard.press("Escape");
  await page.locator("#record").waitFor({state: "hidden", timeout: 5000});
  return said;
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
  const layout = await page.evaluate(() => {
    const board = document.querySelector("#observatory .obs-board");
    const title = [...board.querySelectorAll("h2")].find(heading => !heading.hidden) ?? null;
    const all = board.querySelector(".obs-all"), filter = board.querySelector(".obs-filter"), row = board.querySelector(".obs-row");
    const follows = (a, b) => Boolean(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
    return {title: title?.textContent ?? null, all: all && !all.hidden ? all.textContent : null, aboveMachines: follows(title, row), filterWithRanking: follows(all, filter) && follows(filter, row)};
  });
  assert.deepEqual(layout, {title: "Latest decisions", all: "All decisions", aboveMachines: true, filterWithRanking: true});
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
  let underWay = null;
  await until(async () => {
    const said = UNDER_WAY.exec(await sheet.innerText())?.[0] ?? null;
    const ended = (await decisions(page)).latest.find(entry => entry.id === id)?.ended ?? false;
    if (said && !ended && !underWay) { underWay = said; await shoot(page, "under-way.png"); }
    return ended || null;
  }, deadline, "the trip of " + id + " to end");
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
  const top = page.locator("#observatory ol.obs-decided button.obs-open").first();
  await top.click();
  await sheet.waitFor({timeout: 5000});
  const clickedId = await sheet.getAttribute("data-decision");
  await sheet.locator("h1").click();
  await page.keyboard.press("Escape");
  await page.locator("#observatory .obs-board").waitFor({timeout: 5000});
  assert.equal(await page.locator("#observatory .dv-sheet:not([hidden])").count(), 0, "Escape after a click on the text closes the decision");
  assert.equal(await page.locator("#halt").textContent(), "Stop", "Escape after a click on the text does not stop the fleet");
  focusBack(await focusOf(page), clickedId, "after a click on the text");
  await top.click();
  await sheet.waitFor({timeout: 5000});
  const readId = await sheet.getAttribute("data-decision");
  const madeBefore = (await decisions(page)).written;
  await until(async () => (await decisions(page)).written > madeBefore || null, 60000, "another decision while one is read");
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.heldEscapes = []; document.addEventListener("keydown", event => { if (event.key === "Escape") window.heldEscapes.push(event.repeat); }, {capture: true}); });
  await page.keyboard.down("Escape");
  await page.locator("#observatory .obs-board").waitFor({timeout: 5000});
  focusBack(await focusOf(page), readId, "after another decision came");
  await page.keyboard.down("Escape");
  await page.locator("#observatory").waitFor({state: "hidden", timeout: 5000});
  await page.keyboard.down("Escape");
  await page.waitForTimeout(400);
  await page.keyboard.up("Escape");
  assert.deepEqual(await page.evaluate(() => window.heldEscapes), [false, true, true], "the held key sends one press and then repeats");
  assert.equal(await page.locator("#halt").textContent(), "Stop", "a held Escape closes the decision and the Observatory and never stops the fleet");
  await page.click('button[data-view="observatory"]');
  await page.locator("#observatory .obs-board").waitFor({timeout: 5000});
  await until(async () => { const now = await decisions(page); return now.written > 10 && now.latest.filter(entry => entry.ended).length >= 3 || null; }, 120000, "more than one piece of decisions, three of them ended");
  await page.waitForTimeout(600);
  await shoot(page, "board.png");
  const board = await page.locator("#observatory ol.obs-feed button.obs-open").allInnerTexts();
  assert.equal(board.length, 3, "the board shows three decisions: " + board.join(" | "));
  let expects = null;
  const going = page.locator("#observatory ol.obs-feed button.obs-open", {hasText: "on the way"}).first();
  if (await going.count()) {
    await going.click();
    await sheet.waitFor({timeout: 5000});
    expects = await until(async () => UNDER_WAY.exec(await sheet.innerText())?.[0] ?? null, 40000, "the stated number").catch(() => null);
    if (expects) await shoot(page, "expects.png");
    await page.keyboard.press("Escape");
    await page.locator("#observatory .obs-board").waitFor({timeout: 5000});
  }
  assert.ok(underWay || expects, "the stated number and whose it is show on a trip under way");
  const written = (await decisions(page)).written;
  await page.locator("#observatory .obs-all").click();
  await page.locator("#decisionRecord .dv-record li button").first().waitFor({timeout: 10000});
  assert.equal(await page.locator("#record").isHidden(), false, "All decisions opens the Flight Record");
  await page.reload();
  await page.waitForFunction(() => window.lab?.decisions?.() != null, null, {timeout: 60000});
  await page.click('button[data-view="record"]');
  const stored = page.locator("#decisionRecord .dv-record li button").first();
  await stored.waitFor({timeout: 20000});
  const listed = await page.locator("#decisionRecord .dv-record li button").allInnerTexts();
  assert.equal(listed.length, 10, "the Flight Record loads its first piece of ten");
  const mine = page.locator("#decisionRecord .dv-record li button[data-decision=" + JSON.stringify(id) + "]");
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
  assert.equal(shownIds, id, "the Flight Record opens the same decision");
  const reread = await again.innerText();
  assert.doesNotMatch(reread, /The trip has not ended yet\./, "the outcome came back with the decision");
  await shoot(page, "record-open.png");
  await again.locator("h1").click();
  await page.keyboard.press("Escape");
  await page.locator("#decisionRecord .dv-record").waitFor({timeout: 5000});
  assert.equal(await page.locator("#record").isHidden(), false, "Escape leaves the decision, not the Flight Record");
  focusBack(await focusOf(page), shownIds, "in the Flight Record");
  await page.keyboard.press("Escape");
  await page.locator("#record").waitFor({state: "hidden", timeout: 5000});
  assert.equal(await page.locator("#halt").textContent(), "Stop", "Escape closes the Flight Record before it stops anything");
  const visits = await clickedPlaces(page);
  const notice = await page.locator("#notice").isVisible() ? await page.locator("#notice").textContent() : null;
  if (notice) {
    await page.keyboard.press("Escape");
    await page.locator("#notice").waitFor({state: "hidden", timeout: 5000});
    assert.equal(await page.locator("#halt").textContent(), "Stop", "Escape closes a notice before it stops anything");
  }
  assert.deepEqual(await openNow(page), [], "nothing is open before the last Escape");
  await page.keyboard.press("Escape");
  await until(async () => await page.locator("#halt").textContent() !== "Stop" || null, 5000, "Escape with nothing open to stop the fleet")
    .catch(async error => { throw new Error(error.message + " " + JSON.stringify({open: await openNow(page), halt: await page.locator("#halt").textContent()})); });
  assert.deepEqual(errors, []);
  await context.close();
  return {id, line, underWay, expects, cardId, model, written, missed: state.missed, board, pieces, first: listed[0], reopened: shownIds, notice, visits, serverDecisionLines: decided.length, serverLines: lines.map(r => r.type), result: after.split(/How it went/i)[1]?.split(/Machines compared/i)[0]?.trim()};
}

(async () => {
  const browser = await chromium.launch({channel: "chrome", headless: true,
    args: ["--use-angle=metal", "--enable-gpu", "--disable-background-networking", "--ignore-gpu-blocklist", "--num-raster-threads=1", "--renderer-process-limit=1", "--disable-blink-features=AutomationControlled"]});
  try { console.log(JSON.stringify(await verify(browser))); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
