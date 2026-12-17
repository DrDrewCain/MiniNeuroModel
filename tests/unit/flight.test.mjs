import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {createFleet,airspace,advanceFlight,command,formation,fleetPlan,packagesFor,readLabel,valley,expedition,
  cityTraffic,onStreet,stepTraffic,streetCoverage,floorTraffic,stepFloor,floorCoverage,footprint,
  fieldRows,waterLoops,floorFixtures,motionOf} from "../../scripts/flight.js";
import {hash,rng} from "../../scripts/living_world.js";
import {placeIndex} from "../../scripts/places.js";
import {paints} from "../../scripts/field_detail.js";
import {placeChargers,createEnergy,policy} from "../../scripts/energy.js";
import {placeDeliveryPoints,createOrderStream} from "../../scripts/delivery.js";

function sample(seed=11,size="small"){
  const site=valley(seed,size,rng(seed));
  const packages=packagesFor(site,rng(hash(seed,"parcels")));
  return airspace(site,packages);
}

function fly(space,poses,targets,check){
  const plan=fleetPlan(space,poses,targets);
  for(const {paths:phase} of plan){
    while(phase.some(path=>path.length)){
      phase.forEach((path,i)=>{if(path.length)advanceFlight(path,poses[i],.05);});
      check();
    }
  }
}

test("the lead holds its exact station while the others survey nearby",()=>{
  const space=sample(),anchor=command(space,space.home,"patrol the south grove").to;
  const poses=formation(space,anchor,6).map(p=>({...p,yaw:0}));
  const before={...poses[0]};
  fly(space,poses,formation(space,anchor,6,.68,3.5),()=>assert.deepEqual(poses[0],before));
  assert.notEqual(poses[3].z,0);
});

test("six drones stay clear during simultaneous crossings on seeded outdoor sites",()=>{
  for(const size of ["small","medium","large"])for(let seed=0;seed<8;seed++){
    const space=sample(seed,size);
    assert.equal(space.pads.length,6);
    const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
    const check=()=>{
      for(const [i,p] of poses.entries()){
        assert.ok(Number.isFinite(p.yaw));
        for(const q of poses.slice(i+1))assert.ok(Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)>=1.0);
        for(const [x,z,w,d,h] of space.boxes){
          if(Math.abs(x-p.x)<w/2+.43&&Math.abs(z-p.z)<d/2+.43)assert.ok(p.y>=h+.4);
        }
      }
    };
    fly(space,poses,space.pads,check);
    fly(space,poses,space.pads.slice().reverse(),check);
  }
});

test("ordered commands use metres, altitude, named places and explicit stop",()=>{
  const space=sample(),p={x:0,y:2.3,z:0,yaw:0};
  assert.equal(command(space,p,"stop").type,"stop");
  assert.equal(command(space,p,"find the red parcel").type,"search");
  assert.equal(command(space,p,"return home").to.z,7);
  assert.equal(command(space,p,"go to the river camp").to.x,10.5);
  assert.equal(command(space,p,"forward 3 m").to.x,3);
  assert.equal(command(space,p,"up 2 m").to.y,4.3);
  for(const bad of ["go to 300, 200","down 8 m","go to nowhere","up NaN","go to -30, 0"]){
    assert.throws(()=>command(space,p,bad),Error);
  }
});

export function redLabel(){
  const pixels=new Uint8ClampedArray(160*96*4);
  const rows=["cccccc","c1011c","c0100c","c0100c","c1011c","cccccc"];
  for(let y=0;y<36;y++)for(let x=0;x<36;x++){
    const color=rows[y/6|0][x/6|0];
    pixels.set(color==="c"?[0,240,255,255]:color==="1"?[255,255,255,255]:[0,0,0,255],((30+y)*160+x+62)*4);
  }
  return pixels;
}

test("a clean frame identifies the parcel while cropped or corrupt labels fail closed",()=>{
  const pixels=redLabel();
  assert.equal(readLabel(pixels,160,96).id,45);
  for(let i=36;i<42;i++)pixels.fill(0,(i*160+68)*4,(i*160+74)*4);
  assert.equal(readLabel(pixels,160,96),null);
  assert.equal(readLabel(new Uint8ClampedArray(160*96*4),160,96),null);
});

function fleetFixture(count=6,seed=11,size="small"){
  const space=sample(seed,size);
  const poses=formation(space,space.home,count).map(p=>({...p,yaw:0}));
  const events=[];
  const fleet=createFleet(space,poses,event=>events.push(event),()=>{});
  function until(condition){
    for(let i=0;i<1600;i++){
      if(condition())return;
      fleet.tick(.1);
    }
    assert.fail("Timed out. Last event "+JSON.stringify(events.at(-1)));
  }
  return {poses,events,fleet,until};
}
const blank=new Uint8ClampedArray(160*96*4);

test("one instruction keeps searching, confirms twice, holds through peer flights, loses and reacquires",()=>{
  const {poses,events,fleet,until}=fleetFixture();
  fleet.send("find the red parcel");
  until(()=>fleet.scanning);
  const first=fleet.cameraIndex;
  fleet.observe(redLabel(),160,96);
  assert.ok(!events.some(r=>r.event==="confirmed"));
  fleet.observe(redLabel(),160,96);
  assert.equal(events.at(-1).event,"confirmed");
  const station={...poses[first]};
  while(fleet.scanning)fleet.observe(blank,160,96);
  const peer={...poses[1]};
  until(()=>fleet.scanning);
  assert.deepEqual(poses[first],station);
  assert.notDeepEqual(poses[1],peer);
  while(fleet.scanning)fleet.observe(blank,160,96);
  assert.ok(events.some(r=>r.event==="lost"));
  assert.equal(fleet.highlighted(first),false);
  until(()=>fleet.scanning);
  while(fleet.scanning)fleet.observe(fleet.cameraIndex===3?redLabel():blank,160,96);
  assert.deepEqual(events.filter(r=>r.event==="confirmed").map(r=>r.drone),[1,4]);
  assert.equal(events.filter(r=>r.event==="command").length,1);
});

test("a paused search continues its original pass without a replacement order",()=>{
  const {fleet,events,poses,until}=fleetFixture();
  fleet.send("find the red parcel");
  fleet.tick(.6);
  fleet.stop();
  fleet.tick(4);
  const standing=structuredClone(poses);
  fleet.tick(4);
  assert.deepEqual(poses,standing);
  fleet.send("resume");
  until(()=>fleet.scanning);
  fleet.stop();fleet.send("resume");
  assert.equal(fleet.scanning,true);
  fleet.observe(redLabel(),160,96);
  fleet.observe(redLabel(),160,96);
  assert.equal(events.at(-1).event,"confirmed");
  assert.equal(events.at(-1).pass,1);
  assert.equal(events.filter(e=>e.event==="assignment").length,1);
});

test("survey assigns the same six inspection points with minimum horizontal travel",()=>{
  const {fleet,poses}=fleetFixture();
  const {pads}=sample();
  function optimal(i,available){
    if(!available.length)return 0;
    return Math.min(...available.map((p,j)=>Math.hypot(poses[i].x-p.x,poses[i].z-p.z)+
      optimal(i+1,available.filter((_,k)=>k!==j))));
  }
  fleet.send("survey");
  assert.deepEqual(new Set(fleet.targets),new Set(pads));
  const travel=fleet.targets.reduce((sum,p,i)=>sum+Math.hypot(poses[i].x-p.x,poses[i].z-p.z),0);
  assert.ok(Math.abs(travel-optimal(0,pads))<1e-6);
});

