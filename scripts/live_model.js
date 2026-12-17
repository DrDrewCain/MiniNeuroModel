// @ts-check
import {offerFacts,TEMPLATE_VERSION} from "./offer_facts.js";
import {manifestHash} from "./minimac_web.js";
import {VERSION as PHYSICS_VERSION} from "./ledger.js";
import {teaches} from "./policy.js";
import {JOINED} from "./live_learner.js";
import {shownNumber} from "./stated_number.js";
import {tripLines,lastLine} from "./number_words.js";
import {QUOTE_VERSION} from "./dispatch.js";
/** @typedef {import("./live_learner.js").Estimate} Estimate */
/** @typedef {import("./fleet_inference.js").Hidden} Hidden */
/** @typedef {import("./stated_number.js").Stated} Stated */
/** @typedef {import("./stated_number.js").Shown} Shown */
/** @typedef {import("./number_words.js").Reading} Reading */
/** @typedef {{heard:boolean,reading:Reading,expected:Estimate|null|undefined,stated:Stated|null,minimac:Estimate|null}} Answer */
/** @typedef {import("./offer_facts.js").Route} Route */
/** @typedef {import("./live_learner.js").Scored} Scored */
/** @typedef {{lessons:number,taught:Record<string,number>,errors:Record<string,{seconds:{paired:number,mean:number|null,quote:number|null},energy:{paired:number,mean:number|null,quote:number|null}}>,recent:Scored[]}} Standing */
/** @typedef {import("./fleet_inference.js").Refused} Refused */
/** @typedef {{status:()=>{state:string},hidden:(texts:string[])=>Promise<Hidden|Refused|null>}} ModelClient */
/** @typedef {{x:number,z:number}} Spot */
/** @typedef {{from:Spot,to:Spot,due:number}} Booked */
/** @typedef {{job:string,key:string,machine:string,kind:string,text:string,at:number,ends:number,place:string}} Waiting */
/** @typedef {{key:string,machine:string,kind:string,quote:Estimate,stopped:boolean}} Open */
/** @typedef {{windSpeed?:number|null,windToward?:number[]|null,temperature?:number|null,rain?:number|null}} Air */
/** @typedef {{kindOf:(id:string)=>string|null,air:()=>Air|null,scale:number}} Surroundings */

export const MINIMAC_HEAD="hidden B",RAW_HEAD="raw B";
export const HEADS=Object.freeze({
  [MINIMAC_HEAD]:Object.freeze({physics:PHYSICS_VERSION,model:manifestHash,template:TEMPLATE_VERSION,planner:QUOTE_VERSION}),
  [RAW_HEAD]:Object.freeze({physics:PHYSICS_VERSION,template:TEMPLATE_VERSION,planner:QUOTE_VERSION})
});
export const BLEND=Object.freeze({hidden:MINIMAC_HEAD,raw:RAW_HEAD});
export const QUOTE=Object.freeze({physics:PHYSICS_VERSION,quote:QUOTE_VERSION});
export const LINE_LIMIT=24,OPEN_LIMIT=400,LESSON_WAIT_MS=10000;

/** @param {unknown} v @returns {v is Record<string,unknown>} */
const isRecord=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
/** @param {unknown} v @returns {v is number} */
const finite=v=>typeof v==="number"&&Number.isFinite(v);
/** @param {unknown} v @returns {v is Spot} */
const isSpot=v=>isRecord(v)&&finite(v.x)&&finite(v.z);
/** @param {unknown} v @returns {v is Estimate} */
const isEstimate=v=>isRecord(v)&&finite(v.seconds)&&finite(v.energy);
/** @param {unknown} v @returns {v is Stated} */
const isStated=v=>isRecord(v)&&isRecord(v.seconds)&&isRecord(v.energy)&&typeof v.seconds.by==="string"&&typeof v.energy.by==="string";
/** @param {unknown} v @returns {v is Standing} */
const isStanding=v=>isRecord(v)&&finite(v.lessons)&&isRecord(v.taught)&&isRecord(v.errors)&&Array.isArray(v.recent);

/** @param {unknown} taught */
const taughtBy=taught=>isRecord(taught)&&finite(taught[MINIMAC_HEAD])?taught[MINIMAC_HEAD]:0;

/** @param {()=>void} fn @param {number} ms */
const afterDelay=(fn,ms)=>{const timer=setTimeout(fn,ms);return ()=>clearTimeout(timer);};

