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
