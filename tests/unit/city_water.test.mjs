import test from "node:test";
import assert from "node:assert/strict";
import {carve,triangles,waterChannels,waterSurface,splitLine,edgeIndex,clipToBox,insideRings,WATER_DROP} from "../../scripts/city_water.js";
import {cityArea} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

const square=(x0,z0,x1,z1)=>[[[x0,z0],[x1,z0],[x1,z1],[x0,z1]]];
const areaOf=pieces=>pieces.reduce((sum,p)=>sum+triangles(p.corners).reduce((s,[a,b,c])=>s+Math.abs((b[0]-a[0])*(c[1]-a[1])-(c[0]-a[0])*(b[1]-a[1]))/2,0),0);
const lengthOf=walls=>walls.reduce((sum,w)=>sum+Math.hypot(w.to[0]-w.from[0],w.to[1]-w.from[1]),0);
const near=(a,b,tolerance=1e-6)=>Math.abs(a-b)<=tolerance;

test("land minus a channel keeps exactly the land, and islands inside the channel come back",()=>{
  const land=[square(0,0,10,10)],channel=[[square(4,-1,6,11)[0],[[4.5,3],[5.5,3],[5.5,4],[4.5,4]]]];
  const {pieces}=carve([land,channel],([inLand,inWater])=>inLand&&!inWater?"land":null);
  assert.ok(near(areaOf(pieces),100-20+1),"land area "+areaOf(pieces));
});

test("overlapping and edge-sharing channels merge into one water surface with walls only on its outer edge",()=>{
  const channels=[square(0,0,4,2)[0],square(4,0,8,2)[0],square(2,1,6,5)[0]].map(r=>[r]);
  const {pieces,walls}=carve([channels],([inWater])=>inWater?"water":null);
  assert.ok(near(areaOf(pieces),8+8+16-4),"union area "+areaOf(pieces));
  assert.ok(near(lengthOf(walls),8+2+2+3+4+3+2+2),"wall length "+lengthOf(walls));
  for(const w of walls)assert.notEqual(w.left[0],w.right[0]);
});

test("Chicago's river, branches, lock and slips sink together as one river system and Lake Michigan stays level",()=>{
  const area=cityArea(readCity("chicago-downtown"),0),systems=waterChannels(area);
  const named=k=>area.water.findIndex(w=>w.n===k);
  const river=systems.find(s=>s.water.includes(named("Chicago River")));
  assert.ok(river,"the main stem sinks");
  assert.equal(river.kind,"river");
  assert.ok(near(river.level,-WATER_DROP.river*area.scale));
  for(const name of ["North Branch Chicago River","South Branch Chicago River","Chicago Harbor Lock","Ogden Slip","The Confluence"])
    assert.ok(river.water.includes(named(name)),name+" joins the river system");
  assert.ok(systems.every(s=>!s.water.includes(named("Lake Michigan"))),"the lake keeps its level");
});

test("Amsterdam's grachten sink as canals, Paris's Seine as a river",()=>{
  const amsterdam=cityArea(readCity("amsterdam"),0),paris=cityArea(readCity("paris"),0);
  const canals=waterChannels(amsterdam),seine=waterChannels(paris);
  const prinsengracht=amsterdam.water.findIndex(w=>w.n==="Prinsengracht");
  assert.equal(canals.find(s=>s.water.includes(prinsengracht))?.kind,"canal");
  assert.ok(canals.every(s=>s.kind==="canal"),"the Amstel runs at canal level through a canal city: "+canals.map(s=>s.kind).join());
  assert.equal(seine.length,1);
  assert.equal(seine[0].kind,"river");
});

test("a path crossing a channel splits at the quay into land, water and land runs",()=>{
  const channel=[square(4,-1,6,11)[0]];
  const {walls}=carve([[channel]],([inWater])=>inWater?"water":null);
  const runs=splitLine([[0,5],[3,5],[10,5]],edgeIndex(walls),(x,z)=>insideRings(channel,x,z)?"water":"land");
  assert.deepEqual(runs.map(r=>r.kind),["land","water","land"]);
  assert.deepEqual(runs.map(r=>r.line.map(([x])=>+x.toFixed(6))),[[0,3,4],[4,6],[6,10]]);
});

test("clipping to a box keeps the part inside, so a far channel cannot slow a small carve",()=>{
  const clipped=clipToBox(square(0,0,10,10),[2,4,-5,3]);
  const area=clipped.reduce((sum,r)=>sum+Math.abs(r.reduce((s,[x,z],i)=>{const [u,v]=r[(i+1)%r.length];return s+x*v-u*z;},0)/2),0);
  assert.ok(near(area,2*3),"clipped area "+area);
});

test("Chicago's water surface reads the sunk river, the level lake and dry land",()=>{
  const area=cityArea(readCity("chicago-downtown"),0),systems=waterChannels(area),surface=waterSurface(area,systems);
  const river=systems[0],main=area.water.find(w=>w.n==="Chicago River"),lake=area.water.find(w=>w.n==="Lake Michigan");
  const pointIn=rings=>{const [x0,x1,z0,z1]=[Math.min(...rings[0].map(p=>p[0])),Math.max(...rings[0].map(p=>p[0])),Math.min(...rings[0].map(p=>p[1])),Math.max(...rings[0].map(p=>p[1]))];
    for(let k=0;k<4000;k++){const x=x0+(x1-x0)*((k*.618)%1),z=z0+(z1-z0)*((k*.382+.1)%1);if(insideRings(rings,x,z))return [x,z];}return null;};
  const [rx,rz]=pointIn(main.rings),[lx,lz]=pointIn(lake.rings);
  assert.ok(near(surface(rx,rz),river.level),"river "+surface(rx,rz));
  assert.equal(surface(lx,lz),0);
  const dry=area.buildings.filter(b=>{const ring=b.rings[0],x=ring.reduce((s,p)=>s+p[0],0)/ring.length,z=ring.reduce((s,p)=>s+p[1],0)/ring.length;return surface(x,z)===null;});
  assert.ok(dry.length>=.97*area.buildings.length,dry.length+" of "+area.buildings.length+" buildings stand on dry land");
});

test("narrow streams sink less than rivers, wide rivers sink the full river drop",()=>{
  const munich=cityArea(readCity("munich"),0),systems=waterChannels(munich);
  const named=name=>systems.find(s=>s.water.some(i=>munich.water[i].n===name));
  assert.ok(named("Eisbach").drop<2.5,"Eisbach drops "+named("Eisbach").drop.toFixed(2)+" m");
  assert.ok(near(named("Isar").drop,WATER_DROP.river),"Isar drops "+named("Isar").drop.toFixed(2)+" m");
});
