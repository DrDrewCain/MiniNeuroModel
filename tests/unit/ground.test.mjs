import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea,streetGraph,drawnSolids,insideRings,railPillars} from "../../scripts/city_layer.js";
import {groundObstacles,groundNetwork,createGroundFleet,deliveryTargets,chaseView,CHASE} from "../../scripts/ground.js";
import {cityLife,walkOpen} from "../../scripts/city_life.js";

const loop=cityArea(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),0);
const graph=streetGraph(loop);
const {outlines,parts}=drawnSolids(loop);
const solids=[...outlines,...parts].map(b=>b.rings);
const posts=railPillars(loop);
const obstacles=groundObstacles({buildings:solids,water:loop.water.map(w=>w.rings),posts});
const net=groundNetwork(graph,{obstacles,scale:loop.scale});
const home=[-150,40],seed=7,roverHalf=.4*loop.scale;

function bucketOf(items,boundsOf){
  const cells=new Map(),cell=8;
  items.forEach(item=>{
    const [x0,x1,z0,z1]=boundsOf(item);
    for(let i=Math.floor(x0/cell);i<=Math.floor(x1/cell);i++)for(let j=Math.floor(z0/cell);j<=Math.floor(z1/cell);j++){
      const key=i+":"+j;
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(item);
    }
  });
  return (x,z,reach=0)=>{
    const found=new Set();
    for(let i=Math.floor((x-reach)/cell);i<=Math.floor((x+reach)/cell);i++)for(let j=Math.floor((z-reach)/cell);j<=Math.floor((z+reach)/cell);j++)for(const item of cells.get(i+":"+j)??[])found.add(item);
    return found;
  };
}
const ringBounds=rings=>{
  const xs=rings[0].map(p=>p[0]),zs=rings[0].map(p=>p[1]);
  return [Math.min(...xs),Math.max(...xs),Math.min(...zs),Math.max(...zs)];
};
const buildingsNear=bucketOf(solids,ringBounds);
const postsNear=bucketOf(posts,p=>[p.x-p.hx,p.x+p.hx,p.z-p.hz,p.z+p.hz]);
const waterNear=bucketOf(loop.water.map(w=>w.rings),ringBounds);
const lineBounds=e=>{
  const xs=e.points.map(p=>p[0]),zs=e.points.map(p=>p[1]),pad=Math.max(e.width??0,1)/2;
  return [Math.min(...xs)-pad,Math.max(...xs)+pad,Math.min(...zs)-pad,Math.max(...zs)+pad];
};
const streetsNear=bucketOf(graph.edges.filter(e=>!e.tunnel),lineBounds);

function gapTo(points,x,z){
  let best=Infinity;
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz;
    const t=l2?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0;
    best=Math.min(best,Math.hypot(px+dx*t-x,pz+dz*t-z));
  }
  return best;
}

function samples(points,step=.05){
  const out=[];
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],l=Math.hypot(qx-px,qz-pz),n=Math.max(1,Math.ceil(l/step));
    for(let k=0;k<=n;k++){
      const nx=l?-(qz-pz)/l:0,nz=l?(qx-px)/l:0;
      out.push({x:px+(qx-px)*k/n,z:pz+(qz-pz)*k/n,nx,nz});
    }
  }
  return out;
}

function drive(fleet,until,dt=.25,limit=7200){
  const trails=fleet.vehicles.map(()=>[]);
  for(let t=0;t<limit;t+=dt){
    fleet.step(dt);
    fleet.vehicles.forEach((v,i)=>{const p=v.pose();trails[i].push([p.x,p.z,v.state]);});
    if(until(fleet))break;
  }
  return trails;
}

function sweep(){
  const fleet=createGroundFleet(net,{home,count:3,seed:11});
  const [rover]=fleet.vehicles;
  const routes=[];
  for(const target of deliveryTargets(net,loop.places,fleet,{seed:11,count:40})){
    assert.equal(rover.assign({to:target}),true);
    routes.push(rover.route.points);
    drive(fleet,()=>rover.state!=="out");
    drive(fleet,()=>rover.state==="back");
    routes.push(rover.route.points);
    drive(fleet,()=>!rover.busy);
  }
  assert.equal(routes.length,80);
  return routes;
}

