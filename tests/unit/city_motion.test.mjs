import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite,elevatedRail} from "../../scripts/city_layer.js";
import {groundObstacles} from "../../scripts/ground.js";
import {railLanes,cityTrains,cityBoats,laneAt,TRAIN,BOAT,BOAT_KINDS} from "../../scripts/city_motion.js";
import {DECK_DEPTH_METRES} from "../../scripts/city_water.js";

const layerOf=name=>citySite(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/"+name+".json.gz",import.meta.url))))).city;
const loop=citySite(JSON.parse(gunzipSync(readFileSync(process.env.CHICAGO_LAYER ?? new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))))).city;
const scale=loop.scale,dt=.1;
const water=groundObstacles({water:loop.water.map(w=>w.rings)});
const tour=[{x:-200,z:-100},{x:-250,z:0},{x:-150,z:50},{x:-300,z:-200},{x:-330,z:100}];

function corners(p,half,length){
  const c=Math.cos(p.yaw),s=Math.sin(p.yaw),h=length/2;
  return [[h,half],[h,-half],[-h,-half],[-h,half]].map(([a,b])=>[p.x+a*c-b*s,p.z+a*s+b*c]);
}

function overlapping(a,b){
  for(const poly of [a,b])for(let i=0;i<4;i++){
    const [x1,z1]=poly[i],[x2,z2]=poly[(i+1)%4],nx=z1-z2,nz=x2-x1;
    let a0=Infinity,a1=-Infinity,b0=Infinity,b1=-Infinity;
    for(const [x,z] of a){const d=x*nx+z*nz;a0=Math.min(a0,d);a1=Math.max(a1,d);}
    for(const [x,z] of b){const d=x*nx+z*nz;b0=Math.min(b0,d);b1=Math.max(b1,d);}
    if(a1<b0||b1<a0)return false;
  }
  return true;
}

function bodies(fleet){
  const list=[];
  for(const v of fleet.vehicles){
    if(!v.active)continue;
    v.poses.forEach((p,i)=>{const car=v.spec.cars[i];list.push({v,p,reach:Math.hypot(car.length/2,car.half),c:corners(p,car.half,car.length)});});
  }
  return list;
}

function contacts(list){
  const found=[];
  for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++){
    const a=list[i],b=list[j];
    if(a.v===b.v||Math.abs(a.p.y-b.p.y)>.5*scale)continue;
    if(Math.hypot(a.p.x-b.p.x,a.p.z-b.p.z)>a.reach+b.reach)continue;
    if(overlapping(a.c,b.c))found.push([a.v.id,b.v.id,+a.p.x.toFixed(1),+a.p.z.toFixed(1)]);
  }
  return found;
}

function entryAt(v,d){
  for(let k=v.path.length-1;k>=0;k--)if(d>=v.path[k].at-1e-9)return v.path[k];
  return v.path[0];
}

function gapAhead(a,b){
  const tail=b.front-b.spec.length,e=entryAt(b,tail),s=tail-e.at;
  let best=Infinity;
  for(const mine of a.path)if(mine.lane===e.lane){const x=mine.at+s;if(x>=a.front-1e-9)best=Math.min(best,x-a.front);}
  return best;
}

function onTrack(lanes,x,z){
  let best=Infinity;
  for(const lane of lanes)for(let i=1;i<lane.points.length;i++){
    const [ax,az]=lane.points[i-1],[bx,bz]=lane.points[i];
    if(Math.min(ax,bx)-1>x||Math.max(ax,bx)+1<x||Math.min(az,bz)-1>z||Math.max(az,bz)+1<z)continue;
    const dx=bx-ax,dz=bz-az,t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz||1)));
    best=Math.min(best,Math.hypot(ax+dx*t-x,az+dz*t-z));
  }
  return best;
}

