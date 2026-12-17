const PREFIX = {drone: "D", rover: "R", android: "A", walker: "W"};
const GROUP = {drone: "drones", rover: "rovers", android: "robots", walker: "robots"};
const GROUPS = ["drones", "rovers", "robots"];
const FILTER_NAMES = {all: "All", drones: "Drones", rovers: "Rovers", robots: "Robots"};
const ACTIVE = new Set(["assigned", "carrying"]);
const CHARGE_WORDS = new Map([["to charger", "Going to charge"], ["queued", "Going to charge"], ["charging", "Charging"]]);
const UNTRAINED = "Not trained yet · using the baseline rule";

export function duration(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  if (seconds < 1) return "under 1 s";
  const whole = Math.round(seconds);
  if (whole < 60) return whole + " s";
  if (whole < 3600) return Math.floor(whole / 60) + " min" + (whole % 60 ? " " + whole % 60 + " s" : "");
  const minutes = Math.round(whole % 3600 / 60);
  return Math.floor(whole / 3600) + " h" + (minutes ? " " + minutes + " min" : "");
}

export function placeName(place) {
  return place?.name?.trim() || "an unnamed spot";
}

export function vehicleLabel(id, kind) {
  if (typeof id === "string") return id;
  return (PREFIX[kind] ?? "#") + id;
}

function labeller(standings) {
  const kinds = new Map(standings.map(row => [row.id, row.kind]));
  return id => vehicleLabel(id, kinds.get(id));
}

export function filtersFor(standings) {
  const present = new Set(standings.map(row => GROUP[row.kind]).filter(Boolean));
  if (present.size < 2) return [];
  return ["all", ...GROUPS.filter(group => present.has(group))];
}

function byStanding(a, b) {
  if (b.delivered !== a.delivered) return b.delivered - a.delivered;
  const ma = a.medianSeconds ?? Infinity, mb = b.medianSeconds ?? Infinity;
  if (ma !== mb) return ma - mb;
  return vehicleLabel(a.id, a.kind).localeCompare(vehicleLabel(b.id, b.kind));
}

function currentOrder(id, orders) {
  return orders.find(o => o.vehicle === id && ACTIVE.has(o.status)) ?? null;
}

function doing(row, orders) {
  const current = currentOrder(row.id, orders);
  if (current?.status === "carrying") return "Carrying to " + placeName(current.to);
  if (current) return current.from ? "Collecting from " + placeName(current.from) : "Heading to " + placeName(current.to);
  return CHARGE_WORDS.get(row.energyState) ?? (row.active ? "On an order" : "Waiting for an order");
}

function stats(row) {
  if (!row.delivered) return "No deliveries yet";
  const parts = [duration(row.medianSeconds) + " median"];
  if (Number.isFinite(row.onTimeRate)) parts.push(Math.round(row.onTimeRate * 100) + "% on time");
  if (Number.isFinite(row.energyPerDelivery)) parts.push(row.energyPerDelivery.toFixed(1) + "% charge each");
  return parts.join(" · ");
}

export function ranking(standings, orders, filter = "all") {
  const shown = standings.filter(row => filter === "all" || GROUP[row.kind] === filter).sort(byStanding);
  const most = Math.max(0, ...shown.map(row => row.delivered));
  return shown.map(row => ({
    id: row.id, kind: row.kind, label: vehicleLabel(row.id, row.kind), delivered: row.delivered,
    share: most ? row.delivered / most : 0, doing: doing(row, orders), stats: stats(row)
  }));
}

export function countNote(ledger) {
  return ledger?.restarted ? "The count and MiniMac's lessons began again because drones now fly at real speeds." : null;
}

export function totalsLine({delivered, failed, visited = 0, open}) {
  const reached = visited ? " · " + visited + (visited === 1 ? " place reached" : " places reached") : "";
  return delivered + " delivered" + reached + " · " + open + " on the way" + (failed ? " · " + failed + " failed" : "");
}

