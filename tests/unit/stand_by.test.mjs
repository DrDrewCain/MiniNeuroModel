import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as flight from "../../scripts/flight.js";
import {expedition,airspace,packagesFor,formation,oneAtATime,planningOrder,createFleet,SETTLE_EFFORT,STAND_BY,STAND_BY_S,PLANNING_LIMIT} from "../../scripts/flight.js";
import {placeChargers,createEnergy,policy} from "../../scripts/energy.js";
import {placeDeliveryPoints} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";
import {trappedGroup,flyGroup,chicago} from "./rest_groups.mjs";
import {droneLimits} from "../../scripts/drone_limits.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const frame=1/60,stride=7;

function camp(){
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  return {site,space:airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))))};
}

const at=(track,n)=>{
  const k=Math.min(Math.max(0,n),track.end)*stride;
  return {x:track.data[k],y:track.data[k+1],z:track.data[k+2]};
};
const tooNear=(a,b)=>Math.abs(a.y-b.y)<1&&Math.hypot(a.x-b.x,a.z-b.z)<1.2;
function firstNear(mine,theirs,heldFrames=0){
  for(let n=0;n<=Math.max(mine.end+heldFrames,theirs.end);n++)if(tooNear(at(mine,n-heldFrames),at(theirs,n)))return n;
  return -1;
}

function openTarget(space,from,metres){
  for(let k=0;k<8;k++){
    const dx=Math.cos(k*Math.PI/4),dz=Math.sin(k*Math.PI/4);
    const clear=Array.from({length:metres/2+1},(_,n)=>n*2).every(d=>space.safe(from.x+dx*d,from.y,from.z+dz*d));
    if(clear)return {x:from.x+dx*metres,y:from.y,z:from.z+dz*metres};
  }
  return null;
}

function settled(space,poses,targets,flying,elapsed){
  const sent=[];
  const prefix=poses.map(p=>Float64Array.of(p.x,p.y,p.z,0,0,0,0));
  const steps=oneAtATime(space,prefix,0,targets,[...poses.keys()],{elapsed,going:(group,plan)=>sent.push({group,tracks:plan.tracks}),flyable:()=>()=>true,limit:SETTLE_EFFORT},flying);
  let result=steps.next();
  while(!result.done)result=steps.next();
  return {sent,result:result.value};
}

function crossing(through,heading,arrivesAt,speed){
  const length=Math.hypot(heading.x,heading.z),ux=-heading.z/length,uz=heading.x/length,end=2*arrivesAt;
  const data=new Float64Array((end+1)*stride);
  for(let n=0;n<=end;n++){
    const along=speed*(n-arrivesAt)*frame;
    data.set([through.x+ux*along,through.y,through.z+uz*along,ux*speed,0,uz*speed,0],n*stride);
  }
  return {data,top:-1,end};
}

test("a drone whose way, held for the time its planning took, would cross another drone's track is refused that way and planned again from the later time, and the way it is sent on keeps the separation",()=>{
  const {space}=camp();
  const [start]=formation(space,space.home,1);
  const target=openTarget(space,start,40);
  assert.ok(target,"no open way of 40 m from the start");
  const alone=settled(space,[start],[target],[],()=>0);
  assert.equal(alone.sent.length,1,"the drone found no way when alone");
  const first=alone.sent[0].tracks[0],middle=Math.floor(first.end/2),heldFrames=120;
  const k=middle*stride,heading={x:first.data[k+3],z:first.data[k+5]};
  const other=crossing(at(first,middle),heading,middle+heldFrames,5);
  assert.equal(firstNear(first,other),-1,"the other track crosses the way as planned, not only as held");
  assert.ok(firstNear(first,other,heldFrames)>=0,"the other track does not cross the way as held");
  let looks=0;
  const elapsed=()=>looks++===0?0:heldFrames*frame;
  const {sent}=settled(space,[start,at(other,0)],[target,at(other,other.end)],[null,other],elapsed);
  assert.deepEqual(sent.map(({group})=>group),[[0]]);
  const [mine,theirs]=sent[0].tracks;
  assert.equal(firstNear(mine,theirs),-1,"the way it was sent on comes inside the separation at frame "+firstNear(mine,theirs));
});

