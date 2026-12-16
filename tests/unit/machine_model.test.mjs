import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {modelWanted,offStatus,statusOf,modelCard,createMachines,modelName,modelSize,withTrips} from "../../scripts/machine_model.js";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,createOrderStream} from "../../scripts/delivery.js";
import {createLedger} from "../../scripts/ledger.js";
import * as LW from "../../scripts/living_world.js";
import {startModel} from "../../scripts/fleet_inference.js";
import {vehicleRecord} from "../../scripts/observatory.js";

const address=query=>new URLSearchParams(query);

test("the model starts only when the page asks for it, never under automation or a check, snapshot or patrol run, and ?model=off always wins",()=>{
  assert.deepEqual(modelWanted(address(""),false),{on:true});
  assert.deepEqual(modelWanted(address("place=Chicago"),false),{on:true});
  assert.deepEqual(modelWanted(address(""),true),{on:false,reason:"automated browser"});
  assert.deepEqual(modelWanted(address("check=fleet"),false),{on:false,reason:"check run"});
  assert.deepEqual(modelWanted(address("snap=2,4"),false),{on:false,reason:"snapshot run"});
  assert.deepEqual(modelWanted(address("patrol=1"),false),{on:false,reason:"patrol run"});
  for(const query of ["model=on","model=on&check=fleet","model=on&snap=2","model=on&patrol=1"])assert.deepEqual(modelWanted(address(query),true),{on:true},query);
  for(const query of ["model=off","model=off&place=Chicago","model=off&model=on"])assert.deepEqual(modelWanted(address(query),false),{on:false,reason:"turned off in the address"},query);
});

test("a machine's card names the model, says whether it is loaded, how many experts are in memory and how much was read, that it is not yet trained here and that the route planner decides",()=>{
  const status=statusOf("loading");
  const machines=createMachines(()=>status);
  const drone=machines.of("D1"),rover=machines.of("R1");
  assert.equal(machines.of("D1"),drone);
  assert.deepEqual(drone.status(),{state:modelName+" · "+modelSize,lines:["Loading · 0 MB read","Not yet trained on this world","The route planner decides its orders"]});
  Object.assign(status,{bytes:18_400_000});
  assert.equal(drone.status().lines[0],"Loading · 18 MB read");
  Object.assign(status,{state:"ready",bytes:37_300_000,readyMs:5200,experts:0,expertTotal:101});
  assert.equal(drone.status().lines[0],"Ready · 0 of 101 experts · 37 MB read");
  Object.assign(status,{bytes:1_013_600_000,experts:101});
  assert.deepEqual(drone.status(),{state:"MiniMac-13 · 1.01B MoE",lines:["Ready · 101 of 101 experts · 1,014 MB read","Not yet trained on this world","The route planner decides its orders"]});
  assert.deepEqual(rover.status(),drone.status());
  assert.deepEqual(modelCard({...statusOf("failed","MiniMac-13 shard mismatch layer-3.bin"),bytes:4096}).lines[0],"Could not load · MiniMac-13 shard mismatch layer-3.bin");
  assert.deepEqual(modelCard(offStatus("automated browser")).lines,["Off on this page · automated browser","Not yet trained on this world","The route planner decides its orders"]);
  for(const card of [drone.status(),modelCard({...status,experts:40,bytes:424_000_000}),modelCard(offStatus("check run"))]){
    const numbers=card.lines.join(" ").match(/\d[\d,.]*/g)??[];
    const measured=line=>[...line.matchAll(/(\d[\d,]*) MB read|(\d+) of (\d+) experts/g)].flatMap(m=>m.slice(1).filter(Boolean));
    assert.deepEqual(numbers,card.lines.flatMap(measured),"only experts in memory and megabytes read may be numbers: "+numbers);
  }
});

test("the Observatory's own-model block shows the machine's card for a drone and for a rover, with no empty heading",()=>{
  const machines=createMachines(()=>offStatus("turned off in the address"));
  const standing=(id,kind)=>({id,kind,delivered:0,medianSeconds:null,reward:0,model:machines.of(id).status()});
  for(const [id,kind] of [["D2","drone"],["R1","rover"]]){
    const found=vehicleRecord(id,[standing(id,kind)],[]);
    assert.equal(found.model.state,"MiniMac-13 · 1.01B MoE");
    assert.deepEqual(found.model.lines,["Off on this page · turned off in the address","Not yet trained on this world","The route planner decides its orders"]);
  }
});

