import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readdirSync,readFileSync,statSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {episodePlan,collect,episodeName,deadline,simulatorFiles} from "../../scripts/collect_trips.js";

test("the plan names every episode once, drones over kinds and cities, rovers over cities only",()=>{
  const plan=episodePlan({machine:"drone",kinds:["camp","coast"],cities:["boston"],seeds:[1,2],seconds:60});
  assert.deepEqual(plan.map(episodeName),["drone-camp-1","drone-camp-2","drone-coast-1","drone-coast-2","drone-boston-1","drone-boston-2"]);
  const rovers=episodePlan({machine:"rover",kinds:["camp"],cities:["boston"],seeds:[4],seconds:60});
  assert.deepEqual(rovers.map(episodeName),["rover-boston-4"]);
});

test("collecting writes one gzip file per episode, skips what exists and stops starting episodes once the budget is spent",()=>{
  const out=mkdtempSync(join(tmpdir(),"trips-"));
  try{
    const plan=episodePlan({machine:"drone",kinds:["camp"],cities:[],seeds:[1,2,3],seconds:30});
    let clock=0;
    const first=collect({out,plan,budgetSeconds:5,now:()=>clock,after:()=>{clock+=6;}});
    assert.deepEqual(first.written,["drone-camp-1"]);
    assert.deepEqual(first.remaining,["drone-camp-2","drone-camp-3"]);
    const stamp=statSync(join(out,"drone-camp-1.json.gz")).mtimeMs;
    const second=collect({out,plan,budgetSeconds:100,now:()=>clock,after:()=>{clock+=6;}});
    assert.deepEqual(second.skipped,["drone-camp-1"]);
    assert.deepEqual(second.written,["drone-camp-2","drone-camp-3"]);
    assert.equal(statSync(join(out,"drone-camp-1.json.gz")).mtimeMs,stamp);
    const episode=JSON.parse(gunzipSync(readFileSync(join(out,"drone-camp-2.json.gz"))));
    assert.equal(episode.meta.seed,2);
    assert.match(episode.meta.simulator,/^[0-9a-f]{64}$/);
    assert.deepEqual(readdirSync(out).filter(name=>name.endsWith(".tmp")),[]);
  }finally{rmSync(out,{recursive:true,force:true});}
});

test("an overnight rover plan takes every city before the next seed, and records motion and drains its trips",()=>{
  const plan=episodePlan({machine:"rover",cities:["boston","berlin"],seeds:[1,2],seconds:60,explore:.3,sense:true,drain:900,bySeed:true,moves:.3});
  assert.deepEqual(plan.map(episodeName),["rover-boston-1","rover-berlin-1","rover-boston-2","rover-berlin-2"]);
  assert.ok(plan.every(e=>e.sense===true&&e.drain===900&&e.explore===.3&&e.moves===.3));
  const out=mkdtempSync(join(tmpdir(),"trips-"));
  try{
    const result=collect({out,plan:plan.slice(0,1),budgetSeconds:1e9});
    assert.deepEqual(result.written,["rover-boston-1"]);
    const episode=JSON.parse(gunzipSync(readFileSync(join(out,"rover-boston-1.json.gz"))));
    assert.equal(episode.meta.moves,.3);
    assert.throws(()=>collect({out,plan:plan.slice(1,2).map(e=>({...e,moves:0})),budgetSeconds:1e9}),/moves/);
  }finally{rmSync(out,{recursive:true,force:true});}
});

test("collecting stops starting episodes at the wall-clock deadline, and refuses a folder that holds another simulator or exploration share",()=>{
  const out=mkdtempSync(join(tmpdir(),"trips-"));
  try{
    const plan=episodePlan({machine:"drone",kinds:["camp"],cities:[],seeds:[1,2],seconds:20});
    let wall=1000;
    const first=collect({out,plan,budgetSeconds:1e9,until:1500,wall:()=>wall,after:()=>{wall+=600;}});
    assert.deepEqual(first.written,["drone-camp-1"]);
    assert.deepEqual(first.remaining,["drone-camp-2"]);
    const other=episodePlan({machine:"drone",kinds:["camp"],cities:[],seeds:[2],seconds:20,explore:.3});
    assert.throws(()=>collect({out,plan:other,budgetSeconds:1e9}),/explore/);
    assert.throws(()=>collect({out,plan,budgetSeconds:1e9,simulator:"0".repeat(64)}),/simulator/);
  }finally{rmSync(out,{recursive:true,force:true});}
});

test("a deadline given as a clock time is the next time the clock shows it",()=>{
  const evening=new Date(2026,11,15,21,30);
  assert.equal(deadline("07:00",evening),new Date(2026,11,16,7,0).getTime());
  assert.equal(deadline("23:00",evening),new Date(2026,11,15,23,0).getTime());
});

test("a slow city can be given fewer seeds than the rest",()=>{
  const plan=episodePlan({machine:"rover",cities:["boston","cairo"],seeds:[1,2,3],seconds:60,bySeed:true,caps:{cairo:1}});
  assert.deepEqual(plan.map(episodeName),["rover-boston-1","rover-cairo-1","rover-boston-2","rover-boston-3"]);
});

test("the simulator digest covers every module the recorder imports, directly or not",()=>{
  const files=simulatorFiles();
  for(const name of ["trip_record.js","rover_sense.js","ground.js","city_life.js","city_motion.js","people.js","field_detail.js","city_landmarks.js","flight.js","dispatch.js"])assert.ok(files.includes(name),name+" is missing from "+files.join(","));
  assert.deepEqual(files,[...files].sort());
});
