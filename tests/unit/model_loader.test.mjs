import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as T from "../../data/robots-10/three.module.min.js";
import {createLibrary,geometry,check,dressed,textureSource,bitmapTexture,BITMAP} from "../../scripts/model_loader.js";

const plain={format:"minimac-model",version:3,name:"probe",detail:"room",triangles:1,
  position:[0,0,0,1,0,0,0,1,0],normal:[0,0,127,0,0,127,0,0,127],color:[255,255,255,128,128,128,0,0,0],index:[0,1,2],
  parts:[{name:"paint",material:"painted_metal",roughness:.62,metalness:.1,emissive:null,opacity:1,start:0,count:3}]};
const textured={...plain,name:"probe_tex",uv:[0,0,1,0,0,1],
  textures:{colour:"maps/probe_tex.room.colour.png",normal:"maps/probe_tex.room.normal.png",orm:"maps/probe_tex.room.orm.png"},
  parts:[...plain.parts.map(p=>({...p,count:3}))]};
const PAGE_LINEAR=Float32Array.from({length:256},(_,i)=>{const c=i/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4});

function gate(){
  let open;
  const opened=new Promise(resolve=>{open=resolve});
  return {opened,open};
}

function library(refuse=()=>false,wait=Promise.resolve()){
  const asked=[];
  const texture=async url=>{
    asked.push(url);
    await wait;
    if(refuse(url))throw Error("refused "+url);
    const t=new T.Texture();t.userData.url=url;return t
  };
  return {lib:createLibrary(T,{base:"/models/",fetcher:async()=>({ok:false}),texture}),asked};
}

function quietly(run){
  const warned=[],warn=console.warn;
  console.warn=(...args)=>warned.push(args.join(" "));
  return run().finally(()=>{console.warn=warn}).then(result=>({result,warned}));
}

function untouched(m){
  assert.equal(m.map,null);assert.equal(m.normalMap,null);assert.equal(m.aoMap,null);
  assert.equal(m.roughnessMap,null);assert.equal(m.metalnessMap,null);
  assert.equal(m.roughness,.62);assert.equal(m.metalness,.1);assert.equal(m.vertexColors,true);
}

test("a model without UVs or textures builds the page's old geometry and asks for no maps",async()=>{
  const g=geometry(T,plain);
  assert.equal(g.getAttribute("uv"),undefined);
  assert.deepEqual(Object.keys(g.attributes).sort(),["color","normal","position"]);
  assert.deepEqual([...g.getAttribute("color").array],[...Float32Array.from(plain.color,v=>PAGE_LINEAR[v])]);
  assert.deepEqual(g.groups,[{start:0,count:3,materialIndex:0}]);
  const {lib,asked}=library();
  lib.add(plain);
  const mesh=lib.create("probe","room");
  untouched(mesh.material[0]);
  assert.equal(await mesh.userData.maps,false);
  untouched(mesh.material[0]);
  assert.deepEqual(asked,[]);
});

test("maps reach the material only once every one of them has loaded",async()=>{
  const g=geometry(T,textured);
  assert.deepEqual([...g.getAttribute("uv").array],[0,0,1,0,0,1]);
  const {opened,open}=gate();
  const {lib,asked}=library(()=>false,opened);
  lib.add(textured);
  const mesh=lib.create("probe_tex","room");
  const m=mesh.material[0];
  untouched(m);
  open();
  assert.equal(await mesh.userData.maps,true);
  assert.equal(m.map.userData.url,"/models/maps/probe_tex.room.colour.png");
  assert.equal(m.map.colorSpace,T.SRGBColorSpace);
  assert.equal(m.normalMap.userData.url,"/models/maps/probe_tex.room.normal.png");
  assert.equal(m.roughnessMap,m.metalnessMap);assert.equal(m.aoMap,m.roughnessMap);
  assert.equal(m.roughnessMap.userData.url,"/models/maps/probe_tex.room.orm.png");
  assert.equal(m.roughness,1);assert.equal(m.metalness,1);
  await lib.create("probe_tex","room").userData.maps;
  assert.equal(asked.length,3);
});

test("a refused map leaves the model drawn exactly as before",async()=>{
  const {lib}=library(url=>url.endsWith(".normal.png"));
  lib.add(textured);
  const mesh=lib.create("probe_tex","room");
  const {result,warned}=await quietly(()=>mesh.userData.maps);
  assert.equal(result,false);
  untouched(mesh.material[0]);
  assert.equal(warned.length,1);
  assert.match(warned[0],/probe_tex/);
});

test("emissive parts keep their glow and skip the maps",async()=>{
  const glow={...textured,name:"probe_glow",parts:[{name:"glow",material:"emissive",roughness:.45,metalness:0,emissive:"#eef4f0",opacity:1,start:0,count:3}]};
  const {lib,asked}=library();
  lib.add(glow);
  const mesh=lib.create("probe_glow","room");
  assert.equal(await mesh.userData.maps,false);
  assert.equal(mesh.material[0].map,null);assert.equal(mesh.material[0].emissive.getHexString(),"eef4f0");
  assert.deepEqual(asked,[]);
});

test("the page path fetches maps without an image element and keeps the old look when the server refuses",async()=>{
  const fetched=[];
  const source=textureSource(T,{base:"/models/",fetcher:async(url,options)=>{fetched.push([url,options.cache]);return {ok:false}}});
  const materials=[new T.MeshStandardMaterial({vertexColors:true,roughness:.62,metalness:.1})];
  const {result,warned}=await quietly(()=>dressed("probe_tex",materials,textured.parts,textured.textures,source));
  assert.equal(result,false);
  untouched(materials[0]);
  assert.deepEqual(fetched.map(f=>f[1]),["no-store","no-store","no-store"]);
  assert.match(warned[0],/Missing \/models\/maps\/probe_tex\.room\./);
  assert.equal(await dressed("probe",materials,plain.parts,undefined,source),false);
  assert.equal(fetched.length,3);
});

test("bitmap textures are decoded flipped, unpremultiplied and without colour conversion",async()=>{
  const made=globalThis.createImageBitmap;
  const decoded=[];
  globalThis.createImageBitmap=async(blob,options)=>{decoded.push([blob,options]);return {width:4,height:4,close(){}}};
  try{
    const t=await bitmapTexture(T,"/models/maps/x.png",async()=>({ok:true,blob:async()=>"png"}));
    assert.deepEqual(decoded,[["png",BITMAP]]);
    assert.deepEqual(BITMAP,{imageOrientation:"flipY",premultiplyAlpha:"none",colorSpaceConversion:"none"});
    assert.equal(t.flipY,false);assert.equal(t.version,1);
  }finally{globalThis.createImageBitmap=made}
});

test("the page builds library models through the loader and waits for their maps",()=>{
  const page=readFileSync(new URL("../../scripts/world_lab.html",import.meta.url),"utf8");
  assert.match(page,/import \{geometry as modelBuffers,dressed,textureSource\} from "\/model_loader\.js";/);
  assert.match(page,/function modelGeometry\(data\) \{\n  const g = modelBuffers\(T, data\);/);
  assert.match(page,/if \(data\.textures\) model\.maps = await dressed\(entry\.name, model\.materials, data\.parts, data\.textures, modelMaps\);/);
  assert.match(page,/return \{geometry: g, materials, maps: false,/);
});

test("UVs of the wrong length are refused",()=>{
  assert.throws(()=>check({...plain,uv:[0,0]}),/Malformed UVs/);
});
