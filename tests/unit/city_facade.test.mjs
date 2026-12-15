import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {facadeOf,facadeStyle,FACADE_STYLES,WORLD_SCALE,citySite} from "../../scripts/city_layer.js";

const S=WORLD_SCALE;
const loop=citySite(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),{area:0}).city;

test("a tagged wall material decides the facade style",()=>{
  const base={id:"w9",k:"yes",h:40*S,mh:0};
  const styleOf=m=>facadeStyle({...base,m},S);
  assert.deepEqual(["brick","limestone","glass","steel","concrete","plaster","granite"].map(styleOf),
    ["brick","stone","glass","metal","concrete","plaster","stone"]);
  assert.deepEqual(FACADE_STYLES,["plaster","brick","stone","concrete","glass","metal"]);
});

test("untagged buildings get a style that fits their type and height, the same every time",()=>{
  assert.equal(facadeStyle({id:"w1",k:"church",h:20*S,mh:0},S),"stone");
  assert.equal(facadeStyle({id:"w1",k:"government",h:30*S,mh:0},S),"stone");
  assert.ok(["brick","plaster"].includes(facadeStyle({id:"w1",k:"house",h:8*S,mh:0},S)));
  const b={id:"w123",k:"yes",h:200*S,mh:0};
  assert.equal(facadeStyle(b,S),facadeStyle({...b},S));
  const towers=loop.buildings.filter(b=>!b.m&&b.h/S>150).map(b=>facadeStyle(b,S));
  const glass=towers.filter(s=>s==="glass").length/towers.length;
  assert.ok(glass>.45&&glass<.85,"glass share of untagged towers "+glass.toFixed(2));
  assert.ok(new Set(towers).size>=3);
  const low=loop.buildings.filter(b=>!b.m&&b.h/S<20&&b.h/S>6).map(b=>facadeStyle(b,S));
  assert.ok(low.filter(s=>s==="glass").length/low.length<.1);
});

test("the styled facade mark carries style, shopfront and seed without changing floor, bay or glazing",()=>{
  const b={id:"w77",k:"office",h:90*S,mh:0,m:"limestone"};
  const [floor,bay,glass,mark]=facadeOf(b,S,true,true);
  const code=Math.floor(mark);
  assert.equal(code%2,1);
  assert.equal(FACADE_STYLES[code>>1],"stone");
  assert.ok(mark-code>=0&&mark-code<1);
  const plainMark=facadeOf({...b,m:undefined},S,false,true)[3];
  assert.equal(Math.floor(plainMark)%2,0);
  assert.equal(FACADE_STYLES[Math.floor(plainMark)>>1],facadeStyle({...b,m:undefined},S));
  assert.ok(floor>0&&bay>0&&glass>0);
});

test("the unstyled facade mark stays seed plus shopfront for the scene that does not decode style",()=>{
  const b={id:"w77",k:"office",h:90*S,mh:0,m:"limestone"};
  const shop=facadeOf(b,S,true)[3],plain=facadeOf(b,S,false)[3];
  assert.ok(shop>=1&&shop<2&&plain>=0&&plain<1);
  assert.ok(Math.abs(shop-1-plain)<1e-9);
});
