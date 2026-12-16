import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea,streetGraph} from "../../scripts/city_layer.js";

const street=(id,line,tags={})=>({id,c:"residential",w:2,n:"Street "+id,line,...tags});
const graphOf=(roads,paths=[])=>streetGraph({roads,paths});
const nodeNear=(graph,x,z,reach=.01)=>graph.nodes.find(n=>Math.hypot(n.x-x,n.z-z)<reach);

test("two same-level streets crossing mid-segment meet at one shared node",()=>{
  const graph=graphOf([street(1,[[-10,0],[10,0]]),street(2,[[0,-10],[0,10]])]);
  assert.equal(graph.edges.length,4);
  assert.equal(nodeNear(graph,0,0)?.degree,4);
  assert.equal(graph.edges.reduce((sum,e)=>sum+e.length,0),40);
});

test("bridges, tunnels, other layers, other decks, motorways and footpaths keep crossing without a junction",()=>{
  const across=[[0,-10],[0,10]];
  for(const tags of [{b:1},{t:1},{l:1},{y:1},{c:"motorway"},{c:"motorway_link"}]){
    const graph=graphOf([street(1,[[-10,0],[10,0]]),street(2,across,tags)]);
    assert.equal(graph.edges.length,2,JSON.stringify(tags));
    assert.equal(nodeNear(graph,0,0),undefined,JSON.stringify(tags));
  }
  const path=graphOf([street(1,[[-10,0],[10,0]])],[{id:9,c:"footway",w:1,line:across}]);
  assert.equal(path.edges.length,2);
});

test("a street crossing through another's bend shares that bend instead of adding a second node",()=>{
  const graph=graphOf([street(1,[[-10,-2],[0,0],[10,-2]]),street(2,[[0,-10],[0,10]])]);
  assert.equal(graph.nodes.filter(n=>Math.hypot(n.x,n.z)<.5).length,1);
  assert.equal(nodeNear(graph,0,0)?.degree,4);
  assert.equal(graph.edges.length,4);
});

test("one segment crossed by two streets is split at both, in order along it",()=>{
  const graph=graphOf([street(1,[[-10,0],[10,0]]),street(2,[[5,-10],[5,10]]),street(3,[[-5,-10],[-5,10]])]);
  const main=graph.edges.filter(e=>e.id===1).map(e=>e.points.map(([x])=>x));
  assert.deepEqual(main,[[-10,-5],[-5,5],[5,10]]);
  assert.equal(nodeNear(graph,5,0)?.degree,4);
  assert.equal(nodeNear(graph,-5,0)?.degree,4);
});

test("mapped Chicago keeps no same-level street crossing without a junction",()=>{
  const loop=cityArea(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),0);
  const graph=streetGraph(loop);
  const limited=new Set(["motorway","motorway_link"]);
  const level=e=>e.kind==="road"&&!e.bridge&&!e.tunnel&&!limited.has(e.class);
  const segments=graph.edges.filter(level).flatMap(e=>e.points.slice(1).map((q,k)=>({e,p:e.points[k],q})));
  const cut=(a,b)=>{
    const rx=a.q[0]-a.p[0],rz=a.q[1]-a.p[1],sx=b.q[0]-b.p[0],sz=b.q[1]-b.p[1],d=rx*sz-rz*sx;
    if(!d)return false;
    const ox=b.p[0]-a.p[0],oz=b.p[1]-a.p[1],t=(ox*sz-oz*sx)/d,u=(ox*rz-oz*rx)/d;
    const ra=Math.hypot(rx,rz),rb=Math.hypot(sx,sz),gap=.01;
    return t*ra>gap&&(1-t)*ra>gap&&u*rb>gap&&(1-u)*rb>gap;
  };
  const cells=new Map(),size=8,span=(a,b)=>[Math.floor(Math.min(a,b)/size),Math.floor(Math.max(a,b)/size)];
  segments.forEach((s,i)=>{
    const [i0,i1]=span(s.p[0],s.q[0]),[j0,j1]=span(s.p[1],s.q[1]);
    for(let ci=i0;ci<=i1;ci++)for(let cj=j0;cj<=j1;cj++){
      const key=ci+":"+cj;
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(i);
    }
  });
  const open=new Set();
  for(const list of cells.values())for(const i of list)for(const j of list){
    const a=segments[i],b=segments[j];
    if(j<=i||a.e.id===b.e.id||a.e.layer!==b.e.layer||a.e.deck!==b.e.deck)continue;
    if(cut(a,b))open.add(a.e.name+" × "+b.e.name);
  }
  assert.deepEqual([...open].slice(0,5),[]);
  const corner=graph.nodes.filter(n=>Math.hypot(n.x+243.7,n.z-100.4)<1.5).sort((a,b)=>b.degree-a.degree)[0];
  assert.ok(corner?.degree>=4,"South Clark × West Van Buren has degree "+corner?.degree);
});
