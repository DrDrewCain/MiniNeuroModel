import test from "node:test";
import assert from "node:assert/strict";
import {createFleet,airspace,advanceFlight,command,formation,fleetPlan,packagesFor,readLabel,valley} from "../../scripts/flight.js";
import {hash,rng} from "../../scripts/living_world.js";

function sample(seed=11,size="small"){
  const site=valley(seed,size,rng(seed));
  const packages=packagesFor(site,rng(hash(seed,"parcels")));
  return airspace(site,packages);
}

function fly(space,poses,targets,check){
  const plan=fleetPlan(space,poses,targets);
  for(const {paths:phase} of plan){
    while(phase.some(path=>path.length)){
      phase.forEach((path,i)=>{if(path.length)advanceFlight(path,poses[i],.05);});
      check();
    }
  }
}

test("the lead holds its exact station while the others survey nearby",()=>{
  const space=sample(),anchor=command(space,space.home,"patrol the south grove").to;
  const poses=formation(space,anchor,6).map(p=>({...p,yaw:0}));
  const before={...poses[0]};
  fly(space,poses,formation(space,anchor,6,.68,3.5),()=>assert.deepEqual(poses[0],before));
  assert.notEqual(poses[3].z,0);
});

test("six drones stay clear during simultaneous crossings on seeded outdoor sites",()=>{
  for(const size of ["small","medium","large"])for(let seed=0;seed<8;seed++){
    const space=sample(seed,size);
    assert.equal(space.pads.length,6);
    const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
    const check=()=>{
      for(const [i,p] of poses.entries()){
        assert.ok(Number.isFinite(p.yaw));
        for(const q of poses.slice(i+1))assert.ok(Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)>=1.0);
        for(const [x,z,w,d,h] of space.boxes){
          if(Math.abs(x-p.x)<w/2+.43&&Math.abs(z-p.z)<d/2+.43)assert.ok(p.y>=h+.4);
        }
      }
    };
    fly(space,poses,space.pads,check);
    fly(space,poses,space.pads.slice().reverse(),check);
  }
});

test("ordered commands use metres, altitude, named places and explicit stop",()=>{
  const space=sample(),p={x:0,y:2.3,z:0,yaw:0};
  assert.equal(command(space,p,"stop").type,"stop");
  assert.equal(command(space,p,"find the red parcel").type,"search");
  assert.equal(command(space,p,"return home").to.z,7);
  assert.equal(command(space,p,"go to the river camp").to.x,10.5);
  assert.equal(command(space,p,"forward 3 m").to.x,3);
  assert.equal(command(space,p,"up 2 m").to.y,4.3);
  for(const bad of ["go to 300, 200","down 8 m","go to nowhere","up NaN","go to -30, 0"]){
    assert.throws(()=>command(space,p,bad),Error);
  }
});

export function redLabel(){
  const pixels=new Uint8ClampedArray(160*96*4);
  // Independent camera fixture for label 45, low bit first, then its complement.
  const rows=["cccccc","c1011c","c0100c","c0100c","c1011c","cccccc"];
  for(let y=0;y<36;y++)for(let x=0;x<36;x++){
    const color=rows[y/6|0][x/6|0];
    pixels.set(color==="c"?[0,240,255,255]:color==="1"?[255,255,255,255]:[0,0,0,255],((30+y)*160+x+62)*4);
  }
  return pixels;
}

test("a clean frame identifies the parcel while cropped or corrupt labels fail closed",()=>{
  const pixels=redLabel();
  assert.equal(readLabel(pixels,160,96).id,45);
  for(let i=36;i<42;i++)pixels.fill(0,(i*160+68)*4,(i*160+74)*4);
  assert.equal(readLabel(pixels,160,96),null);
  assert.equal(readLabel(new Uint8ClampedArray(160*96*4),160,96),null);
});

function fleetFixture(count=6,seed=11,size="small"){
  const space=sample(seed,size);
  const poses=formation(space,space.home,count).map(p=>({...p,yaw:0}));
  const events=[];
  const fleet=createFleet(space,poses,event=>events.push(event),()=>{});
  function until(condition){
    for(let i=0;i<1600;i++){
      if(condition())return;
      fleet.tick(.1);
    }
    assert.fail("Timed out. Last event "+JSON.stringify(events.at(-1)));
  }
  return {poses,events,fleet,until};
}
const blank=new Uint8ClampedArray(160*96*4);