function fakeWorker(){
  const sent=[];
  const worker={sent,onmessage:null,onerror:null,terminated:false,postMessage:message=>sent.push(message),terminate(){worker.terminated=true;},
    say(data){worker.onmessage?.({data});}};
  return worker;
}

test("the page's model client reports megabytes read, experts in memory and the time to ready, asks for warm-up once ready, and stops listening after a failure",()=>{
  let now=1000;
  const timers=[];
  const worker=fakeWorker();
  const model=startModel({worker:()=>worker,clock:()=>now,timer:(fn,ms)=>{timers.push({fn,ms});return timers.length-1;},cancel:()=>{},warmAfter:2000});
  assert.deepEqual(model.status(),statusOf("loading"));
  worker.say({type:"progress",bytes:7_300_000,experts:0,expertTotal:101});
  assert.equal(model.status().bytes,7_300_000);
  now=6200;
  worker.say({type:"ready",bytes:37_300_000,experts:0,expertTotal:101,checkpoint:"5401ef50"});
  assert.deepEqual(model.status(),{...statusOf("ready"),bytes:37_300_000,readyMs:5200,expertTotal:101});
  assert.deepEqual(worker.sent,[]);
  assert.deepEqual(timers.map(t=>t.ms),[2000]);
  timers[0].fn();
  assert.deepEqual(worker.sent,[{type:"warm"}]);
  worker.say({type:"progress",bytes:47_000_000,experts:1,expertTotal:101});
  assert.deepEqual([model.status().experts,model.status().bytes],[1,47_000_000]);
  worker.say({type:"ready",bytes:9,experts:0,expertTotal:101});
  assert.equal(timers.length,1,"a second ready changes nothing");
  assert.equal(model.status().readyMs,5200);
  worker.say({type:"error",message:"MiniMac-13 shard mismatch expert-4-2.bin",bytes:47_000_000,experts:1,expertTotal:101});
  assert.equal(model.status().state,"failed");
  assert.equal(modelCard(model.status()).lines[0],"Could not load · MiniMac-13 shard mismatch expert-4-2.bin");
  assert.ok(worker.terminated);

  const refused=fakeWorker(),broken=startModel({worker:()=>refused,clock:()=>now});
  refused.say({type:"progress",bytes:4096,experts:0,expertTotal:101});
  refused.say({type:"error",message:"no room in memory for 1,013 MB of weights",bytes:4096,experts:0,expertTotal:101});
  refused.say({type:"ready",bytes:9});
  assert.deepEqual(broken.status(),{...statusOf("failed","no room in memory for 1,013 MB of weights"),bytes:4096,expertTotal:101});
  assert.equal(modelCard(broken.status()).lines[0],"Could not load · no room in memory for 1,013 MB of weights");
  assert.ok(refused.terminated);

  const crashed=fakeWorker(),stopped=startModel({worker:()=>crashed});
  crashed.onerror();
  assert.equal(stopped.status().state,"failed");
  assert.equal(stopped.status().reason,"the model worker stopped");

  const none=startModel({worker:()=>{throw Error("no workers");}});
  assert.deepEqual(none.status(),statusOf("failed","this browser cannot start the model worker"));
});

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8Array(160*96*4);

