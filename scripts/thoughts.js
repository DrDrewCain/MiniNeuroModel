// @ts-check
export const THOUGHT_FORMAT="minimac-thought",THOUGHT_VERSION=1,OUTCOME_VERSION=2;
export const ANSWERS=Object.freeze(["expected","no lessons yet","none"]);
export const DECIDERS=Object.freeze(["minimac","planner"]);
export const PLANNER_REASONS=Object.freeze(["not earned yet","out of time","model not ready"]);
export const UNTAUGHT_REASONS=Object.freeze(/** @type {const} */([
  "not delivered",
  "not the first offer",
  "placed by hand",
  "fleet stopped",
  "not measured",
  "not read",
  "called off",
  "given back",
  "lesson not kept",
  "waited for wind or charge",
  "waited for the planner",
]));
/** @type {readonly Rule[]} */
export const RULES=Object.freeze(["typed weights","soonest","frugal","ground first","expected frugal"]);
/** @type {readonly Limit[]} */
export const RULED_OUT=Object.freeze(["payload","parcel","route","charge","wind"]);
/** @type {readonly Limit[]} */
const UNROUTED=Object.freeze(["payload","parcel","route"]);
export const LIMITS=Object.freeze({text:2000,label:64,name:80,steps:16,magnitude:1e12,record:32768,request:98304,batch:32});

/** @typedef {{seconds:number,energy:number}} Estimate */
/** @typedef {{seconds:number,energy:number,count:number}} Lately */
/** @typedef {"expected"|"no lessons yet"|"none"} Answer */
/** @typedef {"payload"|"parcel"|"route"|"charge"|"wind"} Limit */
/** @typedef {"typed weights"|"soonest"|"frugal"|"ground first"|"expected frugal"} Rule */
/** @typedef {{option:string,kind:string,quote:Estimate|null,score:number|null,wh:number|null,late:boolean|null,ruled:Limit|null}} Planned */
/** @typedef {{option:string,kind:string,answer:Answer,expected:Estimate|null,lately:Lately|null,quote:Estimate|null,score:number|null,wh:number|null,late:boolean|null,ruled:Limit|null}} Step */
/** @typedef {{vehicle:string,kind:string,value:number|null,cause:string|null,seconds:number|null,energy:number|null,wh:number|null,late:boolean|null}} BidRow */
/** @typedef {{vehicle:string,bids:BidRow[],rule:Rule,busy:number,unseen:number,allowed:number|null}} DispatchRow */
/** @typedef {(option:string)=>{expected:Estimate|null,lately:Lately|null}|undefined} Heard */
/** @typedef {"not earned yet"|"out of time"|"model not ready"} PlannerReason */
/** @typedef {typeof UNTAUGHT_REASONS[number]} UntaughtReason */
/** @typedef {{model:string,lessons:number,learner:number,physics:number,planner:number,seed:number|null}} Made */
/** @typedef {{format:string,version:number,type:"decision",id:string,place:string,from:string|null,to:string|null,machine:string,kind:string,order:string,offer:number,t:number,text:string|null,template:number,steps:Step[],choice:string,by:"minimac"|"planner",why:PlannerReason|null,rule:Rule,busy:number,unseen:number,unlisted:number,allowed:number|null,made:Made}} Decision */
/** @typedef {{count:number,minimac:number,planner:number}} Compared */
/** @typedef {{by:"minimac"|"planner",value:number,planner:number,minimac:number|null,read:boolean,share:number,lately:Compared|null}} StatedSide */
/** @typedef {{seconds:StatedSide,energy:StatedSide}} Stated */
/** @typedef {{format:string,version:number,type:"outcome",id:string,seconds:number|null,energy:number|null,error:Estimate|null,taught:boolean,why:UntaughtReason|null,stated?:Stated|null}} Outcome */
/** @typedef {Decision|Outcome} Thought */
/** @typedef {{visit:string,order:string,offer:number,place:string,from?:string|null,to?:string|null,machine:string,kind:string,t:number,text:string|null,template:number,steps:Step[],choice:string,by:"minimac"|"planner",why:PlannerReason|null,rule:Rule,busy:number,unseen:number,unlisted:number,allowed:number|null,made:Made}} Offered */
/** @typedef {{id:string,seconds:number|null,energy:number|null,error:Estimate|null,taught:boolean,why:UntaughtReason|null,stated?:Stated|null}} Ended */

