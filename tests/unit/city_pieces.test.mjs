import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {mergePieces,cityArea} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

const index=JSON.parse(readFileSync(new URL("../../assets/cities/index.json",import.meta.url)));
const raw=slug=>JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/"+slug+".json.gz",import.meta.url))));

test("pieces append to each area's lists in order and the piece list is dropped",()=>{
  const base={slug:"x",pieces:["x-piece-1","x-piece-2"],areas:[{name:"a",box:[0,0,1,1],buildings:[1],roads:[]},{name:"b",buildings:[]}]};
  const pieces=[{type:"piece",areas:[{buildings:[2],roads:[7]},{}]},{type:"piece",areas:[{buildings:[3]},{trees:[{x:1}]}]}];
  assert.deepEqual(mergePieces(base,pieces),{slug:"x",areas:[{name:"a",box:[0,0,1,1],buildings:[1,2,3],roads:[7]},{name:"b",buildings:[],trees:[{x:1}]}]});
  assert.deepEqual(base.areas[0].buildings,[1]);
});

test("a layer without pieces reads as it is",()=>{
  const layer={slug:"y",areas:[{buildings:[1]}]};
  assert.deepEqual(mergePieces(layer,[]),layer);
});

test("every split city in the index reads back whole, with the counts the index records",()=>{
  const split=index.cities.filter(c=>Array.isArray(c.pieces));
  for(const entry of split){
    const base=raw(entry.slug);
    assert.deepEqual(base.pieces,entry.pieces.map(p=>p.slug),entry.slug);
    const whole=readCity(entry.slug);
    assert.equal(whole.pieces,undefined);
    const total=key=>whole.areas.reduce((sum,area)=>sum+(area[key]?.length??0),0);
    assert.equal(total("buildings"),entry.counts.buildings,entry.slug);
    assert.equal(total("roads"),entry.counts.roads,entry.slug);
    assert.equal(total("places"),entry.counts.places,entry.slug);
    whole.areas.forEach((_,i)=>assert.ok(cityArea(whole,i).buildings.length>0,entry.slug+" area "+i));
  }
});
