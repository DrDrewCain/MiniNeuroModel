// @ts-check
import {compared,decisionRecord,outcomeRecord,thoughtStore,indexedBackend,createCopier,newVisit,LIMITS,RULES,COPY_STOPPED} from "./thoughts.js";
import {offerFor} from "./live_model.js";
import {TEMPLATE_VERSION} from "./offer_facts.js";
import {manifestHash} from "./minimac_web.js";
import {LEARNER_VERSION} from "./live_learner.js";
import {VERSION as PHYSICS_VERSION} from "./ledger.js";
import {QUOTE_VERSION} from "./dispatch.js";
import {teaches,brokenOff,waitedForPlanner} from "./policy.js";
import {keptStated} from "./stated_number.js";

/** @typedef {import("./thoughts.js").Decision} Decision */
/** @typedef {import("./thoughts.js").Outcome} Outcome */
/** @typedef {import("./thoughts.js").Entry} Entry */
/** @typedef {import("./thoughts.js").Made} Made */
/** @typedef {import("./thoughts.js").Estimate} Estimate */
/** @typedef {import("./thoughts.js").DispatchRow} DispatchRow */
/** @typedef {import("./thoughts.js").UntaughtReason} UntaughtReason */
/** @typedef {import("./live_model.js").Surroundings} Surroundings */
/** @typedef {{x:number,z:number}} Spot */
/** @typedef {{from:Spot|null,to:Spot|null,fromName:string|null,toName:string|null,due:number|null}} Placed */
/** @typedef {{heard:boolean,expected:Estimate|null|undefined,stated?:import("./stated_number.js").Stated|null,minimac?:Estimate|null}} Answer */
/** @typedef {{answerOf:(job:string,machine:string)=>Answer|null,lessonOf:(job:string,machine:string)=>Promise<boolean>|null,replyOf?:(job:string,machine:string)=>Promise<void>|null}} MiniMacView */
/** @typedef {{add:(record:unknown)=>Promise<unknown>}} Keeping */

export const KEEP_LATEST=200,KEEP_OPEN=400;
const ELLIPSIS="…";

/** @param {unknown} v @returns {v is Record<string,unknown>} */
const isRecord=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
/** @param {unknown} v @returns {v is number} */
const finite=v=>typeof v==="number"&&Number.isFinite(v);
/** @param {unknown} v @returns {v is Spot} */
const isSpot=v=>isRecord(v)&&finite(v.x)&&finite(v.z);
/** @param {unknown} v @returns {v is Estimate} */
const isEstimate=v=>isRecord(v)&&finite(v.seconds)&&finite(v.energy);

/** @param {unknown} place @returns {string|null} */
export function placeLabel(place){
  if(!isRecord(place)||typeof place.name!=="string")return null;
  const name=place.name.trim();
  if(!name)return null;
  if(name.length<=LIMITS.name)return name;
  const kept=[];
  let length=ELLIPSIS.length;
  for(const character of name){
    if(length+character.length>LIMITS.name)break;
    kept.push(character);
    length+=character.length;
  }
  return kept.join("").trimEnd()+ELLIPSIS;
}

/** @param {Record<string,unknown>} row @returns {row is Record<string,unknown>&DispatchRow} */
function isDispatchRow(row){
  return typeof row.vehicle==="string"&&Array.isArray(row.bids)&&RULES.some(rule=>rule===row.rule)&&Number.isInteger(row.busy)&&Number.isInteger(row.unseen)&&(row.allowed===null||finite(row.allowed));
}

/** @type {ReadonlyMap<unknown,UntaughtReason>} */
const UNTIMED_ENDS=new Map([["cancelled","called off"],["released","given back"],["failed","not delivered"]]);

/** @template K,V @param {Map<K,V>} map @param {number} limit */
function trim(map,limit){
  while(map.size>limit){
    const first=map.keys().next();
    if(first.done)return;
    map.delete(first.value);
  }
}

/** @param {Record<string,unknown>} trip @param {Answer|null} answer @param {boolean} stopped @returns {UntaughtReason|null} */
function untaught(trip,answer,stopped){
  const job=isRecord(trip.job)?trip.job:{};
  if(trip.outcome!=="delivered")return "not delivered";
  if(job.offer!==1)return "not the first offer";
  if(job.placed!=="auto")return "placed by hand";
  if(stopped||finite(trip.held)&&trip.held>0)return "fleet stopped";
  if(brokenOff(trip))return "waited for wind or charge";
  if(waitedForPlanner(trip))return "waited for the planner";
  if(!teaches(trip)||!finite(trip.seconds)||!finite(trip.energy))return "not measured";
  return answer?.heard?null:"not read";
}

/** @param {Answer|null} answer @param {unknown} seconds @param {unknown} energy */
function missOf(answer,seconds,energy){
  if(!answer?.heard||!isEstimate(answer.expected)||!finite(seconds)||!finite(energy))return null;
  return {seconds:answer.expected.seconds-seconds,energy:answer.expected.energy-energy};
}