const NAME=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const VISIT=/^[0-9a-f]{32}$/;
const ID=/^([0-9a-f]{32}):([A-Za-z0-9][A-Za-z0-9_.-]{0,63})#([1-9][0-9]{0,5})$/;
const MODEL=/^[0-9a-f]{64}$/;
const LONE=/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const DECISION_KEYS=Object.freeze(["format","version","type","id","place","from","to","machine","kind","order","offer","t","text","template","steps","choice","by","why","rule","busy","unseen","unlisted","allowed","made"]);
const OUTCOME_KEYS=Object.freeze(["format","version","type","id","seconds","energy","error","taught","why"]);
const OUTCOME_KEYS_2=Object.freeze([...OUTCOME_KEYS,"stated"]);
const STATED_KEYS=Object.freeze(["seconds","energy"]);
const SIDE_KEYS=Object.freeze(["by","value","planner","minimac","read","share","lately"]);
const COMPARED_KEYS=Object.freeze(["count","minimac","planner"]);
const STEP_KEYS=Object.freeze(["option","kind","answer","expected","lately","quote","score","wh","late","ruled"]);
const MADE_KEYS=Object.freeze(["model","lessons","learner","physics","planner","seed"]);

/** @param {unknown} v @returns {v is Record<string,unknown>} */
const isRecord=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
/** @param {unknown} v @param {readonly string[]} keys @returns {v is Record<string,unknown>} */
const hasKeys=(v,keys)=>isRecord(v)&&Object.keys(v).length===keys.length&&keys.every(key=>Object.hasOwn(v,key));
/** @param {unknown} v @returns {v is number} */
const isNumber=v=>typeof v==="number"&&Math.abs(v)<=LIMITS.magnitude;
/** @param {unknown} v @param {number} low @param {number} high @returns {v is number} */
const isWhole=(v,low,high)=>typeof v==="number"&&Number.isInteger(v)&&v>=low&&v<=high;
/** @param {unknown} v @param {number} limit @returns {v is string} */
const isText=(v,limit)=>typeof v==="string"&&v.length>=1&&v.length<=limit&&!LONE.test(v);
/** @param {unknown} v @returns {v is string} */
const isName=v=>typeof v==="string"&&NAME.test(v);
/** @param {unknown} v @param {readonly unknown[]} list */
const isOneOf=(v,list)=>list.includes(v);
/** @param {unknown} v @returns {v is Estimate} */
const isEstimate=v=>hasKeys(v,["seconds","energy"])&&isNumber(v.seconds)&&isNumber(v.energy);
/** @param {unknown} v @returns {v is Lately} */
const isLately=v=>hasKeys(v,["seconds","energy","count"])&&isNumber(v.seconds)&&v.seconds>=0&&isNumber(v.energy)&&v.energy>=0&&isWhole(v.count,1,1e6);

/** @param {Record<string,unknown>} v */
function plannedProblem(v){
  if(v.quote!==null&&!isEstimate(v.quote))return "quote";
  if(v.score!==null&&!isNumber(v.score))return "score";
  if(v.wh!==null&&!isNumber(v.wh))return "wh";
  if(v.late===null?v.quote!==null:typeof v.late!=="boolean"||v.quote===null)return "late";
  if(v.ruled===null)return v.quote===null?"quote":v.score===null?"score":null;
  if(!isOneOf(v.ruled,RULED_OUT))return "ruled";
  if(v.score!==null)return "score";
  if(v.wh!==null)return "wh";
  return isOneOf(v.ruled,UNROUTED)&&v.quote!==null?"quote":null;
}

/** @param {unknown} v */
function stepProblem(v){
  if(!hasKeys(v,STEP_KEYS))return "keys";
  if(!isText(v.option,LIMITS.label))return "option";
  if(!isName(v.kind))return "kind";
  if(!isOneOf(v.answer,ANSWERS))return "answer";
  if(v.answer==="expected"?!isEstimate(v.expected):v.expected!==null)return "expected";
  if(v.lately!==null&&!isLately(v.lately))return "lately";
  return plannedProblem(v);
}

/** @param {unknown} v @returns {v is Step} */
const isStep=v=>stepProblem(v)===null;

/** @param {Record<string,unknown>} v @param {Step[]} steps */
function choiceProblem(v,steps){
  if(new Set(steps.map(step=>step.option)).size!==steps.length)return "steps.option";
  if(v.text===null&&steps.some(step=>step.answer!=="none"))return "text";
  if(!isText(v.choice,LIMITS.label))return "choice";
  if(!steps.some(step=>step.option===v.choice&&step.ruled===null))return "choice";
  if(!isOneOf(v.by,DECIDERS))return "by";
  if(v.by==="minimac"?v.why!==null:!isOneOf(v.why,PLANNER_REASONS))return "why";
  if(!isOneOf(v.rule,RULES)||(v.by==="minimac")!==(v.rule==="expected frugal"))return "rule";
  for(const key of ["busy","unseen","unlisted"])if(!isWhole(v[key],0,1e6))return key;
  if(v.allowed!==null&&!isNumber(v.allowed))return "allowed";
  return null;
}

/** @param {unknown} v */
function madeProblem(v){
  if(!hasKeys(v,MADE_KEYS))return "keys";
  if(typeof v.model!=="string"||!MODEL.test(v.model))return "model";
  if(!isWhole(v.lessons,0,1e9))return "lessons";
  for(const key of ["learner","physics","planner"])if(!isWhole(v[key],0,1e6))return key;
  if(v.seed!==null&&!isWhole(v.seed,0,Number.MAX_SAFE_INTEGER))return "seed";
  return null;
}

