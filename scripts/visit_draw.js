// @ts-check
export const VISIT_KINDS=Object.freeze(["coast","canyon","camp"]);
export const VISIT_TRIES=12,VISIT_STEP=12,SEED_LIMIT=2**31;

/** @typedef {{kind:string,size:string,seed:number}} Visit */
/** @typedef {{kind?:string|null,size?:string|null}} Asked */

/** @param {number} seed @param {Asked} [asked] @returns {Visit} */
export function visitOf(seed,asked={}){
  return {kind:asked.kind??VISIT_KINDS[seed%3],size:asked.size??(seed%4?"small":"medium"),seed};
}

/** @param {number} seed @param {(visit:Visit)=>boolean} hasPickup @param {Asked} [asked] @returns {Visit} */
export function drawVisit(seed,hasPickup,asked={}){
  const step=seed+VISIT_STEP*(VISIT_TRIES-1)<SEED_LIMIT?VISIT_STEP:-VISIT_STEP;
  for(let n=0;n<VISIT_TRIES;n++){
    const visit=visitOf(seed+step*n,asked);
    if(hasPickup(visit))return visit;
  }
  return asked.kind?visitOf(seed,asked):visitOf(seed,{...asked,kind:"camp"});
}

/** @param {{points?:{role:string}[]}} site */
export const hasPickupPoint=site=>(site.points??[]).some(point=>point.role==="pickup");
