// @ts-check
export const TEMPLATE_VERSION=1;
export const STILL_AIR=Object.freeze({windSpeed:0,temperature:15});
export const FACTS_A=Object.freeze(["metres to pickup","metres to drop","kg","charge","wind","headwind","crosswind","celsius","rain","seconds to due"]);
export const FACTS_B=Object.freeze([...FACTS_A,"route metres to pickup","route metres to drop","metres climbed","crossings"]);

/** @typedef {{x:number,z:number}} Spot */
/** @typedef {{windSpeed?:number|null,windToward?:number[]|null,temperature?:number|null,rain?:number|null}} Air */
/** @typedef {{toPickup:number,toDrop:number,climb:number,crossings:number}} Route */
/** @typedef {{kind:string,from:Spot,pickup:Spot,drop:Spot,kg:number,charge:number,air:Air|null,t:number,due:number,route?:Route|null}} Offered */

/** @param {number} v */
export const metres=v=>Math.round(Number(Math.abs(v).toPrecision(3)))*Math.sign(v);
/** @param {number} v */
const tenths=v=>Math.round(v*10)/10;
/** @param {Spot} a @param {Spot} b */
const apart=(a,b)=>Math.hypot(b.x-a.x,b.z-a.z);
/** @param {unknown} v @returns {v is number} */
const finite=v=>typeof v==="number"&&Number.isFinite(v);
/** @param {number} v */
const whole=v=>{const r=Math.round(v);return r===0?0:r;};

/** @param {Offered} offered @param {number} scale */
export function offerFacts({kind,from,pickup,drop,kg,charge,air,t,due,route=null},scale=1){
  const run=apart(pickup,drop),u=run>0?{x:(drop.x-pickup.x)/run,z:(drop.z-pickup.z)/run}:{x:0,z:0};
  const speed=finite(air?.windSpeed)?air.windSpeed:STILL_AIR.windSpeed,[wx=1,wz=0]=air?.windToward??[1,0],length=Math.hypot(wx,wz)||1;
  const along=speed*(wx*u.x+wz*u.z)/length,across=speed*(wx*u.z-wz*u.x)/length;
  const a=[metres(apart(from,pickup)/scale),metres(run/scale),tenths(kg),whole(charge),whole(speed),whole(-along),whole(Math.abs(across)),
    whole(finite(air?.temperature)?air.temperature:STILL_AIR.temperature),tenths(finite(air?.rain)?air.rain:0),metres(due-t)];
  const named=kind==="walker"?"walking courier":kind;
  const textA=named+" order: pickup "+a[0]+" m, drop "+a[1]+" m, "+a[2]+" kg, charge "+a[3]+"%, wind "+a[4]+" m/s, head "+a[5]+", across "+a[6]+", "+a[7]+" C, rain "+a[8]+", due "+a[9]+" s";
  if(!route)return {a,textA,b:null,textB:null};
  const b=[...a,metres(route.toPickup),metres(route.toDrop),whole(route.climb),whole(route.crossings)];
  const textB=textA+", route "+b[10]+" m and "+b[11]+" m, climb "+b[12]+" m, "+b[13]+" crossings";
  return {a,textA,b,textB};
}
