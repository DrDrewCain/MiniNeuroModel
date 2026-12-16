import test from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {readFile} from "node:fs/promises";
import {loadMiniMac} from "../../scripts/minimac_web.js";
import {motionWeights,createPilot} from "../../scripts/motion.js";
import {createReadout} from "../../scripts/flight_brain.js";
import {chooseVehicle} from "../../scripts/dispatch.js";
import {createFleet,airspace,formation,valley,packagesFor} from "../../scripts/flight.js";
import {rng} from "../../scripts/living_world.js";

const root=new URL("../../checkpoints/",import.meta.url);
const hasMotion=existsSync(new URL("flight-06/motion.bin",root));
const hasNet=process.env.MINIMAC_MODEL==="1"&&existsSync(new URL("minimac-web/manifest.json",root));
async function read(name){
  const bytes=await readFile(new URL(name,root));
  return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
}
const order={kind:"deliver",payload:1,to:{x:0,z:0}};
function drone(id,seconds,spare,charge=100){
  return {id,kind:"drone",speed:1,payload:2,charge,pose:()=>({x:seconds,z:0}),
    routeTo:()=>({length:seconds,seconds,energy:1,spare})};
}

test("only a bounded model penalty can change a feasible automatic delivery",()=>{
  const fleet=[drone("D1",1,-2),drone("D2",2,40),drone("D3",3,40)];
  const ranking={costs:[{id:"D2",cost:5},{id:"D1",cost:-Infinity}]};
  assert.equal(chooseVehicle(fleet,order).vehicle.id,"D2");
  const pick=chooseVehicle(fleet,order,ranking);
  assert.equal(pick.baseline,"D2");
  assert.equal(pick.vehicle.id,"D3");
  assert.equal(chooseVehicle(fleet,{...order,kind:"click"},ranking).vehicle.id,"D2");
  assert.equal(chooseVehicle(fleet,{...order,payload:3},ranking).vehicle,null);
  for(const cost of [NaN,-1,Infinity,13])assert.equal(chooseVehicle(fleet,order,{costs:[{id:"D2",cost}]}).vehicle.id,"D2");
});

test("corrupt packages never execute",async()=>{
  await assert.rejects(()=>loadMiniMac(async()=>new ArrayBuffer(500)),/manifest mismatch/);
  await assert.rejects(()=>motionWeights(new ArrayBuffer(67960)),/Unverified/);
});

test("Q8 routes each token through all layers and learns only after feedback",{skip:!hasNet},async()=>{
  const net=await loadMiniMac(name=>read("minimac-web/"+name));
  const ids=net.encode("The city is");
  assert.deepEqual(ids,[544,1080,360]);
  const {hidden,routes}=await net.forward([ids.map(net.embed)]);
  const logits=net.logits(hidden[0]);
  assert.equal(logits.indexOf(Math.max(...logits)),1425);
  for(const row of routes[0]){
    assert.equal(row.length,16);
    assert.ok(row.every((id,i)=>id>=0&&id<(i<5?7:6)));
  }
  assert.notDeepEqual(routes[0][0],routes[0][1]);
  assert.equal(new Set(routes[0].flat()).size>2,true);
  const head=await createReadout(net);
  const offers=[{id:"D1",seconds:15,energy:4,charge:30},{id:"D2",seconds:16,energy:4,charge:95}];
  const costs=await head.rank(offers);
  const fleet=[drone("D1",15,10,30),drone("D2",16,75,95)];
  assert.equal(chooseVehicle(fleet,order,{costs}).vehicle.id,"D2");
  assert.equal(head.revision,0);
  const {vector,prediction,cost}=costs[1];
  await head.learn(vector,prediction,55,12,95);
  assert.equal(head.revision,1);
  assert.equal(head.shadow().pairs,1);
  assert.equal(head.shadow().mse,head.shadow().baseline);
  assert.notEqual((await head.rank(offers))[1].cost,cost);
  await assert.rejects(()=>head.rank([{...offers[0],charge:NaN}]),/Invalid/);
});

test("controller consumes only executed frames and preserves exact stopping",{skip:!hasMotion},async()=>{
  const factory=await motionWeights(await read("flight-06/motion.bin"));
  const pilot=createPilot(factory());
  const track=pilot.track(5);
  track.steer(0,{vx:0,vz:0,x:0,z:0},8,1);
  assert.equal(pilot.stats().revision,0);
  pilot.observe(track.samples[0],[.1,0]);
  const once=pilot.stats();
  assert.equal(once.revision,1);
  assert.ok(once.delta>0);
  pilot.observe(track.samples[0],[0,0]);
  assert.deepEqual(pilot.stats(),once);
  const blank=new Uint8ClampedArray(160*96*4);
  for(const seed of [3,11,18]){
    const site=valley(seed,"small",rng(seed)),space=airspace(site,packagesFor(site,rng(seed)));
    space.pilot=createPilot(factory());
    const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
    const events=[];
    const fleet=createFleet(space,poses,e=>events.push(e),()=>{},{sliceMs:Infinity});
    fleet.send("survey");
    for(let n=0;n<1500;n++){
      fleet.tick(1/60);
      if(fleet.scanning)fleet.observe(blank,160,96);
      for(const [i,p] of poses.entries()){
        assert.ok(space.safe(p.x,p.y,p.z));
        for(const q of poses.slice(i+1))assert.ok(Math.hypot(p.x-q.x,p.z-q.z)>=1.2||Math.abs(p.y-q.y)>=1);
      }
    }
    assert.ok(space.pilot.stats().applied>20);
    assert.ok(!events.some(e=>e.event==="rejected"));
    fleet.stop();
    const stopped=structuredClone(poses),before=space.pilot.stats();
    for(let n=0;n<60;n++)fleet.tick(1/60);
    assert.deepEqual(poses,stopped);
    assert.deepEqual(space.pilot.stats(),before);
  }
});