test("one instruction keeps searching, confirms twice, holds through peer flights, loses and reacquires",()=>{
  const {poses,events,fleet,until}=fleetFixture();
  fleet.send("find the red parcel");
  until(()=>fleet.scanning);
  const first=fleet.cameraIndex;
  fleet.observe(redLabel(),160,96);
  assert.ok(!events.some(r=>r.event==="confirmed"));
  fleet.observe(redLabel(),160,96);
  assert.equal(events.at(-1).event,"confirmed");
  const station={...poses[first]};
  while(fleet.scanning)fleet.observe(blank,160,96);
  const peer={...poses[1]};
  until(()=>fleet.scanning);
  assert.deepEqual(poses[first],station);
  assert.notDeepEqual(poses[1],peer);
  while(fleet.scanning)fleet.observe(blank,160,96);
  assert.ok(events.some(r=>r.event==="lost"));
  assert.equal(fleet.highlighted(first),false);
  until(()=>fleet.scanning);
  while(fleet.scanning)fleet.observe(fleet.cameraIndex===3?redLabel():blank,160,96);
  assert.deepEqual(events.filter(r=>r.event==="confirmed").map(r=>r.drone),[1,4]);
  assert.equal(events.filter(r=>r.event==="command").length,1);
});

test("stop holds every aircraft mid-flight, then a new order takes the fleet home",()=>{
  const {fleet,poses,events,until}=fleetFixture();
  const home=poses.map(({x,y,z})=>({x,y,z}));
  fleet.send("survey");fleet.tick(5);fleet.tick(.2);
  fleet.send("patrol the ridge");fleet.send("stop");
  const held=structuredClone(poses);
  for(let i=0;i<100;i++)fleet.tick(.1);
  assert.deepEqual(poses,held);
  fleet.send("return home");
  until(()=>events.at(-1).event==="arrived");
  assert.equal(events.at(-1).command,"Home");
  assert.equal(poses[0].z,7);
  assert.equal(poses[0].x,0);
  assert.deepEqual(poses.map(({x,y,z})=>({x,y,z})),home);
});

test("a paused search continues its original pass without a replacement order",()=>{
  const {fleet,events,poses,until}=fleetFixture();
  fleet.send("find the red parcel");
  fleet.tick(.6);
  const start=structuredClone(poses);
  fleet.stop();
  fleet.tick(4);
  assert.deepEqual(poses,start);
  fleet.send("resume");
  until(()=>fleet.scanning);
  fleet.stop();fleet.send("resume");
  assert.equal(fleet.scanning,true);
  fleet.observe(redLabel(),160,96);
  fleet.observe(redLabel(),160,96);
  assert.equal(events.at(-1).event,"confirmed");
  assert.equal(events.at(-1).pass,1);
  assert.equal(events.filter(e=>e.event==="assignment").length,1);
});

test("survey assigns the same six inspection points with minimum horizontal travel",()=>{
  const {fleet,poses}=fleetFixture();
  const {pads}=sample();
  function optimal(i,available){
    if(!available.length)return 0;
    return Math.min(...available.map((p,j)=>Math.hypot(poses[i].x-p.x,poses[i].z-p.z)+
      optimal(i+1,available.filter((_,k)=>k!==j))));
  }
  fleet.send("survey");
  assert.deepEqual(new Set(fleet.targets),new Set(pads));
  const travel=fleet.targets.reduce((sum,p,i)=>sum+Math.hypot(poses[i].x-p.x,poses[i].z-p.z),0);
  assert.ok(Math.abs(travel-optimal(0,pads))<1e-6);
});

test("formation spreads around an open station and adapts near trees and boundaries",()=>{
  const site={extent:[-8,8,-8,8],start:[0,0],boxes:[]};
  const field=airspace(site,[]);
  const ring=formation(field,field.home,6);
  for(const axis of ["x","z"])assert.ok(Math.abs(ring.reduce((sum,p)=>sum+p[axis],0))<.001);
  const wooded=airspace({...site,start:[6.8,0],boxes:[[4.3,0,1,1,5]]},[]);
  const team=formation(wooded,wooded.home,6);
  for(const [i,p] of team.entries()){
    assert.equal(p.y,2.3);
    assert.ok(wooded.safe(p.x,p.y,p.z));
    for(const q of team.slice(i+1))assert.ok(Math.hypot(p.x-q.x,p.z-q.z)>1.3);
  }
});

test("no operator input between survey passes for each fleet and map size",()=>{
  for(const count of [1,3,6])for(const size of ["small","medium","large"]){
    const {fleet,events}=fleetFixture(count,37,size);
    fleet.send("survey");
    for(let i=0;i<3500;i++){
      fleet.tick(.1);
      if(fleet.scanning)fleet.observe(blank,160,96);
    }
    assert.equal(events.some(e=>e.event==="rejected"||e.event==="confirmed"),false);
    const scans=events.filter(e=>e.event==="scan");
    assert.equal(new Set(scans.map(e=>JSON.stringify(e.xyz))).size,6);
    assert.ok(scans.length>6);
  }
});


test("a sparse yard offers inspectable cases at clear ground waypoints",()=>{
  const yard={extent:[-10,10,-8,8],start:[0,0,0],boxes:[[1,2,1,1,2]],tags:["column"],
    waypoints:[[0,0],[1,2],[3,3],[3.1,3],[6,1],[-3,-3]]};
  const cases=packagesFor(yard,rng(11));
  assert.deepEqual(cases.map(({x,z})=>[x,z]),[[3,3],[6,1],[-3,-3]]);
});
