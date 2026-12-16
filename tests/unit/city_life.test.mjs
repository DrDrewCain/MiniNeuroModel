import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea,streetGraph} from "../../scripts/city_layer.js";
import {cityLife,signalLight,walkOpen,CYCLE,LIFE_CLASSES} from "../../scripts/city_life.js";

const loop=cityArea(JSON.parse(gunzipSync(readFileSync(process.env.CHICAGO_LAYER ?? new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),0);
const graph=streetGraph(loop);
const home={x:-150,z:40};

function gapTo(points,x,z){
  let best=Infinity;
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz;
    const t=l2?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0;
    best=Math.min(best,Math.hypot(px+dx*t-x,pz+dz*t-z));
  }
  return best;
}

const bounds=new Map(graph.edges.map(e=>{
  const xs=e.points.map(p=>p[0]),zs=e.points.map(p=>p[1]),pad=Math.max(e.width??0,1);
  return [e,[Math.min(...xs)-pad,Math.max(...xs)+pad,Math.min(...zs)-pad,Math.max(...zs)+pad]];
}));

function onAny(edges,x,z,pad){
  return edges.some(e=>{
    const [x0,x1,z0,z1]=bounds.get(e);
    return x>=x0&&x<=x1&&z>=z0&&z<=z1&&gapTo(e.points,x,z)<=Math.max(e.width??0,1)/2+pad;
  });
}

function run(seed,seconds,focus=[home],watch=()=>{}){
  const life=cityLife(graph,{scale:loop.scale,seed});
  life.focusOn(focus);
  for(let t=0;t<seconds;t+=1/30){life.step(1/30);watch(life);}
  return life;
}

test("cars drive the real carriageways and people walk the real footways, crossings and plazas",()=>{
  const carEdges=graph.edges.filter(e=>e.kind==="road"&&LIFE_CLASSES.car.has(e.class));
  const walkEdges=graph.edges.filter(e=>LIFE_CLASSES.walk.has(e.class));
  const offCar=[],offWalk=[];
  run(3,40,[home],life=>{
    if(Math.round(life.time*30)%30)return;
    for(const c of life.cars)if(c.way&&!onAny(carEdges,c.pose.x,c.pose.z,.05))offCar.push([c.pose.x,c.pose.z]);
    for(const w of life.walkers)if(w.way&&!onAny(walkEdges,w.pose.x,w.pose.z,.2))offWalk.push([w.pose.x,w.pose.z]);
  });
  assert.deepEqual({offCar:offCar.length,offWalk:offWalk.length},{offCar:0,offWalk:0});
});

const zebraCells=new Map();
for(const e of graph.edges){
  if(e.class!=="crossing")continue;
  for(let i=1;i<e.points.length;i++){
    const [a,b]=[e.points[i-1],e.points[i]],n=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/.25));
    for(let k=0;k<=n;k++){
      const x=a[0]+(b[0]-a[0])*k/n,z=a[1]+(b[1]-a[1])*k/n,key=Math.floor(x/4)+":"+Math.floor(z/4);
      if(!zebraCells.has(key))zebraCells.set(key,[]);
      zebraCells.get(key).push([x,z]);
    }
  }
}

function onZebra(car){
  const band=2*loop.scale,reach=car.length/2+band,cs=Math.cos(car.pose.yaw),sn=Math.sin(car.pose.yaw);
  for(let i=Math.floor((car.pose.x-reach)/4);i<=Math.floor((car.pose.x+reach)/4);i++)for(let j=Math.floor((car.pose.z-reach)/4);j<=Math.floor((car.pose.z+reach)/4);j++)
    for(const [x,z] of zebraCells.get(i+":"+j)??[]){
      const dx=x-car.pose.x,dz=z-car.pose.z;
      if(Math.abs(dx*cs+dz*sn)<=reach&&Math.abs(-dx*sn+dz*cs)<=car.half)return true;
    }
  return false;
}

