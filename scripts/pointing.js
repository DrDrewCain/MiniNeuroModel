export const DRAG_SLOP = 4;
export const SAME_PLACE = 2;
export const NEARER_BY = 10;
export const STILL_AFTER = 4500;
export const STAND_REACH = 9;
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

export function aimOf({item = null, hit = null, ground = null, extent}) {
  if (item?.kind === "building" && hit) return {x: hit.x, y: hit.y, z: hit.z};
  if (item?.box) return {x: item.box[0], y: hit?.y ?? 0, z: item.box[1]};
  if (!ground) return null;
  const [x0, x1, z0, z1] = extent;
  if (ground.x < x0 || ground.x > x1 || ground.z < z0 || ground.z > z1) return null;
  return {x: ground.x, y: 0, z: ground.z};
}

export function rowsAddedBy(log, run) {
  const newest = log[0];
  run();
  const end = newest === undefined ? log.length : log.indexOf(newest);
  return log.slice(0, end < 0 ? log.length : end).reverse();
}

export function distanceWords(metres) {
  if (!Number.isFinite(metres)) return null;
  if (metres < 1000) return Math.max(10, Math.round(metres / 10) * 10) + " m";
  return (metres / 1000).toFixed(metres < 10000 ? 1 : 0) + " km";
}

export function durationWords(seconds) {
  if (!Number.isFinite(seconds)) return null;
  if (seconds < 55) return "about " + Math.max(5, Math.round(seconds / 5) * 5) + " s";
  return "about " + Math.round(seconds / 60) + " min";
}

const powerWords = {charging: "charging", "to charger": "heading to a charger", queued: "waiting for a charger", charged: "on a charger"};
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const clickNear = (errands, point) => errands.find(errand => errand.kind === "click" && flat(errand.point, point) < SAME_PLACE) ?? null;
const sameErrand = (a, b) => a.index === b.index && a.point.x === b.point.x && a.point.z === b.point.z;

function isThisClick(errand, click) {
  return errand.kind === "click" && errand.label === click.name && flat(errand.point, click.aim) <= STAND_REACH;
}

function errandFor(errands, click) {
  const mine = errands.filter(errand => isThisClick(errand, click) && !click.others.some(other => sameErrand(other, errand)));
  return mine.find(errand => errand.index === click.index) ?? mine.sort((a, b) => flat(a.point, click.aim) - flat(b.point, click.aim))[0] ?? null;
}

function machineOf(handle, index) {
  return handle.vehicles.find(vehicle => vehicle.kind === "drone" && vehicle.index === index) ?? null;
}

function standings(handle, point) {
  const errands = handle.errands, power = handle.energy?.drones ?? [];
  return handle.vehicles.map(vehicle => {
    const drone = vehicle.kind === "drone";
    return {id: vehicle.id, gap: flat(vehicle.pose(), point), busy: Boolean(vehicle.busy),
      errand: drone ? errands.find(errand => errand.index === vehicle.index) ?? null : null, power: drone ? power[vehicle.index] ?? null : null};
  }).sort((a, b) => a.gap - b.gap);
}

function busyWords(entry) {
  if (entry.errand?.kind === "deliver") return entry.errand.carrying ? "carrying an order" : "collecting an order";
  if (entry.errand?.kind === "click") return entry.errand.arrived ? "holding your earlier spot" : "flying to your earlier spot";
  if (powerWords[entry.power]) return powerWords[entry.power];
  return entry.busy ? "busy" : null;
}

const passedWords = {"no way there": "has no way there", "cannot carry it": "cannot carry it", "watching a confirmed label": "watching a confirmed label"};

function listedReason(nearest, listed, sent, lead) {
  const busy = busyWords(nearest);
  if (listed.why === "on a delivery" || listed.why === "on another errand") return nearest.id + " is nearer but " + (busy ?? listed.why);
  if (listed.charging) return nearest.id + " is nearer but " + (powerWords[nearest.power] ?? "charging");
  if (listed.why === "short of charge") return nearest.id + " is nearer but " + (Number.isFinite(listed.charge) ? "at " + listed.charge + "%" : "short of charge");
  if (listed.why === "slower trip" || listed.why === "not priced, slower to reach") return nearest.id + " is " + distanceWords(lead) + " nearer, but " + sent + " gets there sooner";
  return nearest.id + " is nearer but " + (passedWords[listed.why] ?? busy ?? listed.why);
}

export function nearerReason({ranked, sent, dispatch, scale = 1}) {
  const nearest = ranked[0], chosen = ranked.find(entry => entry.id === sent);
  if (!nearest || !chosen || nearest.id === sent) return null;
  const lead = (chosen.gap - nearest.gap) / scale;
  if (lead < NEARER_BY) return null;
  const listed = Array.isArray(dispatch?.nearer) ? dispatch.nearer.find(entry => entry.vehicle === nearest.id) ?? null : null;
  if (listed) return listedReason(nearest, listed, sent, lead);
  const offer = dispatch?.bids?.find(bid => bid.vehicle === nearest.id) ?? null;
  if (offer?.reason) return offer.reason;
  if (!offer) {
    const words = busyWords(nearest);
    return words ? nearest.id + " is nearer but " + words : null;
  }
  if (powerWords[nearest.power]) return nearest.id + " is nearer but " + powerWords[nearest.power];
  const taken = dispatch.bids.find(bid => bid.vehicle === sent);
  const outbid = Number.isFinite(offer.value) && Number.isFinite(taken?.value) && offer.value > taken.value;
  return outbid ? nearest.id + " is " + distanceWords(lead) + " nearer, but " + sent + " costs less to fly" : null;
}

function quoteOf(row, scale) {
  return {metres: Number.isFinite(row?.route) ? row.route / scale : null, seconds: Number.isFinite(row?.bid?.seconds) ? row.bid.seconds : null};
}

