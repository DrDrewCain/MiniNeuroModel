import test from "node:test";
import assert from "node:assert/strict";
import {citySite,gridMax} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const lineAt=(x0,z0,x1,z1)=>[x0*10,z0*10,(x1-x0)*10,(z1-z0)*10];
const rows=[{id:"w1",k:"trees",g:lineAt(cx-100,cz,cx+100,cz)},{id:"w2",k:"hedge",h:1.8,g:lineAt(cx-50,cz+30,cx+50,cz+30)},{id:"w3",k:"hedge",g:lineAt(cx-50,cz+60,cx+50,cz+60)}];
export const rowLayer={...base,areas:[{...first,rows},...base.areas.slice(1)]};
const city=citySite(rowLayer,{area:0,seed:7}).city,s=city.scale;

test("tree rows and hedges load as lines in world units, hedges at their tagged height or a hedge default",()=>{
  assert.equal(city.rows.length,3);
  const [row,tall,plain]=city.rows;
  assert.deepEqual(row.line[0].map(v=>+v.toFixed(6)),[(cx-100)*s,cz*s].map(v=>+v.toFixed(6)));
  assert.ok(Math.abs(tall.h-1.8*s)<1e-9);
  assert.ok(plain.h>1*s&&plain.h<2.5*s);
});

test("a tree row stands as trees along its line, about eight metres apart, clear of mapped trees",()=>{
  const planted=city.trees.filter(t=>t.row==="w1"),mapped=city.trees.filter(t=>t.row===undefined);
  assert.ok(planted.length>=20&&planted.length<=26,String(planted.length));
  for(const t of planted)assert.ok(Math.abs(t.z-cz*s)<1e-6&&t.x>=(cx-100)*s&&t.x<=(cx+100)*s);
  for(const t of planted)assert.ok(mapped.every(m=>Math.hypot(m.x-t.x,m.z-t.z)>=4*s-1e-9));
  const xs=planted.map(t=>t.x).sort((a,b)=>a-b);
  for(let i=1;i<xs.length;i++)assert.ok(xs[i]-xs[i-1]>=8*s-1e-6);
  for(const t of planted)assert.ok(gridMax(city.world.heights,t.x-.01,t.x+.01,t.z-.01,t.z+.01)>=t.h-1e-6);
});

test("hedges stand in the obstacle heights the drones fly over",()=>{
  const [,tall]=city.rows;
  for(let k=0;k<=20;k++){
    const x=(cx-50+5*k)*s,z=(cz+30)*s;
    assert.ok(gridMax(city.world.heights,x-.01,x+.01,z-.01,z+.01)>=tall.h-1e-6,String(k));
  }
});
