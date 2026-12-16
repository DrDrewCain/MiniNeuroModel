import test from "node:test";
import assert from "node:assert/strict";
import {groundObstacles,groundNetwork} from "../../scripts/ground.js";
import {roverWorld,recordRovers,SENSE_FIELDS} from "../../scripts/trip_record.js";
import {roverSource} from "./trip_fixtures.mjs";

const SPACING_M=60;

function gridGround(scale){
  const cells=[0,1,2,3],nodes=[],edges=[];
  for(const i of cells)for(const j of cells)nodes.push({id:nodes.length,x:i*SPACING_M*scale,z:j*SPACING_M*scale});
  const at=(i,j)=>i*cells.length+j;
  const way=(a,b)=>({from:a,to:b,kind:"path",class:"footway",width:3*scale,layer:0,points:[[nodes[a].x,nodes[a].z],[nodes[b].x,nodes[b].z]]});
  for(const i of cells)for(const j of cells){
    if(i+1<cells.length)edges.push(way(at(i,j),at(i+1,j)));
    if(j+1<cells.length)edges.push(way(at(i,j),at(i,j+1)));
  }
  const block=(x,z,w)=>[[[x*scale,z*scale],[(x+w)*scale,z*scale],[(x+w)*scale,(z+w)*scale],[x*scale,(z+w)*scale]]];
  const obstacles=groundObstacles({buildings:[block(10,10,40),block(70,70,40),block(130,10,40)]});
  const graph={nodes,edges},net=groundNetwork(graph,{obstacles,scale});
  const point=(role,name,x,z,category=null)=>({role,name,x:x*scale,z:z*scale,category});
  const site={start:[4*scale,0,0],extent:[-10*scale,-10*scale,190*scale,190*scale],scale,
    points:[point("pickup","Corner pharmacy",60,0,"pharmacy"),point("pickup","Far pharmacy",180,60,"pharmacy"),point("drop","North door",0,180),point("drop","East door",120,120)]};
  return {city:"grid",site,area:{scale},graph,obstacles,net};
}

function episode(scale){
  return recordRovers(roverWorld({ground:gridGround(scale),seed:2,rovers:2,source:roverSource}),{seed:2,seconds:900,place:{lat:41.9,lon:-87.6},sense:true,drain:1800});
}

function close(a,b,path){
  if(typeof a==="number"&&typeof b==="number"){assert.ok(Math.abs(a-b)<=2e-3*Math.max(1,Math.abs(a)),path+": "+a+" against "+b);return;}
  if(Array.isArray(a)){assert.equal(a.length,b.length,path);a.forEach((v,k)=>close(v,b[k],path+"["+k+"]"));return;}
  if(a&&typeof a==="object"){for(const key of Object.keys(a))close(a[key],b[key],path+"."+key);return;}
  assert.equal(a,b,path);
}

test("the same streets drawn at 1 and at 0.25 units per metre give the same rows through the real ground fleet and its reports",()=>{
  const plain=episode(1),drawn=episode(.25);
  assert.ok(plain.decisions.filter(d=>d.status==="delivered").length>=2,JSON.stringify(plain.excluded));
  assert.equal(plain.meta.scale,1);
  assert.equal(drawn.meta.scale,.25);
  assert.equal(plain.decisions.length,drawn.decisions.length);
  plain.decisions.forEach((d,k)=>{
    const e=drawn.decisions[k];
    const undue=row=>row&&{...row,job:{...row.job,due:0}};
    for(const key of ["machine","action","quote","status","traffic"])close(d[key],e[key],d.id+"."+key);
    close(undue(d.outcome),undue(e.outcome),d.id+".outcome");
    close({...d.order,due:0},{...e.order,due:0},d.id+".order");
  });
  for(const id of Object.keys(plain.motion))plain.motion[id].forEach((row,t)=>row.forEach((v,k)=>close(v,drawn.motion[id][t][k],id+"@"+t+"."+SENSE_FIELDS[k])));
  close(plain.tracks,drawn.tracks,"tracks");
});
