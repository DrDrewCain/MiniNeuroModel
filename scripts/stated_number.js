// @ts-check
export const GATE=Object.freeze({least:10,window:40,z:1.28});
export const TARGETS=Object.freeze(/** @type {const} */(["seconds","energy"]));

/** @typedef {{seconds:number,energy:number}} Estimate */
/** @typedef {"seconds"|"energy"} Target */
/** @typedef {"minimac"|"planner"} Whose */
/** @typedef {{seq:number,planner:number,minimac:number}} Compared */
/** @typedef {{open:boolean,first:number|null,seen:number,rows:Compared[]}} Gate */
/** @typedef {{seconds:Gate,energy:Gate}} Gates */
/** @typedef {{seconds:number[],energy:number[]}} Window */
/** @typedef {{count:number,minimac:number,planner:number}} Lately */
/** @typedef {{seconds:number,energy:number,count:number}} Usual */

/** @param {number[]} xs */
export const meanOf=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
/** @param {number[]} xs */
const spreadOf=xs=>{const m=meanOf(xs);return Math.sqrt(xs.reduce((a,b)=>a+(b-m)**2,0)/Math.max(1,xs.length-1));};

/** @returns {Gate} */
export const createGate=()=>({open:false,first:null,seen:0,rows:[]});
/** @returns {Gates} */
export const createGates=()=>({seconds:createGate(),energy:createGate()});

/** @param {Compared[]} rows @param {boolean} open */
export function opensWith(rows,open){
  const gains=rows.map(row=>row.planner-row.minimac),n=gains.length,m=n?meanOf(gains):0;
  const lower=n>1?m-GATE.z*spreadOf(gains)/Math.sqrt(n):-Infinity;
  return open?m>0:n>=GATE.least&&lower>0;
}

/** @param {Gate} gate @param {Compared} compared */
export function remember(gate,compared){
  gate.rows.push(compared);
  if(gate.rows.length>GATE.window)gate.rows.shift();
}

/** @param {Gate} gate @param {{seq:number,planner:number,minimac:number|null}} delivery */
export function gateStep(gate,{seq,planner,minimac}){
  gate.seen++;
  if(minimac!==null)remember(gate,{seq,planner,minimac});
  const next=opensWith(gate.rows,gate.open);
  if(next&&!gate.open&&gate.first===null)gate.first=gate.seen;
  gate.open=next;
  return gate;
}

/** @param {Gate} gate @returns {Lately|null} */
export function latelyOf(gate){
  if(!gate.rows.length)return null;
  return {count:gate.rows.length,minimac:meanOf(gate.rows.map(row=>row.minimac)),planner:meanOf(gate.rows.map(row=>row.planner))};
}

/** @param {Estimate|null} raw @param {Estimate|null} hidden @param {{hidden:Window,raw:Window}} windows @returns {{estimate:Estimate,share:Estimate}|null} */
export function blendOf(raw,hidden,windows){
  if(!raw)return null;
  if(!hidden)return {estimate:{seconds:raw.seconds,energy:raw.energy},share:{seconds:0,energy:0}};
  /** @param {Target} target @returns {[number,number]} */
  const one=target=>{
    const h=windows.hidden[target],r=windows.raw[target];
    if(!h.length||!r.length)return [raw[target],0];
    const a=1/Math.max(meanOf(h),1e-9),b=1/Math.max(meanOf(r),1e-9);
    return [(a*hidden[target]+b*raw[target])/(a+b),a/(a+b)];
  };
  const [seconds,shareSeconds]=one("seconds"),[energy,shareEnergy]=one("energy");
  return {estimate:{seconds,energy},share:{seconds:shareSeconds,energy:shareEnergy}};
}

/** @param {Estimate} quote @param {Usual|null|undefined} usual @returns {Estimate} */
export function plannerNumber(quote,usual){
  if(!usual?.count)return {seconds:quote.seconds,energy:quote.energy};
  return {seconds:quote.seconds-usual.seconds/usual.count,energy:quote.energy-usual.energy/usual.count};
}

/** @param {Gates|null|undefined} gates @returns {{seconds:Whose,energy:Whose}} */
export function sideOf(gates){
  return {seconds:gates?.seconds.open?"minimac":"planner",energy:gates?.energy.open?"minimac":"planner"};
}

/** @typedef {{by:Whose,value:number|null,planner:number,read:boolean,share:number,lately:Lately|null}} Side */
/** @typedef {{seconds:Side,energy:Side}} Stated */

/** @param {Gates|null|undefined} gates @param {Estimate} planner @returns {Stated} */
export function statedAt(gates,planner){
  const side=sideOf(gates);
  /** @param {Target} target @returns {Side} */
  const one=target=>({by:side[target],value:side[target]==="planner"?planner[target]:null,planner:planner[target],read:false,share:0,lately:gates?latelyOf(gates[target]):null});
  return {seconds:one("seconds"),energy:one("energy")};
}

/** @param {Side} side */
const pending=side=>side.by==="minimac"&&side.value===null;

/** @param {Stated} stated @param {Estimate|null} joined @param {Estimate} share @returns {Stated} */
export function readIn(stated,joined,share){
  /** @param {Target} target @returns {Side} */
  const one=target=>{
    const side=stated[target];
    if(!joined)return side;
    if(pending(side))return {...side,value:joined[target],read:true,share:share[target]};
    return side.by==="planner"&&!side.read?{...side,read:true,share:share[target]}:side;
  };
  return {seconds:one("seconds"),energy:one("energy")};
}

/** @param {Stated} stated @param {Estimate|null} plain @returns {Stated} */
export function settledWith(stated,plain){
  /** @param {Target} target @returns {Side} */
  const one=target=>{
    const side=stated[target];
    if(!pending(side))return side;
    return plain?{...side,value:plain[target]}:{...side,by:"planner",value:side.planner};
  };
  return {seconds:one("seconds"),energy:one("energy")};
}

/** @param {Stated} stated @param {Estimate|null} minimac @returns {import("./thoughts.js").Stated} */
export function keptStated(stated,minimac){
  const settled=settledWith(stated,minimac);
  /** @param {Target} target @returns {import("./thoughts.js").StatedSide} */
  const kept=target=>{
    const side=settled[target],value=side.value??side.planner;
    return {by:side.by,value,planner:side.planner,minimac:side.by==="minimac"?value:minimac?minimac[target]:null,read:side.read,share:side.share,lately:side.lately};
  };
  return {seconds:kept("seconds"),energy:kept("energy")};
}

/** @typedef {{by:Whose,value:number|null,planner:number,minimac:number|null,read:boolean,share:number,lately:Lately|null}} ShownSide */
/** @typedef {{seconds:ShownSide,energy:ShownSide}} Shown */

/** @param {{answer?:{stated?:Stated|null,minimac?:Estimate|null}|null,outcome?:{stated?:import("./thoughts.js").Stated|null}|null,ended?:boolean}} moment @returns {Shown|null} */
export function shownNumber({answer=null,outcome=null,ended=false}){
  if(outcome?.stated)return outcome.stated;
  const stated=answer?.stated,minimac=answer?.minimac??null;
  if(!stated)return null;
  if(ended||outcome)return keptStated(stated,minimac);
  /** @param {Target} target @returns {ShownSide} */
  const now=target=>({...stated[target],minimac:minimac?minimac[target]:null});
  return {seconds:now("seconds"),energy:now("energy")};
}