function route(order) {
  return (order.from ? placeName(order.from) + " to " : "to ") + placeName(order.to);
}

export function deliveryFeed(orders, standings, limit = 6) {
  const label = labeller(standings);
  return orders.filter(o => o.status === "delivered" || o.status === "arrived").slice(0, limit).map(o => o.status === "arrived"
    ? label(o.vehicle) + " reached " + placeName(o.to) + " · " + duration(o.seconds)
    : label(o.vehicle) + " · " + route(o) + " · " + duration(o.seconds));
}

function underway(order, label) {
  if (order.status === "waiting") return "Waiting for a vehicle · to " + placeName(order.to);
  if (order.status === "carrying") return label(order.vehicle) + " carrying to " + placeName(order.to);
  return label(order.vehicle) + (order.from ? " collecting from " + placeName(order.from) : " heading to " + placeName(order.to));
}

export function decisionFeed(entries, lineOf, waiting, limit = 6) {
  return entries.slice(0, limit).map(entry => {
    const {id, order, machine} = entry.decision;
    return {id, order, machine, text: lineOf(entry, waiting(id))};
  });
}

export function onTheWay(orders, standings, limit = 5) {
  const label = labeller(standings);
  return orders.filter(o => o.status === "waiting" || ACTIVE.has(o.status)).slice(0, limit).map(o => underway(o, label));
}

function outcome(order) {
  if (order.status === "delivered") return duration(order.seconds);
  if (order.status === "arrived") return "reached in " + duration(order.seconds);
  if (order.status === "failed") return order.reason ? "failed, " + order.reason : "failed";
  if (order.status === "cancelled") return order.reason ? "cancelled, " + order.reason : "cancelled";
  if (order.status === "carrying") return "carrying now";
  if (order.status === "assigned") return "on the way to collect";
  return "waiting";
}

const habits = words => {
  if (!words?.length) return "No strong habits yet";
  const line = words.join(" · ");
  return line[0].toUpperCase() + line.slice(1);
};

export function modelSummary(row) {
  const model = row.model, trained = Number.isInteger(model?.updates) && model.updates > 0;
  const reward = Number.isFinite(row.reward) && (row.reward !== 0 || trained) ? ["Reward so far " + row.reward.toFixed(1)] : [];
  if (typeof model?.state === "string" && Array.isArray(model.lines)) return {state: model.state, lines: [...model.lines.map(String), ...reward]};
  if (!trained) return {state: UNTRAINED, lines: reward};
  const lines = [habits(model.words)];
  if (Number.isFinite(model.rewardPerOrder) && Number.isFinite(model.expectedPerOrder)) lines.push("Reward per order " + model.rewardPerOrder.toFixed(2) + " · its model expected " + model.expectedPerOrder.toFixed(2));
  return {state: "Learned from " + model.updates.toLocaleString("en-US") + " of its own orders", lines: [...lines, ...reward]};
}

export function vehicleRecord(id, standings, orders, limit = 8) {
  const row = standings.find(r => r.id === id);
  if (!row) return null;
  const mine = orders.filter(o => o.vehicle === id).slice(0, limit);
  return {
    id, kind: row.kind, label: vehicleLabel(id, row.kind), doing: doing(row, orders),
    headline: row.delivered ? row.delivered + " delivered · " + duration(row.medianSeconds) + " median" : "No deliveries yet",
    orders: mine.map(o => route(o) + " · " + outcome(o)),
    orderIds: mine.map(o => o.id),
    model: modelSummary(row)
  };
}

