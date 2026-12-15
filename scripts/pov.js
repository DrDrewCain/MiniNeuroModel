export const RIDE = Object.freeze({fov: 64, near: 0.04, ahead: 0.3, drop: 0.05, settle: 0.12, turn: 0.35, gravity: 2.5, maxBank: 0.2, maxPitch: 0.1, bankEase: 0.6, look: 0.005, lookLimit: 1.25});

const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const ease = (dt, time) => 1 - Math.exp(-dt / time);
const clamp = (v, low, high) => Math.min(high, Math.max(low, v));

export function rideStep(ride, pose, dt) {
  if (!ride.ready) return {...ride, ready: true, x: pose.x, y: pose.y, z: pose.z, vx: 0, vy: 0, vz: 0, heading: pose.yaw, bank: 0, pitch: 0, speed: 0};
  if (!(dt > 0)) return ride;
  const k = ease(dt, RIDE.settle);
  const x = ride.x + (pose.x - ride.x) * k, y = ride.y + (pose.y - ride.y) * k, z = ride.z + (pose.z - ride.z) * k;
  const m = ease(dt, RIDE.settle * 2);
  const vx = ride.vx + ((x - ride.x) / dt - ride.vx) * m, vy = ride.vy + ((y - ride.y) / dt - ride.vy) * m, vz = ride.vz + ((z - ride.z) / dt - ride.vz) * m;
  const speed = Math.hypot(vx, vz);
  const wanted = speed > 0.3 ? Math.atan2(vz, vx) : pose.yaw;
  const turn = wrap(wanted - ride.heading) * ease(dt, RIDE.turn);
  const heading = wrap(ride.heading + turn);
  const accel = (speed - ride.speed) / dt;
  const bank = ride.bank + (RIDE.maxBank * Math.tanh(Math.atan(speed * (turn / dt) / RIDE.gravity) / RIDE.maxBank) - ride.bank) * ease(dt, RIDE.bankEase);
  const pitch = ride.pitch + (clamp(-0.5 * Math.atan(accel / RIDE.gravity), -RIDE.maxPitch, RIDE.maxPitch) - ride.pitch) * ease(dt, RIDE.turn);
  return {ready: true, x, y, z, vx, vy, vz, heading, bank, pitch, speed};
}

export function rideAngles(ride, lookYaw, lookPitch) {
  return {yaw: -ride.heading - Math.PI / 2 + lookYaw, pitch: ride.pitch + lookPitch, roll: -ride.bank};
}

function readout(host) {
  const panel = document.createElement("div");
  panel.hidden = true;
  panel.setAttribute("aria-live", "off");
  Object.assign(panel.style, {position: "absolute", left: "50%", bottom: "92px", transform: "translateX(-50%)", pointerEvents: "none",
    background: "#0a2026e6", color: "#edfff9", border: "1px solid #74e7d7", padding: "3px 9px", borderRadius: "6px", font: "600 11px ui-monospace,monospace", whiteSpace: "pre"});
  host.appendChild(panel);
  return panel;
}

export function createPov(T, {host, camera, view, fleet, metres}) {
  const panel = readout(host), euler = new T.Euler(0, 0, 0, "YXZ"), forward = new T.Vector3();
  let active = false, entry = null, ride = {ready: false}, rider = null, lookYaw = 0, lookPitch = 0, shownAt = 0, hidden = null, dragged = 0;
  const stop = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  function show(body) {
    if (hidden && hidden !== body) hidden.visible = true;
    hidden = body;
    if (body) body.visible = false;
  }
  function enter() {
    active = true; entry = view().mode; ride = {ready: false}; rider = null; lookYaw = 0; lookPitch = 0;
  }
  function leave() {
    active = false; panel.hidden = true; show(null);
  }
  host.addEventListener("wheel", event => {
    if (active) { stop(event); if (event.deltaY > 0) leave(); return; }
    const state = view();
    if (!fleet()?.focus || !state.following || !state.closest || event.deltaY >= 0) return;
    stop(event);
    enter();
  }, {capture: true, passive: false});
  host.addEventListener("pointerdown", () => { dragged = 0; }, {capture: true});
  host.addEventListener("pointermove", event => {
    if (!active || !event.buttons) return;
    stop(event);
    dragged += Math.abs(event.movementX) + Math.abs(event.movementY);
    lookYaw -= event.movementX * RIDE.look;
    lookPitch = clamp(lookPitch - event.movementY * RIDE.look, -RIDE.lookLimit, RIDE.lookLimit);
  }, {capture: true});
  host.addEventListener("pointerup", event => { if (active && dragged > 3) event.stopImmediatePropagation(); }, {capture: true});
  function place(pose, dt) {
    if (pose !== rider) { rider = pose; ride = {ready: false}; }
    ride = rideStep(ride, pose, dt);
    const angles = rideAngles(ride, lookYaw, lookPitch);
    camera.quaternion.setFromEuler(euler.set(angles.pitch, angles.yaw, angles.roll, "YXZ"));
    forward.set(Math.cos(ride.heading), 0, Math.sin(ride.heading));
    camera.position.set(ride.x, ride.y - RIDE.drop, ride.z).addScaledVector(forward, RIDE.ahead);
    camera.fov = RIDE.fov;
    camera.near = RIDE.near;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
  function report(index, now) {
    if (now - shownAt < 200) return;
    shownAt = now;
    const bearing = Math.round(((ride.heading * 180 / Math.PI + 90) % 360 + 360) % 360);
    panel.textContent = "D" + (index + 1) + "  " + String(bearing).padStart(3, "0") + "°  alt " + metres(ride.y).toFixed(1) + " m  " + metres(ride.speed).toFixed(1) + " m/s";
    panel.hidden = false;
  }
  function frame(dt, now) {
    if (!active) return false;
    const drone = fleet(), pose = drone?.focus;
    if (!pose || view().mode !== entry) { leave(); return false; }
    const index = drone.poses.indexOf(pose);
    show(drone.body.children[index] ?? null);
    place(pose, dt);
    report(index, now);
    return true;
  }
  return {frame, get active() { return active; }, dispose: () => { leave(); panel.remove(); }};
}