test("formation spreads around an open station and adapts near trees and boundaries",()=>{
  const site={extent:[-8,8,-8,8],start:[0,0],boxes:[]};
  const field=airspace(site,[]);
  const ring=formation(field,field.home,6);
  for(const axis of ["x","z"])assert.ok(Math.abs(ring.reduce((sum,p)=>sum+p[axis],0))<.001);
  const wooded=airspace({...site,start:[6.8,0],boxes:[[4.3,0,1,1,5]]},[]);
  const team=formation(wooded,wooded.home,6);
  for(const [i,p] of team.entries()){
    assert.equal(p.y,2.3);
    assert.ok(wooded.safe(p.x,p.y,p.z));
    for(const q of team.slice(i+1))assert.ok(Math.hypot(p.x-q.x,p.z-q.z)>1.3);
  }
});

test("no operator input between survey passes for each fleet and map size",()=>{
  for(const count of [1,3,6])for(const size of ["small","medium","large"]){
    const {fleet,events}=fleetFixture(count,37,size);
    fleet.send("survey");
    for(let i=0;i<3500;i++){
      fleet.tick(.1);
      if(fleet.scanning)fleet.observe(blank,160,96);
    }
    assert.equal(events.some(e=>e.event==="rejected"||e.event==="confirmed"),false);
    const scans=events.filter(e=>e.event==="scan");
    assert.equal(new Set(scans.map(e=>JSON.stringify(e.xyz))).size,6);
    assert.ok(scans.length>6);
  }
});


test("a sparse yard offers inspectable cases at clear ground waypoints",()=>{
  const yard={extent:[-10,10,-8,8],start:[0,0,0],boxes:[[1,2,1,1,2]],tags:["column"],
    waypoints:[[0,0],[1,2],[3,3],[3.1,3],[6,1],[-3,-3]]};
  const cases=packagesFor(yard,rng(11));
  assert.deepEqual(cases.map(({x,z})=>[x,z]),[[3,3],[6,1],[-3,-3]]);
});

const asset=path=>JSON.parse(readFileSync(new URL("../../assets/"+path,import.meta.url)));
const manifest=asset("models/manifest.json");
const gazetteer=placeIndex(asset("places.json"));
function district(name){
  const {seed,profile}=gazetteer(name);
  return expedition("city",seed,"small",rng(seed),manifest,profile);
}
const chicago=district("Chicago"),denver=district("Denver");

function closedAndContinuous(route,label){
  const first=onStreet(route,0),wrap=onStreet(route,route.length);
  assert.ok(Math.hypot(first.x-wrap.x,first.z-wrap.z)<1e-6,label+" is not closed");
  let last=first;
  for(let s=.2;s<route.length+.2;s+=.2){
    const p=onStreet(route,s);
    assert.ok(Math.hypot(p.x-last.x,p.z-last.z)<=.2+1e-6,label+" jumps at "+s.toFixed(2));
    last=p;
  }
}

function gap([bx,bz,w,d],x,z){
  return Math.hypot(Math.max(0,Math.abs(x-bx)-w/2),Math.max(0,Math.abs(z-bz)-d/2));
}

test("city traffic and pavement routes are closed loops without jumps",()=>{
  for(const site of [chicago,denver]){
    const traffic=cityTraffic(site,rng(hash(site.seed,"motion")));
    assert.ok(traffic.routes.some(r=>r.kind==="lane")&&traffic.routes.some(r=>r.kind==="walk"));
    traffic.routes.forEach((route,i)=>closedAndContinuous(route,site.seed+" route "+i));
  }
});

test("cars and walkers keep clear of inspection crates, parcels, buildings and the map edge",()=>{
  for(const site of [chicago,denver]){
    const [x0,x1,z0,z1]=site.extent;
    const traffic=cityTraffic(site,rng(hash(site.seed,"motion")));
    const parcels=packagesFor(site,rng(hash(site.seed,"parcels")));
    const crates=site.stations.map(i=>site.boxes[i]);
    for(const route of traffic.routes){
      const body=route.kind==="lane"?.45:.25;
      for(let s=0;s<route.length;s+=.3){
        const {x,z,hidden}=onStreet(route,s);
        if(hidden)continue;
        assert.ok(x>x0+.3&&x<x1-.3&&z>z0+.3&&z<z1-.3,"off the map at "+x+","+z);
        for(const [cx,cz,w,d] of crates)assert.ok(Math.abs(cx-x)>=w/2+.83||Math.abs(cz-z)>=d/2+.83,"crate at "+cx+","+cz);
        for(const p of parcels)assert.ok(Math.hypot(p.x-x,p.z-z)>=1.1);
        for(const box of site.boxes)assert.ok(gap(box,x,z)>=body,route.kind+" touches a box at "+x+","+z);
      }
    }
  }
});

test("the same site seed gives the same traffic and another seed changes it",()=>{
  const layout=traffic=>JSON.stringify(traffic.cars.concat(traffic.walkers).map(({route,distance,kind,paint})=>[route,distance.toFixed(3),kind,paint]));
  const a=cityTraffic(chicago,rng(hash(chicago.seed,"motion"))),b=cityTraffic(chicago,rng(hash(chicago.seed,"motion")));
  assert.equal(layout(a),layout(b));
  assert.notEqual(layout(a),layout(cityTraffic(chicago,rng(hash(chicago.seed+1,"motion")))));
  const kinds=new Set(a.cars.map(c=>c.kind));
  for(const kind of ["hatchback","taxi","van","bus","truck"])assert.ok(kinds.has(kind),kind);
});

test("traffic reaches most of the Chicago street network and the generated grid",()=>{
  const loop=streetCoverage(chicago,cityTraffic(chicago,rng(1)).routes);
  const grid=streetCoverage(denver,cityTraffic(denver,rng(1)).routes);
  assert.ok(loop>=.8,"Chicago lanes covered "+loop.toFixed(3));
  assert.ok(grid>=.8,"Denver lanes covered "+grid.toFixed(3));
  assert.ok(cityTraffic(chicago,rng(1)).cars.length>=300);
});

test("signals stop queues without overlap and every car keeps moving through the cycle",()=>{
  const traffic=cityTraffic(chicago,rng(4));
  const start=traffic.cars.map(c=>c.distance);
  let waited=0;
  for(let t=0;t<90;t+=.05){
    stepTraffic(traffic,t,.05);
    for(const route of new Set(traffic.cars.map(c=>c.route))){
      const queue=traffic.cars.filter(c=>c.route===route).sort((p,q)=>p.distance-q.distance);
      const length=traffic.routes[route].length;
      queue.forEach((car,i)=>{
        const ahead=queue[(i+1)%queue.length];
        if(ahead===car)return;
        const space=((ahead.distance-car.distance)%length+length)%length;
        assert.ok(space>=(car.length+ahead.length)/2+.15,"cars overlap on route "+route);
      });
    }
    waited+=traffic.cars.filter(c=>c.speed===0).length;
  }
  assert.ok(waited>0);
  traffic.cars.forEach((car,i)=>assert.ok(car.distance-start[i]>25,"car "+i+" stalled"));
});

test("moving actors use paint that light cannot turn into label cyan or dock magenta",()=>{
  const lin=c=>(c/=255)<=.04045?c/12.92:((c+.055)/1.055)**2.4;
  for(const hex of paints){
    const [r,g,b]=[hex>>16,(hex>>8)&255,hex&255].map(lin);
    const magenta=Math.max(lin(201)/Math.max(r,1e-9),lin(136)/Math.max(b,1e-9))/(g>0?Math.min(6,lin(94)/g):6);
    const cyan=Math.max(lin(181)/Math.max(g,1e-9),lin(191)/Math.max(b,1e-9))/(r>0?Math.min(6,lin(69)/r):6);
    assert.ok(magenta>=2.5&&cyan>=2.5,hex.toString(16));
  }
});