function errands(){
  const fleet=createGroundFleet(net,{home,count:3,seed});
  const targets=deliveryTargets(net,loop.places,fleet,{seed,count:3});
  targets.forEach((target,i)=>assert.equal(fleet.vehicles[i].assign({to:target,name:target.name}),true));
  return {fleet,targets};
}

test("three rovers leave their docks for named addresses and come back to the docks",()=>{
  const {fleet,targets}=errands();
  assert.equal(targets.length,3);
  assert.ok(targets.every(t=>typeof t.name==="string"&&/\d/.test(t.name)),JSON.stringify(targets.map(t=>t.name)));
  const docks=fleet.vehicles.map(v=>({...v.pose()}));
  const trails=drive(fleet,f=>f.vehicles.every(v=>!v.busy));
  fleet.vehicles.forEach((v,i)=>{
    const stop=targets[i].stop;
    const closest=Math.min(...trails[i].map(([x,z])=>Math.hypot(x-stop.x,z-stop.z)));
    assert.ok(closest<.05,v.id+" came within "+closest.toFixed(3)+" of "+targets[i].name);
    const far=Math.max(...trails[i].map(([x,z])=>Math.hypot(x-docks[i].x,z-docks[i].z)));
    assert.ok(far>20,v.id+" only went "+far.toFixed(1)+" from its dock");
    const end=v.pose();
    assert.ok(Math.hypot(end.x-docks[i].x,end.z-docks[i].z)<.05,v.id+" ended away from its dock");
    assert.equal(v.busy,false);
  });
});

test("docks and stops snap to the main connected piece of the network, within 48 m of the address",()=>{
  const {fleet,targets}=errands();
  const inMain=spot=>net.component[net.edges[spot.edge].from]===net.main;
  assert.ok(fleet.docks.length===3&&fleet.docks.every(inMain));
  for(const t of targets){
    assert.ok(inMain(t.stop),t.name+" stop is off the main piece");
    assert.ok(loop.places.some(p=>p.a===t.name&&p.x===t.x&&p.z===t.z),t.name+" is not a mapped address at that point");
    const d=Math.hypot(t.stop.x-t.x,t.stop.z-t.z);
    assert.ok(d<=12,t.name+" stop is "+d.toFixed(2)+" away");
    let gap=Infinity;
    for(const e of streetsNear(t.stop.x,t.stop.z,1))gap=Math.min(gap,gapTo(e.points,t.stop.x,t.stop.z)-Math.max(e.width??0,1)/2);
    assert.ok(gap<=.35,t.name+" stop is "+gap.toFixed(2)+" off the street");
  }
});

test("every point a rover drives lies on a mapped street or footpath",()=>{
  const {fleet}=errands();
  const routes=sweep();
  fleet.vehicles.forEach(v=>routes.push(v.route.points));
  drive(fleet,f=>f.vehicles.every(v=>v.state!=="out"));
  fleet.vehicles.forEach(v=>routes.push(v.route.points));
  const off=[];
  for(const points of routes)for(const {x,z} of samples(points,.1)){
    let ok=false;
    for(const e of streetsNear(x,z,1))if(gapTo(e.points,x,z)<=Math.max(e.width??0,1)/2+.35){ok=true;break;}
    if(!ok)off.push([+x.toFixed(2),+z.toFixed(2)]);
  }
  assert.deepEqual({off:off.slice(0,5),count:off.length},{off:[],count:0});
});

