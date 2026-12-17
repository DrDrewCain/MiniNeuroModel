import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8ClampedArray(160*96*4),frame=1/60;
const named=["pointTaken","planner","giveWay","charging","wind"];

test("a drone that stands aside because another drone holds its pickup names that wait in its trip report, and every second it stood still on a leg after it first moved on that leg is named",()=>{
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const fleet=createFleet(space,poses,()=>{},()=>{},{energy:createEnergy(space,6)}),trips=[];
  fleet.onTrip(trip=>trips.push(trip));
  fleet.send("survey");
  const from=site.points.find(point=>point.role==="pickup"),drops=site.points.filter(point=>point.role==="drop"),parcel=parcelKinds[0];
  for(const [k,id] of ["P1","P2"].entries())assert.equal(fleet.deliver({id,kind:"deliver",from,to:drops[k%drops.length],parcel,payload:parcel.kg,due:3600,placed:"auto"}),null);
  const carriers=new Map(fleet.errands.filter(e=>e.id==="P1"||e.id==="P2").map(e=>[e.id,e.index]));
  const still=new Map([...carriers.keys()].map(id=>[id,0])),moved=new Set(),last=new Map([...carriers].map(([id,i])=>[id,{...poses[i]}]));
  const stage=new Map();
  let stoodAside=false;
  for(let n=0;n<900*60&&trips.length<2;n++){
    fleet.tick(frame);
    if(fleet.scanning)fleet.observe(blank,160,96);
    for(const [id,i] of carriers){
      const errand=fleet.errands.find(e=>e.id===id),p=poses[i],was=last.get(id);
      last.set(id,{...p});
      if(!errand)continue;
      const leg=errand.set.x+","+errand.set.z;
      if(stage.get(id)!==leg)moved.delete(id);
      stage.set(id,leg);
      const step=Math.hypot(p.x-was.x,p.y-was.y,p.z-was.z);
      if(step>0){moved.add(id);continue;}
      if(errand.winch||!moved.has(id))continue;
      still.set(id,still.get(id)+frame);
      stoodAside||=Math.hypot(p.x-errand.point.x,p.z-errand.point.z)>.5&&Math.hypot(errand.set.x-from.set.x,errand.set.z-from.set.z)<1e-9;
    }
  }
  assert.equal(trips.length,2,"the two deliveries did not both finish");
  assert.ok(stoodAside,"neither drone stood aside from the pickup");
  const waitsOf=trip=>Object.fromEntries(named.map(key=>[key,trip.legs.reduce((sum,leg)=>sum+(leg.waits[key]??NaN),0)]));
  const aside=trips.map(trip=>waitsOf(trip)).find(waits=>waits.pointTaken>0);
  assert.ok(aside,"no trip report names a wait for a taken point: "+JSON.stringify(trips.map(waitsOf)));
  for(const trip of trips){
    const waits=waitsOf(trip),total=named.reduce((sum,key)=>sum+waits[key],0),stood=still.get(trip.job.id);
    assert.ok(Math.abs(total-stood)<=3*frame,trip.id+" stood still "+stood.toFixed(3)+" s after it first moved, its report names "+total.toFixed(3)+" s: "+JSON.stringify(waits));
  }
});

test("a drone that stands still while the planner works out the fleet's next plan names that wait the planner's, not a wait for another drone",()=>{
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0})),clock={ms:0};
  const fleet=createFleet(space,poses,()=>{},()=>{},{energy:createEnergy(space,6),timer:()=>clock.ms++,sliceMs:1}),trips=[];
  fleet.onTrip(trip=>trips.push(trip));
  fleet.send("survey");
  const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop"),parcel=parcelKinds[0];
  assert.equal(fleet.deliver({id:"S1",kind:"deliver",from,to,parcel,payload:parcel.kg,due:3600,placed:"auto"}),null);
  for(let n=0;n<1800*60&&!trips.length;n++){fleet.tick(frame);if(fleet.scanning)fleet.observe(blank,160,96);}
  assert.equal(trips[0]?.outcome,"delivered","the delivery did not finish");
  const waits=named.map(key=>[key,trips[0].legs.reduce((sum,leg)=>sum+leg.waits[key],0)]);
  const planner=Object.fromEntries(waits).planner;
  assert.ok(planner>0,"a planner that takes a step a frame left no wait named for it: "+JSON.stringify(waits));
});