test("built indoor mover models stay under the drone hover floor",()=>{
  const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url),"utf8"));
  for(const kind of Object.keys(footprint)){
    const name="floor_"+kind;
    if(!manifest.models.some(m=>m.name===name))continue;
    const model=JSON.parse(readFileSync(new URL("../../assets/models/"+name+".json",import.meta.url),"utf8"));
    assert.ok(model.bounds[1][1]<=2.05,name+" is "+model.bounds[1][1]+" m tall");
    assert.ok(model.bounds[1][1]<=footprint[kind].height+.02,name+" is taller than its footprint");
  }
});

function indoorSite(kind,seed){
  const script="import json,sys\nfrom src.continual.robot_sites import build\nprint(json.dumps(build(sys.argv[1],int(sys.argv[2]),'x9').to_json()))";
  const run=spawnSync(process.env.PYTHON??"python3",["-c",script,kind,String(seed)],
    {cwd:new URL("../..",import.meta.url),encoding:"utf8"});
  assert.equal(run.status,0,run.stderr);
  return JSON.parse(run.stdout);
}
const indoor=["racking","workshop","offices","yard","site"].flatMap(kind=>[11,3].map(seed=>indoorSite(kind,seed)));

test("indoor vehicles and people drive closed loops on clear aisles away from parcels",()=>{
  for(const site of indoor){
    const parcels=packagesFor(site,rng(hash(site.seed,"parcels")));
    const traffic=floorTraffic(site,rng(hash(site.seed,"motion")),parcels);
    const label=site.kind+" "+site.seed;
    assert.ok(traffic.movers.length>=4,label);
    assert.ok(new Set(traffic.movers.map(m=>m.kind)).size>=2,label);
    const [x0,x1,z0,z1]=site.extent;
    traffic.routes.forEach((route,i)=>closedAndContinuous(route,label+" route "+i));
    for(const mover of traffic.movers){
      const route=traffic.routes[mover.route],{radius,height}=footprint[mover.kind];
      assert.ok(height<=2.05,mover.kind);
      for(let s=0;s<route.length;s+=.2){
        const {x,z}=onStreet(route,s);
        assert.ok(x-radius>x0&&x+radius<x1&&z-radius>z0&&z+radius<z1,label+" leaves the site");
        for(const box of site.boxes)assert.ok(gap(box,x,z)>=radius,label+" "+mover.kind+" hits a box at "+x.toFixed(2)+","+z.toFixed(2));
        for(const p of parcels)assert.ok(Math.hypot(p.x-x,p.z-z)>=radius+(p.top<.5?1.2:.6),label+" "+mover.kind+" passes a parcel");
      }
    }
  }
});

test("indoor traffic is repeatable per seed and covers at least 35% of clear aisles",()=>{
  for(const site of indoor){
    const parcels=packagesFor(site,rng(hash(site.seed,"parcels")));
    const layout=()=>JSON.stringify(floorTraffic(site,rng(hash(site.seed,"motion")),parcels).movers);
    assert.equal(layout(),layout());
    const other=JSON.stringify(floorTraffic(site,rng(hash(site.seed+1,"motion")),parcels).movers);
    assert.notEqual(layout(),other,site.kind);
    const share=floorCoverage(site,floorTraffic(site,rng(2),parcels).routes,parcels);
    assert.ok(share>=.35,site.kind+" "+site.seed+" covers "+share.toFixed(3));
  }
});

test("indoor movers never run into each other",()=>{
  for(const site of indoor){
    const parcels=packagesFor(site,rng(hash(site.seed,"parcels")));
    const traffic=floorTraffic(site,rng(hash(site.seed,"motion")),parcels);
    const start=traffic.movers.map(m=>m.distance);
    for(let t=0;t<60;t+=.05){
      stepFloor(traffic,t,.05);
      const at=traffic.movers.map(m=>onStreet(traffic.routes[m.route],m.distance));
      traffic.movers.forEach((a,i)=>traffic.movers.slice(i+1).forEach((b,k)=>{
        if(a.leader===i+1+k||b.leader===i)return;
        const j=i+1+k,space=Math.hypot(at[i].x-at[j].x,at[i].z-at[j].z);
        assert.ok(space>=footprint[a.kind].radius+footprint[b.kind].radius-.05,site.kind+" "+a.kind+" meets "+b.kind+" at t="+t.toFixed(2));
      }));
    }
    assert.ok(traffic.movers.some((m,i)=>m.distance-start[i]>10),site.kind+" nothing moved");
  }
});

test("tractors, boats and floor machines keep clear of parcels and crates",()=>{
  const assets=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url),"utf8"));
  let rows=0,boats=0;
  for(const seed of [11,3]){
    for(const kind of ["fields","coast"]){
      const site=expedition(kind,seed,"small",rng(seed),assets);
      const parcels=packagesFor(site,rng(hash(site.seed,"parcels")));
      const movers=kind==="fields"?fieldRows(site,rng(hash(site.seed,"motion")),parcels):waterLoops(site,rng(hash(site.seed,"motion")),parcels);
      if(kind==="fields")rows+=movers.length;else boats+=movers.length;
      for(const {route} of movers){
        closedAndContinuous(route,kind+" "+seed);
        for(let s=0;s<route.length;s+=.5){
          const {x,z}=onStreet(route,s);
          for(const p of parcels)assert.ok(Math.hypot(p.x-x,p.z-z)>=3,kind+" "+seed+" passes a parcel");
          for(const box of site.boxes)assert.ok(gap(box,x,z)>=1.2,kind+" "+seed+" hits a box");
        }
      }
    }
  }
  assert.ok(rows>=2&&boats>=2,"rows "+rows+" boats "+boats);
  let belts=0;
  for(const site of indoor){
    const parcels=packagesFor(site,rng(hash(site.seed,"parcels")));
    const traffic=floorTraffic(site,rng(hash(site.seed,"motion")),parcels);
    const {wrappers,lights,conveyors}=floorFixtures(site,traffic.routes,parcels,rng(hash(site.seed,"fixtures")));
    belts+=conveyors.length;
    for(const c of conveyors){
      closedAndContinuous(c.route,site.kind+" belt");
      const [rx,rz]=c.reach;
      for(let u=-rx;u<=rx+1e-6;u+=.25)for(let v=-rz;v<=rz+1e-6;v+=.25){
        for(const box of site.boxes)assert.ok(gap(box,c.x+u,c.z+v)>=.1,site.kind+" belt inside a box");
        for(const p of parcels)assert.ok(Math.hypot(p.x-c.x-u,p.z-c.z-v)>=1.3,site.kind+" belt by a parcel");
      }
      for(const route of traffic.routes)for(let s=0;s<route.length;s+=.25){
        const {x,z}=onStreet(route,s);
        assert.ok(Math.abs(x-c.x)>=rx+.8||Math.abs(z-c.z)>=rz+.8,site.kind+" route crosses a belt");
      }
      for(let s=0;s<c.route.length;s+=.2){
        const {x,z}=onStreet(c.route,s);
        assert.ok(Math.abs(x-c.x)<rx&&Math.abs(z-c.z)<rz,site.kind+" tote leaves its belt");
      }
    }
    for(const w of wrappers){
      for(const p of parcels)assert.ok(Math.hypot(p.x-w.x,p.z-w.z)>=1.5,site.kind+" wrapper on a parcel");
      for(const route of traffic.routes)for(let s=0;s<route.length;s+=.25){
        const {x,z}=onStreet(route,s);
        assert.ok(Math.hypot(x-w.x,z-w.z)>=2,site.kind+" wrapper on a route");
      }
    }
    for(const l of lights)assert.ok(l.y<=1.8&&parcels.every(p=>Math.hypot(p.x-l.x,p.z-l.z)>.6),site.kind+" light by a parcel");
  }
  assert.ok(belts>=4,"conveyor loops "+belts);
});

