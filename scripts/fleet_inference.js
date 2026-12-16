// @ts-check
import {motionWeights,createPilot} from "./motion.js";

/** @typedef {{id:string,seconds:number,energy:number,charge:number}} Quote */
/** @typedef {{id:string,cost:number,revision:number,experts:number[][],vector:Float32Array,prediction:Float32Array}} Row */
/** @typedef {{rows:Row[],ms:number,key:number}} Result */
/** @typedef {{id:string,vehicle:string,kind:string,by?:string,status:string,spent:number,took:number}} Outcome */

/** A single worker serves successive worlds. Ignore late results after navigation. */
export function fleetInference(){
  /** @type {{pairs:number,mse:number|null,baseline:number|null}} */
  let shadow={pairs:0,mse:null,baseline:null};
  let status="Loading",bytes=0,next=0,updates=0,ranked=0,ms=0,fallbacks=0,lastFallback="";
  /** @type {Worker|null} */
  let worker=null;
  /** @type {Map<number,(r:Result|null)=>void>} */
  const pending=new Map();
  /** @param {string} why */
  function fail(why){
    status="Rules only · "+why;
    worker?.terminate();worker=null;
    for(const finish of pending.values())finish(null);
  }
  try{
    worker=new Worker("/minimac_worker.js",{type:"module"});
    worker.onerror=()=>fail("worker unavailable");
    worker.onmessage=({data})=>{
      if(data.type==="progress")bytes=data.bytes;
      if(data.type==="ready")status="Ready";
      if(data.type==="error")fail(data.message);
      if(data.type==="learned"){updates=data.revision;shadow=data.shadow;}
      if(data.type==="ranking"){
        if(pending.has(data.key)){ms=data.ms;pending.get(data.key)?.(data);}
      }
    };
  }catch{fail("browser unavailable");}
  /** @param {Quote[]} offers @returns {Promise<Result|null>} */
  function score(offers){
    const service=worker;
    if(!service||!offers.length||pending.size>=2)return Promise.resolve(null);
    const key=++next;
    return new Promise(resolve=>{
      const timeout=setTimeout(()=>{pending.delete(key);resolve(null);},3000);
      pending.set(key,r=>{clearTimeout(timeout);pending.delete(key);resolve(r);});
      service.postMessage({type:"rank",key,offers});
    });
  }
  const weights=fetch("/brain/motion.bin").then(async r=>{
    if(!r.ok)throw Error("Missing flight weights");
    return motionWeights(await r.arrayBuffer());
  }).catch(()=>null);
  function session(){
    /** @type {Map<string,{result:Result,offers:Quote[]}>} */
    const jobs=new Map();
    const pilot=motion?createPilot(motion()):null;
    /** @param {string} reason */
    function fallback(reason){
      fallbacks++;
      lastFallback=reason;
      return {model:"Route planner",reason,costs:[]};
    }
    /** @param {string} id @param {Quote[]} offers */
    async function rank(id,offers){
      if(!offers.length)return fallback("No eligible drone");
      const result=await score(offers);
      if(!result)return fallback(worker?"Inference deadline":"Model unavailable");
      if(!Array.isArray(result.rows)||result.rows.length!==offers.length||
        result.rows.some((r,i)=>r.id!==offers[i].id||!Number.isFinite(r.cost)||r.cost<0||r.cost>12))return fallback("Invalid scores");
      ranked++;
      jobs.set(id,{result,offers});
      if(jobs.size>32)jobs.delete(jobs.keys().next().value??"");
      return {model:"MiniMac-13 Q8",ms:result.ms,revision:result.rows[0].revision,key:result.key,
        costs:result.rows.map(({id,cost,experts})=>({id,cost,experts}))};
    }
    /** @param {Outcome} event */
    function close(event){
      const record=jobs.get(event.id);
      jobs.delete(event.id);
      if(!record||event.kind!=="deliver"||event.status!=="delivered"||event.by==="user")return;
      const quote=record.offers.find(q=>q.id===event.vehicle);
      const row=record.result.rows.find(r=>r.id===event.vehicle);
      if(!quote||!row)return;
      worker?.postMessage({type:"feedback",vector:row.vector,prediction:row.prediction,charge:quote.charge,seconds:event.took,energy:event.spent});
    }
    function stats(){
      return {dispatch:"MiniMac-13 Q8",status,bytes,ranked,ms,updates,shadow,fallbacks,lastFallback,motion:pilot?.stats()??null};
    }
    return {rank,pilot,close,stats};
  }
  /** @type {Awaited<typeof weights>} */
  let motion=null;
  return weights.then(value=>{motion=value;return session;});
}

/** @param {ReturnType<Awaited<ReturnType<typeof fleetInference>>>} brain */
export function describeBrain(brain){
  const {status,bytes,ranked,ms,updates,shadow,motion,fallbacks,lastFallback}=brain.stats();
  const rows=["MiniMac-13 · 1.01B MoE · Q8",status+" · "+(bytes/1e6).toFixed(0)+" MB read",
    ranked+(ranked===1?" order":" orders")+" scored · "+updates+" updates"];
  if(ms)rows.push("Last batch "+ms+" ms");
  if(fallbacks)rows.push("Planner fallback ×"+fallbacks+" · "+lastFallback);
  if(shadow.mse!==null&&shadow.baseline!==null)rows.push("Latent MSE · "+shadow.pairs+(shadow.pairs===1?" trip":" trips"),shadow.mse.toFixed(4)+" · baseline "+shadow.baseline.toFixed(4));
  if(!motion)rows.push("Steering · route planner only");
  else rows.push("", "Planner-06 · World-02",motion.applied+" controls flown",motion.revision+" velocity updates",
    "Weight change "+motion.delta.toFixed(5));
  return rows.join("\n");
}
