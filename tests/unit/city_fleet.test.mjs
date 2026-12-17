import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite,drawnSolids,insideRings,seeded,WORLD_SCALE} from "../../scripts/city_layer.js";
import {airspace,packagesFor,formation,createFleet,motionOf} from "../../scripts/flight.js";

const chicago=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const site=citySite(chicago,{manifest,label:"Chicago"});
const packages=packagesFor(site,seeded(5));
const space=airspace(site,packages);
const blank=new Uint8ClampedArray(160*96*4);

function buildingIndex(){
  const {outlines,parts}=drawnSolids(site.city,site.city.hidden);
  const landmarks=site.city.placed.flatMap(p=>p.solids.map(s=>({...s,id:p.name,mh:0})));
  const cells=new Map(),size=8;
  for(const f of [...outlines,...parts,...landmarks]){
    const xs=f.rings[0].map(p=>p[0]),zs=f.rings[0].map(p=>p[1]);
    for(let i=Math.floor(Math.min(...xs)/size);i<=Math.floor(Math.max(...xs)/size);i++)
      for(let j=Math.floor(Math.min(...zs)/size);j<=Math.floor(Math.max(...zs)/size);j++){
        const key=i+","+j;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(f);
      }
  }
  return (x,y,z)=>(cells.get(Math.floor(x/size)+","+Math.floor(z/size))??[])
    .find(f=>y>=f.mh-1e-9&&y<=f.h+1e-9&&insideRings(f.rings,x,z));
}

test("Chicago is the whole mapped downtown at one uniform scale",()=>{
  const [x0,z0,x1,z1]=chicago.areas[0].box;
  assert.deepEqual(site.extent,[x0*WORLD_SCALE,x1*WORLD_SCALE,z0*WORLD_SCALE,z1*WORLD_SCALE]);
  assert.ok(site.extent[1]-site.extent[0]>800&&site.extent[3]-site.extent[2]>1100);
  assert.equal(site.stations.length,6);
  assert.ok(site.zones.length>=12,"survey zones "+site.zones.length);
  assert.equal(Object.keys(site).includes("city"),false,"the grid stays off the enumerable site");
});

test("the ceiling clears the tallest structure with room for six lanes",()=>{
  assert.ok(site.city.world.tallest>=527*WORLD_SCALE);
  assert.ok(site.ceiling>=site.city.world.tallest+.85+5*1.05);
  const [x,,z]=[space.home.x,0,space.home.z];
  assert.ok(space.safe(x,site.ceiling-.01,z));
  assert.equal(space.safe(x,site.ceiling+.01,z),false);
});

test("the height lookup never falls below the box scan the planner flies by",()=>{
  const random=seeded(17),[x0,x1,z0,z1]=site.extent;
  const scan=(x,z)=>space.boxes.reduce((y,[bx,bz,w,d,h])=>Math.abs(bx-x)<=w/2+.45&&Math.abs(bz-z)<=d/2+.45?Math.max(y,h+.5):y,.85);
  for(let i=0;i<3000;i++){
    const x=x0+random()*(x1-x0),z=z0+random()*(z1-z0);
    const fast=space.height(x,z),slow=scan(x,z);
    assert.ok(fast>=slow-1e-9,"grid below the boxes at "+x+","+z);
    assert.ok(fast<=slow+1e-6,"grid above the boxes at "+x+","+z);
  }
});

test("parcels sit on open ground near the fleet and every survey point is reachable",()=>{
  assert.equal(packages.length,6);
  for(const p of packages){
    assert.ok(Math.hypot(p.x-space.home.x,p.z-space.home.z)<160);
    assert.ok(site.city.roofAt(p.x,p.z,1.2)===0,"parcel under a building or tree");
  }
  for(const zone of site.zones){
    const [a,b,c,d]=zone.rect,x=(a+b)/2,z=(c+d)/2;
    assert.ok(space.safe(x,Math.max(2.3,space.height(x,z)+.75),z),zone.name);
  }
});

