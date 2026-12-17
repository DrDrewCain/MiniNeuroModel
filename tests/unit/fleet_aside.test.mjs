import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,airspace,packagesFor,asideSpots,asideFlyable,flownPath,oneAtATime,SETTLE_EFFORT} from "../../scripts/flight.js";
import {placeChargers,createEnergy,CALM} from "../../scripts/energy.js";
import {placeDeliveryPoints} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";
import {chicago,bayAt439,bayAt1942} from "./rest_groups.mjs";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const full=[100,100,100,100,100];

function ringed(lift=3){
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const point=site.points.find(spot=>spot.role==="drop"),y=space.height(point.x,point.z)+lift;
  const centre={x:point.x,y,z:point.z,yaw:0},target={x:point.x,y,z:point.z+6};
  const ring=[[2,0],[-2,0],[0,2],[0,-2]].map(([dx,dz])=>({x:centre.x+dx,y,z:centre.z+dz,yaw:0}));
  assert.ok([centre,target].every(p=>space.safe(p.x,p.y,p.z)),"the scene itself is not flyable");
  return {space,poses:[centre,...ring],target};
}

const spotsFor=({space,poses,target},energy)=>asideSpots(space,poses,0,asideFlyable(space,energy,0,poses[0],target,0));
const straightUp=(spot,from)=>spot.x===from.x&&spot.z===from.z&&spot.y>from.y;
const direct=({space,poses,target})=>flownPath(space,poses[0],target);

test("a drone ringed by others on its own level, with calm air and a full pack, may only step aside straight up",()=>{
  const scene=ringed();
  const spots=spotsFor(scene,createEnergy(scene.space,5,{levels:full}));
  assert.ok(spots.length>0,"no way aside at all");
  assert.deepEqual(spots.filter(spot=>!straightUp(spot,scene.poses[0])),[]);
});

test("straight up is never offered above the ceiling",()=>{
  const probe=ringed(),{x,z}=probe.poses[0];
  let top=probe.poses[0].y;
  while(probe.space.safe(x,top+.01,z))top+=.01;
  const scene=ringed(top-probe.space.height(x,z)-1);
  assert.deepEqual(spotsFor(scene,createEnergy(scene.space,5,{levels:full})),[]);
});

test("straight up is not offered when the wind at that height is above the drone's rating, though the drone's own way is still inside it",()=>{
  const scene=ringed(),energy=createEnergy(scene.space,5,{levels:full});
  const [up]=spotsFor(scene,energy),from=scene.poses[0];
  const windyAt=speed=>{energy.weather({...CALM,windSpeed:speed,windGust:speed});return Boolean(energy.tooWindy(from,[up]));};
  let calm=0,windy=60;
  assert.ok(windyAt(windy),"even "+windy+" m/s is inside the rating up there");
  for(let n=0;n<40;n++){const mid=(calm+windy)/2;if(windyAt(mid))windy=mid;else calm=mid;}
  windyAt(windy);
  assert.equal(energy.tooWindy(from,direct(scene)),null,"the drone's own way is too windy as well, so this proves nothing");
  assert.deepEqual(spotsFor(scene,energy),[]);
});

test("straight up is not offered when its extra metres would take the pack below the reserve, though the drone's own way keeps it",()=>{
  const scene=ringed(),charged=createEnergy(scene.space,5,{levels:full});
  const [up]=spotsFor(scene,charged),from=scene.poses[0];
  const own=charged.margin(0,from,direct(scene),{payload:0}),aside=charged.margin(0,from,[up,...flownPath(scene.space,up,scene.target)],{payload:0});
  assert.ok(aside<own,"stepping up costs nothing");
  const level=100-own+(own-aside)/2,low=createEnergy(scene.space,5,{levels:[level,...full.slice(1)]});
  assert.ok(low.margin(0,from,direct(scene),{payload:0})>0,"the drone's own way does not keep the reserve either, so this proves nothing");
  assert.deepEqual(spotsFor(scene,low),[]);
});

test("a drone with another drone above it never steps up into it, and every way aside it is offered takes it farther from that drone",()=>{
  const {space,poses:[below]}=ringed(),above={x:below.x,y:below.y+8,z:below.z+.84,yaw:0};
  const spots=asideSpots(space,[below,above],0,()=>true);
  assert.ok(spots.length>0,"no way aside at all");
  const across=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  assert.deepEqual(spots.filter(spot=>spot.y>below.y||across(spot,above)<=across(below,above)),[]);
});

function settleScene(site,scene){
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const prefix=scene.map(({at:[x,y,z]})=>Float64Array.of(x,y,z,0,0,0,0)),targets=scene.map(({to:[x,y,z]})=>({x,y,z}));
  const first=i=>2*Number(Boolean(scene[i].carrying))+Number(Boolean(scene[i].busy));
  const turn=scene.map((_,i)=>i).sort((i,j)=>first(j)-first(i)||i-j);
  const steps=oneAtATime(space,prefix,0,targets,turn,{elapsed:()=>0,going:()=>{},flyable:()=>()=>true,limit:SETTLE_EFFORT});
  let result=steps.next();
  while(!result.done)result=steps.next();
  return result.value;
}

for(const [name,scene,carrier,leaving] of [["439 s",bayAt439,3,4],["1942 s",bayAt1942,2,1]]){
  test("at a Chicago seed 3 charger at "+name+", where D"+(carrier+1)+" brings its parcel down to the bay D"+(leaving+1)+" is leaving, nobody stands: a step aside or the last search of the two together lets both go",()=>{
    const {waiting,reasons}=settleScene(chicago(3),scene);
    assert.deepEqual(waiting.map(i=>"D"+(i+1)+": "+reasons.get(i)),[]);
  });
}
