export const REWARD = Object.freeze({delivered: 1, onTime: 0.5, failed: -1, energy: -0.02});

export const VERSION = 2;
const KEEP_SECONDS = 200;
const KEEP_ORDERS = 500;
const KEEP_REJECTED = 100;
const ACTIVE = new Set(["assigned", "carrying"]);
const OPEN = new Set(["waiting", "assigned", "carrying"]);
const COUNTS = ["delivered", "failed", "distance", "energy", "timed", "onTime", "streak"];
const CLOSED = new Set(["delivered", "failed", "arrived", "cancelled"]);
const VISITS = new Set(["visit", "survey"]);

export function rewardFor({delivered, onTime, failed, energy}) {
  return delivered * REWARD.delivered + onTime * REWARD.onTime + failed * REWARD.failed + energy * REWARD.energy;
}

export function orderReward({status, onTime = false, energy = 0}) {
  const spent = Number.isFinite(energy) ? Math.max(0, energy) * REWARD.energy : 0;
  if (status === "delivered") return REWARD.delivered + (onTime ? REWARD.onTime : 0) + spent;
  if (status === "failed") return REWARD.failed;
  return 0;
}

const wonWith = event => event.bid?.features && typeof event.bid.features === "object" ? {...event.bid.features} : null;

export function browserStore(storage) {
  return {
    get(key) {
      try { return storage?.getItem(key) ?? null; } catch { return null; }
    },
    set(key, value) {
      try { storage?.setItem(key, value); } catch { return; }
    }
  };
}

const emptyTally = () => ({delivered: 0, failed: 0, visited: 0, distance: 0, energy: 0, timed: 0, onTime: 0, streak: 0, seconds: [], last: null});

const finiteCount = value => Number.isFinite(value) && value >= 0;

function validTally(tally) {
  if (!tally || typeof tally !== "object") return false;
  if (!COUNTS.every(name => finiteCount(tally[name]))) return false;
  if (tally.visited !== undefined && !finiteCount(tally.visited)) return false;
  if (!Array.isArray(tally.seconds) || !tally.seconds.every(Number.isFinite)) return false;
  return tally.last === null || (typeof tally.last === "object" && "order" in tally.last && "to" in tally.last && Number.isFinite(tally.last.at));
}

function readStored(store, key) {
  let value;
  try { value = store.get(key); } catch { return null; }
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== "object" || value.version !== VERSION) return null;
  if (!value.vehicles || typeof value.vehicles !== "object") return null;
  return Object.values(value.vehicles).every(validTally) ? value.vehicles : null;
}