const GLYPHS = {
  drone: '<path d="M7 7l6 6M13 7l-6 6"/><circle cx="5" cy="5" r="2.4"/><circle cx="15" cy="5" r="2.4"/><circle cx="5" cy="15" r="2.4"/><circle cx="15" cy="15" r="2.4"/>',
  rover: '<rect x="2.5" y="7" width="15" height="5.5" rx="1.5"/><circle cx="6" cy="15" r="2"/><circle cx="14" cy="15" r="2"/><path d="M12.5 7V4h3"/>',
  android: '<circle cx="10" cy="4.2" r="2.3"/><path d="M6.5 8.5h7v5.5h-7zM8.3 14v4M11.7 14v4M6.5 9.5l-2 4M13.5 9.5l2 4"/>',
  walker: '<path d="M3.5 8.5h11l2.5-2.5M5 8.5l-1.5 8M8 8.5l1 8M12 8.5l-1 8M14.5 8.5l2 8"/>'
};

const STYLE = `
#observatory .obs-totals{color:var(--quiet);font-size:12px;margin:6px 0 12px}
#observatory .obs-filter{display:flex;gap:4px;margin:0 0 10px}
#observatory .obs-filter button{background:none;border:1px solid var(--edge);color:#c3d5d9}
#observatory .obs-filter button[aria-pressed=true]{background:#8ff4d521;color:var(--accent);border-color:#99ffe536}
#observatory ol{list-style:none;margin:0;padding:0}
#observatory .obs-ranks li+li{border-top:1px solid #ffffff14}
#observatory .obs-row{display:grid;grid-template-columns:20px 1fr auto;column-gap:10px;row-gap:5px;align-items:center;width:100%;text-align:left;background:none;border:0;border-radius:12px;color:inherit;padding:10px 6px;font:inherit}
#observatory .obs-row:hover{background:#ffffff0d}
#observatory .obs-row svg{width:18px;height:18px;fill:none;stroke:#c3d5d9;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
#observatory .obs-who{display:flex;align-items:baseline;gap:8px;min-width:0}
#observatory .obs-who b{font-size:14px;letter-spacing:-.02em}
#observatory .obs-who span{color:var(--quiet);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#observatory .obs-count{font-size:24px;font-weight:600;letter-spacing:-.04em;font-variant-numeric:tabular-nums;color:#f2fffb;grid-row:span 2}
#observatory .obs-bar{grid-column:2;height:4px;border-radius:2px;background:#ffffff12;overflow:hidden}
#observatory .obs-bar i{display:block;height:100%;background:var(--accent);transform-origin:left;transition:transform .4s}
#observatory .obs-stats{grid-column:2/4;color:var(--quiet);font-size:11.5px}
#observatory .obs-first .obs-count{color:var(--accent);font-size:30px}
#observatory h2{font-size:12px;font-weight:600;color:var(--quiet);margin:18px 0 6px;letter-spacing:0}
#observatory .obs-feed li,#observatory .obs-orders li{font-size:12px;line-height:1.45;padding:6px 0;border-top:1px solid #ffffff10}
#observatory .obs-open{display:block;width:100%;text-align:left;background:none;border:0;border-radius:6px;padding:0;margin:0;color:inherit;font:inherit;line-height:inherit;cursor:pointer}
#observatory .obs-open:hover{color:var(--accent);background:none}
#observatory .obs-open:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
#observatory .obs-calm{margin:4px 0 8px;font-size:13px}
#observatory .obs-back{background:none;border:1px solid var(--edge);color:#c3d5d9;margin-bottom:12px}
#observatory .obs-all{background:none;border:1px solid var(--edge);color:#c3d5d9;margin:8px 0 14px;align-self:flex-start;justify-self:start;width:auto}
#observatory .obs-title{display:flex;align-items:center;gap:9px}
#observatory .obs-title svg{width:20px;height:20px;fill:none;stroke:var(--accent);stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
#observatory .obs-title b{font-size:20px;letter-spacing:-.03em}
#observatory .obs-model{border:1px solid var(--edge);border-radius:12px;padding:10px 12px;margin-top:6px;font-size:12px}
#observatory .obs-model div+div{color:var(--quiet);margin-top:4px}
#observatory .obs-board{display:flex;flex-direction:column}
#observatory .obs-empty .obs-calm{order:1}
#observatory .obs-empty h2,#observatory .obs-empty .obs-feed{order:2}
#observatory .obs-empty .obs-ranks{order:3;margin-top:14px}
#observatory .obs-empty .obs-bar,#observatory .obs-empty .obs-stats,#observatory .obs-empty .obs-count{display:none}
#observatory .obs-empty .obs-row{padding:7px 6px}
#observatory.obs-more::after{content:"";position:sticky;display:block;bottom:-18px;height:44px;margin:-44px -18px -18px;background:linear-gradient(#0c1c2200,#0c1c22f2 70%);pointer-events:none;border-radius:0 0 19px 19px}
@media(prefers-reduced-motion:reduce){#observatory .obs-bar i{transition:none}}`;

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function glyph(kind) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = GLYPHS[kind] ?? GLYPHS.drone;
  return svg;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function rowView(onPick) {
  const li = make("li"), button = make("button", "obs-row"), who = make("span", "obs-who"), name = make("b"), now = make("span");
  const count = make("span", "obs-count"), bar = make("span", "obs-bar"), fill = make("i"), detail = make("span", "obs-stats");
  who.append(name, now);
  bar.append(fill);
  button.append(make("span"), who, count, bar, detail);
  li.append(button);
  const view = {li, kind: null, share: -1};
  view.update = (row, first) => {
    if (view.kind !== row.kind) { view.kind = row.kind; button.firstChild.replaceWith(glyph(row.kind)); }
    button.onclick = () => onPick(row.id);
    button.setAttribute("aria-label", row.label + ", " + row.delivered + " delivered, " + row.doing);
    setText(name, row.label);
    setText(now, row.doing);
    setText(count, String(row.delivered));
    setText(detail, row.stats);
    li.classList.toggle("obs-first", first);
    if (view.share !== row.share) { view.share = row.share; fill.style.transform = "scaleX(" + row.share + ")"; }
  };
  return view;
}

