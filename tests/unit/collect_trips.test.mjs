import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readdirSync,readFileSync,statSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {episodePlan,collect,episodeName} from "../../scripts/collect_trips.js";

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
