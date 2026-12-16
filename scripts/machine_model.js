// @ts-check
export const modelName="MiniMac-13";
export const modelSize="1.01B MoE";

/** @typedef {{state:"loading"|"ready"|"failed"|"off",bytes:number,reason:string,readyMs:number|null}} ModelStatus */
/** @typedef {{state:string,lines:string[]}} Card */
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

/** @param {string} reason @returns {ModelStatus} */
export function offStatus(reason){
  return {state:"off",bytes:0,reason,readyMs:null};
}

/** @param {number} bytes */
const megabytes=bytes=>Math.round(bytes/1e6).toLocaleString("en-US")+" MB read";

/** @param {ModelStatus} status */
function loadLine(status){
  if(status.state==="off")return "Off on this page · "+status.reason;
  if(status.state==="failed")return "Could not load · "+status.reason;
  if(status.state==="loading")return "Loading in this tab · "+megabytes(status.bytes);
  return "Loaded in this tab · "+megabytes(status.bytes);
}

/** @param {ModelStatus} status @returns {Card} */
export function modelCard(status){
  return {state:modelName+" · "+modelSize,lines:[
    loadLine(status),
    "Not yet trained on this world",
    "The route planner decides its orders"
  ]};
}

/** @param {()=>ModelStatus} status */
export function createMachines(status){
  /** @type {Map<string,MachineModel>} */
  const machines=new Map();
  /** @param {string} id @returns {MachineModel} */
  function of(id){
    const known=machines.get(id);
    if(known)return known;
    const machine={id,status:()=>modelCard(status())};
    machines.set(id,machine);
    return machine;
  }
  return {of};
}
