// @ts-check
import {createLiveLearner} from "./live_learner.js";
/** @typedef {import("./live_learner.js").Identity} Identity */
/** @typedef {import("./live_learner.js").Estimate} Estimate */
/** @typedef {import("./live_learner.js").Lesson} Lesson */
/** @typedef {import("./live_learner.js").LessonHead} LessonHead */
/** @typedef {{seq:number,head:string,x:Float32Array|Float64Array}} Input */
/** @typedef {{put:Lesson,inputs:Input[],remove:number[],drop:[number,string][]}} Change */
/** @typedef {{load:(key:string)=>Promise<{record:unknown,lessons:unknown[],inputs:unknown[]}>,swap:(key:string,value:{writes:number,learner:unknown},expected:number,change:Change)=>Promise<boolean>}} Store */
/** @typedef {ReturnType<typeof createLiveLearner>} Learner */

/** @param {unknown} v @returns {v is Record<string,unknown>} */
const isRecord=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
/** @param {unknown} v @returns {v is string} */
const isName=v=>typeof v==="string"&&v.length>0;
/** @param {unknown} v @returns {v is Identity} */
const isIdentity=v=>isRecord(v)&&Object.values(v).every(value=>typeof value==="string"||typeof value==="number");
/** @param {unknown} v @returns {v is Record<string,Identity>} */
const isHeads=v=>isRecord(v)&&Object.values(v).every(isRecord);
/** @param {unknown} v @returns {v is import("./live_learner.js").Blend} */
const isBlend=v=>isRecord(v)&&isName(v.hidden)&&isName(v.raw);
/** @param {unknown} v @returns {v is Estimate} */
const isEstimate=v=>isRecord(v)&&typeof v.seconds==="number"&&Number.isFinite(v.seconds)&&typeof v.energy==="number"&&Number.isFinite(v.energy);
/** @param {unknown} v @returns {v is Record<string,ArrayLike<number>>} */
const isInputs=v=>isRecord(v)&&Object.values(v).every(x=>Array.isArray(x)||x instanceof Float32Array||x instanceof Float64Array);
/** @param {unknown} error */
const said=error=>error instanceof Error?error.message:String(error);
export const NOT_KEPT="this browser does not let the page keep them",OTHER_TAB="another tab is keeping this place's lessons";
export const STORE_VERSION=2;

/** @param {unknown} v @returns {v is Input} */
const isInput=v=>isRecord(v)&&typeof v.seq==="number"&&typeof v.head==="string"&&(v.x instanceof Float32Array||v.x instanceof Float64Array);

/** @param {unknown[]} lessons @param {unknown[]} inputs @returns {unknown[]} */
function joined(lessons,inputs){
  /** @type {Map<string,Float32Array|Float64Array>} */
  const found=new Map(inputs.filter(isInput).map(input=>[input.seq+"|"+input.head,input.x]));
  return lessons.map(lesson=>{
    if(!isRecord(lesson)||!isRecord(lesson.heads))return lesson;
    const heads=Object.fromEntries(Object.entries(lesson.heads).map(([head,part])=>{
      const x=found.get(lesson.seq+"|"+head);
      return [head,x&&isRecord(part)?{...part,x}:part];
    }));
    return {...lesson,heads};
  });
}

