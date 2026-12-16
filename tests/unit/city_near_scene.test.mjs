import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite,DETAIL_BUDGET_MS} from "../../scripts/city_scene.js";
import {BUILD_BUDGET_MS} from "../../scripts/city_tiles.js";
import {cpuUnits,median} from "./cpu_unit.mjs";

const TILE_COST_UNITS=2.5,DETAIL_COST_UNITS=1;

const layer=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
const fetched=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>layer});
const site=await loadCitySite({city:{slug:"chicago-downtown",area:0},seed:7,label:"Chicago"},null).finally(()=>{globalThis.fetch=fetched;});

const named=(root,prefix)=>{const found=[];root.traverse(o=>{if(o.isMesh&&o.name.startsWith(prefix))found.push(o);});return found;};

test("near the Loop the city gains parapets, kerbs, tree pits and leafy trees, built a little at a time",async()=>{
  const root=new T.Group(),release=site.city.build(T,root);
  for(let k=0;k<60;k++){site.city.focus([{x:-150,y:3,z:-20}]);await new Promise(r=>setTimeout(r,14));}
  const parapets=named(root,"City parapets"),edges=named(root,"City kerbs and tree pits"),trees=named(root,"City trees near");
  assert.ok(parapets.length>0&&edges.length>0&&trees.length>0,[parapets.length,edges.length,trees.length].join(","));
  assert.ok(parapets.every(m=>m.geometry.getAttribute("facadeTop")&&m.geometry.getAttribute("facade").getX(0)>0));
  assert.ok(trees[0].geometry.getAttribute("leaf")&&trees[0].material.alphaTest>0&&trees[0].material.map);
  const buildings=named(root,"City buildings solid");
  assert.ok(buildings.every(m=>m.geometry.getAttribute("facadeTop").count===m.geometry.getAttribute("position").count));
  const stats=site.city.tiles(),unit=median(cpuUnits(7));
  assert.ok(stats.frameWork<=BUILD_BUDGET_MS+stats.slowest,"tile building stops at its budget: "+JSON.stringify(stats));
  assert.ok(stats.detailWork<=DETAIL_BUDGET_MS+stats.detailSlowest,"detail work stops at its budget: "+JSON.stringify(stats));
  const tileCost=stats.work/stats.built/unit,detailCost=stats.detailTotal/stats.detailJobs/unit;
  assert.ok(tileCost<TILE_COST_UNITS&&detailCost<DETAIL_COST_UNITS,"mean tile "+tileCost.toFixed(2)+" and detail job "+detailCost.toFixed(2)+" reference units");
  release();
});
