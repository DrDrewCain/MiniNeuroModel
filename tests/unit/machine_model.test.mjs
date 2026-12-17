import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {modelWanted,offStatus,statusOf,modelCard,createMachines,modelName,modelSize,isRunning} from "../../scripts/machine_model.js";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,createOrderStream} from "../../scripts/delivery.js";
import {createLedger} from "../../scripts/ledger.js";
import * as LW from "../../scripts/living_world.js";
import {startModel} from "../../scripts/fleet_inference.js";
import {createDrone} from "../../scripts/drone.js";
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

test("a machine's card names the model, says whether it is loaded, how many experts are in memory and how much was read, and that the route planner decides",()=>{
  const status=statusOf("loading");
  const machines=createMachines(()=>status);
  const drone=machines.of("D1"),rover=machines.of("R1");
  assert.equal(machines.of("D1"),drone);
  assert.deepEqual(drone.status(),{state:modelName+" · "+modelSize,lines:["Loading · 0 MB read","The route planner decides its orders"]});
  Object.assign(status,{bytes:18_400_000});
  assert.equal(drone.status().lines[0],"Loading · 18 MB read");
  Object.assign(status,{state:"ready",bytes:37_300_000,readyMs:5200,experts:0,expertTotal:101});
  assert.equal(drone.status().lines[0],"Ready · 0 of 101 experts · 37 MB read");
  Object.assign(status,{bytes:1_013_600_000,experts:101});
  assert.deepEqual(drone.status(),{state:"MiniMac-13 · 1.01B MoE",lines:["Ready · 101 of 101 experts · 1,014 MB read","The route planner decides its orders"]});
  assert.deepEqual(rover.status(),drone.status());
  assert.deepEqual(modelCard({...statusOf("failed","MiniMac-13 shard mismatch layer-3.bin"),bytes:4096}).lines[0],"Could not load · the file layer-3.bin does not match the package's list of files · the simulator goes on without it");
  assert.deepEqual(modelCard(offStatus("automated browser")).lines,["Off on this page · automated browser","The route planner decides its orders"]);
  for(const card of [drone.status(),modelCard({...status,experts:40,bytes:424_000_000}),modelCard(offStatus("check run")),modelCard(status,{took:41.5,quoted:38})]){
    const numbers=card.lines.join(" ").match(/\d[\d,.]*/g)??[];
    const measured=line=>[...line.matchAll(/(\d[\d,]*) MB read|(\d+) of (\d+) experts|Last delivery (\d+) s · the route planner quoted (\d+) s/g)].flatMap(m=>m.slice(1).filter(Boolean));
    assert.deepEqual(numbers,card.lines.flatMap(measured),"only experts in memory, megabytes read and a measured delivery beside its quote may be numbers: "+numbers);
  }
});

test("the Observatory's own-model block shows the machine's card for a drone and for a rover, with no empty heading",()=>{
  const machines=createMachines(()=>offStatus("turned off in the address"));
  const standing=(id,kind)=>({id,kind,delivered:0,medianSeconds:null,reward:0,model:machines.of(id).status()});
  for(const [id,kind] of [["D2","drone"],["R1","rover"]]){
    const found=vehicleRecord(id,[standing(id,kind)],[]);
    assert.equal(found.model.state,"MiniMac-13 · 1.01B MoE");
    assert.deepEqual(found.model.lines,["Off on this page · turned off in the address","The route planner decides its orders"]);
  }
});

test("the own-model block keeps the reward a machine has earned on delivery under its card",()=>{
  const machines=createMachines(()=>offStatus("turned off in the address"));
  const card=machines.of("D3").status().lines;
  const earned=vehicleRecord("D3",[{id:"D3",kind:"drone",delivered:2,medianSeconds:40,reward:3.5,model:machines.of("D3").status()}],[]);
  assert.deepEqual(earned.model.lines,[...card,"Reward so far 3.5"]);
  const none=vehicleRecord("R2",[{id:"R2",kind:"rover",delivered:0,medianSeconds:null,reward:0,model:machines.of("R2").status()}],[]);
  assert.deepEqual(none.model.lines,card);
});

function fakeWorker(){
  const sent=[];
  const worker={sent,onmessage:null,onerror:null,terminated:false,postMessage:message=>sent.push(message),terminate(){worker.terminated=true;},
    say(data){worker.onmessage?.({data});}};
  return worker;
}

