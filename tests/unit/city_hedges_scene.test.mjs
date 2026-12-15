import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {readCity} from "./city_file.mjs";

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const lineAt=(x0,z0,x1,z1)=>[x0*10,z0*10,(x1-x0)*10,(z1-z0)*10];
const rows=[{id:"w2",k:"hedge",h:1.8,g:lineAt(cx-50,cz+30,cx+50,cz+30)},{id:"w3",k:"hedge",g:lineAt(cx-20,cz+60,cx+20,cz+90)}];
const layer={...base,areas:[{...first,rows},...base.areas.slice(1)]};
const fetched=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>layer});
const site=await loadCitySite({city:{slug:"kyiv",area:0},seed:7,label:"Kyiv"},null).finally(()=>{globalThis.fetch=fetched;});
const city=site.city,s=city.scale;

function instances(root,prefix){
  const out=[],m=new T.Matrix4(),at=new T.Vector3(),turn=new T.Quaternion(),size=new T.Vector3();
  root.traverse(o=>{
    if(!o.isInstancedMesh||!o.name.startsWith(prefix))return;
    for(let i=0;i<o.count;i++){o.getMatrixAt(i,m);m.decompose(at,turn,size);out.push({x:at.x,y:at.y,z:at.z,length:size.x,h:size.y,w:size.z,mesh:o});}
  });
  return out;
}

const offLine=(line,{x,z})=>Math.min(...line.slice(1).map(([bx,bz],i)=>{
  const [ax,az]=line[i],dx=bx-ax,dz=bz-az,t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz)));
  return Math.hypot(ax+dx*t-x,az+dz*t-z);
}));

test("hedges are drawn as leafy segments that follow each hedge line at its height, near and far",()=>{
  const root=new T.Group(),release=city.build(T,root);
  const far=instances(root,"City hedges far");
  const hedges=city.rows.filter(r=>r.k==="hedge");
  const length=hedges.reduce((sum,r)=>sum+r.line.slice(1).reduce((t,q,i)=>t+Math.hypot(q[0]-r.line[i][0],q[1]-r.line[i][1]),0),0);
  assert.ok(far.length>=length/(1.5*s));
  for(const p of far){
    const own=hedges.find(r=>offLine(r.line,p)<1e-6);
    assert.ok(own,JSON.stringify([p.x,p.z]));
    assert.ok(Math.abs(p.h-own.h)<1e-6&&Math.abs(p.y)<1e-9&&p.length<=1.5*s*1.2+1e-9);
  }
  for(let k=0;k<40;k++)city.focus([{x:cx*s,y:1,z:(cz+30)*s}]);
  const near=instances(root,"City hedges near");
  assert.ok(near.length>0);
  const leaf=near[0].mesh.geometry.getAttribute("leaf");
  assert.ok(Array.from(leaf.array).every(v=>v===1));
  release();
});
