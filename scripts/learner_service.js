// @ts-check
import {createLiveLearner} from "./live_learner.js";
/** @typedef {import("./live_learner.js").Identity} Identity */
/** @typedef {import("./live_learner.js").Estimate} Estimate */
/** @typedef {{get:(key:string)=>Promise<unknown>,swap:(key:string,value:{writes:number,learner:unknown},expected:number)=>Promise<boolean>}} Store */
/** @typedef {ReturnType<typeof createLiveLearner>} Learner */

/** @param {unknown} v @returns {v is Record<string,unknown>} */
const isRecord=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
/** @param {unknown} v @returns {v is string} */
const isName=v=>typeof v==="string"&&v.length>0;
/** @param {unknown} v @returns {v is Record<string,Identity>} */
const isHeads=v=>isRecord(v)&&Object.values(v).every(isRecord);
/** @param {unknown} v @returns {v is Estimate} */
const isEstimate=v=>isRecord(v)&&typeof v.seconds==="number"&&Number.isFinite(v.seconds)&&typeof v.energy==="number"&&Number.isFinite(v.energy);
/** @param {unknown} v @returns {v is Record<string,ArrayLike<number>>} */
const isInputs=v=>isRecord(v)&&Object.values(v).every(x=>Array.isArray(x)||x instanceof Float32Array||x instanceof Float64Array);
/** @param {unknown} error */
const said=error=>error instanceof Error?error.message:String(error);
export const NOT_KEPT="this browser does not let the page keep them",OTHER_TAB="another tab is keeping this place's lessons";

/** @param {Learner} learner */
function taughtOf(learner){
  /** @type {Record<string,number>} */
  const totals={};
  for(const key of learner.known())if(key.startsWith("kind:"))for(const [head,count] of Object.entries(learner.status(key).taught))totals[head]=(totals[head]??0)+count;
  return totals;
}

/** @param {Learner} learner */
function standing(learner){
  /** @type {Record<string,ReturnType<Learner["status"]>>} */
  const kinds={};
  /** @type {Record<string,ReturnType<Learner["status"]>>} */
  const machines={};
  for(const key of learner.known()){
    if(key.startsWith("kind:"))kinds[key.slice(5)]=learner.status(key);
    if(key.startsWith("machine:"))machines[key.slice(8)]=learner.status(key);
  }
  return {kinds,machines};
}

/** @param {{post:(message:Record<string,unknown>)=>void,store:Store}} options */
export function serveLearner({post,store}){
  /** @type {string|null} */
  let place=null;
  /** @type {Learner|null} */
  let learner=null;
  let writes=0;
  /** @type {string|null} */
  let unkept=null;
  /** @param {string} next @param {Record<string,Identity>} heads */
  async function use(next,heads){
    place=next;learner=createLiveLearner({heads});writes=0;unkept=null;
    /** @type {{loaded:string[],refused:string[]}} */
    let restored={loaded:[],refused:Object.keys(heads)};
    try{
      const record=await store.get(next);
      if(isRecord(record)&&typeof record.writes==="number"&&Number.isInteger(record.writes)){writes=record.writes;restored=learner.restore(record.learner);}
    }catch{unkept=NOT_KEPT;}
    post({type:"used",place:next,...restored,unkept,taught:taughtOf(learner),...standing(learner)});
  }
  async function keep(){
    if(!learner||place===null||unkept)return;
    const at=place;
    try{
      if(!await store.swap(at,{writes:writes+1,learner:learner.save()},writes)){unkept=OTHER_TAB;post({type:"unkept",place:at,reason:unkept});return;}
      writes++;
      post({type:"saved",place:at,taught:taughtOf(learner)});
    }catch{unkept=NOT_KEPT;post({type:"unkept",place:at,reason:unkept});}
  }
  /** @param {Record<string,unknown>} data */
  async function handle(data){
    if(data.type==="use"&&isName(data.place)&&isHeads(data.heads))return use(data.place,data.heads);
    if(!learner||data.place!==place)return;
    const job=data.job;
    if(!isName(job))return;
    if(data.type==="offer"&&isName(data.kind)&&isName(data.machine)&&typeof data.t==="number"&&isEstimate(data.quote)&&isInputs(data.inputs)){
      const expected=learner.offer({job,kind:data.kind,machine:data.machine,t:data.t,quote:data.quote,inputs:data.inputs});
      if(expected)post({type:"expected",place,job,expected});
    }
    if(data.type==="hear"&&isName(data.head)&&(data.vector instanceof Float32Array||Array.isArray(data.vector))){
      const estimate=learner.hear(job,data.head,data.vector);
      post({type:"heard",place,job,head:data.head,estimate});
    }
    if(data.type==="drop")learner.drop(job);
    if(data.type==="deliver"&&isName(data.kind)&&isName(data.machine)){
      const scored=learner.deliver(job,{outcome:isEstimate(data.outcome)?data.outcome:{seconds:NaN,energy:NaN},teaches:data.teaches===true});
      if(!scored)return;
      post({type:"scored",place,job,kind:data.kind,machine:data.machine,error:scored.error,taught:taughtOf(learner),kindStatus:learner.kind(data.kind),machineStatus:learner.machine(data.machine)});
      await keep();
    }
  }
  let chain=Promise.resolve();
  /** @param {unknown} data */
  return data=>{
    if(!isRecord(data))return chain;
    chain=chain.then(()=>handle(data)).catch(error=>post({type:"failed",reason:said(error)}));
    return chain;
  };
}

/** @param {IDBFactory|undefined} factory @returns {Store} */
export function indexedStore(factory,name="minimac-live",table="learners"){
  /** @type {Promise<IDBDatabase>|null} */
  let opened=null;
  const open=()=>opened??=new Promise((resolve,reject)=>{
    if(!factory){reject(Error(NOT_KEPT));return;}
    const request=factory.open(name,1);
    request.onupgradeneeded=()=>{request.result.createObjectStore(table);};
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error??Error("the lesson store did not open"));
  });
  /** @param {IDBTransactionMode} mode @param {(store:IDBObjectStore)=>IDBRequest} act @returns {Promise<unknown>} */
  const run=(mode,act)=>open().then(db=>new Promise((resolve,reject)=>{
    const tx=db.transaction(table,mode),request=act(tx.objectStore(table));
    tx.oncomplete=()=>resolve(request.result);
    tx.onerror=tx.onabort=()=>reject(tx.error??Error("the lesson store refused"));
  }));
  /** @param {string} key @param {{writes:number,learner:unknown}} value @param {number} expected @returns {Promise<boolean>} */
  const swap=(key,value,expected)=>open().then(db=>new Promise((resolve,reject)=>{
    const tx=db.transaction(table,"readwrite"),store=tx.objectStore(table),read=store.get(key);
    let swapped=false;
    read.onsuccess=()=>{
      const found=read.result,now=isRecord(found)&&typeof found.writes==="number"?found.writes:0;
      if(now!==expected)return;
      store.put(value,key);swapped=true;
    };
    tx.oncomplete=()=>resolve(swapped);
    tx.onerror=tx.onabort=()=>reject(tx.error??Error("the lesson store refused"));
  }));
  return {get:key=>run("readonly",store=>store.get(key)),swap};
}
