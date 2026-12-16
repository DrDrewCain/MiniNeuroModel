import test from "node:test";
import assert from "node:assert/strict";
import {modelWanted,offStatus,modelCard,createMachines,modelName,modelSize} from "../../scripts/machine_model.js";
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

test("a machine's card names the model, says whether it is loaded and how much was read, that it is not yet trained here and that the route planner decides",()=>{
  const status={state:"loading",bytes:0,reason:"",readyMs:null};
  const machines=createMachines(()=>status);
  const drone=machines.of("D1"),rover=machines.of("R1");
  assert.equal(machines.of("D1"),drone);
  assert.deepEqual(drone.status(),{state:modelName+" · "+modelSize,lines:["Loading in this tab · 0 MB read","Not yet trained on this world","The route planner decides its orders"]});
  Object.assign(status,{bytes:118_400_000});
  assert.equal(drone.status().lines[0],"Loading in this tab · 118 MB read");
  Object.assign(status,{state:"ready",bytes:1_318_400_000,readyMs:5200});
  assert.deepEqual(drone.status(),{state:"MiniMac-13 · 1.01B MoE",lines:["Loaded in this tab · 1,318 MB read","Not yet trained on this world","The route planner decides its orders"]});
  assert.deepEqual(rover.status(),drone.status());
  assert.deepEqual(modelCard({state:"failed",bytes:4096,reason:"MiniMac-13 shard mismatch layer-3.bin",readyMs:null}).lines[0],"Could not load · MiniMac-13 shard mismatch layer-3.bin");
  assert.deepEqual(modelCard(offStatus("automated browser")).lines,["Off on this page · automated browser","Not yet trained on this world","The route planner decides its orders"]);
  for(const card of [drone.status(),modelCard(offStatus("check run"))]){
    const numbers=card.lines.join(" ").match(/\d[\d,.]*/g)??[];
    assert.ok(numbers.every(n=>card.lines.some(line=>line.includes(n+" MB read"))),"only megabytes read may be a number: "+numbers);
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
  const worker={onmessage:null,onerror:null,terminated:false,postMessage:message=>sent.push(message),terminate(){worker.terminated=true;},
    say(data){worker.onmessage?.({data});}};
  return worker;
}

test("the page's model client reports megabytes read, the time to ready and a refused package, and stops listening after a failure",()=>{
  let now=1000;
  const worker=fakeWorker();
  const model=startModel({worker:()=>worker,clock:()=>now});
  assert.deepEqual(model.status(),{state:"loading",bytes:0,reason:"",readyMs:null});
  worker.say({type:"progress",bytes:52_000_000});
  assert.equal(model.status().bytes,52_000_000);
  now=6200;
  worker.say({type:"ready",bytes:318_000_000,checkpoint:"5401ef50"});
  assert.deepEqual(model.status(),{state:"ready",bytes:318_000_000,reason:"",readyMs:5200});

  const refused=fakeWorker(),broken=startModel({worker:()=>refused,clock:()=>now});
  refused.say({type:"progress",bytes:4096});
  refused.say({type:"error",message:"MiniMac-13 manifest mismatch",bytes:4096});
  refused.say({type:"ready",bytes:9});
  assert.deepEqual(broken.status(),{state:"failed",bytes:4096,reason:"MiniMac-13 manifest mismatch",readyMs:null});
  assert.ok(refused.terminated);

  const crashed=fakeWorker(),stopped=startModel({worker:()=>crashed});
  crashed.onerror();
  assert.equal(stopped.status().state,"failed");
  assert.equal(stopped.status().reason,"the model worker stopped");

  const none=startModel({worker:()=>{throw Error("no workers");}});
  assert.deepEqual(none.status(),{state:"failed",bytes:0,reason:"this browser cannot start the model worker",readyMs:null});
});