function filterBar(onChoose) {
  const bar = make("div", "obs-filter");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Kind of machine");
  bar.hidden = true;
  let shown = "";
  bar.update = (options, chosen) => {
    bar.hidden = options.length === 0;
    if (options.join() !== shown) {
      shown = options.join();
      bar.replaceChildren(...options.map(option => {
        const button = make("button", null, FILTER_NAMES[option]);
        button.dataset.filter = option;
        button.onclick = () => onChoose(option);
        return button;
      }));
    }
    for (const button of bar.children) button.setAttribute("aria-pressed", String(button.dataset.filter === chosen));
  };
  return bar;
}

function lineFor(list, id) {
  return id ? Array.from(list.querySelectorAll("button.obs-open")).find(button => button.dataset.decision === id) ?? null : null;
}

function fillOpeners(list, items, onOpen) {
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.decision : null;
  while (list.children.length > items.length) list.lastElementChild.remove();
  items.forEach((item, k) => {
    const li = list.children[k] ?? list.appendChild(make("li"));
    const key = (item.id ? "1" + item.id : "0") + "\n" + item.text;
    if (li.dataset.key !== key) {
      li.dataset.key = key;
      li.replaceChildren(item.id ? make("button", "obs-open", item.text) : document.createTextNode(item.text));
    }
    const button = li.firstElementChild;
    if (!button) return;
    button.dataset.decision = item.id;
    button.onclick = () => onOpen(item.id);
  });
  if (focused && !list.contains(document.activeElement)) lineFor(list, focused)?.focus({preventScroll: true});
}

function fillList(list, lines) {
  while (list.children.length > lines.length) list.lastElementChild.remove();
  lines.forEach((line, k) => {
    const item = list.children[k] ?? list.appendChild(make("li"));
    setText(item, line);
  });
}

function installStyle() {
  if (document.getElementById("observatoryStyle")) return;
  const style = make("style", null, STYLE);
  style.id = "observatoryStyle";
  document.head.append(style);
}

export const BOARD_DECISIONS = 3;

