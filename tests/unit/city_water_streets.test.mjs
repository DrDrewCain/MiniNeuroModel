import test from "node:test";
import assert from "node:assert/strict";
import {loadCitySite} from "../../scripts/city_scene.js";
import {streetGraph} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

async function siteOf(slug){
  const layer=readCity(slug),fetched=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>layer});
  return loadCitySite({city:{slug,area:0},seed:7,label:slug},null).finally(()=>{globalThis.fetch=fetched;});
}

const along=([ax,az],[bx,bz])=>Array.from({length:21},(_,k)=>[ax+(bx-ax)*k/20,az+(bz-az)*k/20]);
const overSunk=(city,points)=>points.slice(1).some((q,i)=>along(points[i],q).some(([x,z])=>(city.waterAt(x,z)??0)<0));
const decked=e=>!e.tunnel&&(e.kind==="road"||e.bridge);
const keyOf=e=>e.id+":"+e.points.map(p=>p.map(v=>v.toFixed(3)).join(",")).join(";");

for(const slug of ["chicago-downtown","amsterdam"]){
  test(slug+": the street graph the ground reads offers no way over the sunk water unless a deck carries it",async()=>{
    const city=(await siteOf(slug)).city,graph=city.streets(),all=streetGraph(city);
    const floating=graph.edges.filter(e=>!decked(e)&&overSunk(city,e.points));
    assert.deepEqual(floating.map(e=>e.name??e.id),[]);
    const crossings=all.edges.filter(e=>decked(e)&&overSunk(city,e.points));
    assert.ok(crossings.length>10);
    const kept=new Set(graph.edges.map(keyOf));
    assert.deepEqual(crossings.filter(e=>!kept.has(keyOf(e))).map(e=>e.name??e.id),[]);
    for(const e of graph.edges){
      assert.equal(e.edge,graph.edges.indexOf(e));
      assert.ok(graph.nodes[e.from]&&graph.nodes[e.to]);
    }
    const degree=new Map();
    for(const e of graph.edges)for(const n of [e.from,e.to])degree.set(n,(degree.get(n)??0)+1);
    graph.nodes.forEach((n,i)=>{assert.equal(n.id,i);assert.equal(n.degree,degree.get(i));});
  });
}