test("the page's model client says when its status changes, so an open card is redrawn, and only then",()=>{
  const worker=fakeWorker(),changes=[];
  const model=startModel({worker:()=>worker,timer:()=>0,cancel:()=>{},onChange:status=>changes.push(status.state+" "+status.bytes)});
  worker.say({type:"progress",bytes:7_300_000,experts:0,expertTotal:101});
  worker.say({type:"progress",bytes:7_300_000,experts:0,expertTotal:101});
  worker.say({type:"ready",bytes:37_300_000,experts:0,expertTotal:101});
  worker.say({type:"predicted",key:9});
  worker.say({type:"error",message:"MiniMac-13 shard mismatch expert-0-1.bin",bytes:37_300_000,experts:0,expertTotal:101});
  worker.say({type:"progress",bytes:50_000_000,experts:1,expertTotal:101});
  assert.deepEqual(changes,["loading 7300000","ready 37300000","failed 37300000"]);
  assert.equal(model.status().state,"failed");
  const crashed=fakeWorker(),seen=[];
  startModel({worker:()=>crashed,onChange:status=>seen.push(status.reason)});
  crashed.onerror();
  assert.deepEqual(seen,["the model worker stopped"]);
  const thrown=fakeWorker(),calm=startModel({worker:()=>thrown,onChange:()=>{throw Error("drawing failed");}});
  thrown.say({type:"ready",bytes:1,experts:0,expertTotal:101});
  assert.equal(calm.status().state,"ready");
});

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
  assert.equal(modelCard(model.status()).lines[0],"Could not load · the file expert-4-2.bin does not match the package's list of files · the simulator goes on without it");
  assert.ok(worker.terminated);

  const refused=fakeWorker(),broken=startModel({worker:()=>refused,clock:()=>now});
  refused.say({type:"progress",bytes:4096,experts:0,expertTotal:101});
  refused.say({type:"error",message:"no room in memory for 1,013 MB of weights",bytes:4096,experts:0,expertTotal:101});
  refused.say({type:"ready",bytes:9});
  assert.deepEqual(broken.status(),{...statusOf("failed","no room in memory for 1,013 MB of weights"),bytes:4096,expertTotal:101});
  assert.equal(modelCard(broken.status()).lines[0],"Could not load · no room in memory for 1,013 MB of weights · the simulator goes on without it");
  assert.ok(refused.terminated);

  const crashed=fakeWorker(),stopped=startModel({worker:()=>crashed,timer:()=>0});
  crashed.onerror();
  assert.equal(stopped.status().state,"restarting");
  assert.equal(stopped.status().reason,"the model worker stopped");
  assert.equal(modelCard(stopped.status()).lines[0],"Starting again now · the model worker stopped");

  const none=startModel({worker:()=>{throw Error("no workers");}});
  assert.deepEqual(none.status(),statusOf("failed","this browser cannot start the model worker"));
});

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8Array(160*96*4);

const tripReport=(outcome,job,extra={})=>({id:"R1",kind:"rover",outcome,distance:812,energy:3.25,seconds:41.5,held:0,legs:[{distance:812,energy:3.25,seconds:41.5,waits:{signal:0,giveWay:0,start:0,handling:0,chosen:0,charging:0,wind:0}}],
  quoted:{length:800,seconds:38,energy:3.1,climb:0},job,...extra});
const jobOf=(offer,placed)=>({id:"O7",kind:"deliver",at:12,due:null,offer,placed});

test("a machine learns only from a delivered trip report whose job was its first offer and placed automatically, and never sees the planner's quote",()=>{
  const taught=[];
  const machines=createMachines(()=>offStatus("test"),{learner:(id,trip)=>{taught.push([id,trip]);return true;}});
  assert.equal(machines.report(tripReport("delivered",jobOf(1,"auto"))),true);
  assert.deepEqual(taught,[["R1",{vehicle:"R1",order:"O7",took:41.5,spent:3.25}]]);
  const refused=[
    tripReport("delivered",jobOf(2,"auto")),tripReport("delivered",jobOf(1,"user")),tripReport("delivered",jobOf(null,null)),
    tripReport("delivered",jobOf("1","auto")),tripReport("delivered",undefined),tripReport("released",jobOf(1,"auto")),
    tripReport("failed",jobOf(1,"auto")),tripReport("delivered",jobOf(1,"auto"),{seconds:NaN}),tripReport("delivered",jobOf(1,"auto"),{id:7}),
    tripReport("delivered",{offer:1,placed:"auto"}),tripReport("delivered",jobOf(1,"auto"),{held:120}),null,"delivered"
  ];
  for(const report of refused)assert.equal(machines.report(report),false,JSON.stringify(report));
  assert.equal(taught.length,1);
  assert.equal(createMachines(()=>offStatus("test")).report(tripReport("delivered",jobOf(1,"auto"))),false,"no learner, nothing taught");
});

test("the card compares the last measured delivery with the route planner's quote, and skips a trip that has no quote",()=>{
  const machines=createMachines(()=>offStatus("test"));
  const lines=()=>machines.of("R1").status().lines;
  assert.equal(lines().length,2);
  machines.report(tripReport("delivered",jobOf(null,null)));
  assert.equal(lines()[2],"Last delivery 42 s · the route planner quoted 38 s");
  machines.report(tripReport("delivered",jobOf(null,null),{seconds:60,quoted:null}));
  machines.report(tripReport("delivered",jobOf(null,null),{seconds:61,quoted:{seconds:"soon"}}));
  machines.report(tripReport("failed",jobOf(null,null),{seconds:90}));
  assert.equal(lines()[2],"Last delivery 42 s · the route planner quoted 38 s");
  assert.equal(machines.of("D1").status().lines.length,2);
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
  assert.equal(client.status().state,"restarting");
});

