import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {BUILD_BUDGET_MS} from "../../scripts/city_tiles.js";
import {cpuUnits,median} from "./cpu_unit.mjs";

const TILE_COST_UNITS=1.5;

const layer=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));

async function chicagoSite(){
  const fetched=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>layer});
  try{
    return await loadCitySite({city:{slug:"chicago-downtown",area:0},seed:7,label:"Chicago"},null);
  }finally{
    globalThis.fetch=fetched;
  }
}

function meshesIn(root){
  const found=[];
  root.traverse(o=>{if(o.isMesh)found.push(o);});
  return found;
}

function pickFromAbove(root,x,z){
  const ray=new T.Raycaster(new T.Vector3(x,400,z),new T.Vector3(0,-1,0));
  const hit=ray.intersectObjects(root.children,true).find(h=>h.object.visible&&h.object.userData.pick);
  return hit?hit.object.userData.pick(hit):null;
}

const site=await chicagoSite();

test("clicking a building inside a merged chunk opens that building's own card",()=>{
  const root=new T.Group(),release=site.city.build(T,root);
  root.updateMatrixWorld(true);
  const willis=pickFromAbove(root,-351,49.4),tribune=pickFromAbove(root,-95.4,-277.8);
  assert.equal(willis.label,"Willis Tower");
  assert.ok(willis.materials.includes("442 m tagged height"),willis.materials.join(","));
  assert.ok(Math.hypot(willis.box[0]+351,willis.box[1]-49.4)<10,willis.box.join(","));
  assert.equal(tribune.label,"Tribune Tower");
  const shared=meshesIn(root).filter(m=>m.userData.pick);
  assert.ok(shared.length<60,"buildings stay merged into a handful of meshes: "+shared.length);
  release();
});

test("the city root carries its ground and water tones for the land past the edge",()=>{
  const root=new T.Group(),release=site.city.build(T,root);
  const tone=root.userData.groundTone;
  assert.equal(tone.length,3);
  for(const v of tone)assert.ok(v>.2&&v<.6,tone.join(","));
  assert.equal(root.userData.waterTone.length,3);
  release();
});

test("near detail streams in around a focus point and every tile is freed after a fly-through and on release",async()=>{
  const root=new T.Group();
  const freed=new Set();
  const proto=T.BufferGeometry.prototype,{dispose}=proto;
  const count=()=>meshesIn(root).length;
  const release=site.city.build(T,root);
  const far=count();
  const frame=async points=>{const pending=site.city.focus(points);await new Promise(r=>setTimeout(r,14));return pending;};
  const settle=async limit=>{for(let k=0;k<limit;k++)if(!await frame([{x:0,y:3,z:0}])&&k>=30)return;};
  const units=cpuUnits(5);
  await settle(600);
  const home=count();
  assert.ok(home>far,"near tiles add detail: "+far+" -> "+home);
  for(let x=0;x>=-400;x-=16)await frame([{x,y:3,z:x/4}]);
  units.push(...cpuUnits(5));
  for(let x=-400;x<=0;x+=16)await frame([{x,y:3,z:x/4}]);
  for(let k=0;k<220;k++)await frame([{x:0,y:3,z:0}]);
  await settle(600);
  units.push(...cpuUnits(5));
  assert.equal(count(),home,"back home holds the same meshes");
  const stats=site.city.tiles();
  assert.ok(stats.disposed>0&&stats.built>stats.disposed,JSON.stringify(stats));
  assert.ok(stats.frameWork<=BUILD_BUDGET_MS+stats.slowest,"a frame stops building once the budget is spent: "+JSON.stringify(stats));
  const tileCost=stats.work/stats.built/median(units);
  assert.ok(tileCost<TILE_COST_UNITS,"mean tile build "+tileCost.toFixed(2)+" reference units");
  proto.dispose=function(){freed.add(this);return dispose.call(this);};
  const live=new Set(meshesIn(root).map(m=>m.geometry));
  try{release();}finally{proto.dispose=dispose;}
  assert.equal(count(),0);
  assert.equal([...live].filter(g=>!freed.has(g)).length,0,"every geometry is freed on release");
  assert.equal(site.city.focus([{x:0,y:3,z:0}]),0);
});
