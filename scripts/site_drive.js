// Playback follows the exact line segments checked by the planner. Never cut across a bend.
export function startTrack(plan) {
  const {points} = plan;
  if (points.length < 2 || !points.every(p => p.length === 2 && p.every(Number.isFinite))) {
    throw new Error("Invalid track");
  }
  const arc = [0];
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i][0]-points[i-1][0], points[i][1]-points[i-1][1]);
    if (!(d > 0)) throw new Error("Degenerate track");
    arc.push(arc[i-1]+d);
  }
  return {...plan, arc, distance:0, speed:0, length:arc.at(-1), index:1};
}

function sample(track, distance) {
  const {points, arc} = track;
  if (distance >= track.length) return points.at(-1);
  let i = track.index;
  while (i > 1 && arc[i-1] > distance) i--;
  while (arc[i] < distance) i++;
  const t = (distance-arc[i-1]) / (arc[i]-arc[i-1]);
  const a = points[i-1], b = points[i];
  return [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t];
}

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const bearing = (a,b) => Math.atan2(b[1]-a[1], b[0]-a[0]);

export function advanceTrack(track, robot, dt) {
  const {distance, length} = track;
  const here = sample(track, distance);
  const ahead = sample(track, distance+.18);
  const tangent = bearing(sample(track, Math.max(0,distance-.15)), ahead);
  const error = wrap(tangent-robot.yaw);
  robot.yaw += Math.min(2.8*dt, Math.max(-2.8*dt, error));
  // Initial orientation can face a wall. Align before departure only.
  if (distance === 0 && Math.abs(error) > .12) return false;
  const bend = Math.abs(wrap(bearing(here, sample(track,distance+.85))-tangent));
  const target = Math.min(1.6/(1+2.5*bend+Math.abs(error)), Math.sqrt(3.6*(length-distance)));
  track.speed += Math.max(-2.4*dt, Math.min(1.8*dt, target-track.speed));
  track.distance = Math.min(length, distance + track.speed*dt);
  while (track.index < track.points.length-1 && track.arc[track.index] < track.distance) track.index++;
  [robot.x,robot.z] = sample(track,track.distance);
  return track.distance === length;
}

export function gradeOverlay(ctx, segmentation) {
  if (!segmentation) return;
  const colors = [null, "#70a8d0", "#ffb853", "#69f2ca", "#ff60bd", null];
  ctx.save();
  ctx.globalAlpha = .36;
  segmentation.labels.forEach((id,i) => {
    if (!colors[id]) return;
    ctx.fillStyle = colors[id];
    ctx.fillRect((i%40)*12, Math.floor(i/40)*12, 12, 12);
  });
  ctx.restore();
}
