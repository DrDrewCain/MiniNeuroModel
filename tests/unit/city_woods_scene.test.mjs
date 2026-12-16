import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {BUILD_BUDGET_MS} from "../../scripts/city_tiles.js";
import {treeParts,WOOD_TREE} from "../../scripts/city_trees.js";
import {readCity} from "./city_file.mjs";
import {cpuUnits,median} from "./cpu_unit.mjs";

const TILE_COST_UNITS=2.5;

const layer=readCity("kyiv");
const fetched=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>layer});
const site=await loadCitySite({city:{slug:"kyiv",area:0},seed:7,label:"Kyiv"},null).finally(()=>{globalThis.fetch=fetched;});

const named=(root,prefix)=>{const found=[];root.traverse(o=>{if(o.isMesh&&o.name.startsWith(prefix))found.push(o);});return found;};
const instances=meshes=>meshes.reduce((sum,m)=>sum+m.count,0);

test("Kyiv's woods stand as their own trees, far and near, with light near trees and no tree pits",async()=>{
  const woods=site.city.world.woods,root=new T.Group(),release=site.city.build(T,root);
  assert.ok(woods.length>2000);
  assert.equal(instances(named(root,"City woods far")),woods.length);
  assert.equal(instances(named(root,"City trees far")),site.city.trees.length);
  for(let k=0;k<80;k++){site.city.focus([{x:-60,y:3,z:-200}]);await new Promise(r=>setTimeout(r,14));}
  const near=named(root,"City woods near");
  assert.ok(near.length>0&&instances(near)>200,"near wood trees "+instances(near));
  assert.equal(near[0].geometry.index.count/3,treeParts(WOOD_TREE).index.length/3);
  assert.ok(near[0].material.map&&near[0].material.alphaTest>0,"near wood trees use the leaf material");
  const stats=site.city.tiles(),unit=median(cpuUnits(7));
  assert.ok(stats.frameWork<=BUILD_BUDGET_MS+stats.slowest,"tile building stops at its budget: "+JSON.stringify(stats));
  assert.ok(stats.work/stats.built/unit<TILE_COST_UNITS,"mean tile "+(stats.work/stats.built/unit).toFixed(2)+" reference units");
  release();
});
