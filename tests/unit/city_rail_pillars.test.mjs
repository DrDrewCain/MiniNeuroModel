import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import * as T from "../../data/robots-10/three.module.min.js";
import {citySite,elevatedRail,railPillars} from "../../scripts/city_layer.js";
import {loadCitySite} from "../../scripts/city_scene.js";

const layer=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
const area=citySite(layer,{area:0}).city;
const pillars=railPillars(area).filter(p=>p.kind==="deck");

const lineGap=([x,z],[ax,az],[bx,bz])=>{
  const dx=bx-ax,dz=bz-az,span=dx*dx+dz*dz,t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/span));
  return Math.hypot(ax+t*dx-x,az+t*dz-z);
};

test("every elevated-rail pillar is a square post a metre beside the deck, in pairs every 15 m",()=>{
  assert.ok(pillars.length>400,"pillars "+pillars.length);
  const rails=elevatedRail(area);
  for(const p of pillars){
    assert.equal(p.hx,.09);assert.equal(p.hz,.09);assert.equal(p.turn,0);
    const rail=rails[p.rail],[a,b]=[rail.line[p.segment],rail.line[p.segment+1]];
    assert.ok(Math.abs(lineGap([p.x,p.z],a,b)-1)<1e-9);
    const ex=b[0]-a[0],ez=b[1]-a[1],t=((p.x-a[0])*ex+(p.z-a[1])*ez)/(ex*ex+ez*ez);
    assert.ok(Math.abs(p.top-(rail.ys[p.segment]+(rail.ys[p.segment+1]-rail.ys[p.segment])*t-.32))<1e-9);
  }
  const bents=Map.groupBy(pillars,p=>p.bent);
  assert.ok([...bents.values()].every(pair=>pair.length===2));
  const first=pillars.filter(p=>p.rail===0&&p.segment===0);
  if(first.length>=4){
    const [a,,c]=first;
    assert.ok(Math.abs(Math.hypot(c.x-a.x,c.z-a.z)-15*area.scale)<1e-9);
  }
});

test("the drawn elevated rail stands on exactly those pillars",async()=>{
  const fetched=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>layer});
  const site=await loadCitySite({city:{slug:"chicago-downtown",area:0},seed:7,label:"Chicago"},null).finally(()=>{globalThis.fetch=fetched;});
  const root=new T.Group(),release=site.city.build(T,root);
  const rail=root.getObjectByName("City elevated rail"),position=rail.geometry.getAttribute("position");
  const feet=[];
  for(let i=0;i<position.count;i++)if(position.getY(i)===0)feet.push([position.getX(i),position.getZ(i)]);
  const near=(x,z)=>feet.some(([fx,fz])=>Math.abs(fx-x)<1e-3&&Math.abs(fz-z)<1e-3);
  for(const p of pillars.filter((_,i)=>i%7===0))for(const [sx,sz] of [[-1,-1],[1,1]])
    assert.ok(near(p.x+sx*p.hx,p.z+sz*p.hz),JSON.stringify(p));
  release();
});
