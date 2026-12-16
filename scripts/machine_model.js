// @ts-check
export const modelName="MiniMac-13";
export const modelSize="1.01B MoE";

/** @typedef {{state:"loading"|"ready"|"failed"|"off",bytes:number,reason:string,readyMs:number|null,experts:number,expertTotal:number}} ModelStatus */
/** @typedef {{state:string,lines:string[]}} Card */
/** @typedef {{vehicle:string,order:string,took:number,spent:number,quote:Record<string,number>|null}} Trip */
/** @typedef {(id:string,trip:Trip)=>boolean} Learner */
/** @typedef {{id:string,status:()=>Card,learn:(trip:Trip)=>boolean}} MachineModel */
/** @typedef {{kind:string,by:string|null,assigned:number,vehicle:string|null,at:number,quote:Record<string,number>|null}} Booking */
/** @typedef {{record:(event:Record<string,unknown>)=>unknown}} Ledger */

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

/** @param {ModelStatus} status @returns {Card} */
export function modelCard(status){
  return {state:modelName+" · "+modelSize,lines:[
    loadLine(status),
    "Not yet trained on this world",
    "The route planner decides its orders"
  ]};
}

/** @param {()=>ModelStatus} status @param {{learner?:Learner|null}} [options] */
export function createMachines(status,{learner=null}={}){
  /** @type {Map<string,MachineModel>} */
  const machines=new Map();
  /** @param {string} id @returns {MachineModel} */
  function of(id){
    const known=machines.get(id);
    if(known)return known;
    const machine={id,status:()=>modelCard(status()),learn:(/** @type {Trip} */trip)=>learner?learner(id,trip):false};
    machines.set(id,machine);
    return machine;
  }
  return {of};
}

/** @param {(trip:Trip)=>void} onTrip @param {number} [keep] */
export function createTrips(onTrip,keep=256){
  /** @type {Map<string,Booking>} */
  const books=new Map();
  /** @param {Record<string,unknown>} event */
  function book(event){
    const {type,id}=event;
    if(typeof id!=="string")return;
    if(type==="order"){
      books.set(id,{kind:String(event.kind),by:typeof event.by==="string"?event.by:null,assigned:0,vehicle:null,at:0,quote:null});
      if(books.size>keep)books.delete(books.keys().next().value??"");
      return;
    }
    const booking=books.get(id);
    if(!booking||type==="pickup")return;
    if(type==="assigned"){
      const bid=event.bid&&typeof event.bid==="object"?/** @type {{features?:Record<string,number>}} */(event.bid):null;
      booking.assigned++;booking.vehicle=typeof event.vehicle==="string"?event.vehicle:null;
      booking.at=typeof event.at==="number"?event.at:NaN;booking.quote=bid?.features??null;
      return;
    }
    books.delete(id);
    if(type!=="delivered"||booking.kind!=="deliver"||booking.by!==null||booking.assigned!==1||!booking.vehicle||event.vehicle!==booking.vehicle)return;
    const took=typeof event.at==="number"?event.at-booking.at:NaN,spent=typeof event.energy==="number"?event.energy:NaN;
    if(Number.isFinite(took)&&Number.isFinite(spent))onTrip({vehicle:booking.vehicle,order:id,took,spent,quote:booking.quote});
  }
  return {book};
}

/** @template {Ledger} L @param {L} ledger @param {{of:(id:string)=>MachineModel}} machines @returns {L} */
export function withTrips(ledger,machines){
  const trips=createTrips(trip=>{machines.of(trip.vehicle).learn(trip);});
  return {...ledger,record(event){
    const result=ledger.record(event);
    const refused=result&&typeof result==="object"&&"accepted" in result&&result.accepted===false;
    if(!refused)trips.book(event);
    return result;
  }};
}
