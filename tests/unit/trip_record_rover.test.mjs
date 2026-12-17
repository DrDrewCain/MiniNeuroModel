import test from "node:test";
import assert from "node:assert/strict";
import {roverWorld,recordRovers,trainingRows} from "../../scripts/trip_record.js";
import {manifest,roverSource,chicago} from "./trip_fixtures.mjs";

const roverTrips=recordRovers(roverWorld({layer:chicago,manifest,seed:3,rovers:3,source:roverSource}),{seed:3,seconds:2400,place:{lat:41.88,lon:-87.63}});

test("a rover decision row is chosen by the simulator's dispatch among free rovers and measured by the rover's own reports",()=>{
  assert.equal(JSON.stringify(recordRovers(roverWorld({layer:chicago,manifest,seed:3,rovers:3,source:roverSource}),{seed:3,seconds:2400,place:{lat:41.88,lon:-87.63}})),JSON.stringify(roverTrips));
  const rows=trainingRows(roverTrips);
  assert.ok(rows.length>=1,"no rover rows: "+JSON.stringify(roverTrips.excluded));
  for(const row of rows){
    assert.deepEqual(Object.keys(row),["id","at","site","machine","fleet","order","air","traffic","candidates","choice","action","quote","outcome","route","status"]);
    assert.equal(row.machine.kind,"rover");
    assert.equal(row.action.vehicle,row.machine.id);
    assert.deepEqual(Object.keys(row.traffic).sort(),["cars","people"]);
    assert.equal(row.quote.legs.length,2);
    for(const leg of row.quote.legs)assert.ok(Number.isInteger(leg.crossings)&&leg.roadMetres>=0&&leg.bridgeMetres>=0);
    assert.deepEqual([row.outcome.outcome,row.outcome.job.offer,row.outcome.job.placed,row.order.offer,row.order.placed],["delivered",1,"auto",1,"auto"]);
    const [t0,t1,t2,t3,t4]=row.outcome.stamps;
    assert.ok(t0===row.at&&t0<t1&&t1<t2&&t2<t3&&t3<t4,JSON.stringify(row.outcome.stamps));
    assert.equal(row.outcome.legs.length,2);
    assert.ok(Math.abs(row.outcome.legs[0].seconds+row.outcome.legs[1].seconds-row.outcome.seconds)<=.005);
    assert.ok(Math.abs(row.outcome.seconds-(t4-t0))<=.25,"the machine's own seconds "+row.outcome.seconds+" against the stamps "+(t4-t0));
    for(const leg of row.outcome.legs){
      assert.deepEqual(Object.keys(leg.waits),["start","signal","giveWay","handling","chosen"]);
      assert.ok(leg.waits.signal+leg.waits.giveWay+leg.waits.start+leg.waits.handling<=leg.seconds+1e-6);
    }
    assert.ok(row.outcome.energyWh>0&&Math.abs(row.outcome.energyWh-row.outcome.energy*roverTrips.meta.packWh/100)<=.005);
  }
  assert.equal(roverTrips.meta.packWh,150);
  assert.ok(roverTrips.decisions.every(d=>d.choice.p===0&&d.choice.explored===false),"without exploration every row is the dispatcher's own choice");
});

test("an order no rover can carry, or one a rover refuses, never becomes a rover row",()=>{
  const ids=new Set(trainingRows(roverTrips).map(row=>row.id));
  const reasons=new Set(Object.values(roverTrips.excluded));
  assert.ok(reasons.has("no rover carries it"),JSON.stringify(roverTrips.excluded));
  for(const id of Object.keys(roverTrips.excluded))assert.equal(ids.has(id),false);
});