test("no rover body ever enters a building footprint, an elevated rail pillar or open water",()=>{
  const {fleet}=errands();
  const routes=sweep();
  fleet.vehicles.forEach(v=>routes.push(v.route.points));
  drive(fleet,f=>f.vehicles.every(v=>v.state!=="out"));
  fleet.vehicles.forEach(v=>routes.push(v.route.points));
  const decks=graph.edges.filter(e=>e.bridge||e.class==="pier");
  const inside=[],wet=[];
  for(const points of routes)for(const {x,z,nx,nz} of samples(points)){
    for(const [px,pz] of [[x,z],[x+nx*roverHalf,z+nz*roverHalf],[x-nx*roverHalf,z-nz*roverHalf]]){
      for(const rings of buildingsNear(px,pz))if(insideRings(rings,px,pz))inside.push([+px.toFixed(2),+pz.toFixed(2)]);
      for(const post of postsNear(px,pz))if(Math.abs(post.x-px)<post.hx&&Math.abs(post.z-pz)<post.hz)inside.push(["post",+px.toFixed(2),+pz.toFixed(2)]);
    }
    for(const rings of waterNear(x,z)){
      if(!insideRings(rings,x,z))continue;
      if(!decks.some(e=>gapTo(e.points,x,z)<=Math.max(e.width??0,1)/2+.35))wet.push([+x.toFixed(2),+z.toFixed(2)]);
    }
  }
  assert.deepEqual({inside:inside.slice(0,5),count:inside.length},{inside:[],count:0});
  assert.deepEqual({wet:wet.slice(0,5),count:wet.length},{wet:[],count:0});
});

test("the same seed gives the same docks, addresses and journeys",()=>{
  const run=()=>{
    const {fleet,targets}=errands();
    drive(fleet,()=>false,.25,600);
    return {targets:targets.map(t=>t.name),poses:fleet.vehicles.map(v=>{const p=v.pose();return [p.x,p.z,p.yaw,v.state];})};
  };
  assert.deepEqual(run(),run());
  const other=createGroundFleet(net,{home,count:3,seed:8});
  assert.notDeepEqual(deliveryTargets(net,loop.places,other,{seed:8,count:3}).map(t=>t.name),run().targets);
});

test("every rover offers dispatch the same record, pose, route, assign and busy surface",()=>{
  const fleet=createGroundFleet(net,{home,count:3,seed});
  const [r1]=fleet.vehicles;
  assert.deepEqual(Object.keys(r1.record()).sort(),["air","id","kind","payload","range","speed"]);
  assert.deepEqual({id:r1.id,kind:r1.kind,air:r1.air},{id:"R1",kind:"rover",air:false});
  const pose=r1.pose();
  assert.deepEqual(Object.keys(pose).sort(),["x","y","yaw","z"]);
  const [target]=deliveryTargets(net,loop.places,fleet,{seed,count:1});
  const plan=r1.routeTo(target);
  assert.deepEqual(Object.keys(plan).sort(),["climb","energy","length","seconds"]);
  assert.ok(plan.length>0&&plan.seconds>=plan.length/loop.scale/1.8&&plan.energy>0&&plan.climb===0);
  assert.equal(r1.routeTo({x:1e5,z:1e5}),null);
  const leg=r1.routeTo(target,{x:target.x+30,z:target.z+30});
  assert.ok(leg&&leg.length>0&&leg.length!==plan.length,"routeTo accepts a start for two-leg orders");
  assert.equal(r1.busy,false);
  assert.equal(r1.assign({to:target}),true);
  assert.equal(r1.busy,true);
});

