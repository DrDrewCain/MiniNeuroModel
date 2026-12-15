import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {WALK_RISE,DECK_DEPTH_METRES} from "../../scripts/city_water.js";
import {railPillars,elevatedRail} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

const layer=readCity("chicago-downtown");
const fetched=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>layer});
const site=await loadCitySite({city:{slug:"chicago-downtown",area:0},seed:7,label:"Chicago"},null).finally(()=>{globalThis.fetch=fetched;});
const city=site.city,[river]=city.world.channels;
const root=new T.Group(),release=city.build(T,root);

function faces(mesh){
  const p=mesh.geometry.getAttribute("position"),n=mesh.geometry.getAttribute("normal"),out=[];
  for(let k=0;k<p.count;k+=3){
    const a=[p.getX(k),p.getY(k),p.getZ(k)],b=[p.getX(k+1),p.getY(k+1),p.getZ(k+1)],c=[p.getX(k+2),p.getY(k+2),p.getZ(k+2)];
    const area=Math.abs((b[0]-a[0])*(c[2]-a[2])-(c[0]-a[0])*(b[2]-a[2]))/2;
    out.push({a,b,c,area,x:(a[0]+b[0]+c[0])/3,y:(a[1]+b[1]+c[1])/3,z:(a[2]+b[2]+c[2])/3,ny:n.getY(k)});
  }
  return out;
}

const ringArea=r=>Math.abs(r.reduce((s,[x,z],i)=>{const [u,v]=r[(i+1)%r.length];return s+x*v-u*z;},0)/2);
const sunk=f=>(city.waterAt(f.x,f.z)??0)<0;

test("the land stops at the quays: no street-level ground covers the sunk river",()=>{
  const land=faces(root.getObjectByName("City ground"));
  const over=land.filter(sunk);
  assert.equal(over.length,0,over.length+" land triangles cover the river");
  const total=land.reduce((s,f)=>s+f.area,0),outline=ringArea(city.outline);
  const water=river.water.reduce((s,i)=>s+ringArea(city.water[i].rings[0]),0);
  assert.ok(total<outline-.9*water,"land "+total.toFixed(0)+" of "+outline.toFixed(0)+" with "+water.toFixed(0)+" of river");
});

test("the river surface lies its drop below the street, between stone quay walls",()=>{
  const water=faces(root.getObjectByName("City water")).filter(f=>Math.abs(f.y-river.level)<1e-6);
  assert.ok(water.reduce((s,f)=>s+f.area,0)>20000,"sunk water area");
  const quays=faces(root.getObjectByName("City quays"));
  assert.ok(quays.length>1000,quays.length+" quay triangles");
  for(const f of quays)for(const v of [f.a,f.b,f.c])assert.ok(v[1]<=1e-9&&v[1]>=river.level-.1,"quay vertex at "+v[1]);
});

test("bridges keep the street level and carry a deck slab without a top face the road could fight",()=>{
  const decks=faces(root.getObjectByName("City bridge decks"));
  assert.ok(decks.length>100,decks.length+" deck triangles");
  for(const f of decks){
    assert.ok(f.ny<.5,"no upward deck face");
    for(const v of [f.a,f.b,f.c])assert.ok(v[1]<=1e-6&&v[1]>=-DECK_DEPTH_METRES*city.scale-1e-6,"deck vertex at "+v[1]);
  }
});

test("the Riverwalk's parks and piers inside the channel sit just above the water, not at street level",()=>{
  const walk=river.level+WALK_RISE*city.scale;
  const parks=faces(root.getObjectByName("City parks")).filter(sunk);
  assert.ok(parks.length>0);
  for(const f of parks)assert.ok(Math.abs(f.y-walk)<1e-6,"park piece at "+f.y.toFixed(3)+" over the river");
});

test("the 'L' crosses the river on its bridge with no pillar standing in the water",()=>{
  const along=([ax,az],[bx,bz])=>Array.from({length:21},(_,k)=>({x:ax+(bx-ax)*k/20,z:az+(bz-az)*k/20}));
  const crossing=elevatedRail(city).some(r=>r.line.slice(1).some((q,i)=>along(r.line[i],q).some(sunk)));
  assert.ok(crossing);
  const p=root.getObjectByName("City elevated rail").geometry.getAttribute("position");
  const feet=[];
  for(let i=0;i<p.count;i++)if(p.getY(i)===0)feet.push({x:p.getX(i),z:p.getZ(i)});
  assert.ok(feet.length>0);
  assert.deepEqual(feet.filter(sunk),[]);
  assert.ok(railPillars(city).every(q=>!sunk(q)));
});

async function undecked(slug){
  const layer=readCity(slug),fetched=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>layer});
  const site=await loadCitySite({city:{slug,area:0},seed:7,label:slug},null).finally(()=>{globalThis.fetch=fetched;});
  const town=site.city,group=new T.Group(),free=town.build(T,group);
  const bottoms=faces(group.getObjectByName("City bridge decks")).filter(f=>f.ny<-.5);
  free();
  const side=(p,a,b)=>(b[0]-a[0])*(p.z-a[2])-(b[2]-a[2])*(p.x-a[0]);
  const inside=(p,f)=>{const u=side(p,f.a,f.b),v=side(p,f.b,f.c),w=side(p,f.c,f.a);return (u>=-1e-9&&v>=-1e-9&&w>=-1e-9)||(u<=1e-9&&v<=1e-9&&w<=1e-9);};
  const along=([ax,az],[bx,bz])=>Array.from({length:21},(_,k)=>({x:ax+(bx-ax)*k/20,z:az+(bz-az)*k/20}));
  const ways=[...town.roads.filter(r=>!r.t),...town.rail.filter(r=>!r.t&&!r.e)];
  const spots=ways.flatMap(r=>r.line.slice(1).flatMap((q,i)=>along(r.line[i],q))).filter(p=>(town.waterAt(p.x,p.z)??0)<0);
  const nudged=p=>[[0,0],[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dz])=>({x:p.x+dx*2e-3,z:p.z+dz*2e-3}));
  const covered=p=>nudged(p).some(q=>bottoms.some(f=>inside(q,f)));
  return {spots:spots.length,open:spots.filter(p=>!covered(p)).map(p=>[+p.x.toFixed(1),+p.z.toFixed(1)])};
}

test("every street and track over the sunk canals stands on a deck that is closed underneath",async()=>{
  const {spots,open}=await undecked("amsterdam");
  assert.ok(spots>1000);
  assert.deepEqual(open,[]);
});

test.after(()=>release());
