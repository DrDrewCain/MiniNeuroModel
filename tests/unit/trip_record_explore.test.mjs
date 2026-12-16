import test from "node:test";
import assert from "node:assert/strict";
import {roverWorld,recordRovers,cityGround,replayTrip} from "../../scripts/trip_record.js";
import {parcelKinds} from "../../scripts/delivery.js";
import {manifest,roverSource,chicago,chicagoPlace} from "./trip_fixtures.mjs";

test("with exploration a seeded share of rover orders goes to a random rover that can do the job, and each row says whether it was explored",()=>{
  const run=()=>recordRovers(roverWorld({layer:chicago,manifest,seed:3,rovers:4,source:roverSource}),{seed:3,seconds:3600,place:chicagoPlace,explore:.5});
  const explored=run();
  assert.equal(JSON.stringify(run()),JSON.stringify(explored));
  assert.equal(explored.meta.explore,.5);
  const decisions=explored.decisions;
  assert.ok(decisions.length>=6,"only "+decisions.length+" decisions");
  assert.ok(decisions.every(d=>d.choice.p===.5&&typeof d.choice.explored==="boolean"));
  const tried=decisions.filter(d=>d.choice.explored);
  assert.ok(tried.length>=1&&tried.length<decisions.length,tried.length+" of "+decisions.length+" explored");
  for(const d of tried){
    assert.ok(d.candidates.length>=1&&d.candidates.every(c=>c.value!==null),"an explored row lists only machines that can do the job");
    assert.ok(d.candidates.some(c=>c.vehicle===d.action.vehicle&&c.features));
  }
});

test("one order replayed on one rover gives the same seconds for the same traffic seed, and other traffic seeds move them",()=>{
  const ground=cityGround({layer:chicago,manifest});
  const from=ground.site.points.find(p=>p.role==="pickup"),to=ground.site.points.find(p=>p.role==="drop");
  const parcel=parcelKinds.find(kind=>kind.name==="delivery_carton_small");
  const order={id:"C1",from,to,parcel,payload:parcel.kg,due:null};
  const replay=traffic=>replayTrip(roverWorld({ground,seed:3,rovers:2,source:roverSource,trafficSeed:traffic}),{rover:0,order,warmup:30,limit:2400});
  const first=replay(1);
  assert.equal(first.outcome,"delivered",JSON.stringify(first));
  assert.ok(Number.isInteger(first.traffic.people)&&Number.isInteger(first.traffic.cars)&&first.quoted>0,"each replay records the traffic it started in and the quote");
  assert.deepEqual(replay(1),first);
  const others=[replay(2),replay(3)];
  assert.ok(others.every(o=>o.outcome==="delivered"));
  assert.ok(others.some(o=>o.seconds!==first.seconds),"traffic never changed the trip: "+[first,...others].map(o=>o.seconds));
});

