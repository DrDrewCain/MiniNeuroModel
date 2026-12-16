import test from "node:test";
import assert from "node:assert/strict";
import {readdirSync,readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {createMachines,statusOf} from "../../scripts/machine_model.js";
import {startModel} from "../../scripts/fleet_inference.js";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,createOrderStream} from "../../scripts/delivery.js";
import {createLedger} from "../../scripts/ledger.js";
import * as LW from "../../scripts/living_world.js";

const scripts=new URL("../../scripts/",import.meta.url);
const files=readdirSync(scripts).filter(name=>/\.(js|html)$/.test(name));
const imports=new Map(files.map(name=>[name,[...readFileSync(new URL(name,scripts),"utf8")
  .matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bnew\s+Worker\s*\(\s*)["']([^"']+\.js)["']/g)].map(m=>m[1].split("/").pop()??"")]));
function closure(roots){
  const seen=new Set();
  const visit=name=>{if(seen.has(name))return;seen.add(name);for(const next of imports.get(name)??[])visit(next);};
  roots.forEach(visit);
  return seen;
}
const model=new Set(["machine_model.js","fleet_inference.js","minimac_worker.js","minimac_web.js","world_package.js"]);
const simulator=closure(["flight.js","dispatch.js","drone.js","ground.js","delivery.js","energy.js","ledger.js","kerb.js","lab_controls.js"]);
const page=closure(["world_lab.html"]);

test("nothing the simulator imports reaches the model, so the model cannot steer a machine",()=>{
  assert.deepEqual([...model].filter(name=>simulator.has(name)),[]);
  assert.ok(simulator.has("dispatch.js")&&closure(["machine_model.js","fleet_inference.js","minimac_worker.js"]).has("minimac_web.js"));
});

test("every module that imports the model is reached from the page except the world package, so no model code lies unused beside it",()=>{
  const orphans=files.filter(name=>(imports.get(name)??[]).some(file=>model.has(file))&&!page.has(name));
  assert.deepEqual(orphans,["world_package.js"],"only the world package, kept until a trained one exists, may wait unused");
  assert.deepEqual([...model].filter(name=>!page.has(name)),["world_package.js"]);
});

const sensing=new Set(["fleet_sense.js","rover_sense.js"]);

test("the page senses its ground machines with code that only reads what it is handed: the simulator never imports it and it imports nothing of the simulator",()=>{
  assert.deepEqual([...sensing].filter(name=>!page.has(name)),[]);
  assert.deepEqual([...sensing].filter(name=>simulator.has(name)),[]);
  assert.deepEqual([...closure([...sensing])].filter(name=>!sensing.has(name)),[]);
});

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8Array(160*96*4);

function run(withModel){
  const seed=11,site=placeDeliveryPoints(placeChargers(expedition("camp",seed,"medium",LW.rng(seed),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const ids=poses.map((_,i)=>"D"+(i+1)),rows=[],values=new Map(),start=poses.map(p=>[p.x,p.z]);
  const ledger=createLedger({vehicles:ids.map(id=>({id,kind:"drone"})),store:{get:k=>values.get(k)??null,set:(k,v)=>values.set(k,v)},now:()=>0,place:"camp"});
  const fleet=createFleet(space,poses,row=>rows.push(row),()=>{},{energy:createEnergy(space,6),sliceMs:Infinity,ledger});
  const stream=createOrderStream(site,{seed});
  const status={...statusOf("ready"),bytes:1_013_600_000,experts:101,expertTotal:101,readyMs:300};
  let lessons=0;
  const machines=createMachines(()=>status,{learner:()=>{lessons++;if(lessons%2)throw Error("a learner that fails");return true;}});
  if(withModel)machines.follow(fleet);
  const worker={onmessage:null,onerror:null,postMessage(message){if(message.type==="predict")worker.onmessage?.({data:{type:"predicted",key:message.key,latents:[[9]],outcomes:message.rows.map(()=>[-1e6,1e6]),routes:[],ms:1}});},terminate(){}};
  const client=withModel?startModel({worker:()=>worker,timer:()=>0,cancel:()=>{}}):null;
  worker.onmessage?.({data:{type:"ready",bytes:status.bytes,experts:101,expertTotal:101,world:{features:["metres"],outcomes:["seconds","energy"],latent:1}}});
  for(let n=0;n<600*60;n++){
    fleet.tick(1/60);
    const order=stream.next(fleet.clock,fleet.openDeliveries);
    if(order)fleet.deliver(order);
    if(fleet.scanning)fleet.observe(blank,160,96);
    if(withModel&&n%60===0)for(const id of ids){
      machines.of(id).status();
      client?.predict([[n,1]]);
    }
  }
  assert.notDeepEqual(poses.map(p=>[p.x,p.z]),start,"the poses must be the fleet's live poses");
  const poseHash=createHash("sha256").update(JSON.stringify([poses,fleet.velocities])).digest("hex");
  if(withModel)assert.ok(lessons>=1,"the loaded side must hear the fleet's trips");
  return {rows:createHash("sha256").update(JSON.stringify(rows)).digest("hex"),books:createHash("sha256").update(JSON.stringify(ledger.totals())).digest("hex"),poseHash,
    delivered:rows.filter(row=>row.event==="delivered").length};
}

test("a seeded ten-minute run flies the same with the model loaded, following the fleet's trips with a learner that fails, as with no model at all",()=>{
  const plain=run(false),loaded=run(true);
  assert.ok(plain.delivered>=5,"only "+plain.delivered+" deliveries");
  assert.deepEqual(loaded,plain);
});