const trainRuns=new Map();
function trainRun(seed){
  if(trainRuns.has(seed))return trainRuns.get(seed);
  const fleet=cityTrains(loop,{seed});
  const r={fleet,contacts:[],headway:[],curve:[],fast:[],bogies:{worst:0,checked:0},far:[],pastEnd:[],stops:[],ended:0,handovers:0,maxSpeed:0,minMoving:Infinity,frames:0};
  const still=new Map(),lastHolder=new Map();
  const ends=fleet.lanes.filter(l=>l.exit&&l.length>TRAIN.reachM*scale/2).map(l=>laneAt(l,l.length,{}));
  const stops=[...tour,...ends],every=2000,frames=every*stops.length;
  let settle=0;
  for(let f=0;f<frames;f++){
    const focus=stops[Math.floor(f/every)];
    if(f%every===0)settle=60;
    fleet.focusOn([focus]);
    const before=fleet.vehicles.map(v=>({served:v.served,respawns:v.respawns,ended:v.ended&&v.active,stood:still.get(v)??0}));
    fleet.step(dt);
    r.frames++;settle--;
    for(const [zone,v] of fleet.holders){if(lastHolder.has(zone)&&lastHolder.get(zone)!==v)r.handovers++;lastHolder.set(zone,v);}
    fleet.vehicles.forEach((v,i)=>{
      if(before[i].ended&&v.respawns>before[i].respawns)r.ended++;
      if(!v.active)return;
      const speed=v.v,spec=v.spec;
      still.set(v,speed<1e-9&&v.respawns===before[i].respawns?(still.get(v)??0)+dt:0);
      r.maxSpeed=Math.max(r.maxSpeed,speed/scale);
      if(speed>spec.cruise+1e-9)r.fast.push([v.id,speed/scale]);
      const tail=v.front-spec.length;
      for(const e of v.path){
        const lane=e.lane;
        for(let j=0;j<lane.radius.length;j++){
          const x=e.at+j*lane.step;
          if(x<tail-1e-9||x>v.front+1e-9)continue;
          const limit=Math.sqrt(spec.lateral*lane.radius[j]),allowed=Math.sqrt(limit*limit+2*spec.brake*speed*dt);
          if(speed>allowed+1e-9)r.curve.push([v.id,+(speed/scale).toFixed(2),+(limit/scale).toFixed(2)]);
        }
      }
      if(v.ended&&v.front>v.path.at(-1).at+v.path.at(-1).lane.length+1e-9)r.pastEnd.push(v.id);
      if(v.served>before[i].served){
        const mid=[(v.poses[1].x+v.poses[2].x)/2,(v.poses[1].z+v.poses[2].z)/2];
        let near=Infinity;
        for(const lane of fleet.lanes)for(const stop of lane.stops){const p=laneAt(lane,stop.s,{});near=Math.min(near,Math.hypot(p.x-mid[0],p.z-mid[1]));}
        r.stops.push({near:near/scale,stood:before[i].stood});
      }
      if(settle<0&&v.poses.every(p=>Math.hypot(p.x-focus.x,p.z-focus.z)>TRAIN.reachM*scale+spec.cruise*dt+1e-9))r.far.push([v.id,f]);
      for(const other of fleet.vehicles)if(other!==v&&other.active){const gap=gapAhead(v,other);if(gap<spec.head-1e-6)r.headway.push([v.id,other.id,+(gap/scale).toFixed(2)]);}
      if(f%50===0)for(const p of v.poses){
        r.bogies.checked++;
        r.bogies.worst=Math.max(r.bogies.worst,onTrack(fleet.lanes,p.ahead[0],p.ahead[1]),onTrack(fleet.lanes,p.behind[0],p.behind[1]));
        const mid=Math.hypot((p.ahead[0]+p.behind[0])/2-p.x,(p.ahead[1]+p.behind[1])/2-p.z),turn=Math.abs(Math.atan2(p.ahead[1]-p.behind[1],p.ahead[0]-p.behind[0])-p.yaw);
        r.bogies.worst=Math.max(r.bogies.worst,mid,Math.min(turn,2*Math.PI-turn));
      }
    });
    if(f%2===0)r.contacts.push(...contacts(bodies(fleet)));
  }
  trainRuns.set(seed,r);
  return r;
}

function partnerSides(lanes){
  return lanes.map(lane=>{
    let left=0,right=0;
    for(let i=1;i<lane.points.length;i++){
      const [ax,az]=lane.points[i-1],[bx,bz]=lane.points[i],len=Math.hypot(bx-ax,bz-az);
      if(len<1e-9)continue;
      const dx=(bx-ax)/len,dz=(bz-az)/len,x=(ax+bx)/2,z=(az+bz)/2;
      let best=null;
      for(const other of lanes){
        if(other===lane)continue;
        for(let j=1;j<other.points.length;j++){
          const [px,pz]=other.points[j-1],[qx,qz]=other.points[j],ex=qx-px,ez=qz-pz,el=Math.hypot(ex,ez);
          if(el<1e-9||Math.abs((dx*ex+dz*ez)/el)<.94)continue;
          const t=Math.max(0,Math.min(1,((x-px)*ex+(z-pz)*ez)/(el*el))),cx=px+ex*t,cz=pz+ez*t,d=Math.hypot(cx-x,cz-z),side=dx*(cz-z)-dz*(cx-x);
          if(d<1.5*scale||d>6*scale||Math.abs(side)<.8*d||best&&best.d<=d)continue;
          best={d,side};
        }
      }
      if(best)best.side<0?left++:right++;
    }
    return {id:lane.id,left,right};
  });
}

