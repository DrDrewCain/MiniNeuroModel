import test from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {loadMiniMac,brainReader} from "../../scripts/minimac_web.js";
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
  const reads=[],reports=[],sizes=new Map();
  const net=await loadMiniMac((name,size)=>{reads.push(name);sizes.set(name,size);return read("minimac-web/"+name);},progress=>reports.push(progress));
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
  assert.deepEqual(["manifest.json","dot.wasm","bpe.json","vocab.bin","layer-0.bin","layer-15.bin"].map(name=>sizes.get(name)),[null,null,null,7_203_584,1_875_456,1_871_872]);
  assert.ok([...sizes].filter(([name])=>name.startsWith("expert-")).every(([,size])=>size===9_666_048));
  const before=reads.length;
  assert.equal((await outputDigest(net)).digest,lazy.digest);
  assert.equal(reads.length,before,"a warm model reads nothing more");
});

test("a model that cannot have its memory refuses before reading a layer or an expert, and says how much it needed",{skip:!hasNet},async()=>{
  const reads=[];
  await assert.rejects(()=>loadMiniMac(name=>{reads.push(name);return read("minimac-web/"+name);},undefined,{limit:500_000_000}),/^Error: no room in memory for 1,01\d MB of weights$/);
  assert.deepEqual(reads.sort(),["bpe.json","dot.wasm","manifest.json","vocab.bin"]);
});

function fakeFetch(files){
  const asked=[],opened=[];
  const get=async(url,options)=>{
    asked.push([url,options]);
    const file=files[url];
    if(!file)return {ok:false,status:404,headers:new Headers(),body:null,arrayBuffer:async()=>{throw Error("read a missing file");}};
    const headers=new Headers(file.length===undefined?{}:{"Content-Length":String(file.length)});
    return {ok:true,status:200,headers,body:{cancel:async()=>{}},arrayBuffer:async()=>{opened.push(url);return new Uint8Array(file.bytes).buffer;}};
  };
  return {get,asked,opened};
}

test("the browser reader checks a file's declared size and Content-Length before reading its body",async()=>{
  const sixteen=new Array(16).fill(7);
  const web=fakeFetch({
    "/brain/layer-0.bin":{length:16,bytes:sixteen},
    "/brain/layer-1.bin":{length:17,bytes:sixteen},
    "/brain/layer-2.bin":{bytes:sixteen},
    "/brain/layer-3.bin":{length:16,bytes:sixteen.slice(1)},
    "/brain/bpe.json":{length:10_000_001,bytes:[1]},
    "/brain/dot.wasm":{length:4,bytes:[0,97,115,109]}
  });
  const read=brainReader(web.get);
  assert.equal((await read("layer-0.bin",16)).byteLength,16);
  assert.deepEqual(web.asked[0],["/brain/layer-0.bin",{credentials:"same-origin",redirect:"error"}]);
  await assert.rejects(()=>read("layer-1.bin",16),/layer-1\.bin is 17 bytes, not 16/);
  await assert.rejects(()=>read("layer-2.bin",16),/layer-2\.bin did not say its size/);
  await assert.rejects(()=>read("bpe.json",null),/bpe\.json is 10000001 bytes, over the limit/);
  await assert.rejects(()=>read("layer-3.bin",16),/layer-3\.bin ended after 15 of 16 bytes/);
  await assert.rejects(()=>read("expert-0-0.bin",9_666_048),/missing expert-0-0\.bin/);
  assert.equal((await read("dot.wasm",null)).byteLength,4);
  assert.deepEqual(web.opened,["/brain/layer-0.bin","/brain/layer-3.bin","/brain/dot.wasm"],"no body is read for a refused size");
});
