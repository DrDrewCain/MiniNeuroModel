import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {thoughtStore,memoryBackend,indexedBackend,decisionRecord,outcomeRecord,stepOf,thoughtId,THOUGHTS_NOT_KEPT,THOUGHT_UPGRADES} from "../../scripts/thoughts.js";

const VISIT="0123456789abcdef0123456789abcdef";
const MODEL="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
const decision=(n,place="chicago")=>decisionRecord({visit:VISIT,order:"T"+n,offer:1,place,machine:"D1",kind:"drone",t:n,text:"drone order: pickup 512 m",template:1,
  steps:[stepOf({option:"D1",kind:"drone",quote:{seconds:100,energy:2},score:130,wh:12,late:false,ruled:null},null)],choice:"D1",by:"planner",why:"not earned yet",rule:"frugal",busy:0,unseen:0,unlisted:0,allowed:300,made:{model:MODEL,lessons:0,learner:1,physics:1,planner:1,seed:null}});
const outcome=n=>outcomeRecord({id:thoughtId(VISIT,"T"+n,1),seconds:90,energy:1.5,error:null,taught:true,why:null});
const later=(run,ms)=>setTimeout(run,ms);
const orders=rows=>rows.map(({record})=>record.type==="decision"?"d"+record.order:"o"+record.id.split(":")[1]);

function counting(inner=memoryBackend()){
  const writes=[];
  return {writes,backend:{...inner,write:(records,cap)=>{writes.push(records.length);return inner.write(records,cap);}}};
}

test("the history gives decisions newest first in pieces, each with its outcome once the trip has ended",async()=>{
  const store=thoughtStore({backend:memoryBackend(),later});
  for(const record of [decision(1),decision(2),outcome(1),decision(3),decision(4),outcome(3),decision(5)])await store.add(record);
  const seen=piece=>piece.entries.map(entry=>entry.decision.order+(entry.outcome?"+":""));
  const first=await store.history({limit:2});
  assert.deepEqual(seen(first),["T5","T4"]);
  const second=await store.history({before:first.next,limit:2});
  assert.deepEqual(seen(second),["T3+","T2"]);
  const third=await store.history({before:second.next,limit:2});
  assert.deepEqual(seen(third),["T1+"]);
  assert.equal(third.next,null);
  assert.equal((await store.history({limit:10})).entries[2].outcome?.id,thoughtId(VISIT,"T3",1));
});

test("a second record with the same id and type is refused and the first one stays",async()=>{
  const store=thoughtStore({backend:memoryBackend(),later});
  assert.equal(await store.add(decision(1)),"added");
  assert.equal(await store.add(decision(1,"boston")),"duplicate");
  assert.equal(await store.add(outcome(1)),"added");
  const rows=await store.pending(10);
  assert.equal(rows.length,2);
  assert.equal(rows[0].record.place,"chicago");
  assert.equal(store.state().duplicates,1);
  assert.equal(store.state().count,2);
});

test("anything that is not a built thought is refused and nothing is stored",async()=>{
  const store=thoughtStore({backend:memoryBackend(),later});
  assert.equal(await store.add({...decision(1),place:""}),"refused");
  assert.equal(await store.add(null),"refused");
  assert.deepEqual(await store.pending(10),[]);
  assert.equal(store.state().refused,2);
});

test("over the cap the oldest pair leaves first and the number dropped is kept",async()=>{
  const store=thoughtStore({backend:memoryBackend(),cap:5,later});
  for(const record of [decision(1),decision(2),outcome(1),decision(3),outcome(2),decision(4)])await store.add(record);
  assert.deepEqual(orders(await store.pending(10)),["dT2","dT3","oT2#1","dT4"]);
  assert.equal(store.state().dropped,2);
  assert.equal(store.state().count,4);
  await store.add(outcome(1));
  assert.deepEqual(orders(await store.pending(10)),["dT2","dT3","oT2#1","dT4","oT1#1"]);
  await store.add(decision(5));
  assert.equal(store.state().dropped,4);
});

test("records are written in small batches, never one write per record",async()=>{
  const {writes,backend}=counting();
  const store=thoughtStore({backend,batch:4,later});
  const added=await Promise.all(Array.from({length:10},(_,n)=>store.add(decision(n+1))));
  assert.deepEqual(added,Array(10).fill("added"));
  assert.deepEqual(writes,[4,4,2]);
});

test("what the copier confirmed is not offered again",async()=>{
  const store=thoughtStore({backend:memoryBackend(),later});
  for(let n=1;n<=4;n++)await store.add(decision(n));
  const first=await store.pending(3);
  await store.confirm(first[2].seq);
  assert.deepEqual(orders(await store.pending(10)),["dT4"]);
  await store.confirm(first[0].seq);
  assert.deepEqual(orders(await store.pending(10)),["dT4"]);
});

test("a browser without IndexedDB keeps the page working and says so in the state",async()=>{
  const store=thoughtStore({backend:indexedBackend(undefined),later});
  assert.equal(await store.add(decision(1)),"added");
  assert.equal(store.state().kept,"visit");
  assert.equal(store.state().unkept,THOUGHTS_NOT_KEPT);
  assert.equal((await store.pending(10)).length,1);
});

