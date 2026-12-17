const BROKEN_OFF = ["wind", "charging"];

const unbroken = (leg) => BROKEN_OFF.every((wait) => leg?.waits?.[wait] === 0);

export function brokenOff(trip) {
  return Array.isArray(trip?.legs) && trip.legs.some((leg) => BROKEN_OFF.some((wait) => leg?.waits?.[wait] > 0));
}

export function teaches(trip) {
  return trip?.outcome === "delivered" && trip.job?.offer === 1 && trip.job?.placed === "auto" && trip.held === 0 &&
    Array.isArray(trip.legs) && trip.legs.length > 0 && trip.legs.every(unbroken);
}
