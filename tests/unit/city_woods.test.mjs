import test from "node:test";
import assert from "node:assert/strict";
import {plantWoods,WOOD_SPACING,WOOD_BUDGET} from "../../scripts/city_woods.js";
import {cityArea,cityWorld,citySite,insideRings,gridAt} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

const S=.25;
const square=(x0,z0,x1,z1)=>[[x0,z0],[x1,z0],[x1,z1],[x0,z1]].map(([x,z])=>[x*S,z*S]);
const gap=(x,z,[ax,az],[bx,bz])=>{
  const dx=bx-ax,dz=bz-az,l=dx*dx+dz*dz,t=l?Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/l)):0;
  return Math.hypot(ax+t*dx-x,az+t*dz-z);
};

const wood={id:"w1",k:"wood",rings:[square(0,0,200,200),square(150,150,190,190)]};
const scrub={id:"w2",k:"scrub",rings:[square(300,0,400,100)]};
const park={id:"w3",k:"park",rings:[square(500,0,600,100)]};
const house={id:"b1",rings:[square(40,40,70,70)],h:9*S,mh:0};
const lane={id:"r1",c:"residential",line:[[0,100*S],[200*S,100*S]],w:6*S};
const footway={id:"p1",c:"footway",line:[[100*S,0],[100*S,200*S]],w:2*S};
const mapped={x:20*S,z:20*S,h:12*S};
const area={scale:S,extent:[-10*S,700*S,-10*S,300*S],outline:square(-10,-10,700,300),green:[wood,scrub,park],buildings:[house],parts:[],
  roads:[lane],paths:[footway],water:[],trees:[mapped],rail:[]};
const bare={rail:false,furniture:false};

test("woods and scrub fill with trees inside their outline, clear of holes, buildings, roads, paths and mapped trees",()=>{
  const trees=cityWorld(area,bare).woods;
  const inWood=trees.filter(t=>insideRings(wood.rings,t.x,t.z)),inScrub=trees.filter(t=>insideRings(scrub.rings,t.x,t.z));
  assert.equal(inWood.length+inScrub.length,trees.length,"every tree stands in a wood or scrub patch");
  assert.ok(trees.every(t=>!insideRings(park.rings,t.x,t.z)),"parks keep only their mapped trees");
  assert.ok(trees.every(t=>!insideRings([square(150,150,190,190)],t.x,t.z)),"holes stay open");
  assert.ok(trees.every(t=>!insideRings([square(38,38,72,72)],t.x,t.z)),"no tree inside a building or against its wall");
  assert.ok(trees.every(t=>gap(t.x,t.z,...lane.line)>(3+1)*S),"no tree on the road");
  assert.ok(trees.every(t=>gap(t.x,t.z,...footway.line)>(1+.5)*S),"no tree on the footway");
  assert.ok(trees.every(t=>Math.hypot(t.x-mapped.x,t.z-mapped.z)>3*S),"mapped trees keep their room");
  const open=200*200-40*40-40*40-200*14-200*6;
  const expected=open/WOOD_SPACING.wood**2;
  assert.ok(inWood.length>.75*expected&&inWood.length<1.25*expected,inWood.length+" trees for about "+expected.toFixed(0));
  assert.ok(inWood.every(t=>t.h>=8*S&&t.h<=22*S)&&inScrub.every(t=>t.h>=1.5*S&&t.h<=4.5*S),"wood trees are tall and scrub is low");
  assert.ok(inScrub.length>.75*100*100/WOOD_SPACING.scrub**2);
});

test("the fill is the same every time and is not a grid",()=>{
  const a=cityWorld(area,bare).woods,b=cityWorld(area,bare).woods;
  assert.deepEqual(a,b);
  const xs=new Set(a.map(t=>Math.round(t.x/S*10)));
  assert.ok(xs.size>.5*a.length,"positions are jittered, "+xs.size+" distinct columns for "+a.length);
});

test("a huge forest stays inside the tree budget by spacing trees out",()=>{
  const forest={id:"w9",k:"wood",rings:[square(0,0,6000,6000)]};
  const trees=plantWoods({...area,extent:[0,6000*S,0,6000*S],green:[forest],paths:[]},()=>true);
  assert.ok(trees.length<=WOOD_BUDGET&&trees.length>.8*WOOD_BUDGET,String(trees.length));
});

test("wood trees stand in the obstacle heights drones fly over, and none are planted when trees are off",()=>{
  const world=cityWorld(area,bare);
  assert.ok(world.woods.length>500);
  assert.ok(world.woods.every(t=>gridAt(world.heights,t.x,t.z)>=t.h*.99),"every wood tree raises the height grid at its trunk");
  assert.deepEqual(cityWorld(area,{...bare,trees:false}).woods,[]);
});

test("Kyiv's mapped woods are planted, and its site carries them as their own list",()=>{
  const site=citySite(readCity("kyiv"),{area:0,seed:7});
  const woods=site.city.green.filter(g=>g.k==="wood"),planted=site.city.world.woods;
  const inWoods=planted.filter(t=>woods.some(w=>insideRings(w.rings,t.x,t.z)));
  assert.ok(inWoods.length>2000,"trees in Kyiv woods "+inWoods.length);
  const mapped=new Set(site.city.trees);
  assert.ok(planted.every(t=>!mapped.has(t)),"wood trees are not added to the mapped trees");
});

test("planting Hong Kong's woods costs little beside building its world",()=>{
  const place=cityArea(readCity("hong-kong"),0),runs=[];
  for(let k=0;k<5;k++){
    const started=performance.now();
    cityWorld(place,{furniture:false});
    const full=performance.now()-started,before=performance.now();
    cityWorld(place,{furniture:false,woods:false});
    runs.push([full,performance.now()-before]);
  }
  const [full,without]=runs.sort((a,b)=>a[0]-a[1]-(b[0]-b[1]))[2];
  assert.ok(full-without<.25*without+15,"woods add "+(full-without).toFixed(0)+" ms to a "+without.toFixed(0)+" ms world");
});
