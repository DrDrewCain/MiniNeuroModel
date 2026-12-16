import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite,streetGraph,drawnSolids,railPillars,insideRings} from "../../scripts/city_layer.js";
import {GROUND_CLEARANCE,GROUND_KINDS,groundShapes,groundObstacles,groundNetwork,nearestSpot,groundRoute,cityGround} from "../../scripts/ground.js";

const chicago=JSON.parse(gunzipSync(readFileSync(process.env.CHICAGO_LAYER??new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const site=citySite(chicago,{manifest,label:"Chicago"});
const area=site.city,scale=area.scale,graph=streetGraph(area);
const shapes=groundShapes(area),obstacles=groundObstacles(shapes);
const unhidden=drawnSolids(area);
const before=groundObstacles({buildings:[...unhidden.outlines,...unhidden.parts].map(b=>b.rings),water:area.water.map(w=>w.rings),posts:railPillars(area)});
const centre=rings=>{const r=rings[0];return [r.reduce((t,p)=>t+p[0],0)/r.length,r.reduce((t,p)=>t+p[1],0)/r.length];};
const landmark=name=>{const p=area.placed.find(l=>l.name===name);assert.ok(p,name+" stands in Chicago");return p;};
const {kerb,headroom}=GROUND_CLEARANCE;

test("Chicago's ground obstacles leave out every outline and part a landmark hides and keep the rest, while a pool a fountain model stands in stays water",()=>{
  const drawn=new Set(shapes.buildings),wet=new Set(shapes.water);
  assert.ok(area.hidden.size>=50,"hidden "+area.hidden.size);
  assert.deepEqual([...area.buildings,...area.parts].filter(b=>area.hidden.has(b.id)&&drawn.has(b.rings)).map(b=>b.id),[]);
  const visible=[...area.buildings.filter(b=>!b.skip),...area.parts].filter(b=>!area.hidden.has(b.id));
  assert.equal(visible.filter(b=>!drawn.has(b.rings)).length,0);
  const pools=area.water.filter(w=>landmark("Buckingham Fountain").hides.includes(w.id));
  assert.ok(pools.length>0);
  for(const w of pools)assert.ok(wet.has(w.rings),"pool "+w.id);
});

test("a landmark box is a ground obstacle only where it stands on the street: Cloud Gate's legs but not its raised body or low plinth, the trellis's pylons but not its canopy, and DuSable Bridge's houses but not its deck",()=>{
  const drawn=new Set(shapes.buildings);
  for(const p of area.placed)for(const o of p.solids){
    assert.ok(Number.isFinite(o.mh)&&o.mh<o.h,p.name+" box needs a bottom below its top");
    if(drawn.has(o.rings))assert.ok(o.mh<headroom*scale&&o.h>kerb*scale,p.name+" kept a box from "+(o.mh/scale).toFixed(2)+" m to "+(o.h/scale).toFixed(2)+" m");
  }
  const bean=landmark("Cloud Gate").solids;
  const body=bean.find(o=>o.mh>=headroom*scale),legs=bean.filter(o=>o.mh<headroom*scale&&o.h>kerb*scale);
  assert.ok(body&&legs.length===2);
  assert.equal(obstacles.solid(...centre(body.rings)),false,"under the bean's arch");
  for(const o of legs)assert.equal(obstacles.solid(...centre(o.rings)),true,"a leg of the bean");
  const trellis=landmark("Pritzker Pavilion trellis");
  const pylons=trellis.solids.filter(o=>o.mh<headroom*scale);
  assert.ok(pylons.length>0&&pylons.length<trellis.solids.length/2,"pylons "+pylons.length);
  for(const o of pylons)assert.equal(obstacles.solid(...centre(o.rings)),true,"a trellis pylon");
  assert.equal(obstacles.solid(trellis.x,trellis.z),false,"the lawn under the trellis");
  const freed=[...area.buildings,...area.parts].filter(b=>trellis.hides.includes(b.id)).map(b=>centre(b.rings)).filter(([x,z])=>before.solid(x,z)&&!obstacles.solid(x,z));
  assert.ok(freed.length>0,"no ground the trellis outlines blocked is open under it");
  const bridge=landmark("DuSable Bridge"),[d0,d1,d2,d3]=bridge.deck.ring;
  for(const t of [.15,.3,.45,.6,.75,.9]){
    const x=(d0[0]+d1[0])/2*(1-t)+(d2[0]+d3[0])/2*t,z=(d0[1]+d1[1])/2*(1-t)+(d2[1]+d3[1])/2*t;
    assert.equal(obstacles.solid(x,z),false,"the deck "+t);
  }
  const houses=bridge.solids.filter(o=>o.h>headroom*scale);
  assert.equal(houses.length,4);
  for(const o of houses)assert.equal(obstacles.solid(...centre(o.rings)),true,"a bridge house");
});

test("a rover still crosses DuSable Bridge both ways, and every way it could use within 30 m of Willis Tower it still can",()=>{
  const after=groundNetwork(graph,{obstacles,scale}),old=groundNetwork(graph,{obstacles:before,scale});
  const ring=landmark("DuSable Bridge").deck.ring,mid=(a,b)=>[(a[0]+b[0])/2,(a[1]+b[1])/2];
  const ends=[mid(ring[0],ring[1]),mid(ring[2],ring[3])],c=mid(...ends);
  const beyond=([x,z])=>{const l=Math.hypot(x-c[0],z-c[1]);return [x+(x-c[0])/l*12*scale,z+(z-c[1])/l*12*scale];};
  const [a,b]=ends.map(e=>nearestSpot(after,...beyond(e),{component:after.main}));
  assert.ok(a&&b,"a rover can reach both ends of the bridge");
  for(const [from,to] of [[a,b],[b,a]]){
    const route=groundRoute(after,from,to);
    assert.ok(route,"no route across the bridge");
    assert.ok(route.steps.some(s=>after.edges[s.edge].bridge&&after.edges[s.edge].points.some(([x,z])=>insideRings([ring],x,z))),"the route crosses on DuSable's deck");
  }
  const willis=landmark("Willis Tower").solids.filter(o=>o.mh<headroom*scale).map(o=>centre(o.rings));
  const near=e=>e.points.some(([x,z])=>willis.some(([wx,wz])=>Math.hypot(x-wx,z-wz)<30*scale));
  const lanes=net=>{const m=new Map();for(const e of net.edges)if(near(e))m.set(e.source,(m.get(e.source)??0)+(e.valid[0]?e.length:0)+(e.valid[1]?e.length:0));return m;};
  const was=lanes(old),now=lanes(after);
  assert.ok(was.size>0);
  for(const [id,metres] of was)assert.ok((now.get(id)??0)>=metres-1e-6*scale,"way "+id+" beside Willis lost "+((metres-(now.get(id)??0))/scale).toFixed(1)+" m");
});

test("cityGround steers Chicago's rovers and walkers by these obstacles",async()=>{
  const T=await import("../../data/robots-10/three.module.min.js");
  const {model,lid,dock}=GROUND_KINDS.rover,assets=new Map([model,lid,dock].map(name=>[name,{geometry:new T.BoxGeometry(1,1,1)}]));
  const ground=cityGround(T,{site:{city:area,boxes:[],start:site.start,seed:7},parent:new T.Group(),assets,host:{clientWidth:800,clientHeight:600},camera:new T.PerspectiveCamera()});
  const key=e=>e.from+">"+e.to+":"+e.valid.join(",");
  assert.deepEqual(ground.net.edges.map(key),groundNetwork(area.streets?.()??graph,{obstacles,scale}).edges.map(key));
  const bridge=landmark("DuSable Bridge"),trellis=landmark("Pritzker Pavilion trellis");
  assert.equal(ground.net.obstacles.solid(...centre([bridge.deck.ring])),false);
  assert.equal(ground.net.obstacles.solid(trellis.x,trellis.z),false);
  assert.equal(ground.net.obstacles.solid(...centre(landmark("Willis Tower").solids[0].rings)),true);
  ground.dispose?.();
});