test("a 210 s survey and three redirects across the Loop are accepted, stay out of buildings and under the ceiling",()=>{
  const inside=buildingIndex();
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const events=[];
  const fleet=createFleet(space,poses,e=>events.push(e),()=>{});
  const step=1/60;
  let worst=Infinity;
  function fly(seconds){
    for(let n=0;n<seconds/step;n++){
      fleet.tick(step);
      if(fleet.scanning)fleet.observe(blank,160,96);
      for(const p of poses){
        assert.ok(p.y<=site.ceiling+1e-9,"above the ceiling");
        const hit=inside(p.x,p.y,p.z);
        assert.equal(hit,undefined,"inside "+hit?.id+" at "+[p.x,p.y,p.z].map(v=>v.toFixed(2)));
        worst=Math.min(worst,p.y-space.height(p.x,p.z));
      }
    }
  }
  function inTransit(limit=60){
    for(let n=0;n<limit/step&&!fleet.targets.length;n++)fly(step);
    assert.ok(fleet.targets.length,"the fleet never took off");
  }
  fleet.send("survey");
  fly(210);
  const far=[...site.zones].sort((a,b)=>Math.hypot(b.rect[0]-space.home.x,b.rect[2]-space.home.z)-Math.hypot(a.rect[0]-space.home.x,a.rect[2]-space.home.z));
  for(const order of [far[0].name,far[1].name,"survey"]){
    inTransit();
    assert.equal(fleet.send(order),null,order);
    fly(30);
  }
  inTransit();
  assert.equal(fleet.go(-350,50,"Willis Tower"),null);
  fly(60);
  const rejected=events.filter(e=>e.event==="rejected");
  assert.deepEqual(rejected,[],JSON.stringify(rejected[0]));
  assert.ok(events.filter(e=>e.event==="redirect").length>=3,"redirects "+events.filter(e=>e.event==="redirect").length);
  assert.ok(events.filter(e=>e.event==="scan").length>=6);
  console.log("fleet in Chicago: "+events.filter(e=>e.event==="assignment").length+" assignments, "+events.filter(e=>e.event==="redirect").length+" redirects, "+events.filter(e=>e.event==="scan").length+" scans, lowest margin above the safe height "+worst.toFixed(3));
});

test("once the timer says a planning slice is spent, a tick does at most one step of planning on Chicago, and the redirect that outruns its plan stops within the table",()=>{
  let samples=0,time=0;
  const counted={...space,height:(x,z)=>{samples++;return space.height(x,z);},safe:(x,y,z)=>{samples++;return space.safe(x,y,z);}};
  const sliceMs=2,spentAtEveryLook=()=>time+=sliceMs;
  const poses=formation(counted,counted.home,6).map(p=>({...p,yaw:0}));
  const events=[];
  const fleet=createFleet(counted,poses,e=>events.push(e),()=>{},{sliceMs,timer:spentAtEveryLook});
  const motion=motionOf(counted),last=poses.map(({x,y,z})=>({x,y,z})),moving=poses.map(()=>({x:0,y:0,z:0}));
  let busiest=0,flat=0,vertical=0;
  function fly(seconds,done=()=>false){
    for(let n=0;n<seconds*60&&!done();n++){
      samples=0;
      fleet.tick(1/60);
      poses.forEach((p,i)=>{
        const v={x:(p.x-last[i].x)*60,y:(p.y-last[i].y)*60,z:(p.z-last[i].z)*60};
        flat=Math.max(flat,Math.hypot(v.x-moving[i].x,v.z-moving[i].z)*60/motion.braking);
        vertical=Math.max(vertical,Math.abs(v.y-moving[i].y)*60/Math.max(motion.liftUp,motion.liftBraking));
        moving[i]=v;last[i]={x:p.x,y:p.y,z:p.z};
      });
      busiest=Math.max(busiest,samples);
      if(fleet.scanning)fleet.observe(blank,160,96);
    }
  }
  fleet.send("survey");
  fly(12);
  assert.equal(fleet.go(-350,50,"Willis Tower"),null);
  fly(580,()=>events.some(e=>e.event==="arrived"));
  assert.deepEqual(events.filter(e=>e.event==="rejected"),[]);
  assert.ok(events.some(e=>e.event==="arrived"),"the fleet never reached Willis Tower");
  assert.ok(busiest<=50000,"one tick sampled the terrain "+busiest+" times after its slice was spent");
  assert.ok(events.some(e=>e.event==="redirect"),"no redirect outran its plan");
  assert.ok(flat<=1+1e-6,"a drone changed its flat velocity at "+flat.toFixed(2)+" times the braking limit in one frame");
  assert.ok(vertical<=1+1e-6,"a drone changed its vertical velocity at "+vertical.toFixed(2)+" times the lift limit in one frame");
});