test("a browser that refuses to open the store keeps the page working",async()=>{
  const refusing={open:()=>{throw new DOMException("denied","SecurityError");}};
  const failing={open:()=>{const request={};setTimeout(()=>request.onerror?.(),0);return request;}};
  for(const factory of [refusing,failing]){
    let told=0;
    const store=thoughtStore({backend:indexedBackend(factory),later,onChange:()=>{told++;}});
    assert.equal(await store.add(decision(1)),"added");
    assert.equal(store.state().kept,"visit");
    assert.ok(told>0);
  }
});

test("the browser's store opens at the version its list of upgrades gives and runs only the upgrades it has not had",async()=>{
  for(const [had,expected] of [[0,["first","second"]],[1,["second"]],[2,[]]]){
    const opened=[],ran=[],result={},transaction={};
    const factory={open:(name,version)=>{
      opened.push([name,version]);
      const request={result,transaction};
      setTimeout(()=>{if(had<version)request.onupgradeneeded?.({oldVersion:had,newVersion:version});request.onerror?.();},0);
      return request;
    }};
    const upgrades=[(db,tx)=>ran.push(["first",db,tx]),(db,tx)=>ran.push(["second",db,tx])];
    await assert.rejects(indexedBackend(factory,"thought-upgrade",upgrades).totals());
    assert.deepEqual(opened,[["thought-upgrade",2]]);
    assert.deepEqual(ran.map(([name])=>name),expected,"from version "+had);
    for(const [,db,tx] of ran)assert.ok(db===result&&tx===transaction);
  }
});

test("an open store steps aside when a newer page asks for a higher version, and a blocked upgrade keeps the visit in memory",async()=>{
  let closed=0;
  const db={close:()=>{closed++;},transaction:()=>{throw new DOMException("closing","InvalidStateError");}};
  const factory={open:()=>{const request={result:db};setTimeout(()=>request.onsuccess?.(),0);return request;}};
  await assert.rejects(indexedBackend(factory,"thought-steps-aside").totals());
  assert.equal(typeof db.onversionchange,"function");
  db.onversionchange();
  assert.equal(closed,1);
  const blocked={open:()=>{const request={};setTimeout(()=>request.onblocked?.(),0);return request;}};
  await assert.rejects(indexedBackend(blocked,"thought-blocked").totals(),{message:THOUGHTS_NOT_KEPT});
});

test("the first upgrade makes the rows with their indexes and the counters, and no upgrade can delete or clear what is kept",()=>{
  const made=[];
  const db={createObjectStore:(name,options)=>{const store={name,options,indexes:[],createIndex:(index,path,flags)=>{store.indexes.push([index,path,flags??null]);}};made.push(store);return store;},
    deleteObjectStore:name=>made.push({deleted:name})};
  assert.equal(THOUGHT_UPGRADES.length,1);
  THOUGHT_UPGRADES[0](db,{});
  assert.deepEqual(made.map(({name,options,indexes})=>[name,options??null,indexes]),[["thoughts",{autoIncrement:true},[["key",["id","type"],{unique:true}],["id","id",null]]],["meta",null,[]]]);
  const source=readFileSync(new URL("../../scripts/thoughts.js",import.meta.url),"utf8");
  for(const word of ["deleteObjectStore","deleteDatabase",".clear("])assert.ok(!source.includes(word),"thoughts.js uses "+word);
});

test("a write the browser refuses moves the batch and the rest of the visit into memory",async()=>{
  const inner=memoryBackend();
  let calls=0;
  const backend={...inner,write:(records,cap)=>++calls===2?Promise.reject(new DOMException("full","QuotaExceededError")):inner.write(records,cap)};
  const store=thoughtStore({backend,batch:2,later});
  const added=await Promise.all([1,2,3,4,5].map(n=>store.add(decision(n))));
  assert.deepEqual(added,Array(5).fill("added"));
  assert.equal(store.state().kept,"visit");
  assert.ok(store.state().unkept);
  assert.deepEqual(orders(await store.pending(10)),["dT3","dT4","dT5"]);
});

test("a confirmation meant for the store that failed is not applied to the memory that replaced it",async()=>{
  const inner=memoryBackend();
  let fail=false;
  const backend={...inner,write:(records,cap)=>fail?Promise.reject(Error("gone")):inner.write(records,cap)};
  const store=thoughtStore({backend,later});
  for(let n=1;n<=3;n++)await store.add(decision(n));
  const offered=await store.pending(10);
  fail=true;
  await store.add(decision(4));
  await store.confirm(offered[2].seq);
  assert.deepEqual(orders(await store.pending(10)),["dT4"]);
});

test("adding never throws at the page, even when every store fails",async()=>{
  const broken={write:()=>Promise.reject(Error("x")),pending:()=>Promise.reject(Error("x")),confirm:()=>Promise.reject(Error("x")),totals:()=>Promise.reject(Error("x"))};
  const store=thoughtStore({backend:broken,later});
  assert.equal(await store.add(decision(1)),"added");
  assert.equal(store.state().kept,"visit");
});