/** @param {unknown} id @returns {[string,string]|null} */
function idParts(id){
  const found=typeof id==="string"?ID.exec(id):null;
  return found?[found[2],found[3]]:null;
}

/** @param {Record<string,unknown>} v @param {string} type */
const headProblem=(v,type)=>v.format!==THOUGHT_FORMAT?"format":!(type==="outcome"?v.version===1||v.version===OUTCOME_VERSION:v.version===THOUGHT_VERSION)?"version":v.type!==type?"type":null;

/** @param {unknown} v */
const isCompared=v=>hasKeys(v,COMPARED_KEYS)&&isWhole(v.count,1,1e6)&&isNumber(v.minimac)&&v.minimac>=0&&isNumber(v.planner)&&v.planner>=0;

/** @param {unknown} v */
function sideProblem(v){
  if(!hasKeys(v,SIDE_KEYS))return "keys";
  if(!isOneOf(v.by,DECIDERS))return "by";
  if(!isNumber(v.value)||!isNumber(v.planner))return "value";
  if(v.minimac!==null&&!isNumber(v.minimac))return "minimac";
  if(typeof v.read!=="boolean")return "read";
  if(v.read?v.by==="minimac"&&v.value!==v.minimac:v.minimac!==null)return "minimac";
  if(!isNumber(v.share)||v.share<0||v.share>1)return "share";
  if(v.by==="planner"&&(v.value!==v.planner||v.share!==0))return "planner";
  if(!v.read&&v.share!==0)return "share";
  return v.lately===null||isCompared(v.lately)?null:"lately";
}

/** @param {unknown} v */
function statedProblem(v){
  if(v===null)return null;
  if(!hasKeys(v,STATED_KEYS))return "keys";
  const problem=sideProblem(v.seconds)??sideProblem(v.energy);
  return problem?"stated."+problem:null;
}

/** @param {unknown} v @returns {string|null} */
export function decisionProblem(v){
  if(!hasKeys(v,DECISION_KEYS))return "keys";
  const head=headProblem(v,"decision");
  if(head)return head;
  if(!isName(v.order))return "order";
  if(!isWhole(v.offer,1,999999))return "offer";
  const parts=idParts(v.id);
  if(!parts||parts[0]!==v.order||parts[1]!==String(v.offer))return "id";
  if(!isText(v.place,LIMITS.label))return "place";
  for(const key of ["from","to"])if(v[key]!==null&&!isText(v[key],LIMITS.name))return key;
  if(!isName(v.machine))return "machine";
  if(!isName(v.kind))return "kind";
  if(!isNumber(v.t))return "t";
  if(v.text!==null&&!isText(v.text,LIMITS.text))return "text";
  if(!isWhole(v.template,0,1e6))return "template";
  if(!Array.isArray(v.steps)||v.steps.length<1||v.steps.length>LIMITS.steps)return "steps";
  const step=v.steps.map(stepProblem).find(problem=>problem!==null);
  if(step)return "steps."+step;
  const choice=choiceProblem(v,v.steps.filter(isStep));
  if(choice)return choice;
  const made=madeProblem(v.made);
  return made?"made."+made:null;
}

/** @param {unknown} v @returns {string|null} */
export function outcomeProblem(v){
  if(!isRecord(v)||!hasKeys(v,v.version===OUTCOME_VERSION?OUTCOME_KEYS_2:OUTCOME_KEYS))return "keys";
  const head=headProblem(v,"outcome");
  if(head)return head;
  const stated=v.version===OUTCOME_VERSION?statedProblem(v.stated):null;
  if(stated)return stated;
  if(!idParts(v.id))return "id";
  if(v.seconds!==null&&!isNumber(v.seconds))return "seconds";
  if(v.energy!==null&&!isNumber(v.energy))return "energy";
  if(v.error!==null&&(!isEstimate(v.error)||v.seconds===null||v.energy===null))return "error";
  if(typeof v.taught!=="boolean")return "taught";
  if(v.taught?v.why!==null:!isOneOf(v.why,UNTAUGHT_REASONS))return "why";
  return null;
}

/** @param {unknown} v @returns {v is Thought} */
export function isThought(v){
  if(!isRecord(v))return false;
  const problem=v.type==="decision"?decisionProblem(v):v.type==="outcome"?outcomeProblem(v):"type";
  return problem===null;
}

/** @param {unknown} value */
export function lineBytes(value){
  const text=JSON.stringify(value)??"";
  let size=0;
  for(let i=0;i<text.length;i++)size+=text.charCodeAt(i)>=0x7f?6:1;
  return size;
}

