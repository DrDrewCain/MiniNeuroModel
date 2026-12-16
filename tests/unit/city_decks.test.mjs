import test from "node:test";
import assert from "node:assert/strict";
import * as layer from "../../scripts/city_layer.js";
import {railLanes,laneAt} from "../../scripts/city_motion.js";
import {readCity} from "./city_file.mjs";

const chicago=layer.cityArea(readCity("chicago-downtown"),0),s=chicago.scale;
const key=([x,z])=>x.toFixed(4)+","+z.toFixed(4);

function heightOn(ways,[x,z],tolerance){
  let best=Infinity,value=null;
  for(const w of ways)for(let i=1;i<w.line.length;i++){
    const [px,pz]=w.line[i-1],[qx,qz]=w.line[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz;
    const t=l2>0?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0,gap=Math.hypot(px+dx*t-x,pz+dz*t-z);
    if(gap<best){best=gap;value=w.ys[i-1]+(w.ys[i]-w.ys[i-1])*t;}
  }
  return best<=tolerance?value:null;
}

function oldHeights(area){
  return area.rail.filter(r=>r.e&&!r.t).map(r=>({...r,ys:r.line.map(()=>r.y)}));
}

function jumps(raised){
  const at=new Map();
  for(const r of raised)for(const i of [0,r.line.length-1]){
    const k=key(r.line[i]);
    if(!at.has(k))at.set(k,[]);
    at.get(k).push(r.ys[i]);
  }
  return [...at.values()].filter(h=>h.length>1&&Math.max(...h)-Math.min(...h)>1e-6).length;
}

function cliffs(raised,ground){
  const height=new Map(ground.flatMap(r=>r.line.map((p,i)=>[key(p),r.ys[i]])));
  let n=0;
  for(const r of raised)for(const i of [0,r.line.length-1]){
    const h=height.get(key(r.line[i]));
    if(h!==undefined&&Math.abs(h-r.ys[i])>1e-6)n++;
  }
  return n;
}

test("the counters find the ten jumps and eighteen cliffs on the old heights and none on the new",()=>{
  const old=oldHeights(chicago),flat=chicago.rail.filter(r=>!r.e&&!r.t).map(r=>({...r,ys:r.line.map(()=>0)}));
  assert.equal(jumps(old),10);
  assert.equal(cliffs(old,flat),18);
  const raised=layer.elevatedRail(chicago),ground=layer.groundRail(chicago);
  assert.equal(jumps(raised),0);
  assert.equal(cliffs(raised,ground),0);
});

test("the Loop's decks stand at 7 m",()=>{
  const loop=layer.elevatedRail(chicago).filter(r=>r.n==="Loop 'L'");
  assert.ok(loop.length>=20,"Loop ways "+loop.length);
  for(const r of loop)assert.ok(r.ys.every(y=>Math.abs(y-7*s)<1e-9),r.id+" "+r.ys.map(y=>(y/s).toFixed(2)).join("/"));
});

test("rail grades stay within 4% except on the stretches the profile reports",()=>{
  const ways=[...layer.elevatedRail(chicago),...layer.groundRail(chicago)],steep=layer.railSteep(chicago);
  const reported=new Set(steep.flatMap(x=>x.ids));
  for(const w of ways)for(let i=1;i<w.line.length;i++){
    const length=Math.hypot(w.line[i][0]-w.line[i-1][0],w.line[i][1]-w.line[i-1][1]);
    if(length<1e-9)continue;
    const grade=Math.abs(w.ys[i]-w.ys[i-1])/length;
    if(grade>.04+1e-9)assert.ok(reported.has(w.id),w.id+" climbs "+(grade*100).toFixed(2)+"% unreported");
  }
});

test("raised rail crossing lower rail without a shared node clears it by 5.5 m",()=>{
  const raised=layer.elevatedRail(chicago),ground=layer.groundRail(chicago),rail=[...raised,...ground];
  const original=chicago.rail.filter(r=>!r.t),byId=new Map(rail.map(r=>[r.id,r]));
  const level=r=>r.l>0?r.l:r.b||r.e?1:r.l??0;
  let checked=0;
  for(let a=0;a<original.length;a++)for(let b=a+1;b<original.length;b++){
    const A=original[a],B=original[b];
    if(!A.e&&!B.e)continue;
    if(A.e&&B.e&&level(A)===level(B))continue;
    for(let i=1;i<A.line.length;i++)for(let j=1;j<B.line.length;j++){
      const p=A.line[i-1],q=A.line[i],r=B.line[j-1],t=B.line[j];
      const dx=q[0]-p[0],dz=q[1]-p[1],ex=t[0]-r[0],ez=t[1]-r[1],den=dx*ez-dz*ex;
      if(Math.abs(den)<1e-12)continue;
      const u=((r[0]-p[0])*ez-(r[1]-p[1])*ex)/den,v=((r[0]-p[0])*dz-(r[1]-p[1])*dx)/den;
      if(u<=1e-6||u>=1-1e-6||v<=1e-6||v>=1-1e-6)continue;
      const at=[p[0]+dx*u,p[1]+dz*u],upper=A.e&&(!B.e||level(A)>level(B))?A:B,lower=upper===A?B:A;
      const gap=heightOn([byId.get(upper.id)],at,1e-3)-heightOn([byId.get(lower.id)],at,1e-3);
      assert.ok(gap>=5.5*s-1e-6,upper.id+" over "+lower.id+" clears "+(gap/s).toFixed(2)+" m");
      checked++;
    }
  }
  assert.ok(checked>=3,"crossings checked "+checked);
});

test("every pillar stops under the deck at its own point",()=>{
  const raised=layer.elevatedRail(chicago),pillars=layer.railPillars(chicago).filter(p=>p.kind==="deck");
  assert.ok(pillars.length>100);
  for(const p of pillars){
    const r=raised[p.rail],a=r.line[p.segment],b=r.line[p.segment+1],dx=b[0]-a[0],dz=b[1]-a[1];
    const t=((p.x-a[0])*dx+(p.z-a[1])*dz)/(dx*dx+dz*dz),deck=r.ys[p.segment]+(r.ys[p.segment+1]-r.ys[p.segment])*t;
    assert.ok(Math.abs(p.top-(deck-.32))<1e-6,r.id+" pillar top "+(p.top/s).toFixed(2)+" under deck "+(deck/s).toFixed(2));
  }
});

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const line=(...points)=>points.map(([x,z])=>[Math.round((cx+x)*10),Math.round((cz+z)*10)]).flatMap(([x,z],i,all)=>i?[x-all[i-1][0],z-all[i-1][1]]:[x,z]);
const empty={buildings:[],parts:[],roads:[],paths:[],rail:[],water:[],waterways:[],green:[],surfaces:[],land:[],rows:[],trees:[],landmarks:[],places:[],stations:[]};
const incline=layer.cityArea({...base,areas:[{...first,...empty,rail:[
  {id:"w1",c:"subway",g:line([-600,0],[-300,0])},
  {id:"w2",c:"subway",e:1,b:1,l:1,y:5,g:line([-300,0],[-200,0],[0,0],[300,0])}]},...base.areas.slice(1)]},0);

test("a train on a ramp rides at the deck's height at that point",()=>{
  const raised=layer.elevatedRail(incline),r=incline.scale,lanes=railLanes(incline);
  assert.ok(lanes.length>0,"the ramp carries a lane");
  let ramps=0;
  for(const lane of lanes)for(let d=0;d<=lane.length;d+=5*r){
    const p=laneAt(lane,d,{}),deck=heightOn(raised,[p.x,p.z],1e-3);
    if(deck===null)continue;
    assert.ok(Math.abs(p.y-deck)<1e-6,"train at "+(p.y/r).toFixed(2)+" m over a deck at "+(deck/r).toFixed(2)+" m");
    if(deck>.5*r&&deck<6.5*r)ramps++;
  }
  assert.ok(ramps>5,"points checked on the ramp "+ramps);
});