test("with no planning effort at all every drone sent in the Tokyo seed 2 trapped group stands and its row says why; 10 s later, with the normal limit, they all leave and arrive",()=>{
  let settles=0;
  const settleEffort=()=>settles++===0?{each:0,all:0}:SETTLE_EFFORT;
  const {sent,rows,starts,unfinished}=flyGroup(trappedGroup,{settleEffort});
  const words=[STAND_BY,"it keeps searching"],told=rows.filter(row=>row.event==="retrying"&&row.drone&&words.some(end=>row.message.endsWith(": "+end)));
  const why=sent.map(i=>told.find(row=>row.drone===i+1)?.message??"D"+(i+1)+" has no row");
  assert.deepEqual(why.filter(message=>!words.some(end=>message.endsWith(": "+end)&&message.length>(": "+end).length)),[]);
  assert.ok(why.includes(PLANNING_LIMIT+": "+STAND_BY),"no drone with others around it was told it stood for the planning limit: "+why.join(" | "));
  assert.ok(why.includes("its way is long to plan: it keeps searching"),"no drone alone was told its way is long to plan: "+why.join(" | "));
  const toldAt=Math.max(...told.map(row=>row.frame)),again=toldAt+STAND_BY_S*60;
  assert.deepEqual(sent.flatMap(i=>starts[i].filter(n=>n>toldAt&&n<again).map(n=>"D"+(i+1)+" set off at frame "+n+", before the retry at "+again)),[]);
  assert.deepEqual(sent.filter(i=>!starts[i].some(n=>n>=again)).map(i=>"D"+(i+1)),[],"these never set off after the retry");
  assert.deepEqual(unfinished.map(i=>"D"+(i+1)),[],"these never arrived");
});

test("when only the first search of the Tokyo seed 2 trapped group is given the normal limit, its drone leaves and the rest stand; 10 s later only they are planned again, and the drone already on its way never stops",()=>{
  let settles=0,searches=0;
  const firstOnly={get each(){return searches++===0?SETTLE_EFFORT.each:1;},get all(){return searches>1?0:SETTLE_EFFORT.all;}};
  const settleEffort=()=>settles++===0?firstOnly:SETTLE_EFFORT;
  const {sent,rows,starts,stops,unfinished}=flyGroup(trappedGroup,{settleEffort});
  const told=rows.filter(row=>row.event==="retrying"&&row.drone&&[STAND_BY,"it keeps searching"].some(end=>row.message.endsWith(": "+end))),stood=told.map(row=>row.drone-1),going=sent.filter(i=>!stood.includes(i));
  assert.ok(going.length>0&&stood.length>0,"not a mixed group: stood "+stood.map(i=>"D"+(i+1)).join(" ")+", going "+going.map(i=>"D"+(i+1)).join(" "));
  const toldAt=Math.max(...told.map(row=>row.frame)),again=toldAt+STAND_BY_S*60;
  const braking=Math.ceil(droneLimits.cruise/droneLimits.braking*60)+60;
  assert.deepEqual(going.filter(i=>stops[i].some(n=>n>=again&&n<=again+braking)).map(i=>"D"+(i+1)+" stopped at frames "+stops[i].join(", ")+" and set off at "+starts[i].join(", ")+"; the retry was at "+again),[],"a drone on its way was stopped by the retry");
  assert.deepEqual(stood.flatMap(i=>starts[i].filter(n=>n>toldAt&&n<again).map(n=>"D"+(i+1)+" set off at frame "+n)),[]);
  assert.deepEqual(stood.filter(i=>!starts[i].some(n=>n>=again)).map(i=>"D"+(i+1)),[],"these never set off after the retry");
  assert.deepEqual(unfinished.map(i=>"D"+(i+1)),[],"these never arrived");
});