test("on Chicago with the order stream the fleet never holds itself over crowded targets",async()=>{
  const {placeChargers,createEnergy}=await import("../../scripts/energy.js");
  const {placeDeliveryPoints,createOrderStream}=await import("../../scripts/delivery.js");
  const LW=await import("../../scripts/living_world.js");
  const stocked=placeDeliveryPoints(placeChargers(citySite(chicago,{manifest})));
  const deliveries=airspace(stocked,packagesFor(stocked,LW.rng(LW.hash(stocked.seed,"parcels"))));
  const poses=formation(deliveries,deliveries.home,6).map(p=>({...p,yaw:0}));
  const events=[];
  const fleet=createFleet(deliveries,poses,event=>events.push({...event,at:fleet.clock}),()=>{},{energy:createEnergy(deliveries,6)});
  const stream=createOrderStream(stocked,{seed:5});
  fleet.send("survey");
  for(let n=0;n<280*60;n++){
    fleet.tick(1/60);
    const order=stream.next(fleet.clock,fleet.openDeliveries);
    if(order)fleet.deliver(order);
    if(fleet.scanning)fleet.observe(blank,160,96);
  }
  assert.deepEqual(events.filter(event=>event.event==="rejected"||event.event==="hold").map(event=>event.at.toFixed(1)+" "+event.event+" "+(event.message??"")),[]);
  assert.ok(events.filter(event=>event.event==="delivered").length>=2);
});

test("on Chicago, Stop pressed in the middle of a charge trip with all six in the air ends the other work, the drone sent to charge lands once the fleet stands, and through a long hold every drone reaches a bay and none falls under the reserve",async()=>{
  const {placeChargers,createEnergy,policy}=await import("../../scripts/energy.js");
  const LW=await import("../../scripts/living_world.js");
  const stocked=placeChargers(citySite(chicago,{manifest}));
  const charged=airspace(stocked,packagesFor(stocked,LW.rng(LW.hash(stocked.seed,"parcels"))));
  const poses=formation(charged,charged.home,6).map(p=>({...p,yaw:0}));
  const energy=createEnergy(charged,6,{levels:[35,40,40,40,40,40]}),events=[];
  const fleet=createFleet(charged,poses,event=>events.push(event),()=>{},{energy});
  const stateOf=i=>energy.snapshot(poses).drones[i],flat=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  fleet.send("survey");
  let sent=null,start=null,frame=0;
  for(;frame<600*60;frame++){
    fleet.tick(1/60);
    if(fleet.scanning)fleet.observe(blank,160,96);
    sent??=events.find(event=>event.event==="charge")??null;
    if(!sent)continue;
    const i=sent.drone-1,charger=energy.chargers.find(c=>c.id===sent.charger);
    start??={...poses[i]};
    if(flat(poses[i],charger)<=flat(start,charger)/2)break;
  }
  assert.ok(sent,"no drone was sent to charge");
  const i=sent.drone-1;
  assert.equal(stateOf(i),"to charger");
  poses.forEach((p,k)=>assert.ok(p.y>charged.height(p.x,p.z)+1,"drone "+(k+1)+" was not in the air when Stop was pressed"));
  fleet.stop();
  const reached=new Set();
  let last=poses.map(({x,y,z})=>({x,y,z})),stood=false,lowest=Infinity;
  for(frame=0;reached.size<6&&frame<3600*60;frame++){
    fleet.tick(1/60);
    const moved=poses.map((p,k)=>p.x!==last[k].x||p.y!==last[k].y||p.z!==last[k].z);
    stood||=!moved.some(Boolean);
    if(stood)moved.forEach((change,k)=>assert.ok(!change||stateOf(k)!=="working","drone "+(k+1)+" moved without a charge trip while the fleet was stopped"));
    assert.equal(fleet.stopped,true,"the fleet showed as not stopped");
    poses.forEach((_,k)=>{lowest=Math.min(lowest,energy.charge(k));if(stateOf(k)==="charging")reached.add(k);});
    last=poses.map(({x,y,z})=>({x,y,z}));
  }
  assert.ok(reached.has(i),"the drone stopped on its charge trip never reached its bay");
  assert.equal(reached.size,6,"drones that never reached a bay: "+[0,1,2,3,4,5].filter(k=>!reached.has(k)).map(k=>"D"+(k+1)).join(" "));
  assert.ok(lowest>policy.reserve,"a drone fell to "+lowest.toFixed(2)+"% during the hold");
});