const pilotStep=1/60;
function pilotOn(space,start,keep=true){
  const poses=start.map(p=>({...p,yaw:0}));
  const events=[],reports=[];
  const fleet=createFleet(space,poses,e=>events.push(e),(activity,detail)=>reports.push({activity,detail}));
  const history=[poses.map(({x,y,z})=>({x,y,z}))];
  function step(count=1,check=()=>{}){
    for(let i=0;i<count;i++){
      fleet.tick(pilotStep);
      history.push(poses.map(({x,y,z})=>({x,y,z})));
      if(!keep&&history.length>3)history.shift();
      check();
    }
  }
  function velocity(i,back=0){
    const a=history.at(-2-back)[i],b=history.at(-1-back)[i];
    return {x:(b.x-a.x)/pilotStep,y:(b.y-a.y)/pilotStep,z:(b.z-a.z)/pilotStep};
  }
  function until(condition,limit=60*120,check=()=>{}){
    for(let i=0;i<limit;i++){
      if(condition())return;
      step(1,check);
    }
    assert.fail("Timed out. Last event "+JSON.stringify(events.at(-1)));
  }
  return {space,poses,events,reports,fleet,history,step,velocity,until};
}
function pilotFixture(){
  const space=sample();
  return pilotOn(space,formation(space,space.home,6));
}
function pilotSafe(space,poses){
  const top=space.site.ceiling??(space.site.kind==="city"?36:16);
  poses.forEach((p,i)=>{
    assert.ok(space.safe(p.x,p.y,p.z)&&p.y<=top,"drone "+(i+1)+" unsafe at "+[p.x,p.y,p.z].map(v=>v.toFixed(3)));
    poses.slice(i+1).forEach((q,k)=>assert.ok(Math.hypot(p.x-q.x,p.z-q.z)>=1.2||Math.abs(p.y-q.y)>=1,
      "drones "+(i+1)+" and "+(i+2+k)+" closer than 1.2 m across and 1 m apart vertically"));
  });
}
const pilotLead=f=>{const v=f.velocity(0);return {across:Math.hypot(v.x,v.z),vertical:v.y};};
const pilotMoments={
  climbing:f=>{f.step(18);assert.ok(pilotLead(f).vertical>0,"lead is not climbing");},
  crossing:f=>f.until(()=>f.history.length>2&&pilotLead(f).across>2),
  descending:f=>f.until(()=>f.history.length>2&&pilotLead(f).vertical<-.5&&pilotLead(f).across<.05),
  holding:f=>{
    f.step(90);f.fleet.stop();
    f.until(()=>f.poses.every((_,i)=>{const v=f.velocity(i);return Math.hypot(v.x,v.y,v.z)<1e-9;}));
    f.step(30);
  }
};

test("a new order mid-climb, mid-crossing, mid-descent or while held turns every drone toward it within half a second",()=>{
  for(const [moment,[x,z]] of [["climbing",[-12,4]],["crossing",[-10,10]],["descending",[-12,4]],["holding",[-12,4]]]){
    const f=pilotFixture();
    f.fleet.send("fly to 12 -8");
    const old=f.fleet.targets.map(({x,y,z})=>({x,y,z}));
    pilotMoments[moment](f);
    f.fleet.send("fly to "+x+" "+z);
    const away=()=>f.poses.map((p,i)=>Math.hypot(p.x-old[i].x,p.y-old[i].y,p.z-old[i].z));
    f.step(30,()=>pilotSafe(f.space,f.poses));
    f.poses.forEach((p,i)=>{
      const v=f.velocity(i),dx=x-p.x,dz=z-p.z;
      assert.ok((v.x*dx+v.z*dz)/Math.hypot(dx,dz)>.05,moment+": drone "+(i+1)+" is not heading to the new destination 0.5 s after the order");
    });
    let last=away();
    f.step(15,()=>{
      const now=away();
      now.forEach((d,i)=>assert.ok(d>=last[i]-1e-9,moment+": drone "+(i+1)+" is still closing on its old target"));
      last=now;
      pilotSafe(f.space,f.poses);
    });
  }
});

test("a second order 0.3 s after the first replaces it at once and every drone is turned away from the first at the full limit",()=>{
  const f=pilotFixture(),motion=motionOf(f.space);
  f.fleet.send("fly to 12 -8");
  const first=f.fleet.targets.map(({x,z})=>({x,z}));
  f.step(18);
  const toward=(i,back=0)=>{
    const v=f.velocity(i,back),p=f.history.at(-1-back)[i],gap=Math.hypot(first[i].x-p.x,first[i].z-p.z);
    return (v.x*(first[i].x-p.x)+v.z*(first[i].z-p.z))/gap;
  };
  const start=f.poses.map((p,i)=>Math.hypot(p.x-first[i].x,p.z-first[i].z));
  f.fleet.send("fly to -12 4");
  const second=f.fleet.targets.map(({x,z})=>({x,z}));
  const bound=f.poses.map((p,i)=>{
    const v=f.velocity(i),gap=Math.hypot(first[i].x-p.x,first[i].z-p.z),ex=(first[i].x-p.x)/gap,ez=(first[i].z-p.z)/gap;
    const away=Math.hypot(second[i].x-p.x,second[i].z-p.z),dx=motion.cruise*(second[i].x-p.x)/away-v.x,dz=motion.cruise*(second[i].z-p.z)/away-v.z;
    const share=-(dx*ex+dz*ez)/Math.hypot(dx,dz),speed=toward(i);
    return speed*speed/(2*motion.braking*share)+speed*pilotStep;
  });
  f.step(1);
  f.poses.forEach((_,i)=>{
    const now=f.velocity(i),before=f.velocity(i,1),used=Math.hypot(now.x-before.x,now.z-before.z)/pilotStep;
    assert.ok(Math.abs(used-motion.braking)<=.01*motion.braking,"drone "+(i+1)+" turned at "+used.toFixed(2)+" m/s² in the first frame, the limit is "+motion.braking);
  });
  const turned=f.poses.map(()=>false);
  f.until(()=>f.events.at(-1).event==="arrived",60*60,()=>{
    pilotSafe(f.space,f.poses);
    f.poses.forEach((p,i)=>{
      if(!turned[i])assert.ok(toward(i)<=toward(i,1)+1e-9,"drone "+(i+1)+" sped up toward the first destination again before turning away");
      turned[i]||=toward(i)<=0;
      assert.ok(Math.hypot(p.x-first[i].x,p.z-first[i].z)>=start[i]-bound[i]-1e-9,"drone "+(i+1)+" closed on the first destination by more than "+bound[i].toFixed(3)+" m");
    });
  });
  assert.equal(f.events.at(-1).command,"X -12 · Z 4");
  assert.ok(!f.events.some(e=>e.event==="arrived"&&e.command==="X 12 · Z -8"));
  for(const p of f.poses)assert.ok(Math.hypot(p.x+12,p.z-4)<4);
});

test("each drone flies its own leg, so a short leg arrives before a long one",()=>{
  const f=pilotFixture();
  f.fleet.send("survey");
  const targets=f.fleet.targets.map(({x,y,z})=>({x,y,z}));
  const legs=f.poses.map((p,i)=>Math.hypot(p.x-targets[i].x,p.z-targets[i].z));
  const settled=Array(6).fill(0);
  f.until(()=>{
    f.poses.forEach((p,i)=>{
      const t=targets[i];
      if(p.x!==t.x||p.y!==t.y||p.z!==t.z)settled[i]=f.history.length;
    });
    return f.fleet.scanning;
  });
  const short=legs.indexOf(Math.min(...legs)),long=legs.indexOf(Math.max(...legs));
  assert.ok(legs[long]-legs[short]>5);
  assert.ok(settled[short]+60<settled[long],"short leg settled at step "+settled[short]+", long leg at step "+settled[long]);
});

