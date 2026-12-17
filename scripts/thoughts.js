// @ts-check
export const THOUGHT_FORMAT="minimac-thought",THOUGHT_VERSION=1;
export const ANSWERS=Object.freeze(["expected","no lessons yet","none"]);
export const DECIDERS=Object.freeze(["minimac","planner"]);
export const PLANNER_REASONS=Object.freeze(["not earned yet","out of time","model not ready"]);
export const UNTAUGHT_REASONS=Object.freeze(["not delivered","not the first offer","placed by hand","fleet stopped","not measured"]);
export const LIMITS=Object.freeze({text:2000,label:64,steps:16,magnitude:1e12,record:32768,request:98304,batch:32});

/** @typedef {{seconds:number,energy:number}} Estimate */
/** @typedef {{seconds:number,energy:number,count:number}} Lately */
/** @typedef {"expected"|"no lessons yet"|"none"} Answer */
/** @typedef {{option:string,answer:Answer,expected:Estimate|null,lately:Lately|null}} Step */
/** @typedef {"not earned yet"|"out of time"|"model not ready"} PlannerReason */
/** @typedef {"not delivered"|"not the first offer"|"placed by hand"|"fleet stopped"|"not measured"} UntaughtReason */
/** @typedef {{model:string,lessons:number,learner:number,physics:number,planner:number,seed:number|null}} Made */
/** @typedef {{format:string,version:number,type:"decision",id:string,place:string,machine:string,kind:string,order:string,offer:number,t:number,text:string,template:number,steps:Step[],choice:string,by:"minimac"|"planner",why:PlannerReason|null,quote:Estimate,made:Made}} Decision */
/** @typedef {{format:string,version:number,type:"outcome",id:string,seconds:number|null,energy:number|null,error:Estimate|null,taught:boolean,why:UntaughtReason|null}} Outcome */
/** @typedef {Decision|Outcome} Thought */
/** @typedef {{visit:string,order:string,offer:number,place:string,machine:string,kind:string,t:number,text:string,template:number,steps:Step[],choice:string,by:"minimac"|"planner",why:PlannerReason|null,quote:Estimate,made:Made}} Offered */
/** @typedef {{id:string,seconds:number|null,energy:number|null,error:Estimate|null,taught:boolean,why:UntaughtReason|null}} Ended */

const NAME=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const VISIT=/^[0-9a-f]{32}$/;
const ID=/^([0-9a-f]{32}):([A-Za-z0-9][A-Za-z0-9_.-]{0,63})#([1-9][0-9]{0,5})$/;
const MODEL=/^[0-9a-f]{64}$/;
const LONE=/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const DECISION_KEYS=Object.freeze(["format","version","type","id","place","machine","kind","order","offer","t","text","template","steps","choice","by","why","quote","made"]);
const OUTCOME_KEYS=Object.freeze(["format","version","type","id","seconds","energy","error","taught","why"]);
const STEP_KEYS=Object.freeze(["option","answer","expected","lately"]);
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

/** @param {unknown} v */
function stepProblem(v){
  if(!hasKeys(v,STEP_KEYS))return "keys";
  if(!isText(v.option,LIMITS.label))return "option";
  if(!isOneOf(v.answer,ANSWERS))return "answer";
  if(v.answer==="expected"?!isEstimate(v.expected):v.expected!==null)return "expected";
  if(v.lately!==null&&!isLately(v.lately))return "lately";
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

/** @param {unknown} id @param {unknown} order @param {unknown} offer */
function idMatches(id,order,offer){
  const found=typeof id==="string"?ID.exec(id):null;
  return found!==null&&(order===undefined||(found[2]===order&&found[3]===String(offer)));
}

/** @param {Record<string,unknown>} v @param {string} type */
const headProblem=(v,type)=>v.format!==THOUGHT_FORMAT?"format":v.version!==THOUGHT_VERSION?"version":v.type!==type?"type":null;

/** @param {unknown} v @returns {string|null} */
export function decisionProblem(v){
  if(!hasKeys(v,DECISION_KEYS))return "keys";
  const head=headProblem(v,"decision");
  if(head)return head;
  if(!isName(v.order))return "order";
  if(!isWhole(v.offer,1,999999))return "offer";
  if(!idMatches(v.id,v.order,v.offer))return "id";
  if(!isText(v.place,LIMITS.label))return "place";
  if(!isName(v.machine))return "machine";
  if(!isName(v.kind))return "kind";
  if(!isNumber(v.t))return "t";
  if(!isText(v.text,LIMITS.text))return "text";
  if(!isWhole(v.template,0,1e6))return "template";
  if(!Array.isArray(v.steps)||v.steps.length<1||v.steps.length>LIMITS.steps)return "steps";
  const step=v.steps.map(stepProblem).find(problem=>problem!==null);
  if(step)return "steps."+step;
  if(!isText(v.choice,LIMITS.label))return "choice";
  if(!isOneOf(v.by,DECIDERS))return "by";
  if(v.by==="minimac"?v.why!==null:!isOneOf(v.why,PLANNER_REASONS))return "why";
  if(!isEstimate(v.quote))return "quote";
  const made=madeProblem(v.made);
  return made?"made."+made:null;
}

/** @param {unknown} v @returns {string|null} */
export function outcomeProblem(v){
  if(!hasKeys(v,OUTCOME_KEYS))return "keys";
  const head=headProblem(v,"outcome");
  if(head)return head;
  if(!idMatches(v.id,undefined,undefined))return "id";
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
  return problem===null&&lineBytes(v)<=LIMITS.record;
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

/** @param {string} option @param {Estimate|null|undefined} expected @param {Lately|null} [lately] @returns {Step} */
export function stepOf(option,expected,lately=null){
  const answer=expected===undefined?"none":expected===null?"no lessons yet":"expected";
  return {option,answer,expected:expected?{seconds:expected.seconds,energy:expected.energy}:null,lately:lately?{seconds:lately.seconds,energy:lately.energy,count:lately.count}:null};
}

/** @param {Offered} offered @returns {Readonly<Decision>} */
export function decisionRecord(offered){
  if(typeof offered.visit!=="string"||!VISIT.test(offered.visit))throw TypeError("thought: visit");
  const {order,offer,place,machine,kind,t,text,template,steps,choice,by,why,quote,made}=offered;
  /** @type {Decision} */
  const record=structuredClone({format:THOUGHT_FORMAT,version:THOUGHT_VERSION,type:"decision",id:thoughtId(offered.visit,order,offer),place,machine,kind,order,offer,t,text,template,steps,choice,by,why,quote,made});
  const problem=decisionProblem(record)??(lineBytes(record)>LIMITS.record?"size":null);
  if(problem)throw TypeError("thought: "+problem);
  return frozen(record);
}

/** @param {Ended} ended @returns {Readonly<Outcome>} */
export function outcomeRecord({id,seconds,energy,error,taught,why}){
  /** @type {Outcome} */
  const record=structuredClone({format:THOUGHT_FORMAT,version:THOUGHT_VERSION,type:"outcome",id,seconds,energy,error,taught,why});
  const problem=outcomeProblem(record);
  if(problem)throw TypeError("thought: "+problem);
  return frozen(record);
}
