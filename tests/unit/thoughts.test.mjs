import test from "node:test";
import assert from "node:assert/strict";
import {decisionRecord,outcomeRecord,stepOf,newVisit,thoughtId,isThought,lineBytes,LIMITS,THOUGHT_FORMAT,THOUGHT_VERSION} from "../../scripts/thoughts.js";

const VISIT="0123456789abcdef0123456789abcdef";
const MODEL="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
const made={model:MODEL,lessons:12,learner:1,physics:1,planner:1,seed:null};
const offered=(changes={})=>({visit:VISIT,order:"T17",offer:1,place:"chicago",machine:"D3",kind:"drone",t:812.5,
  text:"drone order: pickup 512 m, drop 1200 m, 2.5 kg, charge 87%, wind 4 m/s, head -2, across 3, 12 C, rain 0, due 600 s",template:1,
  steps:[stepOf("D3",{seconds:141.2,energy:3.25},{seconds:18.4,energy:.41,count:40})],choice:"D3",by:"planner",why:"not earned yet",
  quote:{seconds:150,energy:3.9},made,...changes});

test("a decision holds exactly the documented fields and its id is the visit, the order and the offer",()=>{
  const record=decisionRecord(offered());
  assert.deepEqual(Object.keys(record).sort(),["by","choice","format","id","kind","machine","made","offer","order","place","quote","steps","t","template","text","type","version","why"]);
  assert.equal(record.format,THOUGHT_FORMAT);
  assert.equal(record.version,THOUGHT_VERSION);
  assert.equal(record.type,"decision");
  assert.equal(record.id,VISIT+":T17#1");
  assert.equal(record.id,thoughtId(VISIT,"T17",1));
  assert.deepEqual(record.steps,[{option:"D3",answer:"expected",expected:{seconds:141.2,energy:3.25},lately:{seconds:18.4,energy:.41,count:40}}]);
  assert.deepEqual(record.made,made);
  assert.ok(isThought(record));
});

test("a visit id is 32 hex characters from the crypto source, so the same order in two visits has two ids",()=>{
  let calls=0;
  const source={getRandomValues:bytes=>{calls++;bytes.set(Array.from({length:bytes.length},(_,i)=>i*17+calls));return bytes;}};
  const first=newVisit(source),second=newVisit(source);
  assert.match(first,/^[0-9a-f]{32}$/);
  assert.notEqual(first,second);
  assert.notEqual(thoughtId(first,"T1",1),thoughtId(second,"T1",1));
  assert.match(newVisit(),/^[0-9a-f]{32}$/);
});

test("the three states of a step stay apart: an expectation, read without lessons, and no answer",()=>{
  assert.deepEqual(stepOf("D1",{seconds:9,energy:1}),{option:"D1",answer:"expected",expected:{seconds:9,energy:1},lately:null});
  assert.deepEqual(stepOf("D1",null),{option:"D1",answer:"no lessons yet",expected:null,lately:null});
  assert.deepEqual(stepOf("D1",undefined),{option:"D1",answer:"none",expected:null,lately:null});
});

test("a thought without an answer is stored as that and cannot be filled in later",()=>{
  const record=decisionRecord(offered({steps:[stepOf("D3",undefined)],why:"model not ready"}));
  assert.equal(record.steps[0].answer,"none");
  assert.throws(()=>{record.steps[0].expected={seconds:1,energy:1};},TypeError);
  assert.throws(()=>{record.steps.push(stepOf("D4",null));},TypeError);
  assert.throws(()=>{record.why=null;},TypeError);
  assert.equal(record.steps[0].expected,null);
});

test("the form holds several steps in order, up to the limit",()=>{
  const steps=Array.from({length:LIMITS.steps},(_,i)=>stepOf("D"+(i+1),i%3===0?{seconds:i,energy:i/10}:i%3===1?null:undefined));
  const record=decisionRecord(offered({steps}));
  assert.deepEqual(record.steps.map(s=>s.option),steps.map(s=>s.option));
  assert.throws(()=>decisionRecord(offered({steps:[...steps,stepOf("X",null)]})),/steps/);
  assert.throws(()=>decisionRecord(offered({steps:[]})),/steps/);
});

