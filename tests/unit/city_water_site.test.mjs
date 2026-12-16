import test from "node:test";
import assert from "node:assert/strict";
import {citySite} from "../../scripts/city_layer.js";
import {insideRings,WATER_DROP} from "../../scripts/city_water.js";
import {readCity} from "./city_file.mjs";

const site=citySite(readCity("chicago-downtown"),{area:0,seed:7});
const city=site.city,{world}=city;

function gridAt({x0,z0,cell,cols,rows,data},x,z){
  const c=Math.floor((x-x0)/cell),r=Math.floor((z-z0)/cell);
  return c<0||r<0||c>=cols||r>=rows?0:data[r*cols+c];
}

function samplesIn(rings,count){
  const xs=rings[0].map(p=>p[0]),zs=rings[0].map(p=>p[1]),found=[];
  const [x0,x1,z0,z1]=[Math.min(...xs),Math.max(...xs),Math.min(...zs),Math.max(...zs)];
  for(let k=0;k<count*40&&found.length<count;k++){
    const x=x0+(x1-x0)*((k*.6180339)%1),z=z0+(z1-z0)*((k*.7548776+.13)%1);
    if(insideRings(rings,x,z))found.push([x,z]);
  }
  return found;
}

test("the Chicago site carries its river system and tells boats the water surface height",()=>{
  assert.equal(typeof city.waterAt,"function");
  assert.equal(world.channels.length,1);
  const [river]=world.channels,main=city.water.find(w=>w.n==="Chicago River"),lake=city.water.find(w=>w.n==="Lake Michigan");
  for(const [x,z] of samplesIn(main.rings,40))assert.ok(Math.abs(city.waterAt(x,z)-river.level)<1e-9);
  assert.ok(Math.abs(river.level+WATER_DROP.river*city.scale)<1e-9);
  for(const [x,z] of samplesIn(lake.rings,40))assert.equal(city.waterAt(x,z),0);
});

test("drones and rovers read the sunk river as water at street level: no raster cell over it rises, and bridges stay drivable",()=>{
  const sunk=world.channels.flatMap(s=>s.water.map(i=>city.water[i]));
  for(const polygon of sunk)for(const [x,z] of samplesIn(polygon.rings,60)){
    if(city.waterAt(x,z)===null)continue;
    assert.equal(gridAt(world.water,x,z),1,"water raster at "+x.toFixed(2)+","+z.toFixed(2));
  }
  const bridges=city.roads.filter(r=>r.b&&r.line.some(([x,z],i)=>i&&(city.waterAt((x+r.line[i-1][0])/2,(z+r.line[i-1][1])/2)??0)<0));
  assert.ok(bridges.length>=20,bridges.length+" bridges cross the river");
  for(const r of bridges)for(let i=1;i<r.line.length;i++){
    const [x,z]=[(r.line[i][0]+r.line[i-1][0])/2,(r.line[i][1]+r.line[i-1][1])/2];
    assert.equal(gridAt(world.roads,x,z),1,"bridge "+(r.n??r.id)+" is drivable at "+x.toFixed(1)+","+z.toFixed(1));
  }
});