/**
 * @param {{store:Keeping,visit:string,made:()=>Made,minimac?:()=>MiniMacView|null,renew?:()=>string,keep?:number}} options
 */
export function createDecisionKeeper({store,visit:first,made,minimac=()=>null,renew=newVisit,keep=KEEP_LATEST}){
  let visit=first;
  /** @type {string|null} */
  let place=null;
  /** @type {Surroundings} */
  let around={kindOf:()=>null,air:()=>null,scale:1};
  /** @type {Map<string,Placed>} */
  const orders=new Map();
  /** @type {Map<string,Record<string,unknown>>} */
  const dispatches=new Map();
  /** @type {Map<string,number>} */
  const offers=new Map();
  /** @type {Map<string,{entry:Entry,machine:string,stopped:boolean}>} */
  const open=new Map();
  /** @type {Map<string,{entry:Entry,machine:string}>} */
  const settling=new Map();
  /** @type {Map<string,Entry>} */
  let entries=new Map();
  const listeners=new Set();
  const counts={written:0,missed:0,refused:0};
  let leave=()=>{};

  function tell(){
    for(const listener of listeners){
      try{listener();}catch{}
    }
  }
  /** @param {unknown} record */
  function keepRecord(record){
    store.add(record).then(result=>{if(result==="refused")counts.refused++;},()=>{counts.refused++;});
  }
  /** @param {string} job @param {Record<string,unknown>} row @param {number} t */
  function textOf(job,row,t){
    const order=orders.get(job);
    if(!order?.from||!order.to||order.due===null)return null;
    return offerFor(row,{from:order.from,to:order.to,due:order.due},t,around)?.facts.textB??null;
  }
  /** @param {string} job @param {string} vehicle @param {number} t */
  function decide(job,vehicle,t){
    const row=dispatches.get(job);
    dispatches.delete(job);
    const kind=around.kindOf(vehicle);
    if(place===null||!row||row.vehicle!==vehicle||!isDispatchRow(row)||!kind){counts.missed++;return;}
    const order=orders.get(job),offer=(offers.get(job)??0)+1;
    let decision;
    try{
      decision=decisionRecord({visit,order:job,offer,place,from:order?.fromName??null,to:order?.toName??null,machine:vehicle,kind,t,text:textOf(job,row,t),
        template:TEMPLATE_VERSION,...compared(row,()=>undefined),by:"planner",why:"not earned yet",made:made()});
    }catch{counts.missed++;return;}
    offers.delete(job);offers.set(job,offer);trim(offers,KEEP_OPEN);
    const entry={decision,outcome:null};
    entries.delete(decision.id);
    entries.set(decision.id,entry);
    trim(entries,keep);
    open.set(job,{entry,machine:vehicle,stopped:false});
    trim(open,KEEP_OPEN);
    counts.written++;
    keepRecord(decision);
    tell();
  }
  /** @param {{entry:Entry,machine:string}} known @param {{seconds:number|null,energy:number|null,error:{seconds:number,energy:number}|null,why:UntaughtReason|null}} end */
  function close(known,{seconds,energy,error,why}){
    const answer=minimac()?.answerOf(known.entry.decision.order,known.machine)??null;
    const stated=answer?.stated?keptStated(answer.stated,answer.minimac??null):null;
    /** @type {ReturnType<typeof outcomeRecord>} */
    let outcome;
    try{outcome=outcomeRecord({id:known.entry.decision.id,seconds,energy,error,taught:why===null,why,stated});}
    catch{counts.refused++;tell();return;}
    known.entry.outcome=outcome;
    keepRecord(outcome);
    tell();
  }
  /** @param {unknown} trip */
  function ended(trip){
    if(!isRecord(trip)||typeof trip.id!=="string"||!isRecord(trip.job)||typeof trip.job.id!=="string")return;
    const job=trip.job.id,known=takeOpen(job,trip.id);
    if(!known)return;
    const answer=minimac()?.answerOf(job,known.machine)??null;
    const why=untaught(trip,answer,known.stopped),delivered=trip.outcome==="delivered";
    const seconds=delivered&&finite(trip.seconds)?trip.seconds:null,energy=delivered&&finite(trip.energy)?trip.energy:null;
    const error=missOf(answer,seconds,energy),id=known.entry.decision.id;
    const view=minimac();
    if(why!==null&&!view?.replyOf){close(known,{seconds,energy,error,why});return;}
    settling.set(id,known);
    if(why!==null){
      Promise.resolve().then(()=>view?.replyOf?.(job,known.machine)??null).then(()=>{
        if(settling.get(id)!==known)return;
        settling.delete(id);
        close(known,{seconds,energy,error,why});
      });
      return;
    }
    Promise.resolve().then(()=>minimac()?.lessonOf(job,known.machine)).then(kept=>kept===true,()=>false).then(kept=>{
      if(settling.get(id)!==known)return;
      settling.delete(id);
      close(known,{seconds,energy,error,why:kept?null:"lesson not kept"});
    });
  }
  /** @param {string} job @param {unknown} vehicle */
  function takeOpen(job,vehicle){
    const known=open.get(job);
    if(!known||known.machine!==vehicle)return null;
    open.delete(job);
    return known;
  }
  /** @param {string} job @param {Record<string,unknown>} event */
  function arrived(job,event){
    if(!finite(event.at))return;
    const known=takeOpen(job,event.vehicle);
    if(known)close(known,{seconds:Math.max(0,event.at-known.entry.decision.t),energy:finite(event.energy)?event.energy:null,error:null,why:"placed by hand"});
  }
  /** @param {string} job @param {Record<string,unknown>} event */
  function endedWithoutTime(job,event){
    const why=UNTIMED_ENDS.get(event.type),known=why?takeOpen(job,event.vehicle):null;
    if(known&&why)close(known,{seconds:null,energy:null,error:null,why});
  }
  return {
    /** @param {string} key @param {Surroundings} surroundings */
    use(key,surroundings){
      if(place!==null)visit=renew();
      place=key;around=surroundings;
      orders.clear();dispatches.clear();offers.clear();open.clear();
      entries=new Map();
      tell();
    },
    /** @param {Record<string,unknown>} row */
    dispatched(row){
      if(place===null||typeof row.id!=="string")return;
      dispatches.set(row.id,row);
      trim(dispatches,KEEP_OPEN);
    },
    /** @param {Record<string,unknown>} event */
    booked(event){
      if(place===null||typeof event.id!=="string")return;
      if(event.type==="order"){
        orders.set(event.id,{from:isSpot(event.from)?event.from:null,to:isSpot(event.to)?event.to:null,fromName:placeLabel(event.from),toName:placeLabel(event.to),due:finite(event.due)?event.due:null});
        trim(orders,KEEP_OPEN);
        return;
      }
      if(event.type==="assigned"&&typeof event.vehicle==="string"&&finite(event.at))decide(event.id,event.vehicle,event.at);
      else if(event.type==="arrived")arrived(event.id,event);
      else endedWithoutTime(event.id,event);
    },
    ended,
    halted(){
      for(const known of open.values())known.stopped=true;
    },
    /** @param {{onTrip:(listener:(trip:unknown)=>void)=>()=>void}} fleet */
    follow(fleet){
      leave();
      leave=fleet.onTrip(trip=>{try{ended(trip);}catch{}});
    },
    /** @param {string} id @returns {Answer|null} */
    answer(id){
      const known=Array.from(open.values()).find(item=>item.entry.decision.id===id);
      return known?minimac()?.answerOf(known.entry.decision.order,known.machine)??null:null;
    },
    /** @param {string} id */
    waiting:id=>settling.has(id)||Array.from(open.values()).some(known=>known.entry.decision.id===id),
    /** @param {number} limit @returns {Entry[]} */
    latest:limit=>Array.from(entries.values()).reverse().slice(0,limit),
    /** @param {string} id @returns {Entry|null} */
    entry:id=>entries.get(id)??null,
    /** @param {string} order @param {string} machine @returns {Entry|null} */
    find(order,machine){
      const found=Array.from(entries.values()).reverse().find(entry=>entry.decision.order===order&&entry.decision.machine===machine);
      return found??null;
    },
    /** @param {()=>void} listener */
    subscribe(listener){
      listeners.add(listener);
      return ()=>{listeners.delete(listener);};
    },
    state:()=>({...counts})
  };
}

