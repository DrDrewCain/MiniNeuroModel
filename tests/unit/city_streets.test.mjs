import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea,streetGraph} from "../../scripts/city_layer.js";

const loop=cityArea(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),0);
const graph=streetGraph(loop);
const lengthOf=line=>line.slice(1).reduce((sum,p,i)=>sum+Math.hypot(p[0]-line[i][0],p[1]-line[i][1]),0);

test("every street and footpath is split at its junctions into edges between shared nodes",()=>{
  const ways=[...loop.roads,...loop.paths];
  const total=ways.reduce((sum,w)=>sum+lengthOf(w.line),0);
  const split=graph.edges.reduce((sum,e)=>sum+e.length,0);
  assert.ok(Math.abs(total-split)<1e-6*total,total+" vs "+split);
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
