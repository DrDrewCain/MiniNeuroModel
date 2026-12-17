const BROKEN_OFF = ["wind", "charging"];
export const PLANNER_WAIT_S = 10;

const unbroken = (leg) => BROKEN_OFF.every((wait) => leg?.waits?.[wait] === 0);
const plannerWait = (leg) => leg?.waits?.planner === undefined ? 0 : leg.waits.planner;
const measured = (seconds) => typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0;

export function brokenOff(trip) {
  return Array.isArray(trip?.legs) && trip.legs.some((leg) => BROKEN_OFF.some((wait) => leg?.waits?.[wait] > 0));
}

export function waitedForPlanner(trip) {
  if (!Array.isArray(trip?.legs)) return false;
  return trip.legs.reduce((total, leg) => total + (measured(plannerWait(leg)) ? plannerWait(leg) : 0), 0) > PLANNER_WAIT_S;
}

export function teaches(trip) {
  return trip?.outcome === "delivered" && trip.job?.offer === 1 && trip.job?.placed === "auto" && trip.held === 0 &&
    Array.isArray(trip.legs) && trip.legs.length > 0 && trip.legs.every(unbroken) &&
    trip.legs.every((leg) => measured(plannerWait(leg))) && !waitedForPlanner(trip);
}
