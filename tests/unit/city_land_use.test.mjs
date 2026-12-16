import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {insideRings} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const square=(x,z,half)=>[[(x-half)*10,(z-half)*10,half*20,0,0,half*20,-half*20,0]];
const lineAt=(x0,z0,x1,z1)=>[x0*10,z0*10,(x1-x0)*10,(z1-z0)*10];
const land=[{id:"w20",k:"residential",g:square(cx+250,cz-250,60)},{id:"w21",k:"construction",g:square(cx+250,cz-250,20)},{id:"w22",k:"industrial",g:square(cx-250,cz+250,50)}];
const green=[...first.green,{id:"w23",k:"farmland",g:square(cx-250,cz-250,40)}];
const paths=[...first.paths,{id:"w30",c:"footway",s:"gravel",w:3,g:lineAt(cx+150,cz+150,cx+250,cz+150)}];
const layer={...base,areas:[{...first,land,green,paths},...base.areas.slice(1)]};
const fetched=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>layer});
const site=await loadCitySite({city:{slug:"kyiv",area:0},seed:7,label:"Kyiv"},null).finally(()=>{globalThis.fetch=fetched;});
const city=site.city,s=city.scale,root=new T.Group(),release=city.build(T,root);
test.after(()=>release());

function faces(name){
  const out=[];
  root.traverse(o=>{
    if(!o.isMesh||o.name!==name)return;
    const p=o.geometry.getAttribute("position"),c=o.geometry.getAttribute("color");
    for(let k=0;k<p.count;k+=3)out.push({x:(p.getX(k)+p.getX(k+1)+p.getX(k+2))/3,z:(p.getZ(k)+p.getZ(k+1)+p.getZ(k+2))/3,colour:[c.getX(k),c.getY(k),c.getZ(k)],
      area:Math.abs((p.getX(k+1)-p.getX(k))*(p.getZ(k+2)-p.getZ(k))-(p.getX(k+2)-p.getX(k))*(p.getZ(k+1)-p.getZ(k)))/2});
  });
  return out;
}
const ringOf=(x,z,half)=>[[[(x-half)*s,(z-half)*s],[(x+half)*s,(z-half)*s],[(x+half)*s,(z+half)*s],[(x-half)*s,(z+half)*s]]];
const tone=f=>f.colour.map(v=>+v.toFixed(3)).join(",");

test("land use is loaded and tints the ground it covers, the more specific use on top",()=>{
  assert.deepEqual(city.land.map(f=>f.k),["residential","construction","industrial"]);
  const ground=faces("City ground");
  const inHomes=ground.filter(f=>insideRings(ringOf(cx+250,cz-250,60),f.x,f.z)&&!insideRings(ringOf(cx+250,cz-250,21),f.x,f.z));
  const inSite=ground.filter(f=>insideRings(ringOf(cx+250,cz-250,19),f.x,f.z));
  const inWorks=ground.filter(f=>insideRings(ringOf(cx-250,cz+250,49),f.x,f.z));
  const outside=ground.filter(f=>!city.land.some(l=>insideRings(l.rings,f.x,f.z)));
  for(const list of [inHomes,inSite,inWorks,outside])assert.ok(list.length>0);
  const tones=[inHomes,inSite,inWorks,outside].map(list=>new Set(list.map(tone)));
  for(const set of tones)assert.equal(set.size,1);
  assert.equal(new Set(tones.map(set=>[...set][0])).size,4);
  const covered=ground.filter(f=>insideRings(ringOf(cx+250,cz-250,60),f.x,f.z)).reduce((a,f)=>a+f.area,0);
  assert.ok(Math.abs(covered-(120*s)**2)<.5);
});

test("farmland draws in its own green and a gravel path in gravel",()=>{
  const fields=faces("City parks").filter(f=>insideRings(ringOf(cx-250,cz-250,39),f.x,f.z));
  const lawns=faces("City parks").filter(f=>!insideRings(ringOf(cx-250,cz-250,41),f.x,f.z));
  assert.ok(fields.length>0&&lawns.length>0);
  const field=fields[0].colour,lawn=lawns.map(f=>f.colour);
  assert.ok(field[0]>field[2]*1.5&&lawn.every(c=>Math.abs(c[0]-field[0])+Math.abs(c[1]-field[1])+Math.abs(c[2]-field[2])>.03));
  const gravel=faces("City paths").filter(f=>Math.abs(f.z-(cz+150)*s)<1.4*s&&f.x>(cx+160)*s&&f.x<(cx+240)*s&&f.area>100*s*s);
  const paved=faces("City paths").filter(f=>!(Math.abs(f.z-(cz+150)*s)<2*s&&f.x>(cx+140)*s&&f.x<(cx+260)*s));
  assert.ok(gravel.length>0);
  const g=gravel[0].colour,mean=[0,1,2].map(i=>paved.reduce((a,f)=>a+f.colour[i],0)/paved.length);
  assert.ok(g[0]-g[2]>mean[0]-mean[2]+.04,"gravel is warmer than paved paths");
});
