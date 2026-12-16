import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {TRIP_SCHEMA,droneWorld,recordDrones,roverWorld,recordRovers,trainingRows,episodeDigest} from "../../scripts/trip_record.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const roverSource=JSON.parse(readFileSync(new URL("../../assets/models/delivery_rover.json",import.meta.url))).source;
const chicago=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
const place={lat:46.8,lon:-91};

function campTrips(options={}){
  return recordDrones(droneWorld({kind:"camp",seed:11,manifest}),{seed:11,seconds:150,place,...options});
}

const plain=campTrips();

test("one seed gives the same drone episode twice, byte for byte",()=>{
  assert.equal(JSON.stringify(campTrips()),JSON.stringify(plain));
  assert.equal(plain.schema,TRIP_SCHEMA);
  assert.equal(plain.meta.planning.lookMs>0,true);
});

test("recording the trips does not change what the fleet does",()=>{
  const bare=campTrips({capture:false});
  assert.equal(bare.meta.events,plain.meta.events);
  assert.equal(bare.meta.eventsDigest,plain.meta.eventsDigest);
  assert.equal(bare.decisions.length,0);
});

test("a drone decision row holds the situation, the action, the planner's quote and what the simulator measured",()=>{
  const rows=trainingRows(plain);
  assert.ok(rows.length>=3,"only "+rows.length+" rows");
  for(const row of rows){
    assert.deepEqual(Object.keys(row),["id","at","site","machine","fleet","order","air","candidates","action","quote","outcome","status"]);
    assert.equal(row.machine.kind,"drone");
    assert.equal(row.action.vehicle,row.machine.id);
    assert.equal(row.action.route.length,2);
    for(const leg of row.action.route)assert.ok(leg.length>=1&&leg.every(point=>point.length===3));
    assert.deepEqual(Object.keys(row.air).sort(),["condition","daylight","freezing","intensity","rain","snow","snowCover","temperature","thunder","visibility","wet","windGust","windSpeed","windToward"]);
    assert.equal(row.quote.legs.length,2);
    assert.ok(Math.abs(row.quote.seconds-row.quote.legs[0].seconds-row.quote.legs[1].seconds)<=.002);
    assert.ok(Math.abs(row.quote.seconds-row.candidates.find(c=>c.vehicle===row.action.vehicle).features.seconds)<=.002,"the recorded route is not the one that was priced");
    const {outcome}=row;
    assert.deepEqual([outcome.outcome,outcome.delivered,row.order.offer,row.order.placed],["delivered",true,1,"auto"]);
    const [t0,t1,t2,t3,t4]=outcome.stamps;
    assert.ok(t0===row.at&&t0<=t1&&t1<t2&&t2<=t3&&t3<t4,JSON.stringify(outcome.stamps));
    assert.ok(Math.abs(outcome.seconds-(t4-t0))<=.002);
    assert.equal(outcome.legs.length,2);
    assert.ok(Math.abs(outcome.legs[0].seconds+outcome.legs[1].seconds-outcome.seconds)<=.005);
    assert.ok(Math.abs(outcome.legs[0].energy+outcome.legs[1].energy-outcome.energy)<=.005);
    assert.ok(Math.abs(outcome.legs[0].distance+outcome.legs[1].distance-outcome.distance)<=.005);
    for(const leg of outcome.legs){
      assert.deepEqual(Object.keys(leg),["distance","energy","seconds","waits"]);
      assert.deepEqual(Object.keys(leg.waits),["start","hold","handling"]);
      assert.ok(leg.distance>0&&leg.waits.start+leg.waits.hold+leg.waits.handling<=leg.seconds+1e-6,JSON.stringify(leg));
      assert.ok(Math.abs(leg.waits.handling-3)<=.05,"a winch takes 3 s: "+leg.waits.handling);
    }
  }
});

