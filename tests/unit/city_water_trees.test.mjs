import test from "node:test";
import assert from "node:assert/strict";
import {citySite,gridMax,textSeed} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

const CITIES=["chicago-downtown","paris","london","berlin","amsterdam","bangkok","beijing","boston","cairo","dubai",
  "kyiv","miami","moscow","munich","new-york","rome","seoul","shanghai","singapore","washington"];

test("no mapped tree stands over a sunk river or canal; each moved tree stands on the quay top and in the obstacle heights",()=>{
  let moved=0;
  for(const slug of CITIES){
    const layer=readCity(slug),city=citySite(layer,{area:0,seed:textSeed(slug)}).city;
    const wet=city.trees.filter(t=>(city.waterAt(t.x,t.z)??0)<0);
    assert.deepEqual(wet.map(t=>[slug,+t.x.toFixed(2),+t.z.toFixed(2)]),[]);
    for(const t of city.trees){
      if(t.from===undefined)continue;
      moved++;
      assert.equal(city.waterAt(t.x,t.z),null,slug);
      assert.ok(Math.hypot(t.x-t.from[0],t.z-t.from[1])<12*city.scale,slug);
      assert.ok(gridMax(city.world.heights,t.x-.05,t.x+.05,t.z-.05,t.z+.05)>=t.h-1e-6,slug);
    }
  }
  assert.ok(moved>=30);
});
