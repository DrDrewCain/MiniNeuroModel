import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea,streetGraph,streetLevelOf} from "../../scripts/city_layer.js";
import {cityLife,signalLight} from "../../scripts/city_life.js";
import {stationRiders} from "../../scripts/city_motion.js";

const layerOf=slug=>JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/"+slug+".json.gz",import.meta.url))));

function samples(points,step){
  const out=[];
  for(let i=1;i<points.length;i++){
    const [a,b]=[points[i-1],points[i]],n=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/step));
    for(let k=0;k<=n;k++)out.push([a[0]+(b[0]-a[0])*k/n,a[1]+(b[1]-a[1])*k/n]);
  }
  return out;
}

function covers(car,[x,z]){
  const dx=x-car.pose.x,dz=z-car.pose.z,cs=Math.cos(car.pose.yaw),sn=Math.sin(car.pose.yaw);
  return Math.abs(dx*cs+dz*sn)<=car.length/2&&Math.abs(-dx*sn+dz*cs)<=car.half;
}

function gapToLine(points,x,z){
  let best=Infinity;
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz;
    const t=l2?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0;
    best=Math.min(best,Math.hypot(px+dx*t-x,pz+dz*t-z));
  }
  return best;
}

function standing(life,marks,seconds,dt=1/30){
  const runs=new Map(),longest=new Map(marks.map(m=>[m.id,0])),passed=new Map(marks.map(m=>[m.id,0])),side=new Map();
  for(let t=0;t<seconds;t+=dt){
    life.step(dt);
    life.cars.forEach((car,i)=>{
      for(const mark of marks){
        const key=i+"|"+mark.id,on=Boolean(car.way)&&mark.points.some(p=>covers(car,p));
        const was=side.get(key),now=car.way?Math.sign(mark.across(car.pose)):0;
        if(was&&now&&was!==now)passed.set(mark.id,passed.get(mark.id)+1);
        side.set(key,now);
        if(!(on&&car.stopped)){runs.delete(key);continue;}
        runs.set(key,(runs.get(key)??0)+dt);
        longest.set(mark.id,Math.max(longest.get(mark.id),runs.get(key)));
      }
    });
  }
  return {longest:Math.max(...longest.values()),passed:[...passed.values()].reduce((a,b)=>a+b,0)};
}

function zebraMark(e){
  const [a,b]=[e.points[0],e.points.at(-1)],dx=b[0]-a[0],dz=b[1]-a[1];
  return {id:e.edge,points:samples(e.points,.25),across:p=>(p.x-a[0])*dz-(p.z-a[1])*dx};
}

test("the street graph carries each railway level crossing on its street, with the track's heading",()=>{
  const area=cityArea(layerOf("chicago-downtown"),0),graph=streetGraph(area);
  const rails=new Map(area.rail.map(r=>[r.id,r])),streets=new Map([...area.roads,...area.paths].map(w=>[w.id,w]));
  assert.ok(graph.levels.length>0);
  for(const level of graph.levels){
    const street=streets.get(level.street),rail=rails.get(level.rail);
    assert.ok(street&&rail&&!street.b&&!rail.t,"level "+level.street+" x "+level.rail);
    assert.ok(gapToLine(street.line,...level.at)<1e-6&&gapToLine(rail.line,...level.at)<1e-6);
    assert.ok(Math.abs(Math.hypot(...level.dir)-1)<1e-9&&level.sin>0&&level.sin<=1+1e-9);
  }
});

test("at Michigan and Jackson no car waits long across a zebra, and cars still get through",()=>{
  const area=cityArea(layerOf("chicago-downtown"),0),graph=streetGraph(area),spot={x:-113.6,z:58.8};
  const marks=graph.edges.filter(e=>e.class==="crossing"&&e.points.some(p=>Math.hypot(p[0]-spot.x,p[1]-spot.z)<30)).map(zebraMark);
  assert.equal(marks.length,4);
  for(const seed of [2,3]){
    const life=cityLife(graph,{scale:area.scale,seed});
    life.focusOn([spot]);
    const {longest,passed}=standing(life,marks,300);
    assert.ok(longest<=5,"seed "+seed+" stood "+longest.toFixed(1)+" s on a zebra");
    assert.ok(passed>=300,"seed "+seed+" only "+passed+" crossings passed");
  }
});

