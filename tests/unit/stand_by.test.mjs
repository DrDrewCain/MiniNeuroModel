import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,airspace,packagesFor,formation,oneAtATime,planningOrder,SETTLE_EFFORT,STAND_BY,STAND_BY_S,PLANNING_LIMIT} from "../../scripts/flight.js";
import {placeChargers} from "../../scripts/energy.js";
import {placeDeliveryPoints} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";
import {trappedGroup,flyGroup} from "./rest_groups.mjs";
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
  const told=rows.filter(row=>row.event==="retrying"&&row.drone&&row.message.endsWith(": "+STAND_BY));
  const why=sent.map(i=>told.find(row=>row.drone===i+1)?.message??"D"+(i+1)+" has no row");
  assert.deepEqual(why.filter(message=>!message.endsWith(": "+STAND_BY)||message.length<=(": "+STAND_BY).length),[]);
  assert.ok(why.includes(PLANNING_LIMIT+": "+STAND_BY),"no drone was told it stood for the planning limit: "+why.join(" | "));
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
  const told=rows.filter(row=>row.event==="retrying"&&row.drone&&row.message.endsWith(": "+STAND_BY)),stood=told.map(row=>row.drone-1),going=sent.filter(i=>!stood.includes(i));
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