/** @template T @param {T} value @returns {T} */
function frozen(value){
  if(typeof value!=="object"||value===null)return value;
  for(const inner of Object.values(value))frozen(inner);
  return Object.freeze(value);
}

/** @param {{getRandomValues:(bytes:Uint8Array)=>Uint8Array}} [source] */
export function newVisit(source=globalThis.crypto){
  const bytes=source.getRandomValues(new Uint8Array(16));
  return Array.from(bytes,byte=>byte.toString(16).padStart(2,"0")).join("");
}

/** @param {string} visit @param {string} order @param {number} offer */
export const thoughtId=(visit,order,offer)=>visit+":"+order+"#"+offer;

/** @param {Planned} planned @param {Estimate|null|undefined} expected @param {Lately|null} [lately] @returns {Step} */
export function stepOf({option,kind,quote,score,wh,late,ruled},expected,lately=null){
  const answer=expected===undefined?"none":expected===null?"no lessons yet":"expected";
  return {option,kind,answer,expected:expected?{seconds:expected.seconds,energy:expected.energy}:null,lately:lately?{seconds:lately.seconds,energy:lately.energy,count:lately.count}:null,
    quote:quote?{seconds:quote.seconds,energy:quote.energy}:null,score,wh,late,ruled};
}

/** @param {BidRow} row @returns {Planned} */
export function plannedOf(row){
  const quote=row.seconds!==null&&row.energy!==null?{seconds:row.seconds,energy:row.energy}:null;
  return {option:row.vehicle,kind:row.kind,quote,score:row.value,wh:row.wh,late:quote===null?null:row.late,ruled:RULED_OUT.find(limit=>limit===row.cause)??null};
}

/** @template {{kind:string,score:number|null,ruled:Limit|null}} P @param {readonly P[]} plans @returns {P[]} */
export function championsOf(plans){
  /** @type {Map<string,{plan:P,score:number}>} */
  const best=new Map();
  for(const plan of plans){
    if(plan.ruled!==null||plan.score===null)continue;
    const held=best.get(plan.kind);
    if(!held||plan.score<held.score)best.set(plan.kind,{plan,score:plan.score});
  }
  return Array.from(best.values(),held=>held.plan);
}

/** @template {Planned} P @param {readonly P[]} plans @param {(plan:P)=>number|null} measure @returns {P|null} */
function lowest(plans,measure){
  let best=null,most=Infinity;
  for(const plan of plans){
    if(plan.ruled!==null)continue;
    const value=measure(plan);
    if(value===null)return null;
    if(value<most){best=plan;most=value;}
  }
  return best;
}

/** @param {Planned} next @param {Planned} best @returns {boolean|null} */
function frugalBetter(next,best){
  if(next.late===null||best.late===null)return null;
  if(next.late!==best.late)return !next.late;
  if(!next.late)return next.wh===null||best.wh===null?null:next.wh<best.wh;
  return next.quote===null||best.quote===null?null:next.quote.seconds<best.quote.seconds;
}

/** @template {Planned} P @param {readonly P[]} champions @returns {P|null} */
function frugalOf(champions){
  let best=champions[0]??null;
  for(const next of champions.slice(1)){
    if(!best)return null;
    const better=frugalBetter(next,best);
    if(better===null)return null;
    if(better)best=next;
  }
  return best;
}

/** @template {Planned} P @param {Rule} rule @param {readonly P[]} plans @returns {P|null} */
export function chosenBy(rule,plans){
  if(rule==="typed weights")return lowest(plans,plan=>plan.score);
  if(rule==="soonest")return lowest(plans,plan=>plan.quote?.seconds??null);
  if(rule==="expected frugal")return null;
  const pick=frugalOf(championsOf(plans));
  if(rule==="ground first"&&pick?.late!==false)return null;
  return pick;
}

/** @param {readonly Planned[]} plans @param {string} chosen @param {Rule} rule @returns {Set<string>} */
function keptOf(plans,chosen,rule){
  if(plans.length<=LIMITS.steps)return new Set(plans.map(plan=>plan.option));
  const mine=plans.filter(plan=>plan.option===chosen);
  const champions=rule==="frugal"||rule==="ground first"?championsOf(plans):[];
  /** @param {Planned} plan */
  const measure=plan=>plan.ruled!==null?null:rule==="soonest"?plan.quote?.seconds??null:plan.score;
  const target=mine.length?measure(mine[0]):null;
  /** @param {Planned} plan */
  const gap=plan=>{const value=measure(plan);return value===null||target===null?Infinity:Math.abs(value-target);};
  /** @param {Planned} plan */
  const tier=plan=>plan.ruled===null?0:plan.quote?1:2;
  /** @param {number} a @param {number} b */
  const order=(a,b)=>a===b?0:a<b?-1:1;
  const rivals=plans.map((plan,index)=>({plan,index})).sort((a,b)=>order(tier(a.plan),tier(b.plan))||order(gap(a.plan),gap(b.plan))||a.index-b.index);
  const options=[...mine,...champions,...rivals.map(({plan})=>plan)].map(plan=>plan.option);
  return new Set(options.filter((option,index)=>options.indexOf(option)===index).slice(0,LIMITS.steps));
}

