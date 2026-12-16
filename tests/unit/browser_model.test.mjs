import test from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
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

async function outputDigest(net){
  let seed=5;
  const ids=Array.from({length:64},()=>{seed=(seed*1664525+1013904223)>>>0;return 100+seed%7800;});
  const a=await net.forward([net.encode("The city is").map(net.embed),net.encode("A drone lands").map(net.embed)]);
  const b=await net.forward(ids.map(id=>[net.embed(id)]));
  const hash=createHash("sha256");
  for(const x of [...a.hidden,...b.hidden,net.logits(a.hidden[0])])hash.update(new Uint8Array(x.buffer,x.byteOffset,x.byteLength));
  hash.update(JSON.stringify([a.routes,b.routes]));
  return {digest:hash.digest("hex"),touched:new Set(b.routes.flatMap(seq=>seq.flatMap(row=>row.map((id,i)=>i+"-"+id)))).size};
}

test("the resident loader answers bit for bit as the copy-per-call loader at 64cc8d5 did, reads each expert once, and after warm-up reads nothing",{skip:!hasNet},async()=>{
  const reads=[],reports=[];
  const net=await loadMiniMac(name=>{reads.push(name);return read("minimac-web/"+name);},progress=>reports.push(progress));
  assert.deepEqual(net.experts(),{loaded:0,total:101});
  const lazy=await outputDigest(net);
  assert.equal(lazy.digest,"0e4b61f96b816418aea152efc896fdb37cda1cd53cbeba49946f81718ac551be");
  assert.ok(lazy.touched>40,"the batch reaches more experts than the old cache held: "+lazy.touched);
  const expertReads=reads.filter(name=>name.startsWith("expert-"));
  assert.equal(new Set(expertReads).size,expertReads.length,"no expert is read twice");
  while(await net.warm());
  assert.deepEqual(net.experts(),{loaded:101,total:101});
  assert.equal(new Set(reads.filter(name=>name.startsWith("expert-"))).size,101);
  assert.deepEqual(reports.at(-1),{bytes:reports.at(-1).bytes,experts:101,total:101});
  const before=reads.length;
  assert.equal((await outputDigest(net)).digest,lazy.digest);
  assert.equal(reads.length,before,"a warm model reads nothing more");
});

test("a model that cannot have its memory refuses before reading a layer or an expert, and says how much it needed",{skip:!hasNet},async()=>{
  const reads=[];
  await assert.rejects(()=>loadMiniMac(name=>{reads.push(name);return read("minimac-web/"+name);},undefined,{limit:500_000_000}),/^Error: no room in memory for 1,01\d MB of weights$/);
  assert.deepEqual(reads.sort(),["bpe.json","dot.wasm","manifest.json","vocab.bin"]);
});
