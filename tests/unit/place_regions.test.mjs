import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {placeIndex} from "../../scripts/places.js";

const data=JSON.parse(readFileSync(new URL("../../assets/places.json",import.meta.url)));
const places=placeIndex(data);
const largestIn=code=>data.cities.filter(city=>city[2]===code).sort((a,b)=>b[3]-a[3])[0];
const largestOf=codes=>codes.map(largestIn).sort((a,b)=>b[3]-a[3]);

test("a state alone leads to its largest city and the label names both",()=>{
  const sioux=largestIn("US.SD");
  for(const input of ["South Dakota","south dakota","Show me South Dakota","Fly to South Dakota"]){
    const place=places(input);
    assert.equal(place?.kind,"city",input);
    assert.equal(place.choices,undefined,input);
    assert.equal(place.seed,sioux[5],input);
    assert.equal(place.label,"Sioux Falls, South Dakota, US",input);
    assert.equal(place.profile.population,sioux[3],input);
  }
  assert.equal(places("South Dakota").seed,places("Sioux Falls, South Dakota").seed);
});

test("regions of other countries lead to their largest city",()=>{
  for(const [input,code] of [["California","US.CA"],["England","GB.ENG"],["Bavaria","DE.02"]]){
    const city=largestIn(code),place=places(input);
    assert.equal(place?.seed,city[5],input);
    assert.equal(place.label,[city[0],data.regions[code],code.split(".")[0]].join(", "),input);
  }
});

test("a city that shares its name with a region keeps priority",()=>{
  assert.equal(places("New York").label,"New York City, New York, US");
  assert.equal(places("Washington").label,"Washington, District of Columbia, US");
  assert.notEqual(places("Washington").seed,largestIn("US.WA")[5]);
});

test("a country that shares its name with a region still leads to its capital",()=>{
  assert.equal(places("Georgia").label,"Tbilisi, Georgia");
  assert.equal(places("Georgia").profile.country,"GE");
  assert.equal(places("Mexico").label,"Mexico City, Mexico");
});

test("a region name used in two countries goes to the clearly larger city or offers both",()=>{
  const [top,second]=largestOf(["PK.04","IN.23"]);
  assert.ok(top[3]>=4*second[3]);
  assert.equal(places("Punjab")?.seed,top[5]);
  const pair=largestOf(["CM.05","BJ.14"]);
  assert.ok(pair[0][3]<4*pair[1][3]);
  const offer=places("Littoral");
  assert.ok(Array.isArray(offer?.choices),JSON.stringify(offer));
  const seeds=offer.choices.map(label=>places(label)?.seed);
  assert.deepEqual(seeds,pair.map(city=>city[5]));
});
