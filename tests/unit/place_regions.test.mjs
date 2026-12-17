import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {placeIndex} from "../../scripts/places.js";

const data=JSON.parse(readFileSync(new URL("../../assets/places.json",import.meta.url)));
const places=placeIndex(data);
const largestIn=code=>data.cities.filter(city=>city[2]===code).sort((a,b)=>b[3]-a[3])[0];
const largestOf=codes=>codes.map(largestIn).sort((a,b)=>b[3]-a[3]);
const largestNamed=name=>data.cities.filter(city=>city[0]===name).sort((a,b)=>b[3]-a[3])[0];
const labelOf=city=>[city[0],data.regions[city[2]],city[2].split(".")[0]].filter(Boolean).join(", ");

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
    assert.equal(place.label,labelOf(city),input);
  }
});

test("New York stays the city",()=>{
  assert.equal(places("New York").label,"New York City, New York, US");
});

test("Washington stays the city because it is the capital of its country",()=>{
  assert.ok(largestIn("US.WA")[3]>largestNamed("Washington")[3]);
  assert.equal(data.countries.US[1],"Washington");
  assert.equal(places("Washington").label,"Washington, District of Columbia, US");
});

test("Georgia stays the country and leads to its capital",()=>{
  assert.equal(places("Georgia").label,"Tbilisi, Georgia");
  assert.equal(places("Georgia").profile.country,"GE");
});

test("Mexico stays the country and leads to its capital",()=>{
  assert.equal(places("Mexico").label,"Mexico City, Mexico");
});

test("a state named like a town under 100,000 people leads to the state's largest city",()=>{
  for(const [input,code] of [["Arizona","US.AZ"],["Colorado","US.CO"],["Oregon","US.OR"]]){
    const state=largestIn(code),town=largestNamed(input);
    assert.ok(town[3]<100000&&state[3]>=4*town[3],input);
    const place=places(input);
    assert.equal(place?.seed,state[5],input);
    assert.equal(place.label,labelOf(state),input);
  }
});

test("a region named like a city of 100,000 people or more offers both",()=>{
  for(const [input,code,namesake] of [["Victoria","AU.07","Victoria"],["St. Petersburg","RU.66","St. Petersburg"],["Ontario","CA.08","Ontario"]]){
    const region=largestIn(code),city=largestNamed(namesake);
    assert.ok(city[3]>=100000&&region[3]>=4*city[3],input);
    const offer=places(input);
    assert.ok(Array.isArray(offer?.choices),input+" "+JSON.stringify(offer));
    assert.equal(offer.choices[0],labelOf(region),input+" "+offer.choices);
    assert.ok(offer.choices.includes(labelOf(city)),input+" "+offer.choices);
    for(const option of offer.choices)assert.equal(places(option)?.kind,"city",option);
    assert.equal(places(labelOf(region)).seed,region[5],input);
    assert.equal(places(labelOf(city)).seed,city[5],input);
  }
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

test("compass and position words alone give what they gave before",()=>{
  for(const word of ["north","south","east","west","far north","north east","south west","northern","eastern","western","centre","plateau","lakes","islands","oriental","northeast","north-west","southeast","southwest"]){
    assert.equal(places(word),null,word);
  }
  assert.deepEqual(places("central")?.choices,["Central, Louisiana, US","Central, Bahia, BR"]);
});

test("with a country behind it a region leads to its largest city",()=>{
  for(const [input,code] of [["Plateau, Benin","BJ.17"],["North, Cameroon","CM.13"],["South Dakota, US","US.SD"],["Georgia, United States","US.GA"],["Victoria, Australia","AU.07"]]){
    const city=largestIn(code),place=places(input);
    assert.equal(place?.seed,city[5],input+" "+JSON.stringify(place));
    assert.equal(place.label,labelOf(city),input);
  }
});

test("a city inside the region of the same name keeps priority",()=>{
  for(const [name,code] of [["Banjul","GM.01"],["Guanajuato","MX.11"],["Goiás","BR.29"],["Yamanashi","JP.46"]]){
    const city=largestNamed(name);
    assert.equal(city[2],code,name);
    assert.ok(largestIn(code)[3]>=4*city[3],name);
    assert.equal(places(name)?.seed,city[5],name+" "+JSON.stringify(places(name)));
  }
});

test("a region whose largest city is bigger than a namesake elsewhere, by less than four times, asks with the larger first",()=>{
  for(const [input,code] of [["Montana","US.MT"],["Virginia","US.VA"]]){
    const region=largestIn(code),town=largestNamed(input);
    assert.ok(town[2]!==code&&region[3]>town[3]&&region[3]<4*town[3],input);
    const offer=places(input);
    assert.ok(Array.isArray(offer?.choices),input+" "+JSON.stringify(offer));
    assert.deepEqual(offer.choices.slice(0,2),[labelOf(region),labelOf(town)],input);
    for(const option of offer.choices)assert.equal(places(option)?.kind,"city",option);
  }
});

test("a namesake inside the region of its name keeps priority even when a larger namesake lies elsewhere",()=>{
  const inside=largestIn("BS.25");
  assert.notEqual(inside[0],"Freeport");
  assert.deepEqual(places("Freeport")?.choices,["Freeport, New York, US","Freeport, Freeport, BS","Freeport, Illinois, US"]);
});
