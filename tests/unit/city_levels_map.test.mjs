import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {gridMax} from "../../scripts/city_layer.js";
import {RISER_M,WALL_PRECISION_M} from "../../scripts/city_levels.js";
import {channelCarving,edgeIndex,nearWall} from "../../scripts/city_water.js";
import {readCity} from "./city_file.mjs";

async function siteOf(slug){
  const layer=readCity(slug),fetched=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>layer});
  return loadCitySite({city:{slug,area:0},seed:7,label:slug},null).finally(()=>{globalThis.fetch=fetched;});
}

const CELL=1,JOIN_REACH=.25+1e-9;

function triangleIndex(root,name){
  const cells=new Map();
  root.traverse(o=>{
    if(!o.isMesh||o.name!==name)return;
    const p=o.geometry.getAttribute("position");
    for(let k=0;k<p.count;k+=3){
      const t=[0,1,2].map(j=>[p.getX(k+j),p.getY(k+j),p.getZ(k+j)]);
      const xs=t.map(v=>v[0]),zs=t.map(v=>v[2]);
      for(let i=Math.floor(Math.min(...xs)/CELL);i<=Math.floor(Math.max(...xs)/CELL);i++)
        for(let j=Math.floor(Math.min(...zs)/CELL);j<=Math.floor(Math.max(...zs)/CELL);j++){
          const key=i+":"+j;
          if(!cells.has(key))cells.set(key,[]);
          cells.get(key).push(t);
        }
    }
  });
  return cells;
}

function heightsAt(cells,x,z){
  const out=[];
  for(const [a,b,c] of cells.get(Math.floor(x/CELL)+":"+Math.floor(z/CELL))??[]){
    const d=(b[2]-c[2])*(a[0]-c[0])+(c[0]-b[0])*(a[2]-c[2]);
    if(Math.abs(d)<1e-12)continue;
    const u=((b[2]-c[2])*(x-c[0])+(c[0]-b[0])*(z-c[2]))/d,v=((c[2]-a[2])*(x-c[0])+(a[0]-c[0])*(z-c[2]))/d,w=1-u-v;
    if(u<-1e-6||v<-1e-6||w<-1e-6)continue;
    out.push(u*a[1]+v*b[1]+w*c[1]);
  }
  return out;
}

const INSIDE=1e-3;

function samples(e,step){
  const out=[],last=e.points.length-1;
  for(let i=1;i<=last;i++){
    const [ax,az]=e.points[i-1],[bx,bz]=e.points[i],length=Math.hypot(bx-ax,bz-az),n=Math.max(2,Math.ceil(length/step));
    const from=i===1?Math.min(.5,INSIDE/length):0,to=i===last?1-Math.min(.5,INSIDE/length):1;
    for(let k=0;k<=n;k++){
      const t=from+(to-from)*k/n;
      out.push([ax+(bx-ax)*t,az+(bz-az)*t,e.y[i-1]+(e.y[i]-e.y[i-1])*t]);
    }
  }
  return out;
}

for(const slug of ["chicago-downtown","amsterdam"]){
  test(slug+": every street node meets at one height, and the riverside comes back into the graph",async()=>{
    const city=(await siteOf(slug)).city,graph=city.streets({levels:true});
    const ends=new Map();
    for(const e of graph.edges)for(const [n,y] of [[e.from,e.y[0]],[e.to,e.y.at(-1)]])ends.set(n,[...(ends.get(n)??[]),y]);
    const split=[...ends].filter(([n,ys])=>Math.max(...ys)>Math.min(...ys));
    for(const [n,ys] of split)assert.ok(Math.abs(graph.nodes[n].flight-(Math.max(...ys)-Math.min(...ys)))<1e-9,"node "+n);
    assert.equal(graph.nodes.filter(n=>n.flight!==undefined).length,split.length);
    const walls=edgeIndex(channelCarving(city).flatMap(c=>c.walls)),cells=new Map(),cellOf=(x,z)=>Math.floor(x)+":"+Math.floor(z);
    for(const e of graph.edges)e.points.forEach(([x,z],k)=>cells.set(cellOf(x,z),[...(cells.get(cellOf(x,z))??[]),[x,z,e.y[k]]]));
    const near=(x,z)=>[-1,0,1].flatMap(i=>[-1,0,1].flatMap(j=>cells.get(cellOf(x+i,z+j))??[])).filter(([px,pz])=>Math.hypot(px-x,pz-z)<=JOIN_REACH);
    const riverside=city.paths.filter(p=>!p.b&&!p.t).flatMap(p=>p.line).filter(([x,z])=>(city.waterAt(x,z)??0)<0&&!nearWall(walls,[x,z],WALL_PRECISION_M*city.scale));
    assert.ok(riverside.length>50,"riverside vertices "+riverside.length);
    const lost=riverside.filter(([x,z])=>!near(x,z).some(([,,y])=>y<=1e-9&&y>=city.walkAt(x,z)-1e-9));
    assert.deepEqual(lost,[]);
    assert.ok(graph.edges.some(e=>e.kind==="path"&&e.grade==="level"&&e.y[0]<0));
    assert.ok(graph.edges.some(e=>e.grade==="flight")&&graph.edges.some(e=>e.grade==="ramp"));
    if(slug==="chicago-downtown")assert.equal(split.length,0);
    const walkers=city.streets();
    assert.ok(walkers.edges.every(e=>e.y.every(v=>v===0)));
    assert.ok(walkers.nodes.every(n=>n.flight===undefined&&n.y===0));
  });

  test(slug+": every path edge by the water is drawn at its graph height, on a deck where it stays at street level over the channel",async()=>{
    const city=(await siteOf(slug)).city,s=city.scale,graph=city.streets({levels:true}),root=new T.Group(),release=city.build(T,root);
    try{
      const paths=triangleIndex(root,"City paths"),decks=triangleIndex(root,"City bridge decks"),riser=RISER_M*s+1e-6;
      const walls=edgeIndex(channelCarving(city).flatMap(c=>c.walls));
      const nearWater=e=>{const xs=e.points.map(p=>p[0]),zs=e.points.map(p=>p[1]);return gridMax(city.world.sunk,Math.min(...xs)-1,Math.max(...xs)+1,Math.min(...zs)-1,Math.max(...zs)+1)>0;};
      const edges=graph.edges.filter(e=>e.kind==="path"&&!e.tunnel&&nearWater(e));
      assert.ok(edges.length>50);
      const misses=[],bare=[];
      for(const e of edges)for(const [x,z,y] of samples(e,.5*s)){
        if(!heightsAt(paths,x,z).some(h=>Math.abs(h-y)<=(e.grade==="flight"?riser:1e-4)))misses.push(e.id);
        if(Math.abs(y)<1e-9&&(city.waterAt(x,z)??0)<0&&!nearWall(walls,[x,z],WALL_PRECISION_M*s)&&!heightsAt(decks,x,z).length)bare.push(e.id);
      }
      assert.deepEqual([...new Set(misses)],[]);
      assert.deepEqual([...new Set(bare)],[]);
    }finally{release();}
  });
}