test("of two drones at rest with places to go, one empty and one loaded, the loaded one is planned and sent first",()=>{
  const {space}=camp();
  const [empty,,,,,loaded]=formation(space,space.home,6);
  const targets=[empty,loaded].map(p=>openTarget(space,p,20));
  assert.ok(targets.every(Boolean),"no open way of 20 m from one of the two");
  const turn=planningOrder(2,i=>i===1,()=>true);
  assert.deepEqual(turn,[1,0]);
  const sent=[],prefix=[empty,loaded].map(p=>Float64Array.of(p.x,p.y,p.z,0,0,0,0));
  const steps=oneAtATime(space,prefix,0,targets,turn,{elapsed:()=>0,going:group=>sent.push(group),flyable:()=>()=>true,limit:SETTLE_EFFORT});
  for(let result=steps.next();!result.done;result=steps.next());
  assert.deepEqual(sent,[[1],[0]]);
});

const runBay={x:-185.25,y:2.77,z:296.98},standsAt={x:-355.85508,y:73.67131,z:34.00949,yaw:0};

function longWayScene(settleEffort=()=>SETTLE_EFFORT){
  const site=chicago(6),space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const charger=site.chargers.find(c=>c.bays.some(b=>Math.hypot(b.x-runBay.x,b.y-runBay.y,b.z-runBay.z)<.01));
  assert.ok(charger,"no charger in Chicago seed 6 has the bay D2 was sent to in the run");
  const onlyThere={...space,site:{...site,chargers:[charger]}};
  const poses=[0,1,2,3,4,5].map(k=>k===1?{...standsAt}:{x:-303.7+k*9,y:60,z:-250-k*6,yaw:0});
  const short=createEnergy(onlyThere,6,{}).returnCost(standsAt,{payload:0})+policy.reserve-.5;
  const energy=createEnergy(onlyThere,6,{levels:poses.map((_,k)=>k===1?short:80)}),rows=[];
  let looks=0,n=0;
  const searches=[];
  const fleet=createFleet(space,poses,row=>rows.push({...row,frame:n}),()=>{},{energy,timer:()=>{if(searches.length)searches.at(-1).steps++;return looks+=12;},sliceMs:12,settleEffort:()=>{searches.push({at:n*frame,steps:0});return settleEffort();}});
  const run=(seconds,done)=>{
    for(const last=n+seconds*60;n<last;n++){
      fleet.tick(frame);
      if(n%60===0&&done())return true;
    }
    return done();
  };
  return {fleet,energy,poses,rows,run,searches,get seconds(){return n*frame;}};
}

test("an empty drone alone in Chicago seed 6 whose way to its charger needs more than the 8 million planning limit finds it after at most three retries",()=>{
  const scene=longWayScene();
  assert.equal(scene.fleet.send("D2 go recharge"),null);
  const docked=()=>scene.energy.snapshot(scene.poses).drones[1]==="charging";
  assert.ok(scene.run(300,docked),"D2 had not reached its charger after "+scene.seconds.toFixed(0)+" s and "+scene.searches.length+" searches");
  assert.ok(scene.searches.length<=4,"D2 needed "+scene.searches.length+" searches, more than the first and three retries");
});

