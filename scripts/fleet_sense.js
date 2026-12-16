// @ts-check
import {createSensor,SENSE_FIELDS,SENSE_PRIVILEGED} from "./rover_sense.js";

export const STAGES=Object.freeze({free:0,toPickup:1,atPickup:2,toDrop:3,atDrop:4,charging:5,errand:6,home:7,stuck:8});
export const senseEvery=1;
export const workerFields=Object.freeze(SENSE_FIELDS.filter(name=>!SENSE_PRIVILEGED.includes(name)));
const workerColumns=SENSE_FIELDS.flatMap((name,k)=>SENSE_PRIVILEGED.includes(name)?[]:[k]);
const clockSlack=1e-6;

/** @typedef {{id:string,state:string,aboard:boolean,order:unknown}} GroundMachine */
/** @typedef {{id:string,row:number[]}} Sensed */
/** @typedef {{passes:number,lastMs:number,maxMs:number,totalMs:number}} SenseCost */
/** @typedef {{machines:GroundMachine[],life:unknown,kinds:{net:{obstacles:unknown,scale:number},fleet:{clock:number}}[]}} Ground */
/** @typedef {{keep?:number,timer?:()=>number}} SenseOptions */

/** @param {GroundMachine} machine */
export function stageOf(machine){
  if(machine.state==="stuck")return STAGES.stuck;
  if(machine.state==="load")return STAGES.atPickup;
  if(machine.state==="drop")return STAGES.atDrop;
  if(machine.state==="back")return STAGES.home;
  if(machine.state!=="out"||!machine.order)return STAGES.free;
  return machine.aboard?STAGES.toDrop:STAGES.toPickup;
}

/** @param {number[]} row */
export const forWorker=row=>workerColumns.map(k=>row[k]);

/** @param {{machines:GroundMachine[],life:unknown,obstacles:unknown,scale:number,clock:()=>number}&SenseOptions} options */
export function createFleetSense({machines,life,obstacles,scale,clock,keep=32,timer=()=>performance.now()}){
  const sensor=createSensor({fleet:{vehicles:machines},life,obstacles,scale,stages:STAGES});
  /** @type {Map<string,number[][]>} */
  const history=new Map(machines.map(m=>[m.id,[]]));
  /** @type {SenseCost} */
  const cost={passes:0,lastMs:0,maxMs:0,totalMs:0};
  let next=senseEvery,failed="";
  /** @param {Sensed[]} sensed */
  function keepRows(sensed){
    for(const {id,row} of sensed){
      const rows=history.get(id);
      if(!rows)continue;
      rows.push(row);
      if(rows.length>keep)rows.shift();
    }
  }
  /** @returns {Sensed[]|null} */
  function tick(){
    if(failed)return null;
    try{
      const at=clock();
      if(!(at+clockSlack>=next))return null;
      next=(Math.floor((at+clockSlack)/senseEvery)+1)*senseEvery;
      const started=timer();
      const sensed=machines.map(m=>({id:m.id,row:sensor.sense(m,stageOf(m),at)}));
      sensor.remember(at);
      const spent=timer()-started;
      cost.passes++;cost.lastMs=spent;cost.maxMs=Math.max(cost.maxMs,spent);cost.totalMs+=spent;
      keepRows(sensed);
      return sensed;
    }catch(error){
      failed=error instanceof Error&&error.message?error.message:"sensing stopped";
      return null;
    }
  }
  /** @param {string} id */
  const recent=id=>(history.get(id)??[]).map(forWorker);
  const summary=()=>({fields:SENSE_FIELDS,workerFields,machines:machines.map(m=>m.id),
    last:Object.fromEntries([...history].map(([id,rows])=>[id,rows.at(-1)??null])),cost:{...cost},failed});
  return {tick,recent,summary};
}

/** @param {Ground} ground @param {SenseOptions} [options] */
export function senseGround(ground,options={}){
  const first=ground.kinds[0];
  if(!first||!ground.machines.length)return null;
  return createFleetSense({machines:ground.machines,life:ground.life,obstacles:first.net.obstacles,scale:first.net.scale,clock:()=>first.fleet.clock,...options});
}