test("a redirect is recorded once with each drone's position and new target, and the status names it at once",()=>{
  const f=pilotFixture();
  const rounded=list=>list.map(({x,y,z})=>[x,y,z].map(v=>Math.round(v*1000)/1000));
  f.fleet.send("fly to 12 -8");
  f.step(60);
  const from=rounded(f.poses),before=f.events.length;
  f.fleet.send("fly to -12 4");
  f.fleet.status();
  assert.equal(f.reports.at(-1).activity,"Flying to X -12 · Z 4");
  const redirects=f.events.slice(before).filter(e=>e.event==="redirect");
  assert.equal(redirects.length,1);
  const [record]=redirects;
  assert.equal(record.command,"X -12 · Z 4");
  assert.deepEqual(record.from,from);
  assert.deepEqual(record.to,rounded(f.fleet.targets));
  assert.equal(record.headingAfter.length,6);
  const flownBeforeTheRedirect=60*pilotStep,motion=motionOf(f.space),reversing=motion.speedUp*flownBeforeTheRedirect/motion.braking;
  assert.ok(record.headingAfter.every(t=>t>=0&&t<=reversing+1e-9),JSON.stringify(record.headingAfter));
  assert.ok(record.extraDistance.every(d=>d>=0),JSON.stringify(record.extraDistance));
  f.step(1);
  f.fleet.status();
  assert.equal(f.reports.at(-1).activity,"Flying to X -12 · Z 4");
});

test("a click on an unreachable spot is refused without cancelling the standing order",()=>{
  const f=pilotFixture();
  f.fleet.send("fly to 12 -8");
  f.step(30);
  const error=f.fleet.go(100,100,"far away");
  assert.equal(typeof error,"string");
  assert.equal(f.fleet.holding,false);
  const before=structuredClone(f.poses);
  f.step(10);
  assert.notDeepEqual(f.poses,before);
  assert.equal(f.events.filter(e=>e.event==="rejected"||e.event==="hold").length,0);
});

test("the same seed, orders and time steps give the same flight",()=>{
  function run(){
    const f=pilotFixture();
    f.fleet.send("survey");
    f.step(130);
    f.fleet.send("fly to 12 -8");
    f.step(20);
    f.fleet.send("find the red parcel");
    f.step(600,()=>{if(f.fleet.scanning)f.fleet.observe(blank,160,96);});
    f.fleet.go(-12,4,"west meadow");
    f.step(400);
    return JSON.stringify({events:f.events,history:f.history});
  }
  assert.equal(run(),run());
});

const pilotJson=path=>JSON.parse(readFileSync(new URL("../../assets/"+path,import.meta.url)));
const pilotModels=pilotJson("models/manifest.json");
function pilotSpace(site){
  const space=airspace(site,packagesFor(site,rng(hash(site.seed??11,"parcels"))));
  return {space,start:formation(space,space.home,6)};
}
function pilotCity(name){
  const {seed,profile}=placeIndex(pilotJson("places.json"))(name);
  return expedition("city",seed,"small",rng(seed),pilotModels,profile);
}
function pilotDestination(space,r,around,reach){
  for(let tries=0;tries<30;tries++){
    const angle=r()*2*Math.PI,d=reach[0]+r()*(reach[1]-reach[0]);
    const x=+(around.x+Math.cos(angle)*d).toFixed(2),z=+(around.z+Math.sin(angle)*d).toFixed(2);
    try{
      const order=command(space,{...around,yaw:0},"fly to "+x+" "+z);
      formation(space,order.to,6,.74,2.5);
      formation(space,order.to,6,1.48,3.5);
      return {x,z,label:order.label};
    }catch{}
  }
  return null;
}
function pilotOrder(f,r,final){
  const {space,fleet,poses}=f;
  const around={x:poses.reduce((s,p)=>s+p.x,0)/6,y:3,z:poses.reduce((s,p)=>s+p.z,0)/6};
  const roll=r();
  if(final||roll<.55){
    const spot=pilotDestination(space,r,around,final?[5,20]:[6,25]);
    if(!spot){fleet.send("return home");return "Home";}
    if(roll<.3)fleet.go(spot.x,spot.z,"spot "+spot.x+" "+spot.z);
    else fleet.send("fly to "+spot.x+" "+spot.z);
    return roll<.3?"spot "+spot.x+" "+spot.z:spot.label;
  }
  if(roll<.67)fleet.send("survey");
  else if(roll<.77)fleet.send("find the "+["red","blue","green"][Math.floor(r()*3)]+" parcel");
  else if(roll<.85)fleet.send("return home");
  else fleet.stop();
  return null;
}

function stoppingRun(resumeAfter,reach=f=>f.step(60)){
  const f=pilotFixture(),motion=motionOf(f.space);
  f.fleet.send("fly to 12 -8");
  reach(f);
  const goal=f.fleet.targets.map(({x,y,z})=>({x,y,z}));
  const stop=f.poses.map((_,i)=>{
    const v=f.velocity(i);
    return Math.max(Math.hypot(v.x,v.z)/motion.braking,Math.abs(v.y)/motion.liftBraking);
  });
  f.fleet.stop();
  let frame=0,standing=-1,firstFrame=0;
  const changeOf=i=>{
    const now=f.velocity(i),before=f.velocity(i,1);
    return {flat:Math.hypot(now.x-before.x,now.z-before.z)/pilotStep,vertical:Math.abs(now.y-before.y)/pilotStep,moving:Math.hypot(now.x,now.y,now.z)>1e-9};
  };
  const check=()=>{
    frame++;
    const changes=f.poses.map((_,i)=>changeOf(i));
    changes.forEach((change,i)=>{
      assert.ok(change.flat<=motion.braking*(1+1e-6),"drone "+(i+1)+" changed its flat velocity at "+change.flat.toFixed(2)+" m/s² in frame "+frame);
      assert.ok(change.vertical<=Math.max(motion.liftUp,motion.liftBraking)*(1+1e-6),"drone "+(i+1)+" changed its vertical velocity at "+change.vertical.toFixed(2)+" m/s² in frame "+frame);
    });
    if(frame===1)firstFrame=Math.max(...changes.map(change=>Math.max(change.flat/motion.braking,change.vertical/motion.liftBraking)));
    if(standing<0&&changes.every(change=>!change.moving))standing=frame;
    pilotSafe(f.space,f.poses);
  };
  if(resumeAfter){f.step(resumeAfter,check);assert.equal(f.fleet.send("resume"),null);}
  f.step(Math.ceil(Math.max(...stop)/pilotStep)+2-(resumeAfter??0),check);
  return {f,motion,stop,standing,firstFrame,goal,check};
}

test("stop brakes the fleet at the limit of the table from the first frame, safe and separated in every frame, stands after its speed over braking plus a frame and holds, and resume or a new order flies on from there",()=>{
  for(const moment of ["climbing","descending"]){
    const run=stoppingRun(null,pilotMoments[moment]);
    assert.ok(Math.abs(run.firstFrame-1)<.01,"stopped while "+moment+", the hardest-braking drone used "+(100*run.firstFrame).toFixed(1)+"% of the table in the first frame");
    assert.ok(run.standing>0&&run.standing<=Math.ceil(Math.max(...run.stop)/pilotStep)+1,"stopped while "+moment+", the fleet stood after "+run.standing+" frames, its fastest stop takes "+(Math.max(...run.stop)/pilotStep).toFixed(1));
  }
  const {f,stop,standing,firstFrame,goal,check}=stoppingRun(null);
  assert.ok(Math.abs(firstFrame-1)<.01,"the hardest-braking drone used "+(100*firstFrame).toFixed(1)+"% of the table in the first frame");
  assert.ok(standing>0&&standing<=Math.ceil(Math.max(...stop)/pilotStep)+1,"the fleet stood after "+standing+" frames, its fastest stop takes "+(Math.max(...stop)/pilotStep).toFixed(1));
  const held=structuredClone(f.poses);
  f.step(120,()=>pilotSafe(f.space,f.poses));
  assert.deepEqual(f.poses,held);
  assert.equal(f.fleet.send("resume"),null);
  f.until(()=>f.events.at(-1).event==="arrived",60*60,()=>{check();});
  f.poses.forEach((p,i)=>assert.ok(Math.hypot(p.x-goal[i].x,p.y-goal[i].y,p.z-goal[i].z)<1e-6,"drone "+(i+1)+" did not reach its first destination after resuming"));
  const home=pilotFixture();
  home.fleet.send("fly to 12 -8");home.step(60);home.fleet.stop();home.step(120);
  home.fleet.send("return home");
  home.until(()=>home.events.at(-1).event==="arrived");
  assert.equal(home.events.at(-1).command,"Home");
});