test("following a new world's fleet forgets the last world's trips and stops hearing its old fleet",()=>{
  const listeners=new Map(),taught=[];
  const fleetOf=name=>({onTrip:listener=>{listeners.set(name,listener);return ()=>listeners.delete(name);}});
  const machines=createMachines(()=>offStatus("test"),{learner:(id,trip)=>{taught.push(trip.order);return true;}});
  machines.follow(fleetOf("old"));
  listeners.get("old")(tripReport("delivered",jobOf(1,"auto")));
  assert.equal(machines.of("R1").status().lines.length,3);
  machines.follow(fleetOf("new"));
  assert.equal(listeners.has("old"),false,"the old fleet's listener is removed");
  assert.equal(machines.of("R1").status().lines.length,2,"the new world starts with no last delivery");
  listeners.get("new")(tripReport("delivered",{...jobOf(1,"auto"),id:"O8"}));
  assert.deepEqual(taught,["O7","O8"]);
});

test("on the page's drone, a real delivery reaches the learner and a released order does not, judged by the dispatch log",async()=>{
  const T=await import("../../data/robots-10/three.module.min.js");
  const unit=new T.BoxGeometry(1,1,1);
  const paint=color=>color instanceof T.Material?color:new T.MeshBasicMaterial({color});
  const block=(parent,x,y,z,w,h,d,color)=>{const m=new T.Mesh(unit,paint(color));m.position.set(x,y,z);m.scale.set(w,h,d);parent.add(m);return m;};
  const cyl=(parent,x,y,z,r,h,color)=>{const m=new T.Mesh(new T.CylinderGeometry(r,r,h,8),paint(color));m.position.set(x,y,z);parent.add(m);return m;};
  const seed=11,site=placeDeliveryPoints(placeChargers(expedition("camp",seed,"medium",LW.rng(seed),manifest,{})));
  const rows=[],taught=[];
  globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({fillStyle:"",fillRect(){}})})};
  const drone=createDrone({T,block,cyl,scene:new T.Scene(),site,pose:{x:site.start[0],y:0,z:site.start[1],yaw:0},random:LW.rng(LW.hash(site.seed,"parcels")),
    record:row=>rows.push(row),report:()=>{},asset:null,chargerAsset:()=>null,count:6});
  delete globalThis.document;
  const books=[],values=new Map();
  const ledger=createLedger({place:"camp:11",vehicles:drone.poses.map((_,i)=>({id:"D"+(i+1),kind:"drone"})),store:{get:k=>values.get(k)??null,set:(k,v)=>values.set(k,v)},now:()=>0});
  drone.ledger={record:event=>{books.push(event);return ledger.record(event);},enrol:vehicle=>ledger.enrol(vehicle)};
  const machines=createMachines(()=>offStatus("test"),{learner:(id,trip)=>{taught.push({id,...trip});if(taught.length===1)throw Error("a learner that fails");return true;}});
  const trips=[];
  drone.onTrip(trip=>trips.push(trip));
  machines.follow(drone);
  const run=seconds=>{for(let n=0;n<seconds*60;n++)drone.tick(1/60);};
  run(120);
  for(let k=0;k<4;k++){
    for(const errand of drone.errands.filter(e=>e.kind==="deliver"&&!e.carrying))drone.sendTo([errand.index],drone.space.home.x+2,drone.space.home.z+2,"the gate");
    run(90);
  }
  run(600);
  const offers=new Map(),delivered=new Map();
  for(const row of rows)if(row.event==="dispatch"&&typeof row.id==="string")offers.set(row.id,(offers.get(row.id)??0)+1);
  for(const book of books)if(book.type==="delivered")delivered.set(book.id,book.vehicle);
  const released=[...offers].filter(([,count])=>count>1).map(([id])=>id);
  const expected=[...delivered.keys()].filter(id=>offers.get(id)===1).sort();
  assert.ok(released.length>=1,"the run must release and re-offer an order");
  assert.ok(expected.length>=5,"only "+expected.length+" first-offer deliveries");
  assert.deepEqual(taught.map(t=>t.order).sort(),expected);
  assert.ok(released.every(id=>!taught.some(t=>t.order===id)));
  assert.ok(trips.some(trip=>trip.outcome==="released"),"a released trip was reported and not taught");
  assert.ok(taught.every(t=>t.id===delivered.get(t.order)&&t.vehicle===t.id&&Number.isFinite(t.took)&&Number.isFinite(t.spent)&&Object.keys(t).length===5));
});

test("the model is running while it loads, is ready or starts again, and not once it has failed or is off",()=>{
  assert.deepEqual(["loading","ready","restarting","failed"].map(state=>isRunning(statusOf(state))),[true,true,true,false]);
  assert.equal(isRunning(offStatus("an automated browser")),false);
});
