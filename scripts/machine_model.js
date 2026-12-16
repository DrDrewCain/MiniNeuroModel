// @ts-check
import {teaches} from "./policy.js";
export const modelName="MiniMac-13";
export const modelSize="1.01B MoE";

/** @typedef {{state:"loading"|"ready"|"failed"|"off",bytes:number,reason:string,readyMs:number|null,experts:number,expertTotal:number}} ModelStatus */
/** @typedef {{state:string,lines:string[]}} Card */
/** @typedef {{vehicle:string,order:string,took:number,spent:number}} Trip */
/** @typedef {{took:number,quoted:number}} Comparison */
/** @typedef {(id:string,trip:Trip)=>boolean} Learner */
/** @typedef {{id:string,status:()=>Card}} MachineModel */

const automatedRuns=[["check","check run"],["snap","snapshot run"],["patrol","patrol run"]];

/** @param {URLSearchParams} params @param {boolean} automated @returns {{on:true}|{on:false,reason:string}} */
export function modelWanted(params,automated){
  const asked=params.get("model");
  if(asked==="off")return {on:false,reason:"turned off in the address"};
  if(asked==="on")return {on:true};
  if(automated)return {on:false,reason:"automated browser"};
  const run=automatedRuns.find(([key])=>params.has(key));
  return run?{on:false,reason:run[1]}:{on:true};
}

/** @param {ModelStatus["state"]} state @param {string} [reason] @returns {ModelStatus} */
export function statusOf(state,reason=""){
  return {state,bytes:0,reason,readyMs:null,experts:0,expertTotal:0};
}

/** @param {string} reason */
export const offStatus=reason=>statusOf("off",reason);

/** @param {number} bytes */
const megabytes=bytes=>Math.round(bytes/1e6).toLocaleString("en-US")+" MB read";

/** @param {ModelStatus} status */
function loadLine(status){
  if(status.state==="off")return "Off on this page · "+status.reason;
  if(status.state==="failed")return "Could not load · "+status.reason;
  if(status.state==="loading")return "Loading · "+megabytes(status.bytes);
  return "Ready · "+status.experts+" of "+status.expertTotal+" experts · "+megabytes(status.bytes);
}

/** @param {ModelStatus} status @param {Comparison|null} [last] @returns {Card} */
export function modelCard(status,last=null){
  return {state:modelName+" · "+modelSize,lines:[
    loadLine(status),
    "Not yet trained on this world",
    "The route planner decides its orders",
    ...(last?["Last delivery "+Math.round(last.took)+" s · the route planner quoted "+Math.round(last.quoted)+" s"]:[])
  ]};
}

/** @param {unknown} value @returns {value is Record<string,unknown>} */
const isRecord=value=>typeof value==="object"&&value!==null;
/** @param {unknown} value @returns {value is number} */
const isNumber=value=>typeof value==="number"&&Number.isFinite(value);

/** @param {Record<string,unknown>} report @returns {Trip|null} */
function tripOf(report){
  const {id,seconds,energy,job}=report;
  if(typeof id!=="string"||!isRecord(job)||typeof job.id!=="string"||!isNumber(seconds)||!isNumber(energy))return null;
  return {vehicle:id,order:job.id,took:seconds,spent:energy};
}

/** @param {Record<string,unknown>} report @returns {Comparison|null} */
function comparison(report){
  const {seconds,quoted}=report;
  if(report.outcome!=="delivered"||!isNumber(seconds)||!isRecord(quoted)||!isNumber(quoted.seconds))return null;
  return {took:seconds,quoted:quoted.seconds};
}

/** @param {()=>ModelStatus} status @param {{learner?:Learner|null}} [options] */
export function createMachines(status,{learner=null}={}){
  /** @type {Map<string,MachineModel>} */
  const machines=new Map();
  /** @type {Map<string,Comparison>} */
  const last=new Map();
  /** @param {string} id @returns {MachineModel} */
  function of(id){
    const known=machines.get(id);
    if(known)return known;
    const machine={id,status:()=>modelCard(status(),last.get(id)??null)};
    machines.set(id,machine);
    return machine;
  }
  /** @param {unknown} done */
  function report(done){
    try{
      if(!isRecord(done)||typeof done.id!=="string")return false;
      const measured=comparison(done);
      if(measured)last.set(done.id,measured);
      const trip=teaches(done)?tripOf(done):null;
      return trip!==null&&learner!==null&&learner(done.id,trip)===true;
    }catch{return false;}
  }
  let leave=()=>{};
  /** @param {{onTrip:(listener:(trip:unknown)=>void)=>()=>void}} fleet */
  function follow(fleet){
    leave();
    last.clear();
    leave=fleet.onTrip(trip=>{report(trip);});
  }
  return {of,report,follow};
}