const refusals=[
  ["a number that is not finite",{t:Number.NaN}],
  ["an infinite quote",{quote:{seconds:Infinity,energy:1}}],
  ["an offer that is not a whole number",{offer:1.5}],
  ["an offer of zero",{offer:0}],
  ["an order with a separator in it",{order:"T1#2"}],
  ["a visit that is not hex",{visit:"x".repeat(32)}],
  ["a text that is too long",{text:"a".repeat(LIMITS.text+1)}],
  ["a text with half a surrogate pair",{text:"pickup \ud83d m"}],
  ["an empty text",{text:""}],
  ["a reason when MiniMac chose",{by:"minimac",why:"out of time"}],
  ["the planner without a reason",{by:"planner",why:null}],
  ["a reason outside the list",{why:"tired"}],
  ["a chooser outside the list",{by:"someone"}],
  ["an expectation marked as no answer",{steps:[{option:"D3",answer:"none",expected:{seconds:1,energy:1},lately:null}]}],
  ["an answer without its expectation",{steps:[{option:"D3",answer:"expected",expected:null,lately:null}]}],
  ["a step with an extra key",{steps:[{...stepOf("D3",null),note:"x"}]}],
  ["a model hash in capitals",{made:{...made,model:MODEL.toUpperCase()}}],
  ["a seed that is not whole",{made:{...made,seed:1.5}}],
  ["lessons as text",{made:{...made,lessons:"12"}}],
  ["a boolean template",{template:true}]
];
for(const [name,changes] of refusals)test("a decision is refused for "+name,()=>{
  assert.throws(()=>decisionRecord(offered(changes)),TypeError);
});

test("an outcome holds the id, what it took, the error and whether it taught",()=>{
  const id=thoughtId(VISIT,"T17",1);
  const taught=outcomeRecord({id,seconds:139.9,energy:3.31,error:{seconds:1.3,energy:-.06},taught:true,why:null});
  assert.deepEqual(Object.keys(taught).sort(),["energy","error","format","id","seconds","taught","type","version","why"]);
  assert.equal(taught.type,"outcome");
  assert.ok(isThought(taught));
  const failed=outcomeRecord({id,seconds:null,energy:null,error:null,taught:false,why:"not delivered"});
  assert.equal(failed.seconds,null);
  assert.throws(()=>outcomeRecord({id,seconds:139.9,energy:3.31,error:null,taught:true,why:"fleet stopped"}),TypeError);
  assert.throws(()=>outcomeRecord({id,seconds:139.9,energy:3.31,error:null,taught:false,why:null}),TypeError);
  assert.throws(()=>outcomeRecord({id,seconds:null,energy:3.31,error:{seconds:1,energy:1},taught:false,why:"not measured"}),TypeError);
  assert.throws(()=>outcomeRecord({id:"T17#1",seconds:null,energy:null,error:null,taught:false,why:"not delivered"}),TypeError);
  assert.throws(()=>outcomeRecord({id,seconds:null,energy:null,error:null,taught:0,why:"not delivered"}),TypeError);
});

test("the largest decision the checks accept is still well inside the record limit",()=>{
  const wide="一".repeat(LIMITS.label),long="一".repeat(LIMITS.text),number=-1.2345678901234567e-300;
  const lately={seconds:999999999999.9999,energy:999999999999.9999,count:1e6};
  const steps=Array.from({length:LIMITS.steps},()=>({option:wide,answer:"no lessons yet",expected:null,lately}));
  steps[0]={option:wide,answer:"expected",expected:{seconds:number,energy:number},lately};
  const record=decisionRecord(offered({visit:"f".repeat(32),order:"O".repeat(64),offer:999999,place:wide,machine:"M".repeat(64),kind:"K".repeat(64),
    t:number,text:long,template:1e6,steps,choice:wide,quote:{seconds:number,energy:number},made:{...made,lessons:1e9,learner:1e6,physics:1e6,planner:1e6,seed:Number.MAX_SAFE_INTEGER}}));
  assert.ok(lineBytes(record)<LIMITS.record*.8,"largest record is "+lineBytes(record)+" bytes");
  assert.ok(2*LIMITS.record+64<=LIMITS.request);
});

test("a newline or control character in a text stays inside one JSON line",()=>{
  const text="line one\nline two\r \u0085\u0000\u001b end";
  const record=decisionRecord(offered({text,place:"new\nyork"}));
  const line=JSON.stringify(record);
  assert.ok(!/[\n\r\u0000\u001b]/.test(line));
  assert.equal(JSON.parse(line).text,text);
});