function lineEdge(id,kind,cls,points,width,edge,from,to){
  const length=points.slice(1).reduce((a,p,i)=>a+Math.hypot(p[0]-points[i][0],p[1]-points[i][1]),0);
  return {kind,class:cls,points,length,width,oneway:false,id,name:null,from,to,edge,tunnel:false,bridge:false,layer:0,deck:0,y:points.map(()=>0)};
}

function levelRoad(){
  const nodes=[[-60,0],[60,0],[-60,6],[60,6]].map(([x,z],id)=>({id,x,z,degree:1}));
  const edges=[lineEdge("w1","road","secondary",[[-60,0],[0,0],[60,0]],8,0,0,1),lineEdge("w2","path","footway",[[-60,6],[0,6],[60,6]],2,1,2,3)];
  const levels=[{street:"w1",rail:"r1",c:"rail",at:[0,0],dir:[0,1],sin:1},{street:"w2",rail:"r1",c:"rail",at:[0,6],dir:[0,1],sin:1}];
  return {nodes,edges,levels,join:.25};
}

const trackBand=2;
const onTrack=car=>Math.abs(car.pose.x)<car.length/2+trackBand&&Math.abs(car.pose.z)<car.half+3;

test("cars and people wait while a train stands on a level crossing, then go once it has gone",()=>{
  const graph=levelRoad(),train={active:true,spec:{cars:[{length:14.6,half:1.32}]},poses:[{x:0,z:3,yaw:Math.PI/2}]};
  const life=cityLife(graph,{scale:1,seed:5,cars:[["hatchback",6,4.4,.92]],people:10});
  life.focusOn([{x:0,z:3}]);
  life.followTrains({vehicles:[train]});
  let carsOn=0,peopleOn=0,seen=0;
  for(let t=0;t<40;t+=1/30){
    life.step(1/30);
    carsOn+=life.cars.filter(c=>c.way&&onTrack(c)).length;
    peopleOn+=life.walkers.filter(w=>w.way&&Math.abs(w.pose.x)<trackBand&&Math.abs(w.pose.z-6)<2).length;
    seen+=life.cars.filter(c=>c.way&&Math.abs(c.pose.x)<12).length;
  }
  assert.ok(seen>0);
  assert.deepEqual({carsOn,peopleOn},{carsOn:0,peopleOn:0});
  train.active=false;
  const crossedCars=new Set(),crossedPeople=new Set(),carSide=new Map(),walkSide=new Map();
  for(let t=0;t<40;t+=1/30){
    life.step(1/30);
    for(const c of life.cars){if(!c.way)continue;const s=Math.sign(c.pose.x),was=carSide.get(c);if(was&&s&&was!==s)crossedCars.add(c);carSide.set(c,s);}
    for(const w of life.walkers){if(!w.way)continue;const s=Math.sign(w.pose.x),was=walkSide.get(w);if(was&&s&&was!==s)crossedPeople.add(w);walkSide.set(w,s);}
  }
  assert.ok(crossedCars.size>0&&crossedPeople.size>0,JSON.stringify({cars:crossedCars.size,people:crossedPeople.size}));
});