test("every L track carries one direction with its partner track on its left, and no Metra or Amtrak track carries a train",()=>{
  const lanes=railLanes(loop),kind=new Map(loop.rail.map(r=>[r.id,r.c]));
  assert.ok(lanes.length>=20,"only "+lanes.length+" tracks");
  assert.ok(elevatedRail(loop).some(r=>r.c!=="subway"),"the layer has no other elevated rail to leave out");
  assert.deepEqual(lanes.flatMap(l=>l.sources).filter(id=>kind.get(id)!=="subway"),[]);
  const sides=partnerSides(lanes);
  assert.ok(sides.filter(s=>s.left>0).length>=20,"partners found on "+sides.filter(s=>s.left>0).length+" tracks");
  assert.deepEqual(sides.filter(s=>s.right>0),[]);
});

test("L trains never touch one another through junctions, crossings and curves over 20 minutes on two seeds",()=>{
  for(const seed of [3,11]){
    const r=trainRun(seed);
    assert.deepEqual({seed,contacts:r.contacts.slice(0,3),count:r.contacts.length},{seed,contacts:[],count:0});
    assert.ok(r.handovers>=2,"junctions changed hands "+r.handovers+" times");
  }
});

test("each L train keeps at least its braking headway behind the train ahead",()=>{
  for(const seed of [3,11]){
    const r=trainRun(seed);
    assert.deepEqual({seed,headway:r.headway.slice(0,3),count:r.headway.length},{seed,headway:[],count:0});
  }
});

test("L trains slow for curves to the lateral limit of the track under them and reach cruising speed on straights",()=>{
  for(const seed of [3,11]){
    const r=trainRun(seed);
    assert.deepEqual({seed,curve:r.curve.slice(0,3),count:r.curve.length,fast:r.fast.length},{seed,curve:[],count:0,fast:0});
    assert.ok(r.maxSpeed>TRAIN.cruiseM*.95,"top speed "+r.maxSpeed);
  }
});

test("each L car rides on two bogies that sit on the track, with the body centred and aligned between them",()=>{
  const r=trainRun(3);
  assert.ok(r.bogies.checked>1000,"checked "+r.bogies.checked);
  assert.ok(r.bogies.worst<1e-6,"worst bogie or alignment error "+r.bogies.worst);
});

test("L trains stand at stations for the dwell with the middle of the train at the platform",()=>{
  for(const seed of [3,11]){
    const r=trainRun(seed);
    assert.ok(r.stops.length>=12,"stops "+r.stops.length);
    for(const stop of r.stops){
      assert.ok(stop.near<1.5,"stopped "+stop.near+" m from the platform");
      assert.ok(stop.stood>=TRAIN.dwellS-2*dt,"stood "+stop.stood+" s");
    }
  }
});

test("an L train stops at the end of its line and is replaced near the camera, and never runs past a track end",()=>{
  for(const seed of [3,11]){
    const r=trainRun(seed);
    assert.deepEqual(r.pastEnd.slice(0,3),[]);
    assert.ok(r.ended>=1,"trains that reached an end and were replaced: "+r.ended);
  }
});

test("L trains gather around the camera wherever it goes",()=>{
  for(const seed of [3,11]){
    const r=trainRun(seed);
    assert.deepEqual({seed,far:r.far.slice(0,3),count:r.far.length},{seed,far:[],count:0});
    assert.equal(r.fleet.vehicles.filter(v=>v.active).length,TRAIN.count);
  }
});

const boatRuns=new Map();
function boatRun(area,wet,{seed=3,frames=12000,surface,focus=null}={}){
  const key=area.slug+":"+seed+":"+frames+":"+(surface?surface(0,0):"reported");
  if(boatRuns.has(key))return boatRuns.get(key);
  const fleet=cityBoats(area,{seed,wet,surface});
  const r={fleet,contacts:[],dry:[],speeds:new Map(),heights:new Set(),checked:0,models:new Set(fleet.vehicles.map(v=>v.spec.model))};
  const spots=focus??fleet.lanes.filter(l=>!l.link).map(l=>laneAt(l,l.length/2,{}));
  const margin=1*area.scale;
  for(let f=0;f<frames;f++){
    fleet.focusOn([spots[Math.floor(f/3000)%spots.length]]);
    fleet.step(dt);
    for(const v of fleet.vehicles){
      if(!v.active)continue;
      r.speeds.set(v.spec.kind,Math.max(r.speeds.get(v.spec.kind)??0,v.v/area.scale));
      r.heights.add(+v.poses[0].y.toFixed(9));
    }
    if(f%3===0)r.contacts.push(...contacts(bodies(fleet)));
    if(f%10===0)for(const b of bodies(fleet)){
      r.checked++;
      const c=Math.cos(b.p.yaw),s=Math.sin(b.p.yaw),out=b.c.map(([x,z],i)=>{const along=i<2?1:-1,side=i===0||i===3?1:-1;return [x+(c*along-s*side)*margin,z+(s*along+c*side)*margin];});
      for(const [x,z] of [...b.c,...out])if(!wet(x,z))r.dry.push([b.v.spec.kind,+x.toFixed(1),+z.toFixed(1),f]);
    }
  }
  boatRuns.set(key,r);
  return r;
}

