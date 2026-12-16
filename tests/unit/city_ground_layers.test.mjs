import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {readCity} from "./city_file.mjs";

const layer=readCity("kyiv");
const fetched=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>layer});
const site=await loadCitySite({city:{slug:"kyiv",area:0},seed:7,label:"Kyiv"},null).finally(()=>{globalThis.fetch=fetched;});

const FLOORS=["City parks","City water","City plazas and piers","City rail beds","City streets","City paths","City rails"];

test("bare land falls back with the viewing slope, so parks and woods never fight it at grazing eye-level views",()=>{
  const root=new T.Group(),release=site.city.build(T,root);
  const land=root.getObjectByName("City ground");
  assert.ok(land);
  const above=FLOORS.map(name=>root.getObjectByName(name)).filter(Boolean);
  assert.ok(above.length>=4);
  for(const mesh of above){
    assert.ok(land.material.polygonOffsetFactor>mesh.material.polygonOffsetFactor,mesh.name+" slope offset sits in front of the land");
    assert.ok(mesh.material.polygonOffsetFactor>=0,mesh.name+" does not pull forward with slope, so it cannot paint over wall bases and tree trunks");
  }
  release();
});