/** @param {Lesson} lesson @returns {{put:Lesson,inputs:Input[]}} */
function split(lesson){
  /** @type {Input[]} */
  const inputs=[];
  /** @type {Record<string,LessonHead>} */
  const heads={};
  for(const [head,part] of Object.entries(lesson.heads)){
    heads[head]={bank:part.bank,shift:part.shift};
    if(part.x)inputs.push({seq:lesson.seq,head,x:part.x});
  }
  return {put:{...lesson,heads},inputs};
}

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
  /** @type {Set<number>} */
  let stored=new Set();
  /** @type {Map<string,[number,string]>} */
  let storedInputs=new Map();
  /** @param {string} next @param {Record<string,Identity>} heads @param {Identity} quote @param {import("./live_learner.js").Blend|null} blend */
  async function use(next,heads,quote,blend){
    place=next;learner=createLiveLearner({heads,quote,blend});writes=0;unkept=null;stored=new Set();storedInputs=new Map();
    /** @type {{loaded:string[],refused:string[]}} */
    let restored={loaded:[],refused:Object.keys(heads)};
    try{
      const {record,lessons,inputs}=await store.load(next);
      for(const lesson of lessons)if(isRecord(lesson)&&typeof lesson.seq==="number")stored.add(lesson.seq);
      for(const input of inputs)if(isInput(input))storedInputs.set(input.seq+"|"+input.head,[input.seq,input.head]);
      if(isRecord(record)&&typeof record.writes==="number"&&Number.isInteger(record.writes)){writes=record.writes;restored=learner.restore(record.learner,joined(lessons,inputs));}
    }catch{unkept=NOT_KEPT;}
    post({type:"used",place:next,...restored,unkept,taught:taughtOf(learner),...standing(learner)});
  }
  /** @param {Lesson} lesson */
  async function keep(lesson){
    if(!learner||place===null||unkept)return;
    const at=place,needed=learner.needed(),wanted=learner.inputsNeeded(),{put,inputs}=split(lesson);
    const remove=[...stored].filter(seq=>!needed.has(seq)&&seq!==lesson.seq);
    const drop=[...storedInputs].filter(([key])=>!wanted.has(key)).map(([,pair])=>pair);
    try{
      if(!await store.swap(at,{writes:writes+1,learner:learner.save()},writes,{put,inputs,remove,drop})){unkept=OTHER_TAB;post({type:"unkept",place:at,reason:unkept});return;}
      writes++;
      for(const seq of remove)stored.delete(seq);
      for(const [seq,head] of drop)storedInputs.delete(seq+"|"+head);
      stored.add(lesson.seq);
      for(const input of inputs)storedInputs.set(input.seq+"|"+input.head,[input.seq,input.head]);
      post({type:"saved",place:at,taught:taughtOf(learner)});
    }catch{unkept=NOT_KEPT;post({type:"unkept",place:at,reason:unkept});}
  }
  /** @param {Record<string,unknown>} data */
  async function handle(data){
    if(data.type==="use"&&isName(data.place)&&isHeads(data.heads)&&isIdentity(data.quote))return use(data.place,data.heads,data.quote,isBlend(data.blend)&&Object.hasOwn(data.heads,data.blend.hidden)&&Object.hasOwn(data.heads,data.blend.raw)?data.blend:null);
    if(!learner||data.place!==place)return;
    const job=data.job;
    if(!isName(job))return;
    if(data.type==="offer"&&isName(data.kind)&&isName(data.machine)&&typeof data.t==="number"&&isEstimate(data.quote)&&isInputs(data.inputs)){
      const expected=learner.offer({job,kind:data.kind,machine:data.machine,t:data.t,quote:data.quote,inputs:data.inputs,reads:data.reads!==false});
      if(expected)post({type:"expected",place,job,expected,stated:learner.statedOf(job)});
    }
    if(data.type==="hear"&&isName(data.head)&&(data.vector instanceof Float32Array||Array.isArray(data.vector))){
      const estimate=learner.hear(job,data.head,data.vector);
      post({type:"heard",place,job,head:data.head,estimate,stated:learner.statedOf(job),joined:learner.joinedOf(job)});
    }
    if(data.type==="drop"){
      const stated=learner.statedOf(job),joined=learner.joinedOf(job);
      learner.drop(job);
      post({type:"dropped",place,job,stated,joined});
    }
    if(data.type==="deliver"&&isName(data.kind)&&isName(data.machine)){
      const stated=learner.statedOf(job),joined=learner.joinedOf(job);
      const scored=learner.deliver(job,{outcome:isEstimate(data.outcome)?data.outcome:{seconds:NaN,energy:NaN},teaches:data.teaches===true});
      if(!scored)return;
      post({type:"scored",place,job,kind:data.kind,machine:data.machine,error:scored.error,stated,joined,taught:taughtOf(learner),kindStatus:learner.kind(data.kind),machineStatus:learner.machine(data.machine)});
      await keep(scored.lesson);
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
export function indexedStore(factory,name="minimac-live",places="learners",lessons="lessons",vectors="inputs"){
  /** @type {Promise<IDBDatabase>|null} */
  let opened=null;
  const open=()=>opened??=new Promise((resolve,reject)=>{
    if(!factory){reject(Error(NOT_KEPT));return;}
    const request=factory.open(name,STORE_VERSION);
    request.onupgradeneeded=()=>{
      const db=request.result;
      for(const old of Array.from(db.objectStoreNames))db.deleteObjectStore(old);
      db.createObjectStore(places);
      db.createObjectStore(lessons);
      db.createObjectStore(vectors);
    };
    request.onblocked=()=>reject(Error(NOT_KEPT));
    request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>db.close();resolve(db);};
    request.onerror=()=>reject(request.error??Error("the lesson store did not open"));
  });
  /** @param {string} key */
  const range=key=>IDBKeyRange.bound([key,-Infinity],[key,Infinity]);
  /** @param {string} key @returns {Promise<{record:unknown,lessons:unknown[],inputs:unknown[]}>} */
  const load=key=>open().then(db=>new Promise((resolve,reject)=>{
    const tx=db.transaction([places,lessons,vectors],"readonly"),record=tx.objectStore(places).get(key);
    const found=tx.objectStore(lessons).getAll(range(key)),heard=tx.objectStore(vectors).getAll(range(key));
    tx.oncomplete=()=>resolve({record:record.result,lessons:found.result,inputs:heard.result});
    tx.onerror=tx.onabort=()=>reject(tx.error??Error("the lesson store refused"));
  }));
  /** @param {string} key @param {{writes:number,learner:unknown}} value @param {number} expected @param {Change} change @returns {Promise<boolean>} */
  const swap=(key,value,expected,change)=>open().then(db=>new Promise((resolve,reject)=>{
    const tx=db.transaction([places,lessons,vectors],"readwrite"),table=tx.objectStore(places),read=table.get(key);
    let swapped=false;
    read.onsuccess=()=>{
      const found=read.result,now=isRecord(found)&&typeof found.writes==="number"?found.writes:0;
      if(now!==expected)return;
      table.put(value,key);
      const kept=tx.objectStore(lessons),heard=tx.objectStore(vectors);
      kept.put(change.put,[key,change.put.seq]);
      for(const input of change.inputs)heard.put(input,[key,input.seq,input.head]);
      for(const seq of change.remove)kept.delete([key,seq]);
      for(const [seq,head] of change.drop)heard.delete([key,seq,head]);
      swapped=true;
    };
    tx.oncomplete=()=>resolve(swapped);
    tx.onerror=tx.onabort=()=>reject(tx.error??Error("the lesson store refused"));
  }));
  return {load,swap};
}