test("a car crosses a signal's stop line on green, or on amber only when its front was already past the near edge of the zebra as amber began, and never on red",()=>{
  const onRed=[],early=[];
  let checked=0,amber=0;
  for(const seed of [2,3,5]){
    let before=new Map();
    const onsets=new Map();
    run(seed,90,[home],life=>{
      for(const car of life.cars){
        const was=before.get(car);
        if(!was||!car.way||car.odo<was.odo)continue;
        const now=new Map(life.stopLines(car).map(line=>[line.node,line]));
        for(const line of was.lines){
          if(line.front<-1e-9)continue;
          const light=signalLight(line.signal,line.group,life.time),key=line.node,known=onsets.get(car)?.get(key);
          if(light==="amber"&&!(known&&life.time-known.at<=3+1e-9)){
            if(!onsets.has(car))onsets.set(car,new Map());
            onsets.get(car).set(key,{at:life.time,on:was.on});
          }
          const after=now.get(line.node);
          if(after&&after.front>=-1e-9)continue;
          checked++;
          if(light==="red")onRed.push([seed,life.time.toFixed(2),line.node]);
          if(light!=="amber")continue;
          amber++;
          if(!onsets.get(car).get(key).on)early.push([seed,life.time.toFixed(2),line.node]);
        }
      }
      before=new Map(life.cars.filter(c=>c.way).map(c=>[c,{lines:life.stopLines(c),odo:c.odo,on:onZebra(c)}]));
    });
  }
  assert.ok(checked>60,"only "+checked+" stop lines crossed");
  assert.ok(amber>0,"no car finished a crossing on amber");
  assert.deepEqual({onRed,early},{onRed:[],early:[]});
});

test("the walk phase at every signal only runs while the crossed road is red and the other way is green",()=>{
  const life=cityLife(graph,{scale:loop.scale,seed:1});
  assert.ok(life.signals.length>200,"signals "+life.signals.length);
  for(const signal of life.signals.slice(0,80))for(let t=0;t<CYCLE;t+=.25)for(const g of [0,1]){
    if(!walkOpen(signal,g,t))continue;
    assert.equal(signalLight(signal,g,t),"red");
    assert.equal(signalLight(signal,1-g,t),"green");
  }
  const signalled=[...new Set(life.crossings.values())].filter(c=>c.signal);
  assert.ok(signalled.length>500,"signalled crossings "+signalled.length);
});

test("people only step onto a signalled crossing during its walk phase",()=>{
  const entered=[];
  let before=new Map();
  run(6,120,[home],life=>{
    for(const w of life.walkers){
      const was=before.get(w);
      if(was&&w.way&&was!==w.way&&w.way.edge.class==="crossing"&&was.edge.class!=="crossing"&&was.to===w.way.from){
        const c=life.crossings.get(w.way.from);
        if(c?.signal)entered.push(walkOpen(c.signal,c.crossed,life.time)||walkOpen(c.signal,c.crossed,life.time-1/30));
      }
    }
    before=new Map(life.walkers.map(w=>[w,w.way]));
  });
  assert.ok(entered.length>5,"only "+entered.length+" signalled crossings entered");
  assert.deepEqual(entered.filter(ok=>!ok),[]);
});

test("cars on one lane never overlap",()=>{
  const overlaps=[];
  run(7,60,[home],life=>{
    const lanes=new Map();
    for(const c of life.cars)if(c.way){if(!lanes.has(c.way))lanes.set(c.way,[]);lanes.get(c.way).push(c);}
    for(const list of lanes.values()){
      list.sort((a,b)=>a.s-b.s);
      for(let i=1;i<list.length;i++)if(list[i].s-list[i-1].s<(list[i].length+list[i-1].length)/2-1e-6)overlaps.push(+life.time.toFixed(2));
    }
  });
  assert.deepEqual(overlaps.slice(0,5),[]);
});

test("street life stays with the camera wherever it goes, with the same number of actors",()=>{
  const life=cityLife(graph,{scale:loop.scale,seed:9});
  const counts=[];
  for(const f of [home,{x:-300,z:-10},{x:0,z:0},{x:-450,z:150},{x:100,z:-200}]){
    life.focusOn([f]);
    for(let t=0;t<4;t+=1/30)life.step(1/30);
    const active=[...life.cars.filter(c=>c.way).map(c=>c.pose),...life.walkers.filter(w=>w.way).map(w=>w.pose)];
    assert.ok(active.every(p=>Math.hypot(p.x-f.x,p.z-f.z)<=life.radius+16),"actors left behind near "+JSON.stringify(f));
    counts.push(active.length);
  }
  assert.ok(Math.min(...counts)>=.9*(life.cars.length+life.walkers.length),JSON.stringify(counts));
});

test("the same seed gives the same street life",()=>{
  const poses=life=>[...life.cars,...life.walkers].map(a=>[a.pose.x,a.pose.z,a.pose.yaw]);
  assert.deepEqual(poses(run(12,20)),poses(run(12,20)));
  assert.notDeepEqual(poses(run(12,20)),poses(run(13,20)));
});