/** @param {DispatchRow} dispatch @param {Heard} heard */
export function compared(dispatch,heard){
  const plans=dispatch.bids.map(plannedOf),kept=keptOf(plans,dispatch.vehicle,dispatch.rule);
  const steps=plans.filter(plan=>kept.has(plan.option)).map(plan=>{
    const said=heard(plan.option);
    return stepOf(plan,said?said.expected:undefined,said?said.lately:null);
  });
  return {steps,choice:dispatch.vehicle,rule:dispatch.rule,busy:dispatch.busy,unseen:dispatch.unseen,unlisted:plans.length-steps.length,allowed:dispatch.allowed};
}

/** @param {Offered} offered @returns {Readonly<Decision>} */
export function decisionRecord(offered){
  if(typeof offered.visit!=="string"||!VISIT.test(offered.visit))throw TypeError("thought: visit");
  const {order,offer,place,from=null,to=null,machine,kind,t,text,template,steps,choice,by,why,rule,busy,unseen,unlisted,allowed,made}=offered;
  /** @type {Decision} */
  const record=structuredClone({format:THOUGHT_FORMAT,version:THOUGHT_VERSION,type:"decision",id:thoughtId(offered.visit,order,offer),place,from,to,machine,kind,order,offer,t,text,template,steps,choice,by,why,rule,busy,unseen,unlisted,allowed,made});
  const problem=decisionProblem(record);
  if(problem)throw TypeError("thought: "+problem);
  return frozen(record);
}

/** @param {Ended} ended @returns {Readonly<Outcome>} */
export function outcomeRecord({id,seconds,energy,error,taught,why,stated=null}){
  /** @type {Outcome} */
  const record=structuredClone({format:THOUGHT_FORMAT,version:OUTCOME_VERSION,type:"outcome",id,seconds,energy,error,taught,why,stated});
  const problem=outcomeProblem(record);
  if(problem)throw TypeError("thought: "+problem);
  return frozen(record);
}

export const COPY_STOPPED=Object.freeze({
  off:"this page is not served by the local simulator, so nothing is copied",
  notKept:"the simulator's server does not keep thoughts",
  full:"the copy stopped: the server's store is full",
  refused:"the copy stopped: the server refuses this page's records"
});
export const COPY_PAUSE=Object.freeze({first:2000,most:300000,timeout:15000});
export const REFUSED_IN_A_ROW=3;
const LOCAL_ORIGIN=/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/;
const ENVELOPE=JSON.stringify({records:[]}).length;

/** @typedef {{seq:number,record:Thought}} Row */
/** @typedef {{pending:(limit:number)=>Promise<Row[]>,confirm:(seq:number)=>Promise<void>}} Source */
/** @typedef {(url:string,init:RequestInit)=>Promise<{status:number}>} Fetcher */
/** @typedef {"more"|"idle"|"wait"|"stop"} Next */
/** @typedef {{copied:number,refused:number,failures:number,waiting:number|null,busy:boolean,stopped:string|null}} CopyState */

/** @param {Row[]} rows */
function packed(rows){
  const encoder=new TextEncoder();
  /** @type {Row[]} */
  const batch=[];
  let size=ENVELOPE;
  for(const row of rows){
    const bytes=encoder.encode(JSON.stringify(row.record)).length+(batch.length?1:0);
    if(batch.length&&size+bytes>LIMITS.request)break;
    batch.push(row);
    size+=bytes;
  }
  return batch;
}

/**
 * @param {{source:Source,origin:string,fetch?:Fetcher,later?:(run:()=>void,ms:number)=>unknown,signal?:(ms:number)=>AbortSignal,onChange?:()=>void}} options
 */
