import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea,streetGraph} from "../../scripts/city_layer.js";

const loop=cityArea(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),0);
const graph=streetGraph(loop);
const lengthOf=line=>line.slice(1).reduce((sum,p,i)=>sum+Math.hypot(p[0]-line[i][0],p[1]-line[i][1]),0);

const gapTo=([x,z],[px,pz],[qx,qz])=>{
  const dx=qx-px,dz=qz-pz,span=dx*dx+dz*dz,t=span?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/span)):0;
  return Math.hypot(px+t*dx-x,pz+t*dz-z);
};

test("every street and footpath is split at its junctions into edges between shared nodes",()=>{
  const ways=[...loop.roads,...loop.paths];
  const total=ways.reduce((sum,w)=>sum+lengthOf(w.line),0);
  const split=graph.edges.reduce((sum,e)=>sum+e.length,0);
  assert.ok(Math.abs(total-split)<1e-3*total,total+" vs "+split);
  for(const e of graph.edges){
    const a=graph.nodes[e.from],b=graph.nodes[e.to];
    assert.deepEqual([a.x,a.z],e.points[0]);
    assert.deepEqual([b.x,b.z],e.points.at(-1));
  }
  const degree=new Map();
  for(const e of graph.edges)for(const n of [e.from,e.to])degree.set(n,(degree.get(n)??0)+1);
  for(const n of graph.nodes)assert.equal(n.degree,degree.get(n.id)??0);
});

test("edges carry kind, class, width, name, one-way and bridge or tunnel marks from the map",()=>{
  const kinds=new Set(graph.edges.map(e=>e.kind));
  assert.deepEqual([...kinds].sort(),["path","road"]);
  const michigan=graph.edges.filter(e=>e.name==="South Michigan Avenue"),ways=new Map(loop.roads.map(r=>[r.id,r]));
  assert.ok(michigan.length>3&&michigan.every(e=>e.kind==="road"&&e.width===ways.get(e.id).w&&e.oneway===(ways.get(e.id).o===1)));
  assert.ok(michigan.some(e=>e.oneway)&&michigan.some(e=>!e.oneway));
  assert.ok(graph.edges.some(e=>e.bridge&&e.kind==="road"&&/Bridge|Avenue|Street|Drive/.test(e.name??"")));
  assert.ok(graph.edges.some(e=>e.tunnel));
  assert.ok(graph.edges.filter(e=>e.bridge).every(e=>e.deck>=0));
});

test("the Loop's public streets meet at real intersections and form one connected network",()=>{
  const streets=graph.edges.filter(e=>e.kind==="road"&&e.class!=="service");
  const ids=[...new Set(streets.flatMap(e=>[e.from,e.to]))];
  const junctions=ids.filter(i=>graph.nodes[i].degree>=4);
  assert.ok(junctions.length>200,"four-way road junctions "+junctions.length);
  const parent=new Map(ids.map(i=>[i,i])),find=i=>parent.get(i)===i?i:(parent.set(i,find(parent.get(i))),parent.get(i));
  for(const e of streets)parent.set(find(e.from),find(e.to));
  const sizes=new Map();
  for(const i of ids)sizes.set(find(i),(sizes.get(find(i))??0)+1);
  assert.ok(Math.max(...sizes.values())>.85*ids.length);
});

test("a way that stops on another way within a metre joins it there instead of leaving a dead end",()=>{
  const reach=graph.join,cell=4,segments=new Map();
  assert.equal(reach,.25);
  graph.edges.forEach((e,i)=>e.points.slice(1).forEach((q,k)=>{
    const p=e.points[k],key=Math.floor((p[0]+q[0])/2/cell)+":"+Math.floor((p[1]+q[1])/2/cell);
    if(!segments.has(key))segments.set(key,[]);
    segments.get(key).push([i,p,q]);
  }));
  const stranded=graph.nodes.filter(n=>n.degree===1).filter(n=>{
    for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++)for(const [e,p,q] of segments.get((Math.floor(n.x/cell)+i)+":"+(Math.floor(n.z/cell)+j))??[]){
      const edge=graph.edges[e];
      if(edge.from!==n.id&&edge.to!==n.id&&gapTo([n.x,n.z],p,q)<reach)return true;
    }
    return false;
  });
  assert.equal(stranded.length,0,stranded.slice(0,3).map(n=>n.x+","+n.z).join(" "));
  const before=7742,after=graph.nodes.filter(n=>n.degree===1).length;
  assert.ok(after<before*.6,"dead ends "+after);
});
