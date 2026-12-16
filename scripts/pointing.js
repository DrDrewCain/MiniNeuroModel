export const DRAG_SLOP = 4;
export const SAME_PLACE = 2;
export const NEARER_BY = 10;
export const STILL_AFTER = 4500;
export const HOLDS_ABOVE = 3;

export function createGestures() {
  const pointers = new Map();
  function down(event) {
    for (const pointer of pointers.values()) pointer.moved = true;
    pointers.set(event.pointerId, {
      originX: event.clientX, originY: event.clientY, x: event.clientX, y: event.clientY,
      moved: pointers.size > 0, rotate: Boolean(event.shiftKey || event.ctrlKey || event.button === 2), primary: event.button === 0
    });
  }
  function move(event) {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return null;
    if (Math.hypot(event.clientX - pointer.originX, event.clientY - pointer.originY) > DRAG_SLOP) pointer.moved = true;
    const other = [...pointers.values()].find(candidate => candidate !== pointer) ?? null;
    const step = {dx: event.clientX - pointer.x, dy: event.clientY - pointer.y, from: {x: pointer.x, y: pointer.y}, other: other && {x: other.x, y: other.y}, rotate: pointer.rotate};
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    return step;
  }
  function up(event) {
    const pointer = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    return Boolean(pointer && pointer.primary && !pointer.moved && !pointer.rotate);
  }
  function cancel(event) {
    pointers.delete(event.pointerId);
  }
  function clear() {
    pointers.clear();
  }
  return {down, move, up, cancel, clear};
}

export function aimOf({item = null, hit = null, ground = null, extent, roofAt = null}) {
  const over = (x, z) => Boolean(roofAt) && roofAt(x, z, 0) > 0;
  if (item?.kind === "building" && hit) return {x: hit.x, y: hit.y, z: hit.z, building: true};
  if (item?.box) return {x: item.box[0], y: hit?.y ?? 0, z: item.box[1], building: over(item.box[0], item.box[1])};
  if (!ground) return null;
  const [x0, x1, z0, z1] = extent;
  if (ground.x < x0 || ground.x > x1 || ground.z < z0 || ground.z > z1) return null;
  return {x: ground.x, y: 0, z: ground.z, building: over(ground.x, ground.z)};
}

function rowsSince(log, marker) {
  const end = marker === undefined ? log.length : log.indexOf(marker);
  return log.slice(0, end < 0 ? log.length : end).reverse();
}

export function rowsAddedBy(log, run) {
  const newest = log[0];
  run();
  return rowsSince(log, newest);
}

export function distanceWords(metres) {
  if (!Number.isFinite(metres)) return null;
  if (metres < 1000) return Math.max(10, Math.round(metres / 10) * 10) + " m";
  return (metres / 1000).toFixed(metres < 10000 ? 1 : 0) + " km";
}

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const along = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const known = value => value !== undefined && value !== null;
const MOVING = new Set(["routing", "going", "held", "still"]);
const OPEN = new Set(["waiting", "there", ...MOVING]);
const SLOWER = new Set(["slower trip", "not priced, slower to reach"]);
const GENERAL = new Set(["busy", "cannot take it", ...SLOWER]);
const passedWords = {"no way there": "has no way there"};

function machineOf(handle, index) {
  return handle.vehicles.find(vehicle => vehicle.kind === "drone" && vehicle.index === index) ?? null;
}

function passedReason(entry, sent, lead) {
  if (!GENERAL.has(entry.why) && entry.why !== "short of charge") return entry.vehicle + " is nearer but " + (passedWords[entry.why] ?? entry.why);
  if (entry.charging) return entry.vehicle + " is nearer but charging";
  if (entry.why === "short of charge") return entry.vehicle + " is nearer but " + (Number.isFinite(entry.charge) ? "at " + entry.charge + "%" : "short of charge");
  if (SLOWER.has(entry.why)) return entry.vehicle + " is " + distanceWords(lead) + " nearer, but " + sent + " gets there sooner";
  return entry.vehicle + " is nearer but " + entry.why;
}

