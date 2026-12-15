import test from "node:test";
import assert from "node:assert/strict";
import {cityClearance,CLEAR_SLICE} from "../../scripts/city_scene.js";
import {citySite} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

const CELL=8,REACH=8,PAD=1.5;
const site=citySite(readCity("chicago-downtown"),{area:0,seed:7});
const world=site.city.world;

function coarseGrid({heights}){
  const step=CELL/heights.cell,cols=Math.ceil(heights.cols/step),rows=Math.ceil(heights.rows/step),data=new Float32Array(cols*rows);
  for(let r=0;r<heights.rows;r++)for(let c=0;c<heights.cols;c++){
    const k=Math.floor(r/step)*cols+Math.floor(c/step);
    data[k]=Math.max(data[k],heights.data[r*heights.cols+c]);
  }
  return {x0:heights.x0,z0:heights.z0,cols,rows,data};
}

const grid=coarseGrid(world);

function expected(position){
  const {x0,z0,cols,rows,data}=grid;
  const c=Math.floor((position.x-x0)/CELL),r=Math.floor((position.z-z0)/CELL);
  let best=Math.max(0,position.y-PAD);
  for(let j=Math.max(0,r-REACH);j<=Math.min(rows-1,r+REACH);j++)for(let i=Math.max(0,c-REACH);i<=Math.min(cols-1,c+REACH);i++){
    const bx=x0+i*CELL,bz=z0+j*CELL;
    const dx=Math.max(bx-position.x,0,position.x-bx-CELL),dz=Math.max(bz-position.z,0,position.z-bz-CELL);
    best=Math.min(best,Math.hypot(dx,Math.max(0,position.y-data[j*cols+i]-PAD),dz));
  }
  return Math.min(best,Math.max(REACH*CELL,position.y-world.tallest-PAD));
}

function probes(){
  const {heights}=world,found=[];
  for(let r=0;r<heights.rows;r+=97)for(let c=0;c<heights.cols;c+=89){
    const x=heights.x0+(c+.5)*heights.cell,z=heights.z0+(r+.5)*heights.cell;
    for(const y of [2,12,40,90,160])found.push({x,z,y});
  }
  return found;
}

const fresh=()=>({city:{world}});

test("the camera clearance grid is built a slice per frame, never above the true clearance, and exact once built",()=>{
  const {heights}=world,frames=Math.ceil(heights.rows/Math.max(1,Math.floor(CLEAR_SLICE/heights.cols)));
  assert.ok(frames>=16,"Chicago's grid takes "+frames+" slices");
  const own=fresh(),points=probes();
  for(let k=0;k<frames;k++){
    const p=points[(k*131)%points.length];
    assert.ok(cityClearance(own,p)<=expected(p)+1e-6,"slice "+k+" stays conservative at "+JSON.stringify(p));
  }
  for(const p of points)assert.ok(Math.abs(cityClearance(own,p)-expected(p))<1e-6,"exact at "+JSON.stringify(p));
});

test("a first-frame clearance call does a slice of the grid, not all of it",()=>{
  const {heights}=world,frames=Math.ceil(heights.rows/Math.max(1,Math.floor(CLEAR_SLICE/heights.cols)));
  const p={x:heights.x0+heights.cols*heights.cell/2,z:heights.z0+heights.rows*heights.cell/2,y:20};
  const runs=[];
  for(let round=0;round<5;round++){
    const own=fresh(),times=[];
    for(let k=0;k<frames;k++){
      const start=performance.now();
      cityClearance(own,p);
      times.push(performance.now()-start);
    }
    runs.push({first:times[0],total:times.reduce((s,t)=>s+t,0)});
  }
  const first=Math.min(...runs.map(r=>r.first)),total=Math.min(...runs.map(r=>r.total));
  assert.ok(first<total/4,"first call "+first.toFixed(2)+" ms of a "+total.toFixed(2)+" ms build");
});
