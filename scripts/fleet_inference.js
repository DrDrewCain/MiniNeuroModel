// @ts-check
/** @typedef {import("./machine_model.js").ModelStatus} ModelStatus */
/** @typedef {{latents:Float32Array[],outcomes:Float32Array[],routes:number[][][],ms:number}} Prediction */
/** @typedef {{features:string[],outcomes:string[],latent:number}} WorldShape */
import {statusOf} from "./machine_model.js";

/** @param {{worker?:()=>Worker,clock?:()=>number,timer?:(fn:()=>void,ms:number)=>unknown,cancel?:(handle:unknown)=>void,deadline?:number,inFlight?:number,warmAfter?:number,onChange?:(status:ModelStatus)=>void}} [options] */
export function startModel({worker=()=>new Worker("/minimac_worker.js",{type:"module"}),clock=()=>performance.now(),
  timer=(fn,ms)=>setTimeout(fn,ms),cancel=handle=>clearTimeout(/** @type {number} */(handle)),deadline=10000,inFlight=2,warmAfter=2000,onChange=()=>{}}={}){
  const started=clock();
  const status=statusOf("loading");
  /** @type {WorldShape|null} */
  let world=null;
  /** @type {Worker|null} */
  let service=null;
  let next=0;
  /** @type {Map<number,(reply:Prediction|null)=>void>} */
  const pending=new Map();
  let shown=JSON.stringify(status);
  function changed(){
    const now=JSON.stringify(status);
    if(now===shown)return;
    shown=now;
    try{onChange({...status});}catch{}
  }
  /** @param {string} reason */
  function fail(reason){
    if(status.state==="failed")return;
    status.state="failed";status.reason=reason;
    service?.terminate();service=null;
    for(const finish of [...pending.values()])finish(null);
    changed();
  }
  try{
    service=worker();
    service.onerror=()=>fail("the model worker stopped");
    service.onmessage=({data})=>{
      if(status.state==="failed")return;
      if(Number.isFinite(data?.bytes))status.bytes=data.bytes;
      if(Number.isInteger(data?.experts)&&Number.isInteger(data?.expertTotal)){status.experts=data.experts;status.expertTotal=data.expertTotal;}
      if(data?.type==="ready"&&status.state==="loading"){
        status.state="ready";status.readyMs=clock()-started;world=data.world??null;
        timer(()=>service?.postMessage({type:"warm"}),warmAfter);
      }
      if(data?.type==="error")fail(typeof data.message==="string"?data.message:"the package was refused");
      if(data?.type==="predicted")pending.get(data.key)?.(Array.isArray(data.outcomes)?{latents:data.latents,outcomes:data.outcomes,routes:data.routes,ms:data.ms}:null);
      changed();
    };
  }catch{fail("this browser cannot start the model worker");}
  /** @param {number[][]} rows @returns {Promise<Prediction|null>} */
  function predict(rows){
    const target=service;
    if(!target||status.state!=="ready"||!world||pending.size>=inFlight)return Promise.resolve(null);
    const key=++next;
    return new Promise(resolve=>{
      /** @param {Prediction|null} reply */
      const finish=reply=>{if(!pending.has(key))return;pending.delete(key);cancel(handle);resolve(reply);};
      const handle=timer(()=>finish(null),deadline);
      pending.set(key,finish);
      target.postMessage({type:"predict",key,rows});
    });
  }
  return {status:()=>({...status}),world:()=>world,predict};
}