function startedAgain(store, key) {
  let earlier = null;
  try {
    earlier = JSON.parse(store.get(key) ?? "null");
    if (earlier) store.set(key, "");
  } catch { return false; }
  return Object.values(earlier?.vehicles ?? {}).some(tally => tally?.delivered > 0 || tally?.failed > 0 || tally?.visited > 0);
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function byStanding(a, b) {
  if (b.delivered !== a.delivered) return b.delivered - a.delivered;
  const ma = a.medianSeconds ?? Infinity, mb = b.medianSeconds ?? Infinity;
  if (ma !== mb) return ma - mb;
  return String(a.id).localeCompare(String(b.id));
}

function checkOrder(order, event) {
  if (!order) return "Unknown order " + event.id;
  if (CLOSED.has(order.status)) return "Order " + event.id + " is already " + order.status;
  return null;
}

function checkAssigned(order, event) {
  if (order.status === "carrying") return "Order " + event.id + " is already picked up";
  if (order.vehicle === event.vehicle) return "Order " + event.id + " is already assigned to " + event.vehicle;
  return null;
}

function checkHolder(order, event) {
  if (order.status === "waiting") return "Order " + event.id + " is not assigned";
  if (order.vehicle !== event.vehicle) return "Order " + event.id + " is assigned to " + order.vehicle;
  return null;
}

function checkPickup(order, event) {
  if (VISITS.has(order.kind)) return "Order " + event.id + " is a " + order.kind + " with nothing to pick up";
  return checkHolder(order, event) ?? (order.status === "carrying" ? "Order " + event.id + " is already picked up" : null);
}

function checkArrived(order, event) {
  if (!VISITS.has(order.kind)) return "Order " + event.id + " is not a visit or survey";
  return checkHolder(order, event);
}

function checkDelivered(order, event) {
  return checkHolder(order, event) ?? (order.status !== "carrying" ? "Order " + event.id + " is not picked up" : null);
}

function checkFailed(order, event) {
  if (order.status === "waiting") return event.vehicle == null ? null : "Order " + event.id + " is not assigned";
  return order.vehicle !== event.vehicle ? "Order " + event.id + " is assigned to " + order.vehicle : null;
}

function checkCancelled(order, event) {
  if (order.status === "carrying") return "Order " + event.id + " is already picked up";
  return checkFailed(order, event);
}

function checkReleased(order, event) {
  if (order.status === "carrying") return "Order " + event.id + " is already picked up";
  return checkHolder(order, event);
}

const CHECKS = {assigned: checkAssigned, released: checkReleased, pickup: checkPickup, delivered: checkDelivered, failed: checkFailed, arrived: checkArrived, cancelled: checkCancelled};

export function createLedger({vehicles, store, now, place = "default"}) {
  const key = "minimac.ledger.v" + VERSION + "." + place, restarted = startedAgain(store, "minimac.ledger.v" + (VERSION - 1) + "." + place);
  const roster = vehicles.map(({id, kind}) => ({id, kind}));
  const kinds = new Map(roster.map(v => [v.id, v.kind]));
  const dormant = {...(readStored(store, key) ?? {})};
  const restore = id => {
    const saved = dormant[id];
    delete dormant[id];
    return validTally(saved) ? {...emptyTally(), ...structuredClone(saved)} : emptyTally();
  };
  const tallies = new Map(roster.map(v => [v.id, restore(v.id)]));
  const orders = new Map(), listeners = new Set(), closers = new Set(), refusals = [];

  function save() {
    const state = {version: VERSION, vehicles: {...dormant, ...Object.fromEntries(tallies)}};
    try { store.set(key, JSON.stringify(state)); } catch { return; }
  }

  function notify() {
    for (const listener of listeners) {
      try { listener(); } catch (error) { queueMicrotask(() => { throw error; }); }
    }
  }

  function closed(order, outcome, event) {
    const spent = Number.isFinite(event.energy) ? event.energy : null, took = Number.isFinite(order.assignedAt) ? event.at - order.assignedAt : null;
    const report = {id: order.id, kind: order.kind, vehicle: order.vehicle, status: order.status, reward: orderReward({status: order.status, ...outcome}), features: order.features, by: order.by, spent, took};
    for (const closer of closers) {
      try { closer(report); } catch (error) { queueMicrotask(() => { throw error; }); }
    }
  }

  function refuse(event, reason) {
    refusals.push({event, reason, at: now()});
    if (refusals.length > KEEP_REJECTED) refusals.shift();
    return {accepted: false, reason};
  }

  function check(event) {
    if (!Number.isFinite(event.at)) return "Event for order " + event.id + " has no world time";
    if (event.type === "order") return orders.has(event.id) ? "Order " + event.id + " already exists" : null;
    if (!CHECKS[event.type]) return "Unknown event " + event.type;
    const order = orders.get(event.id), problem = checkOrder(order, event);
    if (problem) return problem;
    if (event.vehicle != null && !kinds.has(event.vehicle)) return "Unknown vehicle " + event.vehicle;
    if (event.vehicle == null && event.type !== "failed" && event.type !== "cancelled") return "No vehicle named for order " + event.id;
    return CHECKS[event.type](order, event);
  }

  function prune() {
    if (orders.size <= KEEP_ORDERS) return;
    for (const [id, order] of orders) {
      if (OPEN.has(order.status)) continue;
      orders.delete(id);
      if (orders.size <= KEEP_ORDERS) return;
    }
  }

  function deliver(order, event) {
    const tally = tallies.get(event.vehicle), seconds = event.at - order.at;
    tally.delivered += 1;
    tally.distance += Number.isFinite(event.distance) ? Math.max(0, event.distance) : 0;
    tally.energy += Number.isFinite(event.energy) ? Math.max(0, event.energy) : 0;
    tally.seconds.push(seconds);
    if (tally.seconds.length > KEEP_SECONDS) tally.seconds.shift();
    if (Number.isFinite(order.due)) { tally.timed += 1; if (event.at <= order.due) tally.onTime += 1; }
    tally.streak += 1;
    tally.last = {order: order.id, to: order.to, at: now()};
    Object.assign(order, {status: "delivered", seconds});
    save();
    closed(order, {onTime: Number.isFinite(order.due) && event.at <= order.due, energy: event.energy}, event);
  }

  function arrive(order, event) {
    tallies.get(event.vehicle).visited += 1;
    Object.assign(order, {status: "arrived", seconds: event.at - order.at});
    save();
    closed(order, {energy: event.energy}, event);
  }

  function countFailure(vehicle) {
    const tally = tallies.get(vehicle);
    tally.failed += 1;
    tally.streak = 0;
    save();
  }

  function fail(order, event) {
    order.status = "failed";
    order.reason = event.reason ?? null;
    if (order.vehicle) countFailure(order.vehicle);
    closed(order, {}, event);
  }

  function cancel(order, event) {
    order.status = "cancelled";
    order.reason = event.reason ?? null;
    closed(order, {}, event);
  }

  function apply(event) {
    if (event.type === "order") {
      orders.set(event.id, {id: event.id, kind: event.kind, from: event.from ?? null, to: event.to, at: event.at, due: Number.isFinite(event.due) ? event.due : null, placedAt: now(), vehicle: null, status: "waiting", seconds: null, reason: null, features: null, assignedAt: null, by: typeof event.by === "string" ? event.by : null, tier: typeof event.tier === "string" ? event.tier : null});
      prune();
      return;
    }
    const order = orders.get(event.id);
    if (event.type === "assigned") Object.assign(order, {vehicle: event.vehicle, status: "assigned", features: wonWith(event), assignedAt: event.at});
    else if (event.type === "released") Object.assign(order, {vehicle: null, status: "waiting", features: null, assignedAt: null});
    else if (event.type === "pickup") order.status = "carrying";
    else if (event.type === "delivered") deliver(order, event);
    else if (event.type === "arrived") arrive(order, event);
    else if (event.type === "cancelled") cancel(order, event);
    else fail(order, event);
  }

  function record(event) {
    const problem = event && typeof event === "object" ? check(event) : "Unreadable event";
    if (problem) return refuse(event, problem);
    apply(event);
    notify();
    return {accepted: true};
  }

  function standings() {
    const active = new Map();
    for (const order of orders.values()) if (ACTIVE.has(order.status)) active.set(order.vehicle, (active.get(order.vehicle) ?? 0) + 1);
    return roster.map(({id, kind}) => {
      const t = tallies.get(id);
      return {
        id, kind, delivered: t.delivered, failed: t.failed, visited: t.visited, active: active.get(id) ?? 0,
        medianSeconds: median(t.seconds), distance: t.distance,
        energyPerDelivery: t.delivered ? t.energy / t.delivered : null,
        onTimeRate: t.timed ? t.onTime / t.timed : null,
        streak: t.streak, last: t.last ? {...t.last} : null, reward: rewardFor(t)
      };
    }).sort(byStanding);
  }

  function listOrders(limit = 20) {
    return [...orders.values()].reverse().slice(0, limit).map(({id, kind, from, to, placedAt, vehicle, status, seconds, reason, tier}) => ({id, kind, from, to, placedAt, vehicle, status, seconds, reason, tier}));
  }

  function totals() {
    const byKind = {};
    let delivered = 0, failed = 0, visited = 0, open = 0;
    for (const {id, kind} of roster) {
      const t = tallies.get(id), sum = byKind[kind] ??= {delivered: 0, failed: 0, visited: 0};
      sum.delivered += t.delivered;
      sum.failed += t.failed;
      sum.visited += t.visited;
      delivered += t.delivered;
      failed += t.failed;
      visited += t.visited;
    }
    for (const order of orders.values()) if (OPEN.has(order.status)) open += 1;
    return {delivered, failed, visited, open, byKind};
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function enrol(vehicle) {
    const id = vehicle?.id, kind = vehicle?.kind;
    if (typeof id !== "string" || !id || typeof kind !== "string" || !kind) return {accepted: false, reason: "A machine needs an id and a kind"};
    if (kinds.has(id)) return kinds.get(id) === kind ? {accepted: true} : {accepted: false, reason: id + " is a " + kinds.get(id) + ", not a " + kind};
    kinds.set(id, kind);
    roster.push({id, kind});
    tallies.set(id, restore(id));
    notify();
    return {accepted: true};
  }

  function onClose(closer) {
    closers.add(closer);
    return () => closers.delete(closer);
  }

  return {record, enrol, standings, orders: listOrders, totals, subscribe, onClose, restarted, rejected: () => refusals.map(r => ({...r}))};
}
