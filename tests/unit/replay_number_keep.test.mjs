import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const script=fileURLToPath(new URL("../../scripts/replay_number.mjs",import.meta.url));

function replay(extra){
  const dir=mkdtempSync(join(tmpdir(),"replay-keep-"));
  const hidden=join(dir,"hidden.jsonl"),recording=join(dir,"camp.jsonl"),kept=join(dir,"kept.json");
  writeFileSync(hidden,JSON.stringify({key:"camp-3-o1-D1",A:null,B:[0.5]})+"\n");
  writeFileSync(recording,JSON.stringify({type:"header",place:"camp",seed:3,perMetre:1})+"\n");
  const done=spawnSync(process.execPath,[script,"--hidden",hidden,"--order","offers-first",...extra(kept),recording],{encoding:"utf8"});
  return {done,kept,dir};
}

test("with --keep the replay writes each recording's run with its order, facts, gates and scored deliveries",()=>{
  const {done,kept,dir}=replay(path=>["--keep",path]);
  try{
    assert.equal(done.status,0,done.stderr);
    const runs=JSON.parse(readFileSync(kept,"utf8"));
    assert.equal(runs.length,1);
    assert.deepEqual({place:runs[0].place,seed:runs[0].seed,order:runs[0].order,scored:runs[0].scored},{place:"camp",seed:3,order:"offers-first",scored:[]});
    assert.deepEqual(runs[0].facts,{compared:0,textDiffers:0,numbersDiffer:0,unread:0});
    assert.deepEqual(Object.keys(runs[0].gates),["drone","rover","walker"]);
  }finally{rmSync(dir,{recursive:true});}
});

test("without --keep the replay writes no file and prints as before",()=>{
  const {done,kept,dir}=replay(()=>[]);
  try{
    assert.equal(done.status,0,done.stderr);
    assert.equal(existsSync(kept),false);
    assert.deepEqual(JSON.parse(done.stdout.trim()),{place:"camp",seed:3,order:"offers-first",facts:{compared:0,textDiffers:0,numbersDiffer:0,unread:0},lessons:0,errors:null});
  }finally{rmSync(dir,{recursive:true});}
});