test("step transitions record each drone's state, its control and the state that followed",()=>{
  const track=plain.tracks.D1;
  assert.deepEqual(plain.meta.trackFields,["t","x","y","z","yaw","vx","vy","vz","charge","stage","tx","ty","tz"]);
  assert.ok(track.length>=100);
  for(let k=1;k<track.length;k++)assert.ok(track[k][0]>track[k-1][0]);
});

function interrupted(){
  let clicked=false,recalled=false;
  const script=(fleet,clock)=>{
    if(!clicked&&clock>=8){clicked=true;fleet.errand(10,10,"by the clicked spot");}
    const carrier=fleet.errands.find(job=>job.kind==="deliver"&&!job.carrying&&!job.arrived);
    if(!recalled&&carrier&&clock>=12){recalled=true;fleet.send("D"+(carrier.index+1)+" go recharge");}
  };
  return recordDrones(droneWorld({kind:"camp",seed:11,manifest}),{seed:11,seconds:150,place,script});
}

test("a click, a recall that re-offers an order and an order left unfinished never become training rows, and each is counted",()=>{
  const episode=interrupted();
  const ids=new Set(trainingRows(episode).map(row=>row.id));
  const excluded=Object.entries(episode.excluded);
  assert.ok(excluded.some(([id,reason])=>id.startsWith("O")&&reason==="click"),JSON.stringify(excluded));
  assert.ok(excluded.some(([,reason])=>reason==="re-offered"||reason==="released"),JSON.stringify(excluded));
  for(const [id] of excluded)assert.equal(ids.has(id),false,id+" is excluded but became a row");
  for(const row of trainingRows(episode))assert.ok(row.id.startsWith("S"));
  const unfinished=episode.decisions.filter(d=>d.status==="unfinished");
  for(const row of unfinished)assert.equal(ids.has(row.id),false);
});

test("an episode digest changes with the seed and not with the run",()=>{
  const other=recordDrones(droneWorld({kind:"camp",seed:12,manifest}),{seed:12,seconds:60,place});
  assert.notEqual(episodeDigest(other),episodeDigest(plain));
  assert.equal(episodeDigest(campTrips()),episodeDigest(plain));
});

const roverTrips=recordRovers(roverWorld({layer:chicago,manifest,seed:3,rovers:3,source:roverSource}),{seed:3,seconds:2400,place:{lat:41.88,lon:-87.63}});

test("a rover decision row is chosen by the simulator's dispatch among free rovers and measured by the rover's own reports",()=>{
  assert.equal(JSON.stringify(recordRovers(roverWorld({layer:chicago,manifest,seed:3,rovers:3,source:roverSource}),{seed:3,seconds:2400,place:{lat:41.88,lon:-87.63}})),JSON.stringify(roverTrips));
  const rows=trainingRows(roverTrips);
  assert.ok(rows.length>=1,"no rover rows: "+JSON.stringify(roverTrips.excluded));
  for(const row of rows){
    assert.deepEqual(Object.keys(row),["id","at","site","machine","fleet","order","air","traffic","candidates","action","quote","outcome","status"]);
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
      assert.deepEqual(Object.keys(leg.waits),["start","signal","giveWay","handling"]);
      assert.ok(leg.waits.signal+leg.waits.giveWay+leg.waits.start+leg.waits.handling<=leg.seconds+1e-6);
    }
    assert.ok(row.outcome.energyWh>0&&Math.abs(row.outcome.energyWh-row.outcome.energy*roverTrips.meta.packWh/100)<=.005);
  }
  assert.equal(roverTrips.meta.packWh,150);
});

test("an order no rover can carry, or one a rover refuses, never becomes a rover row",()=>{
  const ids=new Set(trainingRows(roverTrips).map(row=>row.id));
  const reasons=new Set(Object.values(roverTrips.excluded));
  assert.ok(reasons.has("no rover carries it"),JSON.stringify(roverTrips.excluded));
  for(const id of Object.keys(roverTrips.excluded))assert.equal(ids.has(id),false);
});