test("a car queued behind a stopped car does not stand on the tracks",()=>{
  const graph=levelRoad();
  const life=cityLife(graph,{scale:1,seed:7,cars:[["hatchback",8,4.4,.92]],people:0});
  life.focusOn([{x:0,z:0}]);
  life.share([{x:9,z:2},{x:9,z:-2}]);
  let longest=0,queued=0;
  const runs=new Map();
  for(let t=0;t<60;t+=1/30){
    life.step(1/30);
    for(const c of life.cars){
      if(c.way&&c.stopped&&c.pose.x<-trackBand-c.length/2+1e-6)queued++;
      if(!(c.way&&c.stopped&&onTrack(c))){runs.delete(c);continue;}
      runs.set(c,(runs.get(c)??0)+1/30);
      longest=Math.max(longest,runs.get(c));
    }
  }
  assert.ok(queued>0,"nobody queued before the tracks");
  assert.ok(longest<=.5,"a car stood on the tracks for "+longest.toFixed(1)+" s");
});

function signalledJunction(){
  const nodes=[[0,0],[-80,0],[80,0],[0,-80],[-9,-6],[-9,6]].map(([x,z],id)=>({id,x,z,degree:1}));
  const edges=[lineEdge("w1","road","primary",[[-80,0],[-60,0],[-40,0],[-20,0],[-10,0],[0,0]],8,0,1,0),lineEdge("w2","road","primary",[[0,0],[80,0]],8,1,0,2),
    lineEdge("w3","road","residential",[[0,0],[0,-80]],6,2,0,3),lineEdge("w4","path","crossing",[[-9,-6],[-9,6]],3,3,4,5)];
  for(const e of edges.slice(1,3))e.oneway=true;
  return {nodes,edges,levels:[],join:.25};
}

test("a car finishing a zebra on amber still gives way to a person standing on it",()=>{
  const life=cityLife(signalledJunction(),{scale:1,seed:3,cars:[["hatchback",14,4.4,.92]],people:0});
  life.focusOn([{x:-20,z:0}]);
  const signal=life.signals.find(g=>g.node===0),group=signal.groups.get(0),cycle=36,green=14;
  const frontOf=c=>c.pose.x+c.length/2;
  const onZebra=c=>c.way?.edge.id==="w1"&&!c.stopped&&frontOf(c)>-11&&frontOf(c)<-8.2;
  let tested=0,hits=0,guest=null,until=0;
  for(let t=0;t<900&&tested<6;t+=1/30){
    life.step(1/30);
    if(!guest&&signalLight(signal,group,life.time)==="green"){
      const car=life.cars.find(onZebra);
      if(car){
        signal.offset=(((group?cycle/2:0)+green+.01-life.time)%cycle+cycle)%cycle;
        guest={x:frontOf(car)+.9,z:car.pose.z,car};
        life.share([{x:guest.x,z:guest.z}]);
        until=life.time+3;tested++;
      }
      continue;
    }
    if(!guest)continue;
    const c=guest.car,dx=guest.x-c.pose.x,dz=guest.z-c.pose.z,cs=Math.cos(c.pose.yaw),sn=Math.sin(c.pose.yaw);
    if(Math.abs(dx*cs+dz*sn)<c.length/2+.3&&Math.abs(-dx*sn+dz*cs)<c.half+.3)hits++;
    if(life.time>until){guest=null;life.share([]);}
  }
  assert.equal(tested,6);
  assert.equal(hits,0);
});

test("a car held on a zebra until the light turns red waits at the line for green",()=>{
  const life=cityLife(signalledJunction(),{scale:1,seed:3,cars:[["hatchback",14,4.4,.92]],people:0});
  life.focusOn([{x:-20,z:0}]);
  const signal=life.signals.find(g=>g.node===0),group=signal.groups.get(0),cycle=36,green=14;
  const frontOf=c=>c.pose.x+c.length/2;
  const onZebra=c=>c.way?.edge.id==="w1"&&!c.stopped&&frontOf(c)>-11&&frontOf(c)<-8.2;
  let tested=0,ranRed=0,held=null;
  for(let t=0;t<900&&tested<6;t+=1/30){
    life.step(1/30);
    const light=signalLight(signal,group,life.time);
    if(!held&&light==="green"){
      const car=life.cars.find(onZebra);
      if(!car)continue;
      signal.offset=(((group?cycle/2:0)+green+.01-life.time)%cycle+cycle)%cycle;
      held={car,release:life.time+4,end:life.time+12};
      life.share([{x:frontOf(car)+.9,z:car.pose.z}]);
      tested++;
      continue;
    }
    if(!held)continue;
    if(life.time>held.release)life.share([]);
    if(light==="red"&&held.car.way?.edge.id!=="w1")ranRed++;
    if(life.time>held.end)held=null;
  }
  assert.equal(tested,6);
  assert.equal(ranRed,0);
});