export function readout(view) {
  const trip = [distanceWords(view.metres), durationWords(view.seconds)].filter(Boolean).join(" · ");
  const note = Number.isFinite(view.shifted) ? "Stops " + distanceWords(view.shifted) + " off the spot: another drone is there" :
    Number.isFinite(view.above) ? "Holds " + distanceWords(view.above) + " above the spot, clear of the building" : null;
  if (view.state === "refused") return {title: "Not sent", detail: view.reason, nearer: null, note: null};
  if (view.state === "waiting") return {title: "Not sent yet", detail: view.reason, nearer: null, note: null};
  if (view.state === "there") return {title: view.machine + " is there", detail: null, nearer: null, note};
  if (view.state === "done") return {title: view.machine + " got there", detail: null, nearer: null, note: null};
  if (view.state === "ended") return {title: (view.machine ?? "The drone") + " was called off", detail: null, nearer: null, note: null};
  if (view.state === "held") return {title: view.machine + " is not moving", detail: "The fleet is holding", nearer: view.nearer, note};
  if (view.state === "still") return {title: view.machine + " is not moving yet", detail: trip || null, nearer: view.nearer, note};
  return {title: view.machine + " on its way", detail: trip || null, nearer: view.nearer, note};
}

export function createPointer({fleet, log, scale = () => 1, clock = () => performance.now()}) {
  let current = null;

  function adopt(handle, aim, name, others) {
    current = {handle, aim, name, others, index: null, gap: null, moved: false, arrived: false, since: clock(), reason: null, refused: null, quote: {metres: null, seconds: null}, nearer: null, target: null, replaced: null};
  }

  function live(handle) {
    if (current.refused) return false;
    if (errandFor(handle.errands, current)) return true;
    return current.index === null && current.reason !== null;
  }

  function send({x, y = 0, z, name}) {
    const handle = fleet();
    if (!handle) return null;
    const aim = {x, y, z};
    if (current?.handle === handle && flat(current.aim, aim) < SAME_PLACE && live(handle)) return refresh();
    const earlier = clickNear(handle.errands, aim);
    if (earlier) {
      adopt(handle, {...aim, x: earlier.point.x, z: earlier.point.z}, earlier.label, []);
      return refresh();
    }
    const others = handle.errands.filter(errand => errand.kind === "click").map(errand => ({index: errand.index, point: {...errand.point}}));
    const ranked = standings(handle, aim);
    let error = null;
    const rows = rowsAddedBy(log, () => { error = handle.go(x, z, name); });
    adopt(handle, aim, name, others);
    current.replaced = rows.filter(row => row.event === "superseded" && row.by === name).map(row => "Replaces " + row.command + (row.drone ? " · D" + row.drone + " freed" : "")).join(" · ") || null;
    if (error) { current.refused = error; return refresh(); }
    const waiting = rows.find(row => row.event === "waiting" && row.command === name);
    if (waiting) current.reason = waiting.message;
    const taken = errandFor(handle.errands, current);
    const machine = taken ? machineOf(handle, taken.index) : null;
    if (machine) {
      const dispatch = rows.find(row => row.event === "dispatch" && row.command === name && row.vehicle === machine.id) ?? null;
      current.quote = quoteOf(dispatch, scale());
      current.nearer = nearerReason({ranked, sent: machine.id, dispatch, scale: scale()});
    } else if (!current.reason) current.reason = "No vehicle answered";
    return refresh();
  }

  function view(state, machine = null) {
    const going = ["going", "held", "still"].includes(state), target = current.target;
    const offSpot = Boolean(target) && flat(target, current.aim) >= SAME_PLACE;
    const pin = going && target ? {...target} : state === "waiting" ? {...current.aim} : null;
    const facts = {state, machine, reason: current.refused ?? current.reason, metres: current.quote.metres, seconds: current.quote.seconds, nearer: current.nearer,
      shifted: offSpot ? flat(target, current.aim) / scale() : null, above: target && target.y - current.aim.y > HOLDS_ABOVE ? (target.y - current.aim.y) / scale() : null};
    return {...facts, ...readout(facts), replaced: ["refused", "done", "ended"].includes(state) ? null : current.replaced, pin};
  }

  function refresh() {
    if (!current) return null;
    const handle = fleet();
    if (handle !== current.handle) { current = null; return null; }
    if (current.refused) return view("refused");
    const errand = errandFor(handle.errands, current);
    if (!errand) {
      if (current.index === null) return view(current.reason ? "waiting" : "ended");
      const machine = machineOf(handle, current.index)?.id ?? null;
      return view(current.arrived ? "done" : "ended", machine);
    }
    const vehicle = machineOf(handle, errand.index);
    current.target = {...errand.point};
    const gap = vehicle ? flat(vehicle.pose(), errand.point) : null;
    if (current.index !== errand.index) {
      const assignedLater = current.index !== null || current.reason !== null;
      current.index = errand.index;
      current.gap = gap;
      current.moved = false;
      current.since = clock();
      if (assignedLater) {
        current.reason = null;
        current.nearer = null;
        current.quote = quoteOf(log.find(row => row.event === "dispatch" && row.command === errand.label && row.vehicle === vehicle?.id), scale());
      }
    }
    if (gap !== null && current.gap !== null && gap < current.gap - 1) current.moved = true;
    if (errand.arrived) current.arrived = true;
    const machine = vehicle?.id ?? null;
    if (current.arrived) return view("there", machine);
    if (handle.held) return view("held", machine);
    if (!current.moved && clock() - current.since > STILL_AFTER) return view("still", machine);
    return view("going", machine);
  }

  return {send, refresh, clear() { current = null; }};
}