export function createCopier({source,origin,fetch=(url,init)=>globalThis.fetch(url,init),later=(run,ms)=>setTimeout(run,ms),signal=ms=>AbortSignal.timeout(ms),onChange=()=>{}}){
  /** @type {CopyState} */
  const state={copied:0,refused:0,failures:0,waiting:null,busy:false,stopped:LOCAL_ORIGIN.test(origin)?null:COPY_STOPPED.off};
  const target=origin+"/thoughts";
  let timer=false,dirty=false,singles=0,refusedRun=0;
  const tell=()=>{try{onChange();}catch{}};
  /** @param {number} ms */
  function schedule(ms){
    if(timer||state.stopped)return;
    timer=true;state.waiting=ms;
    later(()=>{timer=false;state.waiting=null;void loop();},ms);
  }
  /** @param {Row[]} batch @returns {Promise<number>} */
  async function send(batch){
    try{
      const response=await fetch(target,{method:"POST",headers:{"Content-Type":"application/json","X-MiniMac":"1"},body:JSON.stringify({records:batch.map(row=>row.record)}),
        mode:"same-origin",credentials:"same-origin",cache:"no-store",redirect:"error",signal:signal(COPY_PAUSE.timeout)});
      return response.status;
    }catch{return 0;}
  }
  /** @param {string} reason @returns {Next} */
  const stop=reason=>{state.stopped=reason;return "stop";};
  /** @param {Row} row @returns {Promise<Next>} */
  async function refuse(row){
    await source.confirm(row.seq);
    state.refused++;refusedRun++;singles=Math.max(0,singles-1);
    return refusedRun>=REFUSED_IN_A_ROW?stop(COPY_STOPPED.refused):"more";
  }
  /** @param {Row[]} batch @param {number} status @returns {Promise<Next|null>} */
  async function settled(batch,status){
    if(status===200){
      await source.confirm(batch[batch.length-1].seq);
      state.copied+=batch.length;
      refusedRun=0;singles=Math.max(0,singles-1);
      return null;
    }
    if(status===404)return stop(COPY_STOPPED.notKept);
    if(status===507)return stop(COPY_STOPPED.full);
    if(status===400&&batch.length>1){singles=batch.length;return "more";}
    if(status===400)return refuse(batch[0]);
    return "wait";
  }
  /** @returns {Promise<Next>} */
  async function step(){
    const rows=await source.pending(LIMITS.batch);
    const batch=singles>0?rows.slice(0,1):packed(rows);
    if(!batch.length)return "idle";
    const next=await settled(batch,await send(batch));
    if(next)return next;
    return batch.length<rows.length||rows.length===LIMITS.batch?"more":"idle";
  }
  async function loop(){
    if(state.busy||state.stopped)return;
    state.busy=true;dirty=false;tell();
    /** @type {Next} */
    let next="wait";
    try{next=await step();}catch{next="wait";}
    state.busy=false;
    state.failures=next==="wait"?state.failures+1:0;
    if(next==="more"||(next==="idle"&&dirty))schedule(0);
    if(next==="wait")schedule(Math.min(COPY_PAUSE.most,COPY_PAUSE.first*2**(state.failures-1)));
    tell();
  }
  return {
    nudge(){
      if(state.busy){dirty=true;return;}
      schedule(0);
    },
    /** @returns {CopyState} */
    state:()=>({...state})
  };
}

export const STORE_CAP=20000,WRITE_BATCH=16;
export const THOUGHTS_NOT_KEPT="this browser does not let the page keep thoughts, so they are kept for this visit only";
const ROWS="thoughts",META="meta";

/** @typedef {"added"|"duplicate"} Written */
/** @typedef {{results:Written[],count:number,dropped:number}} WriteResult */
/** @typedef {{decision:Decision,outcome:Outcome|null}} Entry */
/** @typedef {{entries:Entry[],next:number|null}} Piece */
/** @typedef {{write:(records:Thought[],cap:number)=>Promise<WriteResult>,pending:(limit:number)=>Promise<Row[]>,confirm:(seq:number)=>Promise<void>,totals:()=>Promise<{count:number,dropped:number}>,history:(before:number|null,limit:number)=>Promise<Piece>}} Backend */
/** @typedef {{kept:"browser"|"visit",unkept:string|null,ready:boolean,count:number,dropped:number,duplicates:number,refused:number}} KeepState */

/** @param {Thought} record */
const keyOf=record=>record.type+" "+record.id;
/** @param {unknown} v */
const countOf=v=>typeof v==="number"&&Number.isInteger(v)&&v>=0?v:0;

/** @returns {Backend} */
export function memoryBackend(){
  /** @type {Row[]} */
  let rows=[];
  const keys=new Set();
  let seq=0,mark=0,dropped=0;
  /** @param {number} cap */
  function trim(cap){
    while(rows.length>cap){
      const id=rows[0].record.id;
      const leaving=rows.filter(row=>row.record.id===id);
      for(const row of leaving)keys.delete(keyOf(row.record));
      rows=rows.filter(row=>row.record.id!==id);
      dropped+=leaving.length;
    }
  }
  return {
    async write(records,cap){
      /** @type {Written[]} */
      const results=[];
      for(const record of records){
        const key=keyOf(record),fresh=!keys.has(key);
        if(fresh){keys.add(key);rows.push({seq:++seq,record});}
        results.push(fresh?"added":"duplicate");
      }
      trim(cap);
      return {results,count:rows.length,dropped};
    },
    async pending(limit){return rows.filter(row=>row.seq>mark).slice(0,limit);},
    async confirm(done){mark=Math.max(mark,done);},
    async totals(){return {count:rows.length,dropped};},
    async history(before,limit){
      /** @type {{seq:number,entry:Entry}[]} */
      const found=[];
      for(let i=rows.length-1;i>=0&&found.length<limit;i--){
        const {seq,record}=rows[i];
        if(record.type!=="decision"||(before!==null&&seq>=before))continue;
        const ended=rows.find(row=>row.record.type==="outcome"&&row.record.id===record.id)?.record;
        found.push({seq,entry:{decision:record,outcome:ended?.type==="outcome"?ended:null}});
      }
      return pieceOf(found,limit);
    }
  };
}

