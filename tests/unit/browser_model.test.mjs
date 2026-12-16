import test from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {readFile} from "node:fs/promises";
import {loadMiniMac} from "../../scripts/minimac_web.js";
import {motionWeights} from "../../scripts/motion.js";

const root=new URL("../../checkpoints/",import.meta.url);
const hasNet=process.env.MINIMAC_MODEL==="1"&&existsSync(new URL("minimac-web/manifest.json",root));
async function read(name){
  const bytes=await readFile(new URL(name,root));
  return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
}

test("corrupt packages never execute",async()=>{
  await assert.rejects(()=>loadMiniMac(async()=>new ArrayBuffer(500)),/manifest mismatch/);
  await assert.rejects(()=>motionWeights(new ArrayBuffer(67960)),/Unverified/);
});

test("a package whose manifest is genuine but whose shard was altered is refused before it runs",{skip:!hasNet},async()=>{
  await assert.rejects(()=>loadMiniMac(async name=>{
    const data=await read("minimac-web/"+name);
    if(name!=="layer-3.bin")return data;
    const changed=new Uint8Array(data.slice(0));
    changed[1234]^=1;
    return changed.buffer;
  }),/shard mismatch layer-3\.bin/);
});

test("the Q8 package routes every token through one expert in each of the 16 layers, and different inputs route differently",{skip:!hasNet},async()=>{
  const read_=[];
  const net=await loadMiniMac(name=>{read_.push(name);return read("minimac-web/"+name);});
  assert.ok(!read_.some(name=>name.startsWith("expert-")),"experts load only when a token reaches them");
  const ids=net.encode("The city is");
  assert.deepEqual(ids,[544,1080,360]);
  const {hidden,routes}=await net.forward([ids.map(net.embed),net.encode("A drone lands").map(net.embed)]);
  const logits=net.logits(hidden[0]);
  assert.equal(logits.indexOf(Math.max(...logits)),1425);
  for(const row of routes.flat()){
    assert.equal(row.length,16);
    assert.ok(row.every((id,i)=>Number.isInteger(id)&&id>=0&&id<(i<5?7:6)));
  }
  assert.notDeepEqual(routes[0].at(-1),routes[1].at(-1));
});
