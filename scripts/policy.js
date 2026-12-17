export function teaches(trip) {
  return trip?.outcome === "delivered" && trip.job?.offer === 1 && trip.job?.placed === "auto" && trip.held === 0;
}
