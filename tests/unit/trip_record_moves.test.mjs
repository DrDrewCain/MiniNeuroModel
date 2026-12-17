import test from "node:test";
import assert from "node:assert/strict";
import {roverWorld,recordRovers,SENSE_FIELDS} from "../../scripts/trip_record.js";
import {manifest,roverSource,chicago,chicagoPlace} from "./trip_fixtures.mjs";

const run=(moves,options={})=>recordRovers(roverWorld({layer:chicago,manifest,seed:3,rovers:3,source:roverSource,moves}),{seed:3,seconds:1500,place:chicagoPlace,sense:true,drain:900,...options});
const plain=run(0),explored=run(.3);

test("an explorer that never explores leaves every row as it was without one",()=>{
  const silent=run(1e-12);
  assert.equal(JSON.stringify(silent.decisions),JSON.stringify(plain.decisions));
  assert.equal(JSON.stringify(silent.motion),JSON.stringify(plain.motion));
  assert.equal(plain.meta.moves,0);
  assert.deepEqual(plain.moves,{holds:{},routes:{}});
});

test("explored paces are held for one to six seconds and logged with the options offered, kerb and crowd",()=>{
  assert.equal(explored.meta.moves,.3);
  const holds=Object.values(explored.moves.holds).flat();
  assert.ok(holds.length>=10,holds.length+" holds");
  for(const hold of holds){
    assert.ok(hold.held>0&&hold.held<=6);
    assert.ok(hold.options.length>=2&&hold.options.includes(hold.pace));
    assert.equal(typeof hold.kerb,"boolean");
    assert.equal(typeof hold.crowd,"boolean");
  }
  assert.ok(holds.some(h=>h.pace===0)&&holds.some(h=>h.pace===.5));
  assert.ok(holds.some(h=>h.kerb)||holds.some(h=>h.crowd));
  assert.deepEqual(explored.meta.kerbM,8);
  assert.deepEqual(explored.meta.crowdPeople,3);
});

test("each delivered order records the route chosen among the alternatives offered, in metres",()=>{
  const finished=explored.decisions.filter(d=>d.outcome);
  assert.ok(finished.length>=3);
  for(const d of finished){
    assert.ok(Number.isInteger(d.route.chosen)&&d.route.chosen>=0&&d.route.chosen<=d.route.alternatives.length);
    for(const other of d.route.alternatives)assert.ok(other.length>0&&other.length<4*d.quote.length&&Number.isFinite(other.seconds)&&other.spare>=0,JSON.stringify([d.quote.length,other]));
  }
  const chosen=Object.values(explored.moves.routes).flat();
  assert.equal(chosen.length,finished.filter(d=>d.route.chosen>0).length+chosen.filter(c=>c.choice===0).length);
  assert.ok(plain.decisions.filter(d=>d.outcome).every(d=>d.route.chosen===0));
});

test("a sensed row says whether the rover was holding a chosen pace",()=>{
  const at=SENSE_FIELDS.indexOf("pace");
  assert.ok(at>=0);
  const paces=Object.values(explored.motion).flat().map(r=>r[at]);
  assert.ok(paces.includes(0)&&paces.includes(.5)&&paces.includes(1));
});