test("the follow camera keeps each rover centred, at one size, above rover height and clear of walls for whole trips",()=>{
  const {fleet}=errands();
  const blocked=(x,z)=>obstacles.solid(x,z)||obstacles.post(x,z,0);
  const views=fleet.vehicles.map(()=>null),dt=1/20,worst={low:Infinity,size:0,swing:0,hidden:[]};
  const bodyAt=(x,z)=>{
    for(const rings of buildingsNear(x,z))if(insideRings(rings,x,z))return true;
    for(const post of postsNear(x,z))if(Math.abs(post.x-x)<post.hx&&Math.abs(post.z-z)<post.hz)return true;
    return false;
  };
  let frame=0;
  for(let t=0;t<7200&&fleet.vehicles.some(v=>v.busy);t+=dt,frame++){
    fleet.step(dt);
    fleet.vehicles.forEach((v,i)=>{
      const p=v.pose(),before=views[i],view=chaseView(before,p,blocked,dt);
      views[i]=view;
      const c=view.position;
      worst.low=Math.min(worst.low,c.y-p.y);
      worst.size=Math.max(worst.size,Math.abs(Math.hypot(c.x-p.x,c.y-p.y,c.z-p.z)-Math.hypot(CHASE.flat,CHASE.height)));
      if(before)worst.swing=Math.max(worst.swing,Math.abs(Math.atan2(Math.sin(view.aim-before.aim),Math.cos(view.aim-before.aim))));
      assert.deepEqual([view.target.x,view.target.z],[p.x,p.z]);
      if(frame%4)return;
      for(let k=1;k<=12;k++){
        const x=p.x+(c.x-p.x)*k/12,z=p.z+(c.z-p.z)*k/12;
        if(bodyAt(x,z)){worst.hidden.push([v.id,+t.toFixed(1),+x.toFixed(2),+z.toFixed(2)]);break;}
      }
    });
  }
  assert.ok(fleet.vehicles.every(v=>!v.busy),"trips did not finish");
  assert.ok(worst.low>=CHASE.height-1e-9,"camera dropped to "+worst.low.toFixed(3));
  assert.ok(worst.size<1e-9,"camera distance drifted by "+worst.size);
  assert.ok(worst.swing<.35,"camera swung "+worst.swing.toFixed(3)+" rad in one frame");
  assert.deepEqual(worst.hidden.slice(0,5),[]);
});

test("along a run of road edges a rover keeps to the kerb through each junction instead of returning to the centreline",()=>{
  const inset=.6*loop.scale,joints=[];
  for(const seed of [3,7,19,23])for(const target of deliveryTargets(net,loop.places,createGroundFleet(net,{home,count:1,seed}),{seed,count:40})){
    const [rover]=createGroundFleet(net,{home,count:1,seed}).vehicles;
    assert.equal(rover.assign({to:target}),true);
    const {steps,points}=rover.route;
    for(let i=1;i<steps.length;i++){
      const a=net.edges[steps[i-1].edge],b=net.edges[steps[i].edge];
      if(!a.road||!b.road)continue;
      const node=net.nodes[steps[i].dir?b.to:b.from];
      const kerb=Math.min(a.width,b.width)/2-inset;
      if(kerb<.2)continue;
      const fine=samples(points,.02);
      const gap=Math.min(...fine.map(p=>Math.hypot(p.x-node.x,p.z-node.z)));
      joints.push({gap,kerb});
    }
  }
  assert.ok(joints.length>=5,"only "+joints.length+" road-to-road joints on these routes");
  const near=joints.filter(j=>j.gap<.5*j.kerb);
  assert.deepEqual({near:near.length,of:joints.length},{near:0,of:joints.length});
});

test("rovers step onto a signalled crossing only while its walk light is on",()=>{
  const life=cityLife(graph,{scale:loop.scale,seed:21});
  const fleet=createGroundFleet(net,{home,count:3,seed:21,crossing:(node,time)=>life.mayCross(node,time)});
  for(const target of deliveryTargets(net,loop.places,fleet,{seed:21,count:3}).map((t,i)=>[t,i]))assert.equal(fleet.vehicles[target[1]].assign({to:target[0]}),true);
  const passed=[],dt=1/10;
  let waited=0;
  for(let t=0;t<7200&&fleet.vehicles.some(v=>v.busy);t+=dt){
    const before=fleet.vehicles.map(v=>({route:v.route,along:v.along}));
    life.focusOn(fleet.vehicles.map(v=>v.pose()));
    life.step(dt);
    fleet.step(dt);
    fleet.vehicles.forEach((v,i)=>{
      const was=before[i];
      if(was.route!==v.route)return;
      if(Math.abs(v.along-was.along)<1e-12&&v.state!=="docked"&&v.state!=="drop")waited++;
      for(const hold of v.route.holds){
        if(!(was.along<=hold.s+1e-9&&v.along>hold.s+1e-9))continue;
        const crossing=life.crossings.get(hold.node);
        if(crossing?.signal)passed.push(walkOpen(crossing.signal,crossing.crossed,fleet.clock));
      }
    });
  }
  assert.ok(passed.length>=3,"only "+passed.length+" signalled crossings passed");
  assert.ok(waited>0,"no rover ever waited");
  assert.deepEqual(passed.filter(ok=>!ok),[]);
});
