export const BATTERY=Object.freeze({points:Object.freeze([[-20,.6],[-10,.72],[0,.85],[20,1],[40,1]]),hot:.95});
export const GRIP=Object.freeze({wheels:Object.freeze({wet:.85,snow:.6,ice:.45}),legs:Object.freeze({wet:.9,snow:.75,ice:.6})});
export const ICING=Object.freeze({temperature:1,visibility:1000});

const mix=(a,b,t)=>a+(b-a)*t;
const clamp01=v=>Math.min(1,Math.max(0,v));

export function batteryFactor(temperature){
  if(Number.isNaN(temperature))return Number.NaN;
  const points=BATTERY.points,last=points.at(-1);
  if(temperature>last[0])return BATTERY.hot;
  if(temperature<=points[0][0])return points[0][1];
  const upper=points.findIndex(([t])=>temperature<=t);
  const [t0,f0]=points[upper-1],[t1,f1]=points[upper];
  return mix(f0,f1,(temperature-t0)/(t1-t0));
}

export function traction({wet=0,snowCover=0,freezing=false},kind){
  if(!Object.hasOwn(GRIP,kind))throw new RangeError("traction is for wheels or legs");
  const grip=GRIP[kind],w=clamp01(wet),s=clamp01(snowCover);
  return Math.min(mix(1,grip.wet,w),mix(1,grip.snow,s),freezing?mix(1,grip.ice,w):1);
}

export function icing({temperature,rain=0,snow=0,visibility=null}){
  if(!(temperature<=ICING.temperature))return false;
  return rain>0||snow>0||(Number.isFinite(visibility)&&visibility<ICING.visibility);
}
