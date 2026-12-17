import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {readCity} from "../../scripts/city_file.js";
import {simulatorFiles} from "../../scripts/collect_trips.js";

const unpack=slug=>JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/"+slug+".json.gz",import.meta.url))));
const roads=layer=>layer.areas.reduce((t,a)=>t+(a.roads?.length??0),0);

test("a city that comes in two files is read with the streets of both, as many roads as the page builds",()=>{
  const base=unpack("barcelona"),piece=unpack("barcelona-piece-1"),city=readCity("barcelona");
  assert.deepEqual(base.pieces,["barcelona-piece-1"]);
  assert.ok(roads(piece)>0);
  assert.equal(roads(city),roads(base)+roads(piece));
  assert.equal(city.pieces,undefined);
  for(const slug of ["paris","new-york","london"])assert.equal(roads(readCity(slug)),roads(unpack(slug))+roads(unpack(slug+"-piece-1")));
  assert.deepEqual(readCity("boston"),unpack("boston"));
});

test("the city reader is part of the simulator digest",()=>{
  assert.ok(simulatorFiles().includes("city_file.js"));
});