test("a car that was not yet on a zebra or a track when amber began stops before the line",()=>{
  const area=cityArea(layerOf("chicago-downtown"),0),graph=streetLevelOf(streetGraph(area)),band=2*area.scale;
  const points=[...graph.edges.filter(e=>e.class==="crossing").flatMap(e=>samples(e.points,.25)),
    ...graph.levels.flatMap(l=>samples([[l.at[0]-l.dir[0]*8,l.at[1]-l.dir[1]*8],[l.at[0]+l.dir[0]*8,l.at[1]+l.dir[1]*8]],.25))];
  const cells=new Map();
  for(const [x,z] of points){const key=Math.floor(x/4)+":"+Math.floor(z/4);if(!cells.has(key))cells.set(key,[]);cells.get(key).push([x,z]);}
  const onCrossing=car=>{
    const reach=car.length/2+band,cs=Math.cos(car.pose.yaw),sn=Math.sin(car.pose.yaw);
    for(let i=Math.floor((car.pose.x-reach)/4);i<=Math.floor((car.pose.x+reach)/4);i++)for(let j=Math.floor((car.pose.z-reach)/4);j<=Math.floor((car.pose.z+reach)/4);j++)
      for(const [x,z] of cells.get(i+":"+j)??[]){const dx=x-car.pose.x,dz=z-car.pose.z;if(Math.abs(dx*cs+dz*sn)<=reach&&Math.abs(-dx*sn+dz*cs)<=car.half)return true;}
    return false;
  };
  const life=cityLife(graph,{scale:area.scale,seed:2});
  life.focusOn([{x:-190.2,z:-176.2},{x:-434.5,z:-192.4},{x:-434.6,z:-194.6}]);
  const onsets=new Map(),early=[];
  let before=new Map(),amber=0;
  for(let t=0;t<170;t+=1/30){
    life.step(1/30);
    for(const car of life.cars){
      const was=before.get(car);
      if(!was||!car.way||car.odo<was.odo)continue;
      const now=new Map(life.stopLines(car).map(line=>[line.node,line]));
      for(const line of was.lines){
        if(line.front<-1e-9)continue;
        if(!onsets.has(car))onsets.set(car,new Map());
        const light=signalLight(line.signal,line.group,life.time),mine=onsets.get(car),known=mine.get(line.node);
        if(light==="amber"&&!(known&&life.time-known.at<=3+1e-9))mine.set(line.node,{at:life.time,on:was.on});
        const after=now.get(line.node);
        if(light!=="amber"||after&&after.front>=-1e-9)continue;
        amber++;
        if(!mine.get(line.node).on)early.push([life.time.toFixed(1),line.node]);
      }
    }
    before=new Map(life.cars.filter(c=>c.way).map(c=>[c,{lines:life.stopLines(c),odo:c.odo,on:onCrossing(c)}]));
  }
  assert.ok(amber>0,"no car finished a crossing on amber");
  assert.deepEqual(early,[]);
});

test("station riders hand the trains to street life so level crossings can close",()=>{
  const trains={vehicles:[]},handed=[];
  stationRiders(trains,{followTrains:t=>handed.push(t),board:()=>0,alight:()=>0});
  assert.deepEqual(handed,[trains]);
});