export function nearerReason({dispatch, scale = 1}) {
  const listed = Array.isArray(dispatch?.nearer) ? dispatch.nearer.filter(entry => Number.isFinite(entry.distance)) : [];
  if (!listed.length || !Array.isArray(dispatch.from) || !Array.isArray(dispatch.to)) return null;
  const nearest = listed.reduce((best, entry) => entry.distance < best.distance ? entry : best);
  const lead = (along(dispatch.from, dispatch.to) - nearest.distance) / scale;
  return lead < NEARER_BY ? null : passedReason(nearest, dispatch.vehicle, lead);
}

function quoteOf(row, scale) {
  return {metres: Number.isFinite(row?.route) ? row.route / scale : null};
}

function fleetWide(row, drones) {
  return row.event === "command" && row.agents === drones && !/^D\d+\b/.test(row.command ?? "");
}

function names(command, drone) {
  return new RegExp("\\bD" + drone + "\\b").test(command ?? "");
}

function causeOf(row, click, drones) {
  if (row.event === "superseded" && (row.drone ?? null) === click.drone) return "Replaced by " + row.by;
  if (fleetWide(row, drones)) return "By the command: " + row.command;
  if (click.drone === null) return null;
  if (row.event === "command" && names(row.command, click.drone)) return "By the command: " + row.command;
  if (row.event === "charge" && row.drone === click.drone) return "Sent to charge";
  return null;
}

export function readout(view) {
  const route = distanceWords(view.metres);
  const note = Number.isFinite(view.shifted) ? "Stops " + distanceWords(view.shifted) + " off the spot: another drone is there" :
    Number.isFinite(view.above) ? "Holds " + distanceWords(view.above) + " above the spot" + (view.building ? ", clear of the building" : "") : null;
  if (view.state === "refused") return {title: "Not sent", detail: view.reason, nearer: null, note: null};
  if (view.state === "waiting") return {title: "Not sent yet", detail: view.reason, nearer: null, note: null};
  if (view.state === "there") return {title: view.machine + " is there", detail: null, nearer: null, note};
  if (view.state === "done") return {title: view.machine + " got there", detail: null, nearer: null, note: null};
  if (view.state === "ended") return {title: view.machine ? view.machine + " was called off" : "Called off", detail: view.cause, nearer: null, note: null};
  if (view.state === "routing") return {title: view.machine + " is waiting for a safe route", detail: route, nearer: view.nearer, note: view.routeNote};
  if (view.state === "held") return {title: view.machine + " is not moving", detail: "The fleet is holding", nearer: view.nearer, note};
  if (view.state === "still") return {title: view.machine + " is not moving yet", detail: route, nearer: view.nearer, note};
  return {title: view.machine + " on its way", detail: route, nearer: view.nearer, note};
}

