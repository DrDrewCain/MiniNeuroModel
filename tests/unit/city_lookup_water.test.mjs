import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite,cityLookup} from "../../scripts/city_layer.js";

const site=citySite(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),{area:0});
const area=site.city,lookup=cityLookup(area);

const insideRing=(ring,x,z)=>{
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [xi,zi]=ring[i],[xj,zj]=ring[j];
    if((zi>z)!==(zj>z)&&x<(xj-xi)*(z-zi)/(zj-zi)+xi)inside=!inside;
  }
  return inside;
};
const insideRings=(rings,x,z)=>rings.reduce((inside,ring)=>insideRing(ring,x,z)?!inside:inside,false);
const solidAt=(x,z)=>[...area.buildings,...area.parts].some(b=>insideRings(b.rings,x,z));
const waterAt=(x,z)=>area.water.some(w=>insideRings(w.rings,x,z));

test("the lookup answers water exactly where a water polygon is, with no coarse cells along the river",()=>{
  const [x0,x1,z0,z1]=area.extent,misses=[];
  for(let x=-440;x<=-360;x+=1.7)for(let z=-300;z<=300;z+=1.9){
    if(x<x0||x>x1||z<z0||z>z1||solidAt(x,z))continue;
    if((lookup.at(x,z).kind==="water")!==waterAt(x,z))misses.push([x,z]);
  }
  assert.deepEqual(misses.slice(0,5),[]);
});

const edgeGap=(ring,x,z)=>Math.min(...ring.map((p,i)=>{
  const [ax,az]=p,[bx,bz]=ring[(i+1)%ring.length],dx=bx-ax,dz=bz-az,span=dx*dx+dz*dz;
  const t=span?Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/span)):0;
  return Math.hypot(ax+t*dx-x,az+t*dz-z);
}));

test("the point reported as river beside the Jackson Boulevard bridgehouse is on the west bank, 17 m from the water",()=>{
  assert.equal(lookup.at(-401.8,65.3).kind,"ground");
  assert.equal(waterAt(-401.8,65.3),false);
  assert.equal(lookup.at(-388.6,65.3).name,"South Branch Chicago River");
  const river=area.water.find(w=>w.n==="South Branch Chicago River");
  assert.equal(Math.round(edgeGap(river.rings[0],-401.8,65.3)/area.scale),17);
});

test("the cheap ground test agrees with the full lookup on what lies under a point",()=>{
  const kinds=new Map([["building","building"],["part","building"],["water","water"],["park","park"]]);
  for(let x=-420;x<=200;x+=13.7)for(let z=-300;z<=300;z+=11.3){
    const full=lookup.at(x,z).kind;
    assert.equal(lookup.groundAt(x,z),kinds.get(full)??"paved",x+","+z+" "+full);
  }
});