/** @param {{seq:number,entry:Entry}[]} found @param {number} limit @returns {Piece} */
function pieceOf(found,limit){
  return {entries:found.map(item=>item.entry),next:found.length>=limit?found[found.length-1].seq:null};
}

/**
 * @template T
 * @param {()=>Promise<IDBDatabase>} open
 * @param {IDBTransactionMode} mode
 * @param {(rows:IDBObjectStore,meta:IDBObjectStore)=>()=>T} act
 * @returns {Promise<T>}
 */
const transact=(open,mode,act)=>open().then(db=>new Promise((resolve,reject)=>{
  const tx=db.transaction([ROWS,META],mode);
  const result=act(tx.objectStore(ROWS),tx.objectStore(META));
  tx.oncomplete=()=>resolve(result());
  tx.onerror=tx.onabort=()=>reject(tx.error??Error("the browser refused the thought store"));
}));

/** @param {IDBObjectStore} rows @param {Thought[]} records @returns {Written[]} */
function addAll(rows,records){
  /** @type {Written[]} */
  const results=records.map(()=>"added");
  records.forEach((record,i)=>{
    const request=rows.add(record);
    request.onerror=event=>{
      if(request.error?.name!=="ConstraintError")return;
      event.preventDefault();event.stopPropagation();
      results[i]="duplicate";
    };
  });
  return results;
}

/** @param {IDBObjectStore} rows @param {number} cap @param {(removed:number,count:number)=>void} done */
function trimRows(rows,cap,done){
  let count=0,removed=0;
  const counted=rows.count();
  counted.onsuccess=()=>{count=counted.result;next();};
  function next(){
    if(count<=cap){done(removed,count);return;}
    const oldest=rows.openCursor();
    oldest.onsuccess=()=>{
      const cursor=oldest.result;
      if(!cursor){done(removed,count);return;}
      /** @type {unknown} */
      const value=cursor.value;
      const id=isRecord(value)&&typeof value.id==="string"?value.id:null;
      if(id===null){cursor.delete();count--;removed++;next();return;}
      const pair=rows.index("id").openCursor(IDBKeyRange.only(id));
      pair.onsuccess=()=>{
        const found=pair.result;
        if(!found){next();return;}
        found.delete();count--;removed++;found.continue();
      };
    };
  }
}

/** @typedef {(db:IDBDatabase,tx:IDBTransaction)=>void} Upgrade */
/** @type {readonly Upgrade[]} */
export const THOUGHT_UPGRADES=Object.freeze([db=>{
  const rows=db.createObjectStore(ROWS,{autoIncrement:true});
  rows.createIndex("key",["id","type"],{unique:true});
  rows.createIndex("id","id");
  db.createObjectStore(META);
}]);

/** @param {IDBFactory|undefined} factory @param {string} [name] @param {readonly Upgrade[]} [upgrades] @returns {Backend} */
export function indexedBackend(factory,name="minimac-thoughts",upgrades=THOUGHT_UPGRADES){
  /** @type {Promise<IDBDatabase>|null} */
  let opened=null;
  const open=()=>opened??=new Promise((resolve,reject)=>{
    if(!factory){reject(Error(THOUGHTS_NOT_KEPT));return;}
    const request=factory.open(name,upgrades.length);
    request.onupgradeneeded=event=>{
      const tx=request.transaction;
      if(!tx)return;
      for(const upgrade of upgrades.slice(event.oldVersion))upgrade(request.result,tx);
    };
    request.onblocked=()=>reject(Error(THOUGHTS_NOT_KEPT));
    request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>db.close();resolve(db);};
    request.onerror=()=>reject(request.error??Error(THOUGHTS_NOT_KEPT));
  });
  return {
    write:(records,cap)=>transact(open,"readwrite",(rows,meta)=>{
      const results=addAll(rows,records);
      let dropped=0;
      const before=meta.get("dropped");
      before.onsuccess=()=>{dropped=countOf(before.result);};
      let count=0;
      trimRows(rows,cap,(removed,left)=>{
        count=left;
        if(!removed)return;
        dropped+=removed;
        meta.put(dropped,"dropped");
      });
      return ()=>({results,count,dropped});
    }),
    pending:limit=>transact(open,"readonly",(rows,meta)=>{
      /** @type {Row[]} */
      const found=[];
      const mark=meta.get("copied");
      mark.onsuccess=()=>{
        const walk=rows.openCursor(IDBKeyRange.lowerBound(countOf(mark.result),true));
        walk.onsuccess=()=>{
          const cursor=walk.result;
          if(!cursor||found.length>=limit)return;
          /** @type {unknown} */
          const value=cursor.value;
          const seq=cursor.primaryKey;
          if(typeof seq==="number"&&isThought(value))found.push({seq,record:value});
          cursor.continue();
        };
      };
      return ()=>found;
    }),
    confirm:done=>transact(open,"readwrite",(rows,meta)=>{
      const mark=meta.get("copied");
      mark.onsuccess=()=>{meta.put(Math.max(countOf(mark.result),done),"copied");};
      return ()=>undefined;
    }),
    totals:()=>transact(open,"readonly",(rows,meta)=>{
      let count=0,dropped=0;
      const counted=rows.count(),before=meta.get("dropped");
      counted.onsuccess=()=>{count=counted.result;};
      before.onsuccess=()=>{dropped=countOf(before.result);};
      return ()=>({count,dropped});
    }),
    history:(before,limit)=>transact(open,"readonly",rows=>{
      /** @type {{seq:number,entry:Entry}[]} */
      const found=[];
      const walk=rows.openCursor(before===null?null:IDBKeyRange.upperBound(before,true),"prev");
      walk.onsuccess=()=>{
        const cursor=walk.result;
        if(!cursor||found.length>=limit)return;
        /** @type {unknown} */
        const value=cursor.value;
        const seq=cursor.primaryKey;
        if(typeof seq==="number"&&isThought(value)&&value.type==="decision")found.push(endingOf(rows,seq,value));
        cursor.continue();
      };
      return ()=>pieceOf(found,limit);
    })
  };
}