export function createPointer({fleet, log, scale = () => 1, clock = () => performance.now()}) {
  let current = null;

  function adopt(handle, aim, building, marker) {
    current = {handle, aim, building, marker, id: null, drone: null, index: null, gap: null, moved: false, arrived: false, since: clock(),
      reason: null, refused: null, routeNote: null, cause: null, quote: {metres: null}, nearer: null, target: null, replaced: null};
  }

  function send({x, y = 0, z, name, building = false}) {
    const handle = fleet();
    if (!handle) return null;
    const aim = {x, y, z};
    if (current?.handle === handle && flat(current.aim, aim) < SAME_PLACE) {
      const shown = refresh();
      if (OPEN.has(shown?.state)) return shown;
    }
    let answer = null;
    const rows = rowsAddedBy(log, () => { answer = handle.go(x, z, name); });
    adopt(handle, aim, Boolean(building), log[0]);
    current.replaced = rows.filter(row => row.event === "superseded").map(row => "Replaces " + row.command + (row.drone ? " · D" + row.drone + " freed" : "")).join(" · ") || null;
    current.id = rows.find(row => row.event === "command" && known(row.id))?.id ?? null;
    if (current.id === null) { current.refused = answer ?? "No order was booked for this click"; return refresh(); }
    current.reason = rows.find(row => row.event === "waiting" && row.id === current.id)?.message ?? null;
    current.routeNote = answer || null;
    const dispatch = rows.find(row => row.event === "dispatch" && row.id === current.id) ?? null;
    if (dispatch) {
      current.drone = dispatch.drone ?? null;
      current.quote = quoteOf(dispatch, scale());
      current.nearer = nearerReason({dispatch, scale: scale()});
    }
    return refresh();
  }

  function follow(handle) {
    const rows = rowsSince(log, current.marker);
    current.marker = log[0];
    const drones = handle.vehicles.filter(vehicle => vehicle.kind === "drone").length;
    for (const row of rows) {
      if (row.event === "dispatch" && known(row.id) && row.id === current.id) { current.drone = row.drone ?? null; continue; }
      if (current.cause === null) current.cause = causeOf(row, current, drones);
    }
    if (rows.length && current.index === null && current.cause === null && handle.ledger) {
      const order = handle.ledger.orders(Infinity).find(entry => entry.id === current.id);
      if (order && ["cancelled", "failed"].includes(order.status)) current.cause = order.reason ?? "Cancelled";
    }
  }

  function view(state, machine = null) {
    const target = current.target;
    const offSpot = Boolean(target) && flat(target, current.aim) >= SAME_PLACE;
    const pin = MOVING.has(state) && target ? {...target} : state === "waiting" ? {...current.aim} : null;
    const facts = {state, machine, reason: current.refused ?? current.reason, metres: current.quote.metres, nearer: current.nearer,
      routeNote: current.routeNote, cause: current.cause, building: current.building,
      shifted: offSpot ? flat(target, current.aim) / scale() : null, above: target && target.y - current.aim.y > HOLDS_ABOVE ? (target.y - current.aim.y) / scale() : null};
    return {...facts, ...readout(facts), replaced: ["refused", "done", "ended"].includes(state) ? null : current.replaced, pin};
  }

  function refresh() {
    if (!current) return null;
    const handle = fleet();
    if (handle !== current.handle) { current = null; return null; }
    if (current.refused) return view("refused");
    follow(handle);
    const errand = handle.errands.find(entry => entry.id === current.id) ?? null;
    if (!errand) {
      if (current.index === null) return view(current.cause === null && current.reason ? "waiting" : "ended");
      const machine = machineOf(handle, current.index)?.id ?? null;
      return view(current.arrived ? "done" : "ended", machine);
    }
    const vehicle = machineOf(handle, errand.index);
    current.target = {...errand.point};
    const gap = vehicle ? flat(vehicle.pose(), errand.point) : null;
    if (current.index !== errand.index) {
      const assignedLater = current.index !== null || current.reason !== null;
      current.index = errand.index;
      current.drone = errand.index + 1;
      current.gap = gap;
      current.moved = false;
      current.since = clock();
      if (assignedLater) {
        const dispatch = log.find(row => row.event === "dispatch" && row.id === current.id) ?? null;
        current.reason = null;
        current.quote = quoteOf(dispatch, scale());
        current.nearer = nearerReason({dispatch, scale: scale()});
      }
    }
    if (gap !== null && current.gap !== null && gap < current.gap - 1) current.moved = true;
    if (current.moved) current.routeNote = null;
    if (errand.arrived) current.arrived = true;
    const machine = vehicle?.id ?? null;
    if (current.arrived) return view("there", machine);
    if (current.routeNote) return view("routing", machine);
    if (handle.held) return view("held", machine);
    if (!current.moved && clock() - current.since > STILL_AFTER) return view("still", machine);
    return view("going", machine);
  }

  return {send, refresh, clear() { current = null; }};
}