/** @param {number} lessons @returns {Made} */
export function madeNow(lessons){
  return {model:manifestHash,lessons,learner:LEARNER_VERSION,physics:PHYSICS_VERSION,planner:QUOTE_VERSION,seed:null};
}

/** @type {readonly string[]} */
const COPY_FAILURES=Object.freeze([COPY_STOPPED.full,COPY_STOPPED.refused]);

/**
 * @param {{factory:IDBFactory|undefined,origin:string,minimac:()=>MiniMacView|null,lessons:()=>number,fetch?:import("./thoughts.js").Fetcher,later?:(run:()=>void,ms:number)=>unknown,onKept?:()=>void}} options
 */
export function startDecisions({factory,origin,minimac,lessons,fetch,later,onKept=()=>{}}){
  const store=thoughtStore({backend:indexedBackend(factory),onChange:onKept,...(later?{later}:{})});
  const copier=createCopier({source:store,origin,...(fetch?{fetch}:{}),...(later?{later}:{})});
  /** @type {Keeping} */
  const keeping={add:record=>store.add(record).then(result=>{copier.nudge();return result;})};
  const keeper=createDecisionKeeper({store:keeping,visit:newVisit(),made:()=>madeNow(Math.max(0,Math.floor(lessons()))),minimac});
  copier.nudge();
  return {
    keeper,store,copier,
    /** @returns {string|null} */
    failure(){
      const stopped=copier.state().stopped;
      if(stopped&&COPY_FAILURES.includes(stopped))return stopped;
      return store.state().unkept;
    }
  };
}
