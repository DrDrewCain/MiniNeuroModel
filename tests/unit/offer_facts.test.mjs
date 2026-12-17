import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {offerFacts,metres,FACTS_A,FACTS_B,TEMPLATE_VERSION} from "../../scripts/offer_facts.js";
import {tokenizer,tokenLimit} from "../../scripts/minimac_web.js";

const offered={kind:"drone",from:{x:0,z:0},pickup:{x:640,z:0},drop:{x:640,z:1213},kg:1.64,charge:78.4,air:{windSpeed:6.2,windToward:[0,-1],temperature:-3.4,rain:.46},t:10,due:340.4};
const route={toPickup:702.2,toDrop:1294,climb:182.6,crossings:0};

test("numbers nobody needs are rounded, the same way for the raw head and for MiniMac's text",()=>{
  assert.equal(metres(640),640);
  assert.equal(metres(1213),1210);
  assert.equal(metres(87.4),87);
  assert.equal(metres(-2234),-2230);
  const {a,textA,b,textB}=offerFacts({...offered,route});
  assert.deepEqual(a,[640,1210,1.6,78,6,6,0,-3,.5,330]);
  assert.equal(a.length,FACTS_A.length);
  assert.equal(b.length,FACTS_B.length);
  assert.deepEqual(b.slice(a.length),[702,1290,183,0]);
  const said=t=>t.match(/-?\d+(?:\.\d+)?/g).map(Number);
  assert.deepEqual(said(textA),a.flatMap((v,i)=>FACTS_A[i]==="charge"?[v]:[v]),"the text carries exactly the raw head's numbers");
  assert.deepEqual(said(textB),b);
  assert.equal(TEMPLATE_VERSION,1);
});

test("a wind blowing against the way to the drop is a headwind, one from the side is crosswind",()=>{
  assert.deepEqual(offerFacts(offered).a.slice(4,7),[6,6,0]);
  assert.deepEqual(offerFacts({...offered,air:{...offered.air,windToward:[0,1]}}).a.slice(4,7),[6,-6,0]);
  assert.deepEqual(offerFacts({...offered,air:{...offered.air,windToward:[1,0]}}).a.slice(4,7),[6,0,6]);
});

test("set B exists only with the route the planner found, and set A never uses it",()=>{
  const plain=offerFacts(offered),routed=offerFacts({...offered,route});
  assert.equal(plain.b,null);
  assert.equal(plain.textB,null);
  assert.deepEqual(plain.a,routed.a);
  assert.equal(plain.textA,routed.textA);
});

const dictionary=new URL("../../checkpoints/minimac-web/bpe.json",import.meta.url);
test("even a far, late, cold and wet offer fits in one forward pass",{skip:!existsSync(dictionary)},()=>{
  const encode=tokenizer(JSON.parse(readFileSync(dictionary,"utf8")));
  const worst={kind:"walker",from:{x:0,z:0},pickup:{x:-9870,z:0},drop:{x:-9870,z:-9990},kg:12.4,charge:100,air:{windSpeed:11.6,windToward:[-.6,.8],temperature:-12.6,rain:12.5},t:1000,due:-1234};
  const {textA,textB}=offerFacts({...worst,route:{toPickup:11234,toDrop:12345,climb:-123,crossings:17}});
  assert.ok(encode(textA).length<=tokenLimit,textA);
  assert.ok(encode(textB).length<=tokenLimit,textB);
  assert.ok(textB.length<=256);
});