function toSegment(p,a,b){
  const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z,length=dx*dx+dy*dy+dz*dz;
  const t=length?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy+(p.z-a.z)*dz)/length)):0;
  return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy,p.z-a.z-t*dz);
}

test("when braking straight would bring two drones too close, the whole fleet brakes on the tracks it is on instead, within the table, separated and safe in every frame, and stands and holds",()=>{
  const {space,start}=pilotSpace(pilotCity("Chicago")),motion=motionOf(space);
  for(const moment of [110,114,118,122]){
    const f=pilotOn(space,start),twin=pilotOn(space,start);
    for(const fixture of [f,twin]){fixture.fleet.send("fly to -12 4");fixture.step(moment);}
    const ahead=[];
    twin.step(240,()=>ahead.push(twin.poses.map(({x,y,z})=>({x,y,z}))));
    const path=[f.poses.map(({x,y,z})=>({x,y,z})),...ahead];
    f.fleet.stop();
    let standing=-1;
    for(let frame=1;frame<=240&&standing<0;frame++){
      f.step(1);
      pilotSafe(space,f.poses);
      f.poses.forEach((p,i)=>{
        const now=f.velocity(i),before=f.velocity(i,1);
        assert.ok(Math.hypot(now.x-before.x,now.z-before.z)<=motion.braking*pilotStep*(1+1e-6),"stopped after "+moment+" frames: drone "+(i+1)+" changed its flat velocity beyond the table in frame "+frame);
        assert.ok(Math.abs(now.y-before.y)<=Math.max(motion.liftUp,motion.liftBraking)*pilotStep*(1+1e-6),"stopped after "+moment+" frames: drone "+(i+1)+" changed its vertical velocity beyond the table in frame "+frame);
        const off=Math.min(...path.slice(1).map((q,n)=>toSegment(p,path[n][i],q[i])));
        assert.ok(off<1e-6,"stopped after "+moment+" frames: drone "+(i+1)+" left the track it was on by "+off.toFixed(6)+" in frame "+frame);
      });
      if(f.poses.every((_,i)=>{const v=f.velocity(i);return Math.hypot(v.x,v.y,v.z)<1e-9;}))standing=frame;
    }
    assert.ok(standing>0,"stopped after "+moment+" frames: the fleet did not stand");
    const held=structuredClone(f.poses);
    f.step(60,()=>pilotSafe(space,f.poses));
    assert.deepEqual(f.poses,held);
  }
});

test("a drone sent to charge goes on to its bay once a stopped fleet stands, the others hold, the page stays held and names its charge trip, and it never falls under the reserve",()=>{
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",rng(11),pilotModels,{})));
  const space=airspace(site,packagesFor(site,rng(hash(11,"parcels")))),poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const energy=createEnergy(space,6,{levels:[24,26,28,60,70,80]}),events=[],reports=[];
  const fleet=createFleet(space,poses,event=>events.push(event),(activity,detail)=>reports.push({activity,detail}),{energy});
  const blank=new Uint8Array(160*96*4),stateOf=i=>energy.snapshot(poses).drones[i];
  fleet.send("survey");
  for(let n=0;n<5*60;n++){fleet.tick(pilotStep);if(fleet.scanning)fleet.observe(blank,160,96);}
  assert.ok(events.some(event=>event.event==="charge"&&event.drone===1),"drone 1 was not sent to charge before the stop");
  assert.equal(stateOf(0),"to charger");
  fleet.stop();
  let last=poses.map(({x,y,z})=>({x,y,z})),stood=-1,frame=0,lowest=Infinity;
  while(stateOf(0)!=="charging"&&energy.charge(0)>policy.reserve&&frame<60*60*10){
    fleet.tick(pilotStep);fleet.status();frame++;
    const moved=poses.map((p,i)=>p.x!==last[i].x||p.y!==last[i].y||p.z!==last[i].z);
    if(stood<0&&!moved.some(Boolean))stood=frame;
    if(stood>=0)moved.slice(1).forEach((change,k)=>assert.ok(!change,"drone "+(k+2)+" moved in frame "+frame+" after the stopped fleet stood"));
    assert.equal(fleet.stopped,true,"the page showed the fleet as not stopped and offered no Resume in frame "+frame);
    lowest=Math.min(lowest,...poses.map((_,i)=>energy.charge(i)));
    last=poses.map(({x,y,z})=>({x,y,z}));
  }
  assert.ok(stood>0,"the stopped fleet never stood");
  assert.equal(stateOf(0),"charging","drone 1 did not land on its bay before it reached the reserve");
  assert.ok(lowest>policy.reserve,"a drone fell to "+lowest.toFixed(2)+"% while the fleet was stopped");
  assert.deepEqual(reports.at(-1),{activity:"Holding position",detail:"D1 charging"});
});

test("resume pressed while the fleet is still braking lets it stand first and then flies on to where it was going, within the table",()=>{
  const {f,stop,standing,goal,check}=stoppingRun(5);
  assert.ok(standing>0&&standing<=Math.ceil(Math.max(...stop)/pilotStep)+1,"the fleet stood after "+standing+" frames");
  f.until(()=>f.events.at(-1).event==="arrived",60*60,()=>{check();});
  f.poses.forEach((p,i)=>assert.ok(Math.hypot(p.x-goal[i].x,p.y-goal[i].y,p.z-goal[i].z)<1e-6,"drone "+(i+1)+" did not reach its first destination after resuming"));
});

