import test from "node:test";
import assert from "node:assert/strict";
import {roverWorld,recordRovers,SENSE_FIELDS,SENSE_NEIGHBOURS,SENSE_RADIUS_M,SENSE_RAY_M} from "../../scripts/trip_record.js";
import {manifest,roverSource,chicago,chicagoPlace} from "./trip_fixtures.mjs";

const run=options=>recordRovers(roverWorld({layer:chicago,manifest,seed:3,rovers:3,source:roverSource}),{seed:3,seconds:1500,place:chicagoPlace,...options});
const sensed=run({sense:true});
const at=name=>SENSE_FIELDS.indexOf(name);

test("sensing records each rover once a second as it could sense itself and its surroundings, and changes nothing the fleet does",()=>{
  assert.equal(JSON.stringify(run({sense:true})),JSON.stringify(sensed));
  assert.equal(JSON.stringify(run({}).decisions),JSON.stringify(sensed.decisions));
  assert.deepEqual(sensed.meta.senseFields,SENSE_FIELDS);
  assert.equal(sensed.meta.scale,.25);
  assert.equal(sensed.meta.units,"metres");
  assert.deepEqual(sensed.meta.sensePrivileged,["crossing_change"]);
  assert.equal(sensed.meta.openOrders,3,"the order stream may hold as many open orders as there are rovers, so no rover sits idle for want of one");
  for(const rows of Object.values(sensed.motion)){
    assert.ok(rows.length>=1500);
    rows.forEach((row,k)=>{
      assert.equal(row.length,SENSE_FIELDS.length);
      if(k)assert.ok(Math.abs(row[at("t")]-rows[k-1][at("t")]-1)<1e-6);
    });
  }
  assert.ok(sensed.meta.weather.length>=25&&sensed.meta.weather.every(w=>w.length===sensed.meta.weatherFields.length));
});

test("each sensed row lists the nearest people, cars and machines within the radius in the rover's own frame, nearest first",()=>{
  let seen=0;
  for(const rows of Object.values(sensed.motion))for(const row of rows){
    let last=0;
    for(let k=0;k<SENSE_NEIGHBOURS;k++){
      const kind=row[at("n"+k+"_kind")],f=row[at("n"+k+"_f")],s=row[at("n"+k+"_s")];
      assert.ok([0,1,2,3].includes(kind));
      if(!kind){assert.equal(f,0);assert.equal(s,0);continue;}
      const d=Math.hypot(f,s);
      assert.ok(d<=SENSE_RADIUS_M+1e-6&&d+1e-6>=last);
      last=d;seen++;
    }
    for(let k=0;k<8;k++){const free=row[at("free_"+k)];assert.ok(free>=0&&free<=SENSE_RAY_M);}
    assert.ok(row[at("people_near")]>=0&&row[at("cars_near")]>=0);
  }
  assert.ok(seen>100,"almost nobody was ever near a rover: "+seen);
});

test("the distance a rover drove on a delivered trip is the sum of its sensed speeds over that trip",()=>{
  const delivered=sensed.decisions.filter(d=>d.status==="delivered");
  assert.ok(delivered.length>=1);
  for(const d of delivered){
    const rows=sensed.motion[d.machine.id].filter(r=>r[at("t")]>d.outcome.stamps[0]&&r[at("t")]<=d.outcome.stamps.at(-1)+1e-6);
    const summed=rows.reduce((t,r)=>t+r[at("speed")],0),metres=d.outcome.distance;
    assert.ok(Math.abs(summed-metres)<=.03*metres+3,d.id+" summed "+summed+" against "+metres);
  }
});

test("after the last order the episode keeps running until every trip it started has closed",()=>{
  const drained=run({drain:3600});
  assert.ok(drained.decisions.length>=1);
  assert.ok(drained.decisions.every(d=>d.status!=="open"&&d.status!=="unfinished"),JSON.stringify(drained.decisions.map(d=>d.status)));
  assert.ok(drained.decisions.every(d=>d.at<=1500+1e-6));
  assert.ok(drained.meta.drained>=0&&drained.meta.drained<=3600);
  const cut=run({});
  assert.ok(cut.decisions.some(d=>d.status==="unfinished"),"the plain episode should cut at least one trip short for this test to mean anything");
});

test("every row lists the bids of every free rover that carries the parcel, explored or not",()=>{
  for(const d of sensed.decisions){
    const free=d.fleet.filter(m=>m.id===d.machine.id||m.state==="docked").length;
    assert.ok(d.candidates.length>=1&&d.candidates.length<=free);
    assert.ok(d.candidates.some(c=>c.vehicle===d.machine.id));
  }
  assert.ok(sensed.decisions.some(d=>d.candidates.length>1));
});

test("every length in a rover row is in metres: the quoted legs add up to the route drawn, measured in metres",()=>{
  for(const d of sensed.decisions){
    const route=d.action.route[0];
    let drawn=0;
    for(let k=1;k<route.length;k++)drawn+=Math.hypot(route[k][0]-route[k-1][0],route[k][2]-route[k-1][2]);
    const quoted=d.quote.legs.reduce((t,l)=>t+l.length,0);
    assert.ok(Math.abs(drawn-quoted)<=.02*quoted+2,d.id+" drew "+drawn+" m against "+quoted+" m quoted");
    if(d.status!=="delivered")continue;
    const moving=sensed.motion[d.machine.id].filter(r=>r[at("t")]>d.outcome.stamps[0]&&r[at("t")]<=d.outcome.stamps.at(-1)&&r[at("speed")]>.5).length;
    const pace=d.outcome.distance/moving;
    assert.ok(pace>1.2&&pace<2,d.id+" drove "+pace+" per moving second where a rover drives 1.8 m/s");
  }
});