/** @param {{worker?:()=>Worker,onChange?:()=>void,wait?:(fn:()=>void,ms:number)=>()=>void}} [options] */
export function startLearner({worker=()=>new Worker("/learner_worker.js",{type:"module"}),onChange=()=>{},wait=afterDelay}={}){
  const state={place:/** @type {string|null} */(null),ready:false,lessons:0,saved:0,unkept:/** @type {string|null} */(null),failed:/** @type {string|null} */(null),restarts:0};
  /** @type {Map<string,Standing>} */
  let kinds=new Map();
  /** @type {Map<string,Standing>} */
  let machines=new Map();
  /** @type {Map<string,Map<string,Estimate|null>>} */
  const expected=new Map();
  /** @type {Map<string,Stated>} */
  const stated=new Map();
  const live=new Set();
  /** @type {Map<string,{place:string|null,settle:(kept:boolean)=>void,scored:(stated:Stated,joined:Estimate|null)=>void}>} */
  const lessons=new Map();
  /** @type {Map<string,{scored:(stated:Stated,joined:Estimate|null)=>void,done:()=>void}>} */
  const drops=new Map();
  /** @type {string|null} */
  let saving=null;
  /** @type {Map<unknown,number>} */
  const taughtIn=new Map();
  /** @param {unknown} place @param {unknown} job */
  const lessonKey=(place,job)=>JSON.stringify([place,job]);
  /** @type {Worker|null} */
  let service=null;
  const tell=()=>{try{onChange();}catch{}};
  /** @param {string|null} key @param {boolean} kept */
  function settle(key,kept){
    const lesson=key===null?undefined:lessons.get(key);
    if(key===null||!lesson)return;
    lessons.delete(key);
    if(saving===key)saving=null;
    lesson.settle(kept);
  }
  /** @param {string} key */
  function endDrop(key){
    const entry=drops.get(key);
    if(!entry)return;
    drops.delete(key);
    entry.done();
  }
  const loseAll=()=>{for(const key of [...lessons.keys()])settle(key,false);for(const key of [...drops.keys()])endDrop(key);};
  /** @param {Record<string,unknown>} data */
  function confirm(data){
    const before=taughtIn.get(data.place)??0;
    if(data.type==="used"||data.type==="scored")taughtIn.set(data.place,taughtBy(data.taught));
    const key=data.type==="scored"&&typeof data.job==="string"?lessonKey(data.place,data.job):saving;
    const lesson=key===null?undefined:lessons.get(key);
    if(key===null||!lesson||lesson.place!==data.place)return;
    if(data.type==="saved")settle(key,true);
    if(data.type==="unkept")settle(key,false);
    if(data.type!=="scored")return;
    if(isStated(data.stated))lesson.scored(data.stated,isEstimate(data.joined)?data.joined:null);
    const learned=taughtBy(data.taught)>before,unkept=data.place===state.place&&state.unkept!==null;
    if(learned&&!unkept)saving=key;
    else settle(key,false);
  }
  /** @param {Record<string,unknown>} message */
  const send=message=>{service?.postMessage(message);};
  /** @param {Record<string,unknown>} entries @param {Map<string,Standing>} into */
  const fill=(entries,into)=>{for(const [key,value] of Object.entries(entries))if(isStanding(value))into.set(key,value);};
  /** @param {string} job @param {string} head @param {unknown} estimate */
  function expect(job,head,estimate){
    if(!live.has(job))return;
    const known=expected.get(job)??new Map();
    known.set(head,isEstimate(estimate)?estimate:null);
    expected.set(job,known);
  }
  /** @param {Record<string,unknown>} data */
  function heard(data){
    if(data.type==="failed"){state.failed=typeof data.reason==="string"?data.reason:"the learner failed";loseAll();tell();return;}
    confirm(data);
    if(data.type==="dropped"&&typeof data.job==="string"){
      const key=lessonKey(data.place,data.job),entry=drops.get(key);
      if(entry&&isStated(data.stated))entry.scored(data.stated,isEstimate(data.joined)?data.joined:null);
      endDrop(key);
    }
    if(data.place!==state.place)return;
    if(data.type==="used"){
      state.ready=true;state.lessons=taughtBy(data.taught);state.saved=state.lessons;state.unkept=typeof data.unkept==="string"?data.unkept:null;
      kinds=new Map();machines=new Map();
      if(isRecord(data.kinds))fill(data.kinds,kinds);
      if(isRecord(data.machines))fill(data.machines,machines);
    }
    if(data.type==="expected"&&typeof data.job==="string"&&isRecord(data.expected)){expect(data.job,RAW_HEAD,data.expected[RAW_HEAD]);expect(data.job,JOINED,data.expected[JOINED]);}
    if(data.type==="heard"&&typeof data.job==="string"&&typeof data.head==="string"){expect(data.job,data.head,data.estimate);if(isEstimate(data.joined))expect(data.job,JOINED,data.joined);}
    if((data.type==="expected"||data.type==="heard")&&typeof data.job==="string"&&live.has(data.job)&&isStated(data.stated))stated.set(data.job,data.stated);
    if(data.type==="scored"&&typeof data.kind==="string"&&typeof data.machine==="string"){
      if(isStanding(data.kindStatus))kinds.set(data.kind,data.kindStatus);
      if(isStanding(data.machineStatus))machines.set(data.machine,data.machineStatus);
      state.lessons=taughtBy(data.taught);
    }
    if(data.type==="saved")state.saved=taughtBy(data.taught);
    if(data.type==="unkept"&&typeof data.reason==="string")state.unkept=data.reason;
    tell();
  }
  function launch(){
    try{
      const made=worker();
      service=made;
      made.onmessage=({data})=>{if(service===made&&isRecord(data))heard(data);};
      made.onerror=()=>{
        if(service!==made)return;
        made.terminate();service=null;state.restarts++;state.ready=false;live.clear();loseAll();
        if(state.restarts>3){state.failed="the learner stopped";tell();return;}
        launch();
        if(state.place)send({type:"use",place:state.place,heads:HEADS,quote:QUOTE,blend:BLEND});
        tell();
      };
    }catch{state.failed="this browser cannot start the learner";}
  }
  launch();
  return {
    /** @param {string} place */
    use(place){state.place=place;state.ready=false;kinds=new Map();machines=new Map();expected.clear();stated.clear();live.clear();send({type:"use",place,heads:HEADS,quote:QUOTE,blend:BLEND});tell();},
    /** @param {{job:string,kind:string,machine:string,t:number,quote:Estimate,inputs:Record<string,number[]>,reads:boolean}} offered */
    offer(offered){live.add(offered.job);send({type:"offer",place:state.place,...offered});},
    /** @param {string} job @param {Float32Array} vector */
    hear(job,vector){send({type:"hear",place:state.place,job,head:MINIMAC_HEAD,vector});},
    /** @param {string} job @param {{kind:string,machine:string,outcome:Estimate,teaches:boolean}} done @param {(stated:Stated,joined:Estimate|null)=>void} [scored] @returns {Promise<boolean>} */
    deliver(job,done,scored=()=>{}){
      const offered=live.has(job);
      expected.delete(job);live.delete(job);stated.delete(job);
      if(!service||!done.teaches||!offered){send({type:"deliver",place:state.place,job,...done});return Promise.resolve(false);}
      const key=lessonKey(state.place,job);
      /** @type {Promise<boolean>} */
      const kept=new Promise(resolve=>{
        const stop=wait(()=>settle(key,false),LESSON_WAIT_MS);
        lessons.set(key,{place:state.place,settle:value=>{stop();resolve(value);},scored});
      });
      send({type:"deliver",place:state.place,job,...done});
      return kept;
    },
    /** @param {string} job */
    /** @param {string} job @param {(stated:Stated,joined:Estimate|null)=>void} [scored] @returns {Promise<void>|null} */
    drop(job,scored){
      expected.delete(job);live.delete(job);stated.delete(job);
      const key=lessonKey(state.place,job);
      /** @type {Promise<void>|null} */
      const reply=scored&&service?new Promise(resolve=>{
        const stop=wait(()=>endDrop(key),LESSON_WAIT_MS);
        drops.set(key,{scored,done:()=>{stop();resolve();}});
      }):null;
      send({type:"drop",place:state.place,job});
      return reply;
    },
    /** @param {string} job @param {string} [head] */
    expected:(job,head=MINIMAC_HEAD)=>expected.get(job)?.get(head),
    /** @param {string} job @returns {Stated|null} */
    stated:job=>stated.get(job)??null,
    /** @param {string} kind */
    kind:kind=>kinds.get(kind)??null,
    /** @param {string} machine */
    machine:machine=>machines.get(machine)??null,
    state:()=>({...state})
  };
}