export function createObservatory(root, {ledger, follow, models = () => null, decisions = null, decisionSheet = null, lineOf = null, allDecisions = null, running = () => true, energyState = () => null}) {
  installStyle();
  let source = ledger, current = null, unsubscribe = null, filter = "all", open = null, pending = 0, watch = 0, reading = null;
  const views = new Map();
  const header = make("header"), restart = make("p", "obs-totals"), totals = make("p", "obs-totals"), calm = make("p", "obs-calm"), ranks = make("ol", "obs-ranks");
  const feedTitle = make("h2", null, "Latest deliveries"), feed = make("ol", "obs-feed");
  const decidedTitle = make("h2", null, "Latest decisions"), decided = make("ol", "obs-feed obs-decided"), all = make("button", "obs-all", "All decisions");
  decided.tabIndex = -1;
  const record = make("div"), back = make("button", "obs-back", "All machines"), title = make("div", "obs-title"), recordDoing = make("p", "obs-totals");
  const recordHeadline = make("p", "obs-calm"), ordersTitle = make("h2", null, "Its recent orders"), recordOrders = make("ol", "obs-orders");
  recordOrders.tabIndex = -1;
  const modelTitle = make("h2", null, "Its own model"), model = make("div", "obs-model");
  const filters = filterBar(choice => { filter = choice; render(); });
  header.append(make("h1", null, "Observatory"));
  record.hidden = true;
  record.append(back, title, recordDoing, recordHeadline, ordersTitle, recordOrders, modelTitle, model);
  const board = make("div", "obs-board"), reader = make("div");
  board.append(restart, totals, decidedTitle, decided, all, filters, calm, ranks, feedTitle, feed);
  all.type = "button";
  all.onclick = () => allDecisions?.();
  root.replaceChildren(header, board, record, reader);
  back.onclick = () => { open = null; render(); };
  const sheet = decisions && decisionSheet && lineOf ? decisionSheet(reader, () => closeDecision()) : null;
  decisions?.subscribe(() => schedule());

  function closeDecision() {
    if (root.hidden || reading == null) return false;
    const {id} = reading;
    sheet.hide(); reading = null; render();
    const list = record.hidden ? decided : recordOrders;
    const line = lineFor(list, id);
    (line ?? list).focus({preventScroll: true});
    return true;
  }

  function readDecision(id) {
    const entry = sheet ? decisions.entry(id) : null;
    if (!entry) return;
    const moment = {answer: entry.outcome ? null : decisions.answer(id), running: running()};
    reading = {id, outcome: entry.outcome, said: JSON.stringify(moment)};
    reader.hidden = false;
    sheet.show(entry.decision, entry.outcome, moment);
    render();
    root.scrollTop = 0;
  }

  function showReading() {
    const entry = decisions.entry(reading.id);
    if (!entry) { reading = null; sheet.hide(); return false; }
    const moment = {answer: entry.outcome ? null : decisions.answer(reading.id), running: running()};
    const said = JSON.stringify(moment);
    if (entry.outcome !== reading.outcome || said !== reading.said) {
      reading.outcome = entry.outcome;
      reading.said = said;
      sheet.update(entry.decision, entry.outcome, moment);
    }
    return true;
  }
  const overflow = () => root.classList.toggle("obs-more", root.scrollHeight - root.scrollTop - root.clientHeight > 6);
  root.addEventListener("scroll", overflow, {passive: true});

  function pick(id) {
    open = id;
    follow(id);
    render();
  }

  function showBoard(standings, orders, sums) {
    const options = filtersFor(standings);
    if (!options.includes(filter)) filter = "all";
    filters.update(options, filter);
    const rows = ranking(standings, orders, filter);
    const nothing = sums.delivered === 0 && !sums.visited;
    board.classList.toggle("obs-empty", nothing);
    totals.hidden = nothing;
    calm.hidden = !nothing;
    setText(totals, totalsLine(sums));
    restart.hidden = !countNote(current);
    setText(restart, countNote(current) ?? "");
    setText(calm, !rows.length ? "No machines on this site yet." : current?.quiet ?? (sums.open ? "No deliveries yet · " + sums.open + " on the way" : "No deliveries yet"));
    const seen = new Set();
    rows.forEach((row, k) => {
      const view = views.get(row.id) ?? views.set(row.id, rowView(pick)).get(row.id);
      seen.add(row.id);
      view.update(row, k === 0 && row.delivered > 0);
      if (ranks.children[k] !== view.li) ranks.insertBefore(view.li, ranks.children[k] ?? null);
    });
    for (const [id, view] of views) if (!seen.has(id)) { view.li.remove(); views.delete(id); }
    const recent = sheet ? decisionFeed(decisions.latest(BOARD_DECISIONS), lineOf, decisions.waiting, BOARD_DECISIONS) : [];
    decidedTitle.hidden = decided.hidden = recent.length === 0;
    all.hidden = recent.length === 0 || !allDecisions;
    fillOpeners(decided, recent, readDecision);
    const lines = recent.length ? [] : nothing ? onTheWay(orders, standings) : deliveryFeed(orders, standings);
    setText(feedTitle, nothing ? "On the way" : sums.visited && !sums.delivered ? "Latest arrivals" : "Latest deliveries");
    feedTitle.hidden = feed.hidden = lines.length === 0;
    fillList(feed, lines);
  }

  function showRecord(standings, orders) {
    const found = vehicleRecord(open, standings.map(row => row.id === open ? {...row, model: models(open)} : row), orders);
    if (!found) { open = null; return false; }
    title.replaceChildren(glyph(found.kind), make("b", null, found.label));
    setText(recordDoing, found.doing);
    setText(recordHeadline, found.headline);
    ordersTitle.hidden = recordOrders.hidden = found.orders.length === 0;
    fillOpeners(recordOrders, found.orders.map((text, k) => ({text, id: sheet ? decisions.find(found.orderIds[k], open)?.decision.id ?? null : null})), readDecision);
    model.replaceChildren(make("div", null, found.model.state), ...found.model.lines.map(line => make("div", null, line)));
    return true;
  }

  function render() {
    pending = 0;
    if (root.hidden) return;
    const data = current;
    const standings = data ? data.standings().map(row => ({...row, energyState: energyState(row.id)})) : [];
    const orders = data ? data.orders(40) : [];
    const sums = data ? data.totals() : {delivered: 0, failed: 0, open: 0, byKind: {}};
    const inSheet = reading != null && showReading();
    const inRecord = !inSheet && open != null && showRecord(standings, orders);
    reader.hidden = !inSheet;
    record.hidden = !inRecord;
    board.hidden = inRecord || inSheet;
    if (!inRecord && !inSheet) showBoard(standings, orders, sums);
    overflow();
  }

  function schedule() {
    if (!pending && !root.hidden) pending = requestAnimationFrame(render);
  }

  function attach() {
    const next = source() ?? null;
    if (next === current) return;
    unsubscribe?.();
    current = next;
    unsubscribe = current ? current.subscribe(schedule) : null;
    open = null;
    reading = null;
    sheet?.hide();
    schedule();
  }

  function visibility() {
    if (root.hidden) {
      unsubscribe?.();
      unsubscribe = null;
      current = null;
      clearInterval(watch);
      watch = 0;
      if (pending) cancelAnimationFrame(pending);
      pending = 0;
      return;
    }
    attach();
    render();
    if (!watch) watch = setInterval(attach, 1000);
  }

  new MutationObserver(visibility).observe(root, {attributes: true, attributeFilter: ["hidden"]});
  visibility();
  return {
    use(next) {
      source = next ? () => next : ledger;
      unsubscribe?.();
      unsubscribe = null;
      current = null;
      if (!root.hidden) { attach(); render(); }
    },
    render,
    refresh: schedule,
    closeDecision
  };
}
