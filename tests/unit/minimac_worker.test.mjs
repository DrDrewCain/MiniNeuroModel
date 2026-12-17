import test from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {readFile} from "node:fs/promises";

const root=new URL("../../checkpoints/minimac-web/",import.meta.url);
const hasNet=process.env.MINIMAC_MODEL==="1"&&existsSync(new URL("manifest.json",root));

async function until(check,ms=60000){
  const start=Date.now();
  while(!check()){
    if(Date.now()-start>ms)throw Error("timed out");
    await new Promise(resolve=>setTimeout(resolve,20));
  }
}

test("the real worker loads the trunk from /brain, asks for nothing else, and warms all 101 experts when told",{skip:!hasNet},async()=>{
  const asked=[],posted=[];
  Object.assign(globalThis,{self:globalThis,postMessage:message=>posted.push(message),fetch:async url=>{
    asked.push(url);
    const name=String(url).replace(/^\/brain\//,"");
    if(!/^[a-z0-9][a-z0-9_-]*\.(json|bin|wasm)$/.test(name))return new Response(null,{status:404});
    const bytes=await readFile(new URL(name,root)).catch(()=>null);
    return bytes?new Response(bytes,{status:200,headers:{"Content-Length":String(bytes.length)}}):new Response(null,{status:404});
  }});
  await import("../../scripts/minimac_worker.js");
  await until(()=>posted.some(m=>m.type==="ready"||m.type==="error"));
  const ready=posted.find(m=>m.type==="ready");
  assert.ok(ready,JSON.stringify(posted.at(-1)));
  assert.deepEqual([ready.experts,ready.expertTotal],[0,101]);
  assert.ok(asked.every(url=>/^\/brain\/(manifest\.json|dot\.wasm|bpe\.json|vocab\.bin|layer-\d+\.bin)$/.test(url)),asked.join(" "));
  assert.equal(asked.length,20);
  globalThis.onmessage({data:{type:"warm"}});
  await until(()=>posted.some(m=>m.type==="error"||m.experts===101),120000);
  assert.equal(posted.filter(m=>m.type==="error").length,0);
  const last=posted.at(-1);
  assert.deepEqual([last.experts,last.expertTotal],[101,101]);
  assert.ok(last.bytes>1_013_000_000&&last.bytes<1_015_000_000,String(last.bytes));
  assert.equal(new Set(asked).size,asked.length,"no file is asked for twice");
});

test("the warm worker gives back MiniMac's hidden state for texts of plain facts, the same each time, and refuses more than a call may carry",{skip:!hasNet},async()=>{
  const posted=[];
  globalThis.postMessage=message=>posted.push(message);
  const reply=async(key,texts)=>{globalThis.onmessage({data:{type:"hidden",key,texts}});await until(()=>posted.some(m=>m.type==="hidden"&&m.key===key),60000);return posted.find(m=>m.type==="hidden"&&m.key===key);};
  const text="drone order: pickup 640 m, drop 1210 m, 1.6 kg, charge 78%, wind 6 m/s, head 6, across 0, -3 C, rain 0.5, due 330 s";
  const one=await reply(1,[text]);
  assert.equal(one.error,undefined,one.error);
  assert.equal(one.hidden.length,1);
  assert.equal(one.hidden[0].length,896);
  assert.ok(one.hidden[0].every(Number.isFinite));
  assert.ok(one.tokens[0]>40&&one.tokens[0]<=64,String(one.tokens[0]));
  const two=await reply(2,[text,text]);
  assert.deepEqual(Array.from(two.hidden[0]),Array.from(one.hidden[0]),"the same text gives the same hidden state, alone or beside another");
  assert.deepEqual(two.tokens,[one.tokens[0],one.tokens[0]]);
  const long=await reply(3,[Array.from({length:128},(_,i)=>String(i%10)).join(" ")]);
  assert.match(long.error,/over the 128 a call may carry/);
  assert.equal(long.refused,true);
  assert.match((await reply(4,["ok",7])).error,/texts of 1 to 256 characters/);
});