/** @typedef {ReturnType<typeof startLearner>} LearnerClient */

/** @param {unknown} v */
const metresOr0=v=>finite(v)?v:0;
/** @param {unknown} quote @returns {Route|null} */
function routeOf(quote){
  if(!isRecord(quote))return null;
  return {toPickup:metresOr0(quote.pickup),toDrop:metresOr0(quote.drop),climb:metresOr0(quote.climb),crossings:metresOr0(quote.crossings)};
}

/** @param {Record<string,unknown>} row @param {Booked} order @param {number} t @param {Surroundings} around */
export function offerFor(row,order,t,around){
  const machine=row.vehicle,bid=row.bid,from=row.from;
  if(typeof machine!=="string"||!isRecord(bid)||!Array.isArray(from)||!finite(from[0])||!finite(from[2]))return null;
  if(!finite(bid.seconds)||!finite(bid.energy)||!finite(bid.payload)||!finite(bid.charge))return null;
  const kind=around.kindOf(machine);
  if(!kind)return null;
  const route=routeOf(row.quote);
  if(!route)return null;
  const facts=offerFacts({kind,from:{x:from[0],z:from[2]},pickup:order.from,drop:order.to,kg:bid.payload,charge:bid.charge,air:around.air(),t,due:order.due,route},around.scale);
  if(!facts.b||!facts.textB)return null;
  return {machine,kind,facts,quote:{seconds:bid.seconds,energy:bid.energy}};
}