/** @param {IDBObjectStore} rows @param {number} seq @param {Decision} decision */
function endingOf(rows,seq,decision){
  /** @type {{seq:number,entry:Entry}} */
  const item={seq,entry:{decision,outcome:null}};
  const ended=rows.index("key").get([decision.id,"outcome"]);
  ended.onsuccess=()=>{
    /** @type {unknown} */
    const value=ended.result;
    if(isThought(value)&&value.type==="outcome")item.entry.outcome=value;
  };
  return item;
}

/**
 * @param {{backend:Backend,cap?:number,batch?:number,later?:(run:()=>void,ms:number)=>unknown,onChange?:()=>void}} options
 */
export function thoughtStore({backend,cap=STORE_CAP,batch=WRITE_BATCH,later=(run,ms)=>setTimeout(run,ms),onChange=()=>{}}){
  /** @type {KeepState} */
  const state={kept:"browser",unkept:null,ready:false,count:0,dropped:0,duplicates:0,refused:0};
  /** @type {{record:Thought,done:(result:Written|"refused")=>void}[]} */
  const queue=[];
  let active=backend,offered=backend,scheduled=false,writing=false;
  const tell=()=>{try{onChange();}catch{}};
  /** @param {unknown} error */
  function fallBack(error){
    if(active!==backend)return;
    active=memoryBackend();
    state.kept="visit";
    state.unkept=error instanceof Error&&error.message===THOUGHTS_NOT_KEPT?THOUGHTS_NOT_KEPT:THOUGHTS_NOT_KEPT+" ("+(error instanceof Error?error.name:"refused")+")";
  }
  const ready=backend.totals().then(totals=>{state.count=totals.count;state.dropped=totals.dropped;},fallBack).then(()=>{state.ready=true;tell();});
  /** @param {Thought[]} records @returns {Promise<WriteResult|null>} */
  async function write(records){
    try{return await active.write(records,cap);}
    catch(error){fallBack(error);}
    try{return await active.write(records,cap);}
    catch{return null;}
  }
  async function flush(){
    scheduled=false;
    if(writing)return;
    writing=true;
    await ready;
    while(queue.length){
      const chunk=queue.splice(0,batch);
      const written=await write(chunk.map(item=>item.record));
      if(written){state.count=written.count;state.dropped=written.dropped;}
      chunk.forEach((item,i)=>{
        const result=written?.results[i]??"refused";
        if(result==="duplicate")state.duplicates++;
        item.done(result);
      });
      tell();
    }
    writing=false;
  }
  function schedule(){
    if(scheduled||writing)return;
    scheduled=true;
    later(()=>{void flush();},0);
  }
  return {
    /** @param {unknown} record @returns {Promise<Written|"refused">} */
    add(record){
      if(!isThought(record)){state.refused++;tell();return Promise.resolve("refused");}
      return new Promise(done=>{queue.push({record,done});schedule();});
    },
    /** @param {number} limit */
    pending:limit=>ready.then(()=>{offered=active;return active.pending(limit);}),
    /** @param {number} seq */
    confirm:seq=>ready.then(()=>offered===active?active.confirm(seq):undefined),
    /** @param {{before?:number|null,limit:number}} piece @returns {Promise<Piece>} */
    history:({before=null,limit})=>ready.then(()=>active.history(before,limit)),
    /** @returns {KeepState} */
    state:()=>({...state}),
    ready
  };
}
