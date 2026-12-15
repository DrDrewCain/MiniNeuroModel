import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {createFleet,airspace,advanceFlight,command,formation,fleetPlan,packagesFor,readLabel,valley,expedition,
  cityTraffic,onStreet,stepTraffic,streetCoverage,floorTraffic,stepFloor,floorCoverage,footprint,
  fieldRows,waterLoops,floorFixtures} from "../../scripts/flight.js";
import {hash,rng} from "../../scripts/living_world.js";
import {placeIndex} from "../../scripts/places.js";
import {paints} from "../../scripts/field_detail.js";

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
  // Independent camera fixture for label 45, low bit first, then its complement.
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

test("stop holds every aircraft mid-flight, then a new order takes the fleet home",()=>{
  const {fleet,poses,events,until}=fleetFixture();
  const home=poses.map(({x,y,z})=>({x,y,z}));
  fleet.send("survey");fleet.tick(5);fleet.tick(.2);
  fleet.send("patrol the ridge");fleet.send("stop");
  const held=structuredClone(poses);
  for(let i=0;i<100;i++)fleet.tick(.1);
  assert.deepEqual(poses,held);
  fleet.send("return home");
  until(()=>events.at(-1).event==="arrived");
  assert.equal(events.at(-1).command,"Home");
  assert.equal(poses[0].z,7);
  assert.equal(poses[0].x,0);
  assert.deepEqual(poses.map(({x,y,z})=>({x,y,z})),home);
});

test("a paused search continues its original pass without a replacement order",()=>{
  const {fleet,events,poses,until}=fleetFixture();
  fleet.send("find the red parcel");
  fleet.tick(.6);
  const start=structuredClone(poses);
  fleet.stop();
  fleet.tick(4);
  assert.deepEqual(poses,start);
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
