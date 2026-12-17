export const droneLimits = Object.freeze({speedUp: 4, braking: 5, climb: 5, descent: 4, cruise: 15, liftUp: 4, liftBraking: 5, sliding: 1, crawl: 1, belowLane: Object.freeze([1.5, 0.5, 0]), turning: 0.2, yaw: 2.3});

export const droneLimitSources = Object.freeze({
  speedUp: "DJI Matrice 350 RTK, pitch at most 30 degrees: at most g·tan 30° = 5.7 m/s² sideways. 4 m/s² for speeding up leaves the rest for wind.",
  braking: "The same 5.7 m/s² from the Matrice 350's 30 degree pitch limit. 5 m/s² for braking leaves the rest for wind.",
  climb: "DJI Matrice 350 RTK climbs at most 6 m/s; 5 m/s is used.",
  descent: "DJI Matrice 350 RTK descends at most 5 m/s; 4 m/s is used.",
  cruise: "A parameter that starts at 15 m/s, under the Matrice 350's 23 m/s top speed; later the model's.",
  liftUp: "No published figure: vertical speeding up is held to the horizontal 4 m/s².",
  liftBraking: "No published figure: vertical braking is held to the horizontal 5 m/s².",
  sliding: "The route planner's value on generated sites, where one unit is one metre and where it was chosen: below 1 m/s along the straight line, a drone tries sliding along one axis.",
  crawl: "The route planner's value on generated sites: the look-ahead and the early glide assume at least 1 m/s.",
  belowLane: "The route planner's values on generated sites: the speed caps, 1.5, 0.5 and 0 m/s, tried in turn while a drone is below its lane.",
  turning: "The route planner's value on generated sites: below 0.2 m/s a drone keeps its heading.",
  yaw: "The route planner's turn rate, 2.3 rad/s; an angle rate is the same at every scale."
});
