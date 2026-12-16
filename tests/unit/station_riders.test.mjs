import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite,streetGraph,carriedStreets,drawnSolids,railPillars} from "../../scripts/city_layer.js";
import {cityLife} from "../../scripts/city_life.js";
import {cityTrains,stationRiders} from "../../scripts/city_motion.js";
import {groundObstacles,streetLife} from "../../scripts/ground.js";

const city=citySite(JSON.parse(gunzipSync(readFileSync(process.env.CHICAGO_LAYER ?? new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))))).city;
const scale=city.scale,dt=.1,RIDER_WAIT_LIMIT_S=241;
const graph=carriedStreets(streetGraph(city),city);
const {outlines,parts}=drawnSolids(city);
const obstacles=groundObstacles({buildings:[...outlines,...parts].map(b=>b.rings),water:city.water.map(w=>w.rings),posts:railPillars(city)});
const BODY_M=.6,LOOK_S=20,GAP_S=2.5,BLIND_M=.45;

function run([seed,name,perCar]){
  const trains=cityTrains(city,{seed}),stations=trains.stations;
  let frame=0,entrance=null;
  const seen=(x,z)=>{
    const d=Math.hypot(x-entrance.x,z-entrance.z),look=Math.floor(frame*dt/LOOK_S)%4;
    return look===0?d<20*scale:look===2?d>BLIND_M*scale&&d<50*scale:look===3?d<1.2*scale:false;
  };
  const open=(x,z)=>!obstacles.solid(x,z)&&!obstacles.wet(x,z)&&!obstacles.post(x,z,.3*scale);
  const life=streetLife(graph,obstacles,{scale,seed,radius:60*scale,unseen:(x,z)=>!seen(x,z),stations});
  entrance=life.stations.find(a=>a.name===name);
  const r={entrance,boards:[],alights:[],waits:0,vanished:[],appeared:[],outs:[],moved:[],over:[],bad:[]};
  const at=new Map(stations.map(s=>[s.id,s]));
  const standingAt=(v,id)=>{
    if(!v.active||v.v>1e-6||!at.has(id))return false;
    const x=v.poses.reduce((t,p)=>t+p.x,0)/v.poses.length,z=v.poses.reduce((t,p)=>t+p.z,0)/v.poses.length;
    return Math.hypot(x-at.get(id).x,z-at.get(id).z)<20*scale;
  };
  const board=life.board,alight=life.alight;
  let before=new Map();
  life.board=(name,room)=>{
    const standing=trains.vehicles.filter(v=>standingAt(v,name)).length,waiting=life.waitingAt(name);
    const n=board(name,room);
    if(n)r.boards.push({name,n,room,standing,waiting,frame});
    return n;
  };
  life.alight=(name,count)=>{
    const left=trains.vehicles.filter(v=>before.get(v)===name&&(v.standing?.id??null)!==name);
    const n=alight(name,count);
    if(n){
      const door=life.stations.find(a=>a.id===name);
      r.alights.push({name,n,count,left:left.length,carried:left.reduce((t,v)=>t+riders.ridersOf(v),0),far:Math.hypot(door.x-entrance.x,door.z-entrance.z)>60*scale,frame});
    }
    return n;
  };
  const riders=stationRiders(trains,life,{seed,perCar});
  const focus=[{x:entrance.x,z:entrance.z}];
  trains.focusOn(focus);life.focusOn(focus);
  const still=new Map();
  for(frame=0;frame<9000;frame++){
    before=new Map(trains.vehicles.map(v=>[v,v.standing?.id??null]));
    const was=life.walkers.map(w=>({way:w.way,x:w.pose.x,z:w.pose.z}));
    trains.step(dt);life.step(dt);
    for(const w of life.walkers){
      if(!w.standing){still.delete(w);continue;}
      const at=still.get(w);
      if(!at){still.set(w,{x:w.pose.x,z:w.pose.z});r.waits++;if(Math.hypot(w.pose.x-w.bound.access.x,w.pose.z-w.bound.access.z)>1.5*scale)r.bad.push(["wait away",w.bound.access.id,frame]);continue;}
      if(Math.hypot(at.x-w.pose.x,at.z-w.pose.z)>1e-9)r.moved.push(frame);
    }
    riders.step();
    if(frame>0)life.walkers.forEach((w,i)=>{
      const p=was[i];
      if(p.way&&!w.way&&seen(p.x,p.z))r.vanished.push(frame);
      if(!w.way||p.way&&Math.hypot(w.pose.x-p.x,w.pose.z-p.z)<=3*scale)return;
      if(seen(w.pose.x,w.pose.z)||p.way&&seen(p.x,p.z))r.appeared.push(frame);
      if(w.arrived?.time!==life.time)return;
      const gap=Math.min(...life.walkers.filter(o=>o!==w&&o.way).map(o=>Math.hypot(o.pose.x-w.pose.x,o.pose.z-w.pose.z)));
      r.outs.push({id:w.arrived.id,who:i,frame,gap,open:open(w.pose.x,w.pose.z),door:seen(entrance.x,entrance.z)});
    });
    for(const v of trains.vehicles){const n=riders.ridersOf(v);if(n<0||n>perCar*v.spec.cars.length)r.over.push([v.id,n,frame]);}
  }
  return r;
}

