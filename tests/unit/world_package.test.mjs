import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {loadWorldPackage,readWorldManifest,worldFormat,batchLimit} from "../../scripts/world_package.js";

const width=8,features=["metres","climb","payload"],outcomes=["seconds","energy"],hidden=5,latent=4;

function seeded(seed){
  let s=seed>>>0;
  return ()=>{s=(s*1664525+1013904223)>>>0;return s/2**32-.5;};
}

function fakeTrunk(checkpoint="trunk-a"){
  const seen=[];
  return {seen,checkpoint,forward:async sequences=>{
    seen.push(sequences.map(seq=>seq.length));
    return {hidden:sequences.map(seq=>Float32Array.from(seq.at(-1),v=>Math.tanh(v))),routes:sequences.map(seq=>seq.map(()=>Array(16).fill(0)))};
  }};
}

function fakePackage({trunk="trunk-a",shapes={},activation="gelu_tanh",alter=null,poison=null}={}){
  const random=seeded(7);
  const sizes={"situation.weight":[width,features.length],"situation.bias":[width],"predictor.in.weight":[hidden,width],"predictor.in.bias":[hidden],
    "predictor.out.weight":[latent,hidden],"predictor.out.bias":[latent],"readout.weight":[outcomes.length,latent],"readout.bias":[outcomes.length],...shapes};
  const tensors={},values={};
  let offset=0;
  for(const [name,shape] of Object.entries(sizes)){
    const count=shape.reduce((a,b)=>a*b,1);
    values[name]=Float32Array.from({length:count},random);
    tensors[name]={shape,offset};
    offset+=count*4;
  }
  if(poison)values[poison][0]=NaN;
  const bytes=new Uint8Array(offset);
  for(const [name,{offset:at}] of Object.entries(tensors))bytes.set(new Uint8Array(values[name].buffer),at);
  const sha256=createHash("sha256").update(bytes).digest("hex");
  if(alter!==null)bytes[alter]^=1;
  const manifest={format:worldFormat,trunk,features,outcomes,activation,file:"tensors.bin",sha256,tensors};
  const files={"manifest.json":new TextEncoder().encode(JSON.stringify(manifest)),"tensors.bin":bytes};
  const read=async name=>{const data=files[name];if(!data)throw Error("missing "+name);return data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength);};
  return {read,values,manifest};
}

function reference(values,row){
  const apply=(w,b,x,rows,cols,f=v=>v)=>Array.from({length:rows},(_,r)=>f(b[r]+x.reduce((sum,xc,c)=>sum+w[r*cols+c]*xc,0)));
  const gelu=x=>.5*x*(1+Math.tanh(Math.sqrt(2/Math.PI)*(x+.044715*x**3)));
  const x=apply(values["situation.weight"],values["situation.bias"],row,width,features.length);
  const h=x.map(Math.tanh);
  const z=apply(values["predictor.out.weight"],values["predictor.out.bias"],apply(values["predictor.in.weight"],values["predictor.in.bias"],h,hidden,width,gelu),latent,hidden);
  return {z,y:apply(values["readout.weight"],values["readout.bias"],z,outcomes.length,latent)};
}

test("a world package projects each situation into the trunk, then predicts the outcome latent and reads out time and energy",async()=>{
  const {read,values}=fakePackage(),trunk=fakeTrunk();
  const world=await loadWorldPackage(read,trunk,width);
  assert.deepEqual([world.features,world.outcomes,world.latent],[features,outcomes,latent]);
  const rows=[[120,4,1.2],[30,0,0],[400,-12,2.4]];
  const {latents,outcomes:predicted}=await world.predict(rows);
  assert.deepEqual(trunk.seen,[[1,1,1]]);
  rows.forEach((row,i)=>{
    const {z,y}=reference(values,row);
    z.forEach((v,k)=>assert.ok(Math.abs(latents[i][k]-v)<1e-4,"latent "+i+","+k));
    y.forEach((v,k)=>assert.ok(Math.abs(predicted[i][k]-v)<1e-4,"outcome "+i+","+k));
  });
});

test("a world package is refused unless its format, trunk, checksum, shapes, activation and values are all right",async()=>{
  const trunk=fakeTrunk();
  const refusals=[
    [fakePackage({trunk:"trunk-b"}),/trained on another trunk/],
    [fakePackage({alter:9}),/does not match its manifest/],
    [fakePackage({shapes:{"situation.weight":[width+1,features.length],"situation.bias":[width+1]}}),/do not chain/],
    [fakePackage({shapes:{"readout.bias":[3]}}),/mismatched shapes/],
    [fakePackage({activation:"tanh"}),/activation tanh is not supported/],
    [fakePackage({activation:"constructor"}),/activation constructor is not supported/],
    [fakePackage({activation:"toString"}),/activation toString is not supported/],
    [fakePackage({activation:"__proto__"}),/activation __proto__ is not supported/],
    [fakePackage({poison:"predictor.in.weight"}),/not finite/]
  ];
  for(const [{read},pattern] of refusals)await assert.rejects(()=>loadWorldPackage(read,trunk,width),pattern);
  const {manifest}=fakePackage();
  assert.throws(()=>readWorldManifest({...manifest,format:"minimac-world-0"}),/format minimac-world-0/);
  assert.throws(()=>readWorldManifest({...manifest,file:"../tensors.bin"}),/not named safely/);
  assert.throws(()=>readWorldManifest({...manifest,features:[]}),/incomplete/);
  assert.throws(()=>readWorldManifest({...manifest,tensors:{...manifest.tensors,"readout.weight":{shape:[2,4],offset:3}}}),/readout\.weight is missing or malformed/);
  const {tensors}=manifest,past={...tensors,"readout.bias":{shape:[2],offset:1e6}};
  assert.throws(()=>readWorldManifest(null),/not an object/);
  const shortRead=fakePackage();
  const wrapped=async name=>name==="manifest.json"?new TextEncoder().encode(JSON.stringify({...shortRead.manifest,tensors:past})).buffer:shortRead.read(name);
  await assert.rejects(()=>loadWorldPackage(wrapped,trunk,width),/runs past the tensor file/);
});

test("a malformed situation batch never reaches the trunk",async()=>{
  const trunk=fakeTrunk(),world=await loadWorldPackage(fakePackage().read,trunk,width);
  for(const rows of [[],[[1,2]],[[1,2,NaN]],Array.from({length:batchLimit+1},()=>[1,2,3]),"rows"])await assert.rejects(()=>world.predict(rows),/Invalid situation batch/);
  assert.deepEqual(trunk.seen,[]);
});
