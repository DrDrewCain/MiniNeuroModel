import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {insideRings} from "../../scripts/city_layer.js";
import {WALK_RISE} from "../../scripts/city_water.js";
import {readCity} from "./city_file.mjs";

const layer=readCity("chicago-downtown"),fetched=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>layer});
const site=await loadCitySite({city:{slug:"chicago-downtown",area:0},seed:7,label:"Chicago"},null).finally(()=>{globalThis.fetch=fetched;});
const city=site.city,[river]=city.world.channels;

const centre=rings=>{const r=rings[0];return [r.reduce((s,p)=>s+p[0],0)/r.length,r.reduce((s,p)=>s+p[1],0)/r.length];};

test("walkAt gives the lowered walk height beside the sunk river and street level everywhere else",()=>{
  assert.equal(typeof city.walkAt,"function");
  const walk=river.level+WALK_RISE*city.scale;
  const wet=city.water[river.water[0]];
  const inRiver=wet.rings[0].find(([x,z])=>(city.waterAt(x-.5,z)??0)<0)??centre(wet.rings);
  const spot=[[inRiver[0]-.5,inRiver[1]],[inRiver[0]+.5,inRiver[1]],[inRiver[0],inRiver[1]-.5],[inRiver[0],inRiver[1]+.5]].find(([x,z])=>(city.waterAt(x,z)??0)<0);
  assert.ok(spot);
  assert.ok(Math.abs(city.walkAt(...spot)-walk)<1e-9);
  const lake=city.water.find((w,i)=>!river.water.includes(i)&&insideRings(w.rings,...centre(w.rings))&&city.waterAt(...centre(w.rings))===0);
  assert.ok(lake);
  assert.equal(city.walkAt(...centre(lake.rings)),0);
  const building=city.buildings.find(b=>insideRings(b.rings,...centre(b.rings))&&city.waterAt(...centre(b.rings))===null);
  assert.equal(city.walkAt(...centre(building.rings)),0);
});

test("the Riverwalk drawn inside the channel stands exactly at walkAt",()=>{
  const root=new T.Group(),release=city.build(T,root);
  const p=root.getObjectByName("City parks").geometry.getAttribute("position");
  let checked=0;
  for(let k=0;k<p.count;k+=3){
    const x=(p.getX(k)+p.getX(k+1)+p.getX(k+2))/3,z=(p.getZ(k)+p.getZ(k+1)+p.getZ(k+2))/3;
    if(!((city.waterAt(x,z)??0)<0))continue;
    checked++;
    assert.ok(Math.abs(p.getY(k)-city.walkAt(x,z))<1e-6);
  }
  assert.ok(checked>0);
  release();
});