test("the same drone with a planning limit too small for its way at eight times: its limit doubles three times, then it asks again only every 60 s and with twice the normal limit, never eight times it again",()=>{
  const scene=longWayScene(()=>({each:1e6,all:1.5e6}));
  const from={...scene.poses[1]};
  assert.equal(scene.fleet.send("D2 go recharge"),null);
  scene.run(400,()=>false);
  const [first,...rest]=scene.searches,later=rest.slice(3);
  assert.ok(later.length>=3,"only "+scene.searches.length+" searches in 400 s");
  const times=search=>search.steps/first.steps,grown=[1,...rest.slice(0,3).map(times)];
  assert.ok(grown.every((x,k)=>!k||x>1.15*grown[k-1]),"the three retries were not given a growing limit: "+grown.map(x=>x.toFixed(2)).join(", ")+" times the first search");
  assert.deepEqual(later.map(search=>search.steps/rest[0].steps).filter(x=>x>1.25).map(x=>x.toFixed(2)),[],"a search after the third retry was given more than twice the normal limit");
  assert.deepEqual(later.map(times).filter(x=>x<1.15).map(x=>x.toFixed(2)),[],"a search after the third retry was given less than twice the normal limit");
  assert.deepEqual(later.map((search,k)=>Math.round(search.at-scene.searches[k+3].at)).filter(gap=>gap<60||gap>60+STAND_BY_S),[]);
  assert.ok(Math.hypot(scene.poses[1].x-from.x,scene.poses[1].z-from.z)<20,"D2 flew off with no way found");
});

test("the same drone held at its cap for its first four searches then asks with twice the normal limit and finds its way at the first ask after the cap",()=>{
  let asked=0;
  const scene=longWayScene(()=>asked++<4?{each:1e6,all:1.5e6}:SETTLE_EFFORT);
  assert.equal(scene.fleet.send("D2 go recharge"),null);
  const docked=()=>scene.energy.snapshot(scene.poses).drones[1]==="charging";
  assert.ok(scene.run(300,docked),"D2 had not reached its charger after "+scene.seconds.toFixed(0)+" s and "+scene.searches.length+" searches");
  assert.ok(scene.searches.length<=5,"D2 needed "+scene.searches.length+" searches, more than the four before its cap and the first ask after it");
});

test("every drone of the Tokyo seed 2 trapped group sent with a limit too small to find any way, once its limit has doubled three times, says that no way there was found and that it asks again every 60 s",()=>{
  const {sent,rows}=flyGroup(trappedGroup,{settleEffort:()=>({each:1,all:1})});
  const last=sent.map(i=>rows.filter(row=>row.event==="retrying"&&row.drone===i+1).at(-1)?.message??"D"+(i+1)+" has no row");
  assert.deepEqual([...new Set(last)],["no way there was found: it asks again every 60 s"]);
});

test("a drone of the Tokyo seed 2 trapped group that steps aside says it moves out of the way of the drones around it only when another is within 7.2 units across, and otherwise that it flies a little way first",()=>{
  const {rows}=flyGroup(trappedGroup,{settleEffort:()=>({each:1e6,all:1.5e6})});
  const aside=rows.filter(row=>row.event==="retrying"&&row.message.endsWith(" and plans again from there"));
  const near=aside.filter(row=>row.across<7.2),alone=aside.filter(row=>row.across>=7.2);
  assert.ok(near.length>0&&alone.length>0,near.length+" rows with a drone near and "+alone.length+" with nobody near");
  assert.deepEqual([...new Set(near.map(row=>row.message))],["it moves aside first, out of the way of the drones around it, and plans again from there"]);
  assert.deepEqual([...new Set(alone.map(row=>row.message))],["it flies a little way first and plans again from there"]);
});

test("the words for a drone that stands: the drones around it only when there are some, and a way too long for the limit said as such",()=>{
  const towers="No way around the towers from here";
  assert.equal(flight.standWords(PLANNING_LIMIT,{crowded:true}),PLANNING_LIMIT+": "+STAND_BY);
  assert.equal(flight.standWords(towers,{crowded:true}),towers+": "+STAND_BY);
  assert.equal(flight.standWords(PLANNING_LIMIT,{crowded:false}),"its way is long to plan: it keeps searching");
  assert.equal(flight.standWords(towers,{crowded:false}),towers+": it keeps searching");
  assert.equal(flight.standWords(PLANNING_LIMIT,{crowded:true,capped:true,charging:true}),"no way to its charger was found: it asks again every 60 s");
  assert.equal(flight.standWords(PLANNING_LIMIT,{crowded:false,capped:true,charging:false}),"no way there was found: it asks again every 60 s");
});