/**
 * @param {{model:ModelClient,learner:LearnerClient,now?:()=>number,lineLimit?:number,rate?:number,onChange?:()=>void}} options
 */
export function createLiveModel({model,learner,now=()=>performance.now(),lineLimit=LINE_LIMIT,rate=1,onChange=()=>{}}){
  let speed=rate>0?rate:1;
  /** @type {string|null} */
  let place=null;
  /** @type {Surroundings} */
  let around={kindOf:()=>null,air:()=>null,scale:1};
  /** @type {Waiting[]} */
  let line=[];
  /** @type {{item:Waiting,late:boolean,withdrawn:boolean}|null} */
  let passing=null;
  let passMs=1000;
  /** @type {{job:string,machine:string}|null} */
  let lastAnswered=null;
  const counts={offered:0,answered:0,late:0,leftOut:0,refused:0,withdrawn:0};
  /** @type {Map<string,Booked>} */
  const orders=new Map();
  /** @type {Map<string,Record<string,unknown>>} */
  const dispatches=new Map();
  /** @type {Map<string,Open>} */
  const open=new Map();
  /** @type {Map<string,number>} */
  const offers=new Map();
  /** @type {Map<string,string>} */
  const current=new Map();
  /** @type {Map<string,{took:number,shown:Shown|null}>} */
  const last=new Map();
  /** @type {Map<string,string>} */
  const kinds=new Map();
  const heard=new Set();
  /** @type {Map<string,{machine:string,heard:boolean,expected:Estimate|null|undefined,stated:Stated|null,minimac:Estimate|null,kept:Promise<boolean>,reply:Promise<void>|null}>} */
  const finished=new Map();
  const tell=()=>{try{onChange();}catch{}};
  /** @template K,V @param {Map<K,V>} map @param {number} limit */
  const trim=(map,limit)=>{while(map.size>limit){const first=map.keys().next();if(first.done)break;map.delete(first.value);}};
  /** @param {string} key */
  const ownOf=key=>learner.expected(key,JOINED)??null;
  const able=()=>{const state=model.status().state;return state==="ready"||state==="loading"||state==="restarting";};
  /** @param {string} key @returns {Reading} */
  const readingOf=key=>{
    if(heard.has(key))return "reading";
    if(!able())return "off";
    if(passing?.item.key===key)return "reading";
    if(!line.some(item=>item.key===key))return "never";
    return model.status().state==="ready"?"reading":"waiting";
  };

  /** @param {string} key @param {Surroundings} surroundings */
  function use(key,surroundings){
    counts.leftOut+=line.length;
    line=[];
    if(passing)passing.late=true;
    orders.clear();dispatches.clear();open.clear();offers.clear();current.clear();last.clear();heard.clear();finished.clear();
    place=key;around=surroundings;
    learner.use(key);
    tell();
  }
  /** @param {Record<string,unknown>} event */
  function booked(event){
    if(place===null||typeof event.id!=="string")return;
    if(event.type==="order"&&isSpot(event.from)&&isSpot(event.to)&&finite(event.due)){
      orders.set(event.id,{from:event.from,to:event.to,due:event.due});
      trim(orders,OPEN_LIMIT);
      return;
    }
    if(event.type!=="assigned"||!finite(event.at))return;
    const row=dispatches.get(event.id),order=orders.get(event.id);
    dispatches.delete(event.id);
    if(row&&order)offered(event.id,row,order,event.at);
  }
  /** @param {Record<string,unknown>} row */
  function dispatched(row){
    if(place===null||typeof row.id!=="string")return;
    dispatches.set(row.id,row);
    trim(dispatches,OPEN_LIMIT);
  }
  /** @param {string} job */
  function withdraw(job){
    const before=open.get(job);
    if(!before)return;
    open.delete(job);
    heard.delete(before.key);
    learner.drop(before.key);
    if(current.get(before.machine)===job)current.delete(before.machine);
    const kept=line.filter(item=>item.key!==before.key);
    counts.withdrawn+=line.length-kept.length;
    line=kept;
    if(passing?.item.key===before.key)passing.withdrawn=true;
  }
  /** @param {string} job @param {Open} known */
  function opened(job,known){
    open.set(job,known);
    while(open.size>OPEN_LIMIT){const first=open.keys().next();if(first.done)break;withdraw(first.value);}
  }
  /** @param {string} job @param {Record<string,unknown>} row @param {Booked} order @param {number} t */
  function offered(job,row,order,t){
    const here=place;
    const made=here===null?null:offerFor(row,order,t,around);
    if(!made||here===null)return;
    const {machine,kind,facts,quote}=made;
    withdraw(job);
    const number=(offers.get(job)??0)+1,key=job+"#"+number;
    offers.delete(job);offers.set(job,number);
    trim(offers,OPEN_LIMIT);
    counts.offered++;
    kinds.set(machine,kind);
    opened(job,{key,machine,kind,quote,stopped:false});
    current.set(machine,job);
    const reads=able();
    learner.offer({job:key,kind,machine,t,quote,inputs:{[RAW_HEAD]:facts.b},reads});
    if(reads)line.push({job,key,machine,kind,text:facts.textB,at:now(),ends:now()+1000*quote.seconds/speed,place:here});
    if(line.length>lineLimit){line.shift();counts.leftOut++;}
    pump();
    tell();
  }
  /** @returns {Waiting|null} */
  function choose(){
    if(!line.length)return null;
    const soon=now()+passMs;
    let pick=line.length-1;
    for(let i=line.length-1;i>=0;i--)if(line[i].ends>soon){pick=i;break;}
    const [item]=line.splice(pick,1);
    return item??null;
  }
  function pump(){
    if(passing||model.status().state!=="ready")return;
    const item=choose();
    if(!item)return;
    const began=now(),run={item,late:false,withdrawn:false};
    passing=run;
    model.hidden([item.text]).then(reply=>{
      passing=null;
      const still=open.get(item.job)?.key===item.key&&item.place===place;
      if(run.withdrawn)counts.withdrawn++;
      else if(!reply){
        if(!run.late&&still)line.push(item);
        else counts.late++;
      }else if("refused" in reply)counts.refused++;
      else if(run.late||!still)counts.late++;
      else{
        const vector=reply.hidden[0];
        if(vector){counts.answered++;passMs=now()-began;lastAnswered={job:item.job,machine:item.machine};heard.add(item.key);learner.hear(item.key,vector);}
        else counts.refused++;
      }
      tell();
      pump();
    },()=>{passing=null;tell();});
  }
  /** @param {unknown} report */
  function delivered(report){
    if(!isRecord(report)||typeof report.id!=="string"||!isRecord(report.job)||typeof report.job.id!=="string")return;
    const job=report.job.id,known=open.get(job);
    if(!known||known.machine!==report.id)return;
    open.delete(job);
    if(current.get(known.machine)===job)current.delete(known.machine);
    const waiting=line.findIndex(item=>item.key===known.key);
    if(waiting>=0){line.splice(waiting,1);counts.late++;}
    if(passing?.item.key===known.key)passing.late=true;
    const seconds=report.seconds,energy=report.energy,expected=learner.expected(known.key),wasHeard=heard.has(known.key);
    const stated=learner.stated(known.key),minimac=ownOf(known.key),shown=shownNumber({answer:{stated,minimac},ended:true});
    heard.delete(known.key);
    const said=report.outcome==="delivered"&&finite(seconds)?{took:seconds,shown}:null;
    if(said)last.set(known.machine,said);
    const lesson=teaches(report)&&!known.stopped&&finite(seconds)&&finite(energy);
    /** @param {Stated} scored @param {Estimate|null} joined */
    const asScored=(scored,joined)=>{
      const done=finished.get(job);
      if(done?.kept===kept){done.stated=scored;done.minimac=joined;}
      if(said&&last.get(known.machine)===said)said.shown=shownNumber({answer:{stated:scored,minimac:joined},ended:true});
      tell();
    };
    const after=stated&&wasHeard?asScored:undefined;
    const kept=lesson?learner.deliver(known.key,{kind:known.kind,machine:known.machine,outcome:{seconds,energy},teaches:true},after):Promise.resolve(false);
    const reply=lesson?null:learner.drop(known.key,after);
    finished.set(job,{machine:known.machine,heard:wasHeard,expected,stated,minimac,kept,reply});
    trim(finished,OPEN_LIMIT);
    tell();
  }
  /** @param {string} job @param {string} machine @returns {Promise<void>|null} */
  function replyOf(job,machine){
    const done=finished.get(job);
    return done&&done.machine===machine?done.reply:null;
  }
  /** @param {string} job @param {string} machine @returns {Promise<boolean>|null} */
  function lessonOf(job,machine){
    const done=finished.get(job);
    return done&&done.machine===machine?done.kept:null;
  }
  /** @param {string} job @param {string} machine @returns {Answer|null} */
  function answerOf(job,machine){
    const known=open.get(job);
    if(known)return known.machine===machine?{heard:heard.has(known.key),reading:readingOf(known.key),expected:learner.expected(known.key),stated:learner.stated(known.key),minimac:ownOf(known.key)}:null;
    const done=finished.get(job);
    return done&&done.machine===machine?{heard:done.heard,reading:"never",expected:done.expected,stated:done.stated,minimac:done.minimac}:null;
  }
  /** @param {number} next */
  function setRate(next){
    if(!(next>0)||next===speed)return;
    const t=now();
    for(const item of line)item.ends=t+(item.ends-t)*speed/next;
    speed=next;
  }
  function halted(){
    for(const known of open.values())known.stopped=true;
    tell();
  }
  let leave=()=>{};
  /** @param {{onTrip:(listener:(trip:unknown)=>void)=>()=>void}} fleet */
  function follow(fleet){
    leave();
    leave=fleet.onTrip(trip=>{try{delivered(trip);}catch{}});
  }
  /** @param {string} machine @returns {string[]} */
  function lines(machine){
    const kind=kinds.get(machine)??around.kindOf(machine);
    const shown=learner.state();
    const out=[];
    const job=current.get(machine),known=job?open.get(job):undefined;
    if(known)out.push(...tripLines(shownNumber({answer:{stated:learner.stated(known.key),minimac:ownOf(known.key)}}),known.quote.seconds,able()?readingOf(known.key):"off"));
    const done=last.get(machine),lastSaid=done?lastLine(done.took,done.shown):null;
    if(lastSaid)out.push(lastSaid);
    if(!able())return out;
    const standing=kind?learner.kind(kind):null,own=learner.machine(machine),taught=standing?.taught[MINIMAC_HEAD]??0;
    if(!kind||!standing||!taught)out.push("No "+(kind??"delivery")+" delivery has taught MiniMac yet"+(shown.ready?"":" · its lessons are loading"));
    else{
      const mine=own?.taught[MINIMAC_HEAD]??0;
      const whose=!mine?"none by "+machine+" yet":taught===1?"it was "+machine+"'s own":mine+(mine===1?" was ":" were ")+machine+"'s own";
      out.push("Learned from "+taught+" "+kind+(taught===1?" delivery":" deliveries")+", shared by all "+kind+"s · "+whose);
    }
    if(shown.unkept)out.push("Lessons are kept for this visit only · "+shown.unkept);
    if(shown.failed)out.push("Learning stopped · "+shown.failed);
    if(counts.late)out.push(counts.answered+" of "+counts.offered+" orders answered · "+counts.late+(counts.late===1?" was":" were")+" delivered before MiniMac had read "+(counts.late===1?"it":"them"));
    return out;
  }
  function summary(){
    const shown=learner.state();
    return {place,...counts,waiting:line.length,passing:passing!==null,passMs,lastAnswered,lessons:shown.lessons,saved:shown.saved,ready:shown.ready,unkept:shown.unkept,failed:shown.failed};
  }
  return {use,booked,dispatched,delivered,halted,follow,pump,lines,summary,answerOf,lessonOf,replyOf,setRate};
}