test("200 seeded redirect scenarios keep every drone inside safe airspace and separated, and the fleet arrives",()=>{
  const sites=[
    sample(11,"small"),sample(3,"medium"),pilotSpace(expedition("camp",11,"small",rng(11),pilotModels)).space,sample(7,"large"),
    pilotSpace(pilotCity("Chicago")).space,sample(5,"small"),pilotSpace(expedition("coast",4,"small",rng(4),pilotModels)).space,
    sample(2,"medium"),pilotSpace(pilotCity("Denver")).space,sample(9,"small")
  ].map(space=>({space,start:formation(space,space.home,6)}));
  let redirects=0;
  for(let index=0;index<200;index++){
    const {space,start}=sites[index%sites.length];
    const f=pilotOn(space,start,false),r=rng(hash(index,"redirects"));
    const top=space.site.kind==="city"?36:16,motion=motionOf(space),farthestStep=Math.hypot(motion.cruise,motion.climb)*pilotStep;
    const hardestStep=Math.hypot(motion.braking,Math.max(motion.liftUp,motion.liftBraking))*pilotStep;
    const check=()=>{
      const [a,b,c]=f.history.length===3?f.history:[f.history[0],f.history[0],f.history.at(-1)];
      c.forEach((p,i)=>{
        if(p.x!==b[i].x||p.y!==b[i].y||p.z!==b[i].z){
          assert.ok(space.safe(p.x,p.y,p.z)&&p.y<=top,"scenario "+index+": drone "+(i+1)+" unsafe at "+[p.x,p.y,p.z].map(v=>v.toFixed(3)));
        }
        const move=Math.hypot(p.x-b[i].x,p.y-b[i].y,p.z-b[i].z);
        assert.ok(move<=farthestStep+1e-9,"scenario "+index+": drone "+(i+1)+" jumped "+move.toFixed(3)+" m, more than cruise and climb allow in one step");
        const turn=Math.hypot(p.x-2*b[i].x+a[i].x,p.y-2*b[i].y+a[i].y,p.z-2*b[i].z+a[i].z)/pilotStep;
        assert.ok(turn<=hardestStep+1e-9,"scenario "+index+": drone "+(i+1)+" changed velocity by "+turn.toFixed(3)+" m/s in one step");
        c.slice(i+1).forEach((q,k)=>assert.ok(Math.hypot(p.x-q.x,p.z-q.z)>=1.2||Math.abs(p.y-q.y)>=1,
          "scenario "+index+": drones "+(i+1)+" and "+(i+2+k)+" too close"));
      });
    };
    f.fleet.send("survey");
    const orders=2+Math.floor(r()*3);
    for(let k=0;k<orders;k++){
      f.step(r()<.7?3+Math.floor(r()*90):90+Math.floor(r()*300),check);
      pilotOrder(f,r,false);
    }
    f.step(3+Math.floor(r()*60),check);
    const mark=f.events.length;
    const label=pilotOrder(f,r,true);
    f.until(()=>f.events.slice(mark).some(e=>e.event==="arrived"&&e.command===label),60*150,check);
    assert.equal(f.events.filter(e=>e.event==="rejected").length,0,"scenario "+index+" "+JSON.stringify(f.events.find(e=>e.event==="rejected")));
    redirects+=f.events.filter(e=>e.event==="redirect").length;
  }
  assert.ok(redirects>=200,"redirects "+redirects);
});

function pilotWalled(box){
  const site=expedition("valley",11,"small",rng(11),pilotModels);
  const parcels=packagesFor(site,rng(hash(site.seed,"parcels")));
  const space=airspace({...site,boxes:[...site.boxes,box]},parcels);
  return pilotOn(space,formation(space,space.home,6));
}

test("a drone meeting a wall taller than itself climbs while it keeps moving instead of hanging at the face",()=>{
  const f=pilotWalled([0,-2,14,1.5,9]);
  assert.equal(f.fleet.go(0,-16,"over the wall"),null);
  const moved=f.poses.map(()=>false),hung=f.poses.map(()=>0);
  f.until(()=>f.events.some(e=>e.event==="arrived"),60*60,()=>{
    pilotSafe(f.space,f.poses);
    f.poses.forEach((_,i)=>{
      const v=f.velocity(i),across=Math.hypot(v.x,v.z);
      if(across>1)moved[i]=true;
      hung[i]=moved[i]&&across<.05&&v.y>.5?hung[i]+1:0;
      assert.ok(hung[i]<=6,"drone "+(i+1)+" hung in place for "+hung[i]+" steps while climbing");
    });
  });
});

test("a column taller than the ceiling on the straight line is flown around below the ceiling",()=>{
  const f=pilotWalled([0,-3,10,3,40]);
  assert.equal(f.fleet.go(0,-14,"behind the tower"),null);
  f.until(()=>f.events.some(e=>e.event==="arrived"||e.event==="rejected"),60*60,()=>pilotSafe(f.space,f.poses));
  assert.deepEqual(f.events.filter(e=>e.event==="rejected"),[]);
});

function pilotTowers(){
  const period=80,street=20,margin=.45,site={kind:"city",extent:[-1750,1750,-2300,2300],start:[0,0],seed:1};
  const tower=(i,j)=>(i*7919+j*104729)%13<9?60+(i*31+j*17)%140:8+(i*13+j*7)%20;
  const height=(x,z)=>{
    const u=x+1750,v=z+2300,i=Math.floor(u/period),j=Math.floor(v/period),a=u-i*period,b=v-j*period;
    return a>=street-margin&&b>=street-margin?tower(i,j)+.5:.85;
  };
  const safe=(x,y,z)=>Math.abs(x)<=1750-margin&&Math.abs(z)<=2300-margin&&y<=36&&y>=height(x,z);
  const crossing=(i,j)=>({x:-1750+i*period+street/2,z:-2300+j*period+street/2});
  const cluster=c=>[[-3,-1.5],[0,-1.5],[3,-1.5],[-3,1.5],[0,1.5],[3,1.5]].map(([dx,dz])=>({x:c.x+dx,y:2.3,z:c.z+dz,yaw:0}));
  return {space:{site,height,safe,home:{x:0,y:2.3,z:0}},from:cluster(crossing(9,6)),to:cluster(crossing(31,47))};
}

test("six drones cross a 3.5 by 4.6 km city of towers above the ceiling, planned fast from a height lookup alone",()=>{
  const {space,from,to}=pilotTowers();
  const began=performance.now();
  const plan=routeFleet(space,from,to);
  const took=performance.now()-began;
  assert.ok(took<3000,"planning took "+took.toFixed(0)+" ms");
  for(let n=0;n<=plan.end;n++){
    pilotSafe(space,plan.tracks.map(({data,end})=>{
      const k=Math.min(n,end)*7;
      return {x:data[k],y:data[k+1],z:data[k+2]};
    }));
  }
  plan.tracks.forEach(({data,end},i)=>assert.deepEqual([data[end*7],data[end*7+1],data[end*7+2]],[to[i].x,to[i].y,to[i].z]));
});

import {routeFleet} from "../../scripts/flight.js";

test("after a fly order arrives the fleet holds station and the status stays on station",()=>{
  const f=pilotFixture();
  assert.equal(f.fleet.go(12,-8,"stone"),null);
  f.until(()=>f.events.some(e=>e.event==="arrived"));
  const parked=f.poses.map(({x,y,z})=>({x,y,z})),mark=f.reports.length;
  for(let i=0;i<60*12;i++){
    f.step();
    f.fleet.status();
  }
  assert.deepEqual(f.poses.map(({x,y,z})=>({x,y,z})),parked);
  assert.deepEqual([...new Set(f.reports.slice(mark).map(r=>r.activity))],["On station · stone"]);
});

function pilotWideCity(){
  const extent=[-436,436,-569.5,569.5],site={kind:"city",extent,ceiling:139,zones:[],start:[-420,-552],seed:2};
  const height=(x,z)=>{
    const i=Math.floor((x+436)/40),j=Math.floor((z+569.5)/40),a=x+436-i*40,b=z+569.5-j*40;
    return a>=14.55&&b>=14.55&&a<=39.45&&b<=39.45?6+(i*17+j*29)%40+.5:.85;
  };
  const safe=(x,y,z)=>x>=extent[0]+.45&&x<=extent[1]-.45&&z>=extent[2]+.45&&z<=extent[3]-.45&&y<=139&&y>=height(x,z);
  const space={site,height,safe,pads:[],home:{x:-424,y:2.3,z:-556}};
  return pilotOn(space,formation(space,space.home,6));
}

test("an order between the far corners of an 872 by 1,139 site is accepted and the fleet arrives",()=>{
  const f=pilotWideCity();
  assert.equal(f.fleet.go(424,556,"far corner"),null);
  f.until(()=>f.events.some(e=>e.event==="arrived"||e.event==="rejected"),60*900,()=>pilotSafe(f.space,f.poses));
  assert.deepEqual(f.events.filter(e=>e.event==="rejected"),[]);
  assert.ok(f.poses.every(p=>Math.hypot(p.x-424,p.z-556)<6),JSON.stringify(f.poses.map(xyz=>[xyz.x,xyz.z])));
});

const tooClose=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z)<1.2&&Math.abs(a.y-b.y)<1;