const runs=[[1,"Washington/Wabash",70],[2,"Adams/Wabash",70]].map(run);
const full=run([1,"Washington/Wabash",.25]);

test("walkers bound for an 'L' station walk to its entrance and stand there until a train takes them",()=>{
  for(const r of runs){
    assert.ok(r.waits>=3,r.entrance.name+" waits "+r.waits);
    assert.deepEqual({moved:r.moved.slice(0,3),bad:r.bad.slice(0,3)},{moved:[],bad:[]});
  }
});

test("riders board only while a train stands at their station, never more than are waiting or than it has room for",()=>{
  for(const r of runs){
    assert.ok(r.boards.length>=1,r.entrance.name+" boardings "+r.boards.length);
    const wrong=r.boards.filter(b=>b.standing<1||b.n>b.room||b.n>b.waiting);
    assert.deepEqual(wrong,[]);
  }
});

test("riders leave a train only as it leaves the station, never more than it carried, and only where life is shown",()=>{
  for(const r of runs){
    assert.ok(r.alights.length>=1,r.entrance.name+" alightings "+r.alights.length);
    const wrong=r.alights.filter(a=>a.left<1||a.n>a.count||a.n>a.carried||a.far);
    assert.deepEqual(wrong,[]);
  }
});

test("nobody vanishes or appears where the camera can see, at a station or anywhere else",()=>{
  for(const r of runs){
    assert.deepEqual({vanished:r.vanished.slice(0,3),appeared:r.appeared.slice(0,3)},{vanished:[],appeared:[]});
    assert.ok(r.boards.length>=1&&r.outs.length>=3,r.entrance.name+" boardings "+r.boards.length+" out "+r.outs.length);
  }
});

test("riders come out one at a time, a body width clear of everyone, on open ground, and each stays out",()=>{
  for(const r of runs){
    const crowded=r.outs.filter(o=>o.gap<BODY_M*scale-1e-9),blocked=r.outs.filter(o=>!o.open);
    const bunched=r.outs.filter((o,k)=>r.outs.slice(0,k).some(q=>q.id===o.id&&(o.frame-q.frame)*dt<GAP_S)),door=r.outs.filter(o=>o.door);
    const retaken=r.outs.filter((o,k)=>r.outs.slice(0,k).some(q=>q.who===o.who&&(o.frame-q.frame)*dt<30));
    assert.deepEqual({crowded:crowded.slice(0,3),blocked:blocked.slice(0,3),bunched:bunched.slice(0,3),door:door.slice(0,3),retaken:retaken.slice(0,3)},{crowded:[],blocked:[],bunched:[],door:[],retaken:[]});
    assert.ok(r.outs.length>=3,r.entrance.name+" out "+r.outs.length);
  }
});

test("a train never carries more riders than its cars hold, nor fewer than none, even when more are waiting than it has room for",()=>{
  for(const r of [...runs,full])assert.deepEqual(r.over.slice(0,3),[]);
  assert.ok(full.boards.some(b=>b.waiting>b.room),"no boarding met a full train");
});