test("boats follow the river a metre or more clear of its banks for whole runs",()=>{
  const r=boatRun(loop,water.wet);
  assert.ok(r.checked>2000,"checked "+r.checked);
  assert.deepEqual({dry:r.dry.slice(0,3),count:r.dry.length},{dry:[],count:0});
});

test("boats never touch one another, through the confluence at Wolf Point too",()=>{
  const r=boatRun(loop,water.wet);
  assert.ok(r.fleet.zones.count>=1,"confluence zones "+r.fleet.zones.count);
  assert.deepEqual({contacts:r.contacts.slice(0,3),count:r.contacts.length},{contacts:[],count:0});
});

test("tour boats and water taxis run at their own speeds",()=>{
  const r=boatRun(loop,water.wet);
  const top=Object.fromEntries(r.speeds);
  assert.ok(top.tour<=BOAT_KINDS.tour.cruiseM+1e-9&&top.tour>BOAT_KINDS.tour.cruiseM*.9,"tour "+top.tour);
  assert.ok(top.taxi<=BOAT_KINDS.taxi.cruiseM+1e-9&&top.taxi>BOAT_KINDS.taxi.cruiseM*.9,"taxi "+top.taxi);
});

test("boats float at whatever height the water surface reports",()=>{
  for(const level of [0,-1.5]){
    const r=boatRun(loop,water.wet,{frames:600,surface:()=>level});
    assert.deepEqual([...r.heights],[+(level-BOAT.draftM*scale).toFixed(9)]);
  }
});

test("boats float on the lowered Chicago River at the level the city reports, below the bridge decks",()=>{
  const r=boatRun(loop,water.wet),river=loop.world.channels.find(c=>c.kind==="river");
  assert.deepEqual([...r.heights],[+(river.level-BOAT.draftM*scale).toFixed(9)]);
  assert.ok(river.drop-DECK_DEPTH_METRES>=Math.max(BOAT_KINDS.tour.heightM,BOAT_KINDS.taxi.heightM)+BOAT.headroomM,"clearance "+(river.drop-DECK_DEPTH_METRES));
});

test("each boat's height is the height of its model",()=>{
  for(const kind of Object.values(BOAT_KINDS)){
    const ys=JSON.parse(readFileSync(new URL("../../assets/models/"+kind.model+".json",import.meta.url))).position.filter((_,i)=>i%3===1);
    assert.ok(Math.abs(Math.max(...ys)-Math.min(...ys)-kind.heightM)<.01,kind.model+" "+(Math.max(...ys)-Math.min(...ys)));
  }
});

test("a boat runs only where the bridge clearance over its channel's own drop clears its height, whatever the city",()=>{
  const amsterdam=layerOf("amsterdam"),wet=groundObstacles({water:amsterdam.water.map(w=>w.rings)}).wet;
  const canal=Math.min(...amsterdam.world.channels.map(c=>c.drop))-DECK_DEPTH_METRES;
  assert.ok(canal<BOAT_KINDS.small.heightM+BOAT.headroomM,"canal clearance "+canal);
  assert.equal(cityBoats(amsterdam,{seed:3,wet}),null);
  const level=drop=>(x,z)=>amsterdam.waterAt(x,z)===null?null:-drop*amsterdam.scale;
  const deep=cityBoats({...amsterdam,waterAt:level(BOAT_KINDS.small.heightM+BOAT.headroomM+DECK_DEPTH_METRES)},{seed:3,wet});
  assert.ok(deep&&deep.vehicles.length>0,"Amsterdam's canals sunk deep enough for the boat carry it");
  assert.equal(cityBoats({...amsterdam,waterAt:level(BOAT_KINDS.small.heightM+BOAT.headroomM+DECK_DEPTH_METRES-.05)},{seed:3,wet}),null);
  const shallow=(x,z)=>loop.waterAt(x,z)===null?null:-(BOAT_KINDS.tour.heightM+BOAT.headroomM+DECK_DEPTH_METRES-.05)*scale;
  assert.equal(cityBoats({...loop,waterAt:shallow},{seed:3,wet:water.wet}),null);
});

test("another city with a wide river gets city tour boats from the same code, on the water and clear of each other",()=>{
  const paris=layerOf("paris"),wet=groundObstacles({water:paris.water.map(w=>w.rings)}).wet;
  const r=boatRun(paris,wet,{frames:4000});
  assert.deepEqual([...r.models],["city_tour_boat"]);
  assert.ok(r.checked>500,"checked "+r.checked);
  assert.deepEqual({dry:r.dry.slice(0,3),contacts:r.contacts.slice(0,3)},{dry:[],contacts:[]});
});