function restingFleet(space,poses){
  const events=[],start=poses.map(({x,y,z})=>({x,y,z}));
  const fleet=createFleet(space,poses,event=>events.push(event),()=>{},{timer:()=>0,sliceMs:Infinity});
  function watch(seconds,label){
    for(let n=0;n<seconds*60;n++){
      fleet.tick(1/60);
      poses.forEach((p,i)=>poses.slice(i+1).forEach((q,k)=>assert.ok(!tooClose(p,q),label+": D"+(i+1)+" and D"+(i+2+k)+" too close at "+n)));
    }
  }
  const moved=i=>Math.hypot(poses[i].x-start[i].x,poses[i].y-start[i].y,poses[i].z-start[i].z);
  return {fleet,events,watch,moved};
}

function stackings(space){
  const home=space.home,cases=[];
  const at=(x,z,y)=>({x:home.x+x,y:space.height(home.x+x,home.z+z)+y,z:home.z+z,yaw:0});
  const open=[];
  for(let x=-14;x<=14;x+=2)for(let z=-14;z<=14;z+=2)if([2.5,6.5].every(y=>{const p=at(x,z,y);return space.safe(p.x,p.y,p.z);}))open.push([x,z]);
  const fill=(used,count)=>open.filter(([x,z])=>used.every(p=>Math.hypot(p.x-home.x-x,p.z-home.z-z)>=3)).filter((_,k)=>k%7===0).slice(0,count).map(([x,z])=>at(x,z,3));
  for(const across of [0,.5,1,1.19])for(const above of [1.05,1.5])for(const upperFirst of [true,false]){
    const lower=at(4,4,3),upper=at(4+across,4,3+above),pair=upperFirst?[upper,lower]:[lower,upper];
    cases.push({label:"pair "+across+" across, "+above+" above, "+(upperFirst?"upper":"lower")+" first",poses:[...pair,...fill(pair,4)]});
  }
  for(const order of [[0,1,2],[2,1,0],[1,0,2],[1,2,0],[0,2,1],[2,0,1]]){
    const column=[at(4,4,3),at(4,4,4.1),at(4,4,5.2)],stack=order.map(k=>column[k]);
    cases.push({label:"column "+order.join(""),poses:[...stack,...fill(stack,3)]});
  }
  const random=rng(hash(11,"stacked starts"));
  while(cases.length<40){
    const [x,z]=open[Math.floor(random()*open.length)],across=1.19*random(),above=1.05+random();
    const lower=at(x,z,2.5+random()),upper={...at(x+across,z,0),y:lower.y+above};
    const poses=random()<.5?[upper,lower]:[lower,upper];
    for(let tries=0;poses.length<6&&tries<200;tries++){
      const [u,v]=open[Math.floor(random()*open.length)],p=at(u,v,2.5+4*random());
      if(space.safe(p.x,p.y,p.z)&&!poses.some(q=>tooClose(p,q)))poses.push(p);
    }
    if(poses.length===6&&poses.every(p=>space.safe(p.x,p.y,p.z)))cases.push({label:"random "+cases.length,poses});
  }
  return {open,cases:cases.filter(({poses})=>poses.length===6&&poses.every(p=>space.safe(p.x,p.y,p.z)))};
}

function errandsFor(space,poses,open){
  const home=space.home,top=Math.max(...poses.slice(0,3).map(p=>p.y));
  const stacked=poses.filter(p=>poses.some(q=>q!==p&&Math.hypot(p.x-q.x,p.z-q.z)<1.2));
  const far=open.map(([x,z])=>({x:home.x+x,z:home.z+z})).filter(spot=>poses.every(p=>Math.hypot(p.x-spot.x,p.z-spot.z)>=6));
  return poses.map((p,i)=>{
    if(stacked.includes(p)&&p.y===Math.max(...stacked.filter(q=>Math.hypot(p.x-q.x,p.z-q.z)<1.2).map(q=>q.y)))return {x:p.x,z:p.z,label:"straight down"};
    const spot=far[(i*5)%far.length];
    return {x:spot.x,z:spot.z,label:"away "+i};
  }).map((to,i,all)=>all.findIndex(other=>Math.hypot(other.x-to.x,other.z-to.z)<3)===i?to:{...far[(i*5+2)%far.length],label:"away "+i+"b"});
}

test("from resting poses the separation rule allows, including stacked pairs in either order and a column of three, a drone sent straight down past another and the rest sent away all arrive without a retry",()=>{
  const space=sample();
  const {cases,open}=stackings(space);
  assert.ok(cases.length>=40,"only "+cases.length+" cases");
  for(const {label,poses} of cases){
    assert.ok(poses.every((p,i)=>poses.slice(i+1).every(q=>!tooClose(p,q))),label+" breaks the rule itself");
    const {fleet,events,watch}=restingFleet(space,poses);
    const errands=errandsFor(space,poses,open);
    errands.forEach((to,i)=>assert.equal(fleet.sendTo([i],to.x,to.z,to.label),null,label+" D"+(i+1)+" "+to.label));
    watch(25,label);
    assert.deepEqual(events.filter(event=>event.event==="retrying").map(event=>event.message),[],label);
    assert.equal(events.filter(event=>event.event==="arrived").length,6,label+": arrived "+events.filter(event=>event.event==="arrived").map(event=>event.drone).join(" "));
  }
});

function stepBudgetRun(seed,seconds,steps){
  const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,rng(hash(11,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0})),books=[];
  let calls=0;
  const fleet=createFleet(space,poses,()=>{},()=>{},{energy:createEnergy(space,6),timer:()=>calls++,sliceMs:steps,ledger:{record:event=>books.push(event)}});
  const stream=createOrderStream(site,{seed}),blank=new Uint8Array(160*96*4);
  fleet.send("survey");
  for(let n=0;n<seconds*60;n++){
    fleet.tick(1/60);
    const order=stream.next(fleet.clock,fleet.openDeliveries);
    if(order)fleet.deliver(order);
    if(fleet.scanning)fleet.observe(blank,160,96);
  }
  return books;
}

test("with the planner given a step budget instead of a time budget, two runs of the same seed book the same ledger",()=>{
  const first=stepBudgetRun(5,600,60),second=stepBudgetRun(5,600,60);
  assert.ok(first.filter(book=>book.type==="delivered").length>=5,"too few deliveries to compare");
  assert.deepEqual(second,first);
});

test("the fallback planner takes every resting start the separation rule allows and refuses one it does not",()=>{
  const space=sample();
  const {cases,open}=stackings(space);
  for(const {label,poses} of cases){
    const targets=errandsFor(space,poses,open).map(to=>({x:to.x,y:Math.max(2.3,space.height(to.x,to.z)+.65),z:to.z}));
    assert.doesNotThrow(()=>fleetPlan(space,poses,targets),label);
  }
  const [{poses}]=cases,clash=poses.map(p=>({...p}));
  clash[1]={...clash[0],y:clash[0].y+.9};
  const targets=errandsFor(space,poses,open).map(to=>({x:to.x,y:Math.max(2.3,space.height(to.x,to.z)+.65),z:to.z}));
  assert.throws(()=>fleetPlan(space,clash,targets),/Insufficient clearance/);
});

test("a click no drone can take yet carries its order id on its command and waiting rows",()=>{
  const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,rng(hash(11,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0})),events=[],books=[];
  const fleet=createFleet(space,poses,event=>events.push(event),()=>{},{energy:createEnergy(space,6,{levels:[12.5,12.5,12.5,12.5,12.5,12.5]}),ledger:{record:event=>books.push(event)}});
  fleet.errand(space.home.x+20,space.home.z,"the far field");
  const id=books.find(book=>book.type==="order")?.id;
  assert.ok(id,"the click was not booked");
  assert.equal(events.find(event=>event.event==="command")?.id,id);
  assert.equal(events.find(event=>event.event==="waiting")?.id,id,"no waiting row with the order id: "+JSON.stringify(events.map(event=>event.event)));
});