function standers(seed,name,frames,guestAt){
  const trains=cityTrains(city,{seed}),stations=trains.stations;
  const entrance=cityLife(graph,{scale,seed,stations}).stations.find(a=>a.name===name);
  const life=cityLife(graph,{scale,seed,stations,radius:60*scale,unseen:()=>true});
  life.focusOn([{x:entrance.x,z:entrance.z}]);
  const stood=new Map(),left=[];
  let guest=null,target=null,made=null;
  for(let frame=0;frame<frames;frame++){
    life.step(dt);
    for(const w of life.walkers){
      if(w.standing){if(!stood.has(w))stood.set(w,frame);continue;}
      if(stood.has(w)){left.push({waited:(frame-stood.get(w))*dt,walking:Boolean(w.way)});stood.delete(w);}
      if(w===target&&!made)made={after:(frame-guest.frame)*dt,walking:Boolean(w.way)};
    }
    if(guestAt&&!guest){
      const w=life.walkers.find(v=>v.standing);
      if(w){target=w;guest={x:w.pose.x+Math.cos(w.pose.yaw)*.6*scale,z:w.pose.z+Math.sin(w.pose.yaw)*.6*scale,frame};life.share([guest]);}
    }
  }
  return {left,stood:[...stood.values()].map(f=>(frames-f)*dt),guest,made};
}

test("a rider with no train coming gives up after a while and walks on, and none stands forever",()=>{
  const r=standers(1,"Washington/Wabash",6000,false);
  assert.ok(r.left.length>=2,"riders who gave up "+r.left.length);
  assert.deepEqual(r.left.filter(l=>!l.walking||l.waited>RIDER_WAIT_LIMIT_S),[]);
  assert.deepEqual(r.stood.filter(s=>s>RIDER_WAIT_LIMIT_S),[]);
});

test("a waiting rider makes way for a rover that comes up beside it",()=>{
  let r=null;
  for(const seed of [2,3,4,5,6,7,8,9,10,11]){r=standers(seed,"Adams/Wabash",3000,true);if(r.guest)break;}
  assert.ok(r.guest,"no rider stood in ten seeds");
  assert.ok(r.made&&r.made.walking&&r.made.after<3,"rider did not make way: "+JSON.stringify(r.made));
});

function flow(seed,x,z){
  const trains=cityTrains(city,{seed});
  const life=streetLife(graph,obstacles,{scale,seed,unseen:()=>true,stations:trains.stations});
  const riders=stationRiders(trains,life,{seed});
  trains.focusOn([{x,z}]);life.focusOn([{x,z}]);
  let went=0,came=0;
  const board=life.board;
  life.board=(id,room)=>{const n=board(id,room);went+=n;return n;};
  for(let frame=0;frame<9000;frame++){
    trains.step(dt);life.step(dt);riders.step();
    came+=life.walkers.filter(w=>w.arrived?.time===life.time).length;
  }
  return {went,came};
}

test("a station is not a fountain: over fifteen minutes in the street life the page runs, as many come out as go in, within a factor of three",t=>{
  const {went,came}=flow(3,-150,0);
  t.diagnostic("in "+went+" out "+came);
  assert.ok(went>0&&came>0&&came<=3*went&&went<=3*came,"in "+went+" out "+came);
});

function doorway(seed,name){
  const trains=cityTrains(city,{seed});
  let door=null;
  const open=(x,z)=>!door||Math.hypot(x-door.x,z-door.z)>=BLIND_M*scale;
  const life=cityLife(graph,{scale,seed,stations:trains.stations,radius:60*scale,unseen:()=>true,open});
  door=life.stations.find(a=>a.name===name);
  const riders=stationRiders(trains,life,{seed});
  trains.focusOn([door]);life.focusOn([door]);
  const outs=[];
  for(let frame=0;frame<6000;frame++){
    trains.step(dt);life.step(dt);riders.step();
    for(const w of life.walkers)if(w.arrived?.time===life.time)outs.push(open(w.pose.x,w.pose.z));
  }
  return outs;
}

test("riders never come out on ground that is not open, even when that is the doorway itself",()=>{
  const outs=doorway(1,"Washington/Wabash");
  assert.equal(outs.filter(o=>!o).length,0);
  assert.ok(outs.length>=3,"out "+outs.length);
});
