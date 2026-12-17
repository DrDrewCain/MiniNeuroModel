import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {width,inner,vocab} from "../../scripts/minimac_web.js";
import {untrainedShard,untrainedReader,uncheckedSource,spread} from "../../scripts/untrained_minimac.mjs";

const experts=Array.from({length:16},(_,i)=>i%3+1);
const rowBytes=cols=>4+cols;
const layerSize=n=>(2+n)*width*4+width*rowBytes(width)+2*128*rowBytes(width)+width*rowBytes(width);

function rows(buffer,offset,count,cols){
  const scales=new Float32Array(buffer.slice(offset,offset+count*4)),values=new Int8Array(buffer,offset+count*4,count*cols);
  return {scales,values};
}
function spreadOf(values){
  const mean=values.reduce((a,v)=>a+v,0)/values.length;
  return {mean,sd:Math.sqrt(values.reduce((a,v)=>a+(v-mean)**2,0)/values.length)};
}

test("an untrained layer and expert have the sizes the page's layout gives them",()=>{
  assert.equal(untrainedShard("layer-2.bin",experts,1)?.byteLength,layerSize(3));
  assert.equal(untrainedShard("expert-0-0.bin",experts,1)?.byteLength,2*inner*rowBytes(width)+width*rowBytes(inner));
});

test("the same name and seed give the same bytes, another seed or another layer does not",()=>{
  const once=new Uint8Array(untrainedShard("layer-0.bin",experts,1)),again=new Uint8Array(untrainedShard("layer-0.bin",experts,1));
  assert.deepEqual(once,again);
  assert.notDeepEqual(once,new Uint8Array(untrainedShard("layer-0.bin",experts,2)));
  assert.notDeepEqual(once,new Uint8Array(untrainedShard("layer-3.bin",experts,1)));
});

test("norm gains are one, the router is drawn at the training init's spread, and each projection row is int8 scaled to its largest entry",()=>{
  const shard=untrainedShard("layer-4.bin",experts,1),n=experts[4];
  const gains=new Float32Array(shard,0,2*width);
  assert.ok(gains.every(v=>v===1));
  const router=spreadOf(Array.from(new Float32Array(shard,2*width*4,n*width)));
  assert.ok(Math.abs(router.mean)<0.002);
  assert.ok(Math.abs(router.sd-spread)<0.001);
  const {scales,values}=rows(shard,(2+n)*width*4,width,width);
  const restored=[];
  for(let r=0;r<width;r++){
    const row=values.subarray(r*width,(r+1)*width);
    assert.equal(Math.max(...row.map(Math.abs)),127);
    for(const v of row)restored.push(v*scales[r]);
  }
  const query=spreadOf(restored);
  assert.ok(Math.abs(query.sd-spread)<0.0005);
});

test("the reader takes only the manifest, tokenizer and kernel from the package and makes every weight",async()=>{
  const asked=[];
  const manifest=new TextEncoder().encode(JSON.stringify({experts})).buffer;
  const real=async name=>{asked.push(name);return name==="manifest.json"?manifest:new ArrayBuffer(8);};
  const read=untrainedReader(real,1);
  await assert.rejects(()=>read("layer-0.bin",null),/manifest comes first/);
  await read("manifest.json",null);
  for(const name of ["dot.wasm","bpe.json"])await read(name,null);
  assert.equal((await read("layer-1.bin",layerSize(experts[1]))).byteLength,layerSize(experts[1]));
  await assert.rejects(()=>read("layer-1.bin",12),/not 12/);
  assert.deepEqual(asked,["manifest.json","dot.wasm","bpe.json"]);
});

test("the untrained loader is the page's loader with only its two digest checks taken out",async()=>{
  const page=await readFile(new URL("../../scripts/minimac_web.js",import.meta.url),"utf8");
  const made=uncheckedSource(page);
  assert.doesNotMatch(made,/manifest mismatch|shard mismatch/);
  assert.equal(page.split("\n").length-made.split("\n").length,2);
  assert.ok(page.split("\n").filter(line=>!/manifest mismatch|shard mismatch/.test(line)).join("\n")===made.split("\n").join("\n"));
  assert.throws(()=>uncheckedSource(page.replace("manifest mismatch","manifest differs")),/loader changed/);
});

test("vocab rows are as many as the vocabulary",()=>{
  const shard=untrainedShard("vocab.bin",experts,1);
  assert.equal(shard.byteLength,width*4+vocab*rowBytes(width));
  assert.ok(new Float32Array(shard,0,width).every(v=>v===1));
});