function fleetWithTrips(kind,seed){
  const site=placeDeliveryPoints(placeChargers(expedition(kind,seed,"medium",LW.rng(seed),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const values=new Map(),taught=[],books=[];
  const machines=createMachines(()=>offStatus("test"),{learner:(id,trip)=>{taught.push({id,...trip});return true;}});
  const ledger=withTrips(createLedger({vehicles:poses.map((_,i)=>({id:"D"+(i+1),kind:"drone"})),store:{get:k=>values.get(k)??null,set:(k,v)=>values.set(k,v)},now:()=>0,place:kind}),machines);
  const energy=createEnergy(space,6,{levels:[30,26,90,24,85,22]});
  const fleet=createFleet(space,poses,()=>{},()=>{},{energy,sliceMs:Infinity,ledger:{record:e=>{books.push(e);return ledger.record(e);},enrol:v=>ledger.enrol(v)}});
  const stream=createOrderStream(site,{seed});
  return {site,space,fleet,books,taught,run(seconds){
    for(let n=0;n<seconds*60;n++){
      fleet.tick(1/60);
      const order=stream.next(fleet.clock,fleet.openDeliveries);
      if(order)fleet.deliver(order);
      if(fleet.scanning)fleet.observe(blank,160,96);
    }
  }};
}

test("a machine is handed only its own delivered stream orders with the measured time and charge, never a click, a cancelled, failed or re-offered order",()=>{
  const sim=fleetWithTrips("camp",11);
  sim.run(60);
  const drop=sim.site.points.find(p=>p.role==="drop");
  sim.fleet.errand(drop.x+3,drop.z+3,"by the mailbox");
  sim.run(240);
  for(let k=0;k<3;k++){
    const carrying=sim.fleet.errands.find(e=>e.kind==="deliver");
    if(carrying)sim.fleet.sendTo([carrying.index],sim.space.home.x+2,sim.space.home.z+2,"the gate");
    sim.run(90);
  }
  sim.fleet.errand(drop.x+4,drop.z+2,"by the bench");
  sim.fleet.errand(drop.x-4,drop.z-2,"by the door");
  sim.run(900);
  const orders=new Map(),assigned=new Map(),closed=new Map();
  for(const b of sim.books){
    if(b.type==="order")orders.set(b.id,b);
    if(b.type==="assigned")assigned.set(b.id,[...(assigned.get(b.id)??[]),b]);
    if(["delivered","failed","cancelled"].includes(b.type))closed.set(b.id,b);
  }
  const eligible=[...closed.values()].filter(b=>b.type==="delivered"&&orders.get(b.id).kind==="deliver"&&!orders.get(b.id).by&&assigned.get(b.id)?.length===1&&assigned.get(b.id)[0].vehicle===b.vehicle);
  assert.ok(eligible.length>=10,"only "+eligible.length+" eligible deliveries");
  assert.deepEqual(sim.taught.map(t=>t.order).sort(),eligible.map(b=>b.id).sort());
  for(const trip of sim.taught){
    const done=closed.get(trip.order),[given]=assigned.get(trip.order);
    assert.equal(trip.id,done.vehicle);
    assert.equal(trip.vehicle,done.vehicle);
    assert.equal(trip.took,done.at-given.at);
    assert.equal(trip.spent,done.energy);
    assert.deepEqual(trip.quote,given.bid.features);
  }
  const excluded={clicks:[...orders.values()].filter(o=>o.by==="user").length,reoffered:[...assigned.values()].filter(a=>a.length>1).length,
    cancelledOrFailed:[...closed.values()].filter(b=>b.type!=="delivered").length};
  assert.ok(excluded.clicks>=1&&excluded.reoffered+excluded.cancelledOrFailed>=1,JSON.stringify(excluded));
});

test("predictions are asked of the worker only once a trained world package is loaded, and a late or failed answer comes back as nothing",async()=>{
  const timers=[];
  const worker=fakeWorker();
  const model=startModel({worker:()=>worker,timer:(fn,ms)=>{timers.push({fn,ms,live:true});return timers.length-1;},cancel:i=>{timers[i].live=false;},deadline:500});
  assert.equal(await model.predict([[1,2,3]]),null);
  worker.say({type:"ready",bytes:10,world:null});
  assert.equal(model.world(),null);
  assert.equal(await model.predict([[1,2,3]]),null);
  assert.deepEqual(worker.sent,[]);

  const trained=fakeWorker(),client=startModel({worker:()=>trained,timer:(fn,ms)=>{timers.push({fn,ms,live:true});return timers.length-1;},cancel:i=>{timers[i].live=false;},deadline:500,inFlight:2});
  trained.say({type:"ready",bytes:10,world:{features:["metres"],outcomes:["seconds","energy"],latent:4}});
  const first=client.predict([[120]]);
  assert.deepEqual(trained.sent,[{type:"predict",key:1,rows:[[120]]}]);
  trained.say({type:"predicted",key:1,latents:[[0,1,0,1]],outcomes:[[31.5,2.2]],routes:[[[0]]],ms:40});
  assert.deepEqual(await first,{latents:[[0,1,0,1]],outcomes:[[31.5,2.2]],routes:[[[0]]],ms:40});
  assert.equal(timers.at(-1).live,false);

  const late=client.predict([[80]]);
  timers.at(-1).fn();
  assert.equal(await late,null);
  trained.say({type:"predicted",key:2,latents:[[9]],outcomes:[[9,9]],routes:[],ms:1});

  const refused=client.predict([[80]]);
  trained.say({type:"predicted",key:3,error:"Invalid situation batch"});
  assert.equal(await refused,null);

  const a=client.predict([[1]]),b=client.predict([[2]]);
  assert.equal(await client.predict([[3]]),null,"at most two requests wait at once");
  trained.onerror();
  assert.deepEqual([await a,await b],[null,null]);
  assert.equal(client.status().state,"failed");
});
