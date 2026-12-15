import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {pathRuns} from "../../scripts/city_layer.js";
import {RISER_M,RAMP_SLOPE} from "../../scripts/city_levels.js";
import {readCity} from "./city_file.mjs";

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const dm=v=>Math.round(v*10);
const line=(...points)=>points.map(([x,z])=>[dm(cx+x),dm(cz+z)]).flatMap(([x,z],i,all)=>i?[x-all[i-1][0],z-all[i-1][1]]:[x,z]);
const ring=(...points)=>[line(...points)];
const water=[{id:"w1",k:"river",g:ring([-200,0],[200,0],[200,60],[-200,60])}];
const roads=[{id:"w2",c:"residential",w:8,g:line([-200,-12],[200,-12])}];
const paths=[
  {id:"w10",c:"sidewalk",w:2,g:line([-150,-3],[-100,-3],[-40,-3],[100,-3],[120,-3],[150,-3])},
  {id:"w20",c:"footway",w:4,g:line([-140,6],[-100,6],[-40,6],[70,6],[100,6],[140,6])},
  {id:"w30",c:"footway",w:2,g:line([-100,-3],[-100,6])},
  {id:"w31",c:"footway",w:2,g:line([-40,-3],[70,6])},
  {id:"w11",c:"sidewalk",w:2,g:line([100,-3],[100,.1])},
  {id:"w32",c:"steps",w:2,g:line([100,.1],[100,6])},
  {id:"w12",c:"sidewalk",w:2,g:line([120,-3],[120,.3])},
  {id:"w40",c:"footway",w:3,b:1,g:line([160,-12],[160,72])},
  {id:"w37",c:"footway",w:2,g:line([-170,-3],[-170,1],[-120,1])},
  {id:"w45",c:"steps",w:2,r:1,g:line([-195,63],[-195,59],[-175,59])},
  {id:"w44",c:"footway",w:2,wc:1,g:line([-165,63],[-165,59],[-145,59])},
  {id:"w38",c:"steps",w:2,g:line([-135,63],[-135,59],[-85,59])},
  {id:"w43",c:"footway",w:2,k:12,g:line([-75,63],[-75,59],[-25,59])},
  {id:"w39",c:"footway",w:2,g:line([-15,63],[-15,59],[28,59])},
  {id:"w41",c:"footway",w:2,g:line([40,63],[40,59],[70,59])},
  {id:"w42",c:"footway",w:2,r:1,g:line([80,63],[80,59],[100,59])},
];
const layer={...base,areas:[{...first,water,waterways:[],roads,paths,green:[],surfaces:[],land:[],rows:[]},...base.areas.slice(1)]};

async function siteOf(source,slug){
  const fetched=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>source});
  return loadCitySite({city:{slug,area:0},seed:7,label:slug},null).finally(()=>{globalThis.fetch=fetched;});
}

const city=(await siteOf(layer,"kyiv")).city,s=city.scale,walk=-5*s,near=(a,b,e=1e-6)=>Math.abs(a-b)<=e;
const way=id=>city.paths.find(p=>p.id===id);
const runsOf=id=>pathRuns(city,way(id));
const lengthOf=points=>points.slice(1).reduce((a,q,i)=>a+Math.hypot(q[0]-points[i][0],q[1]-points[i][1]),0);
const flatAt=(run,y)=>run.grade==="level"&&run.y.length===run.points.length&&run.y.every(v=>near(v,y));

test("a path line gets its runs and heights from the map: street, walk, flight or ramp",()=>{
  assert.equal(city.world.channels.length,1);
  for(const id of ["w10","w11","w12","w40"]){
    const runs=runsOf(id);
    assert.equal(runs.length,1,id);
    assert.ok(flatAt(runs[0],0),id);
  }
  const [riverwalk]=runsOf("w20");
  assert.equal(runsOf("w20").length,1);
  assert.ok(flatAt(riverwalk,walk));
  const [top,stair]=runsOf("w30");
  assert.equal(runsOf("w30").length,2);
  assert.ok(flatAt(top,0));
  assert.ok(near(lengthOf(top.points),3*s,.02*s));
  assert.equal(stair.grade,"flight");
  assert.ok(near(stair.y[0],0)&&near(stair.y.at(-1),walk));
  const [approach,ramp]=runsOf("w31");
  assert.ok(flatAt(approach,0));
  assert.equal(ramp.grade,"ramp");
  assert.ok(near(ramp.y[0],0)&&near(ramp.y.at(-1),walk));
  assert.ok(Math.abs(walk)/lengthOf(ramp.points)<=RAMP_SLOPE);
  const steps=runsOf("w32");
  assert.equal(steps.length,1);
  assert.equal(steps[0].grade,"flight");
  assert.ok(near(steps[0].y[0],0)&&near(steps[0].y.at(-1),walk));
});

const gradedRun=id=>{const runs=runsOf(id).filter(r=>r.grade!=="level");assert.equal(runs.length,1,id);return runs[0];};
const slopeOf=run=>Math.abs(run.y.at(-1)-run.y[0])/lengthOf(run.points);

test("steps are a flight at any length, an untagged connector is a ramp up to 1:8, and mapped ramp tags win",()=>{
  assert.equal(RAMP_SLOPE,1/8);
  const expected={w38:"flight",w39:"ramp",w41:"flight",w42:"ramp",w43:"flight",w44:"ramp",w45:"ramp"};
  for(const [id,grade] of Object.entries(expected)){
    const run=gradedRun(id);
    assert.equal(run.grade,grade,id);
    assert.ok(near(run.y[0],0)&&near(run.y.at(-1),walk),id);
    assert.ok(near(run.slope,slopeOf(run),1e-9),id);
  }
  assert.ok(slopeOf(gradedRun("w38"))<.1&&slopeOf(gradedRun("w43"))<.1);
  assert.ok(slopeOf(gradedRun("w39"))>.1&&slopeOf(gradedRun("w39"))<=1/8);
  assert.ok(slopeOf(gradedRun("w41"))>1/8&&slopeOf(gradedRun("w42"))>1/8);
  for(const e of city.streets({levels:true}).edges){
    assert.equal(typeof e.slope,"number",e.id);
    assert.ok(e.grade==="level"?e.slope===0:near(e.slope,Math.abs(e.rise)/e.length,1e-9),e.id);
  }
});

test("walkers get the street-level graph until the ground reads heights; the levelled graph keeps the rest",()=>{
  const all=city.streets({levels:true}),walkers=city.streets();
  assert.ok(all.edges.some(e=>e.y.some(v=>v<0)));
  assert.ok(walkers.edges.length>0);
  assert.ok(walkers.edges.every(e=>e.y.every(v=>v===0)&&e.grade==="level"),"walkers' graph has a raised or lowered edge");
  assert.ok(walkers.nodes.every(n=>n.flight===undefined&&(n.y??0)===0));
  const level=all.edges.filter(e=>e.y.every(v=>v===0));
  assert.equal(walkers.edges.length,level.length);
  const keyOf=e=>e.id+":"+e.points.flat().join(",");
  assert.deepEqual(new Set(walkers.edges.map(keyOf)),new Set(level.map(keyOf)));
  walkers.edges.forEach((e,i)=>assert.equal(e.edge,i));
  assert.equal(city.streets(),walkers);
});

function heightOn(points,ys,x,z){
  let best=null;
  for(let i=1;i<points.length;i++){
    const [ax,az]=points[i-1],[bx,bz]=points[i],dx=bx-ax,dz=bz-az,l=dx*dx+dz*dz;
    const t=l?Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/l)):0,gap=Math.hypot(ax+dx*t-x,az+dz*t-z);
    if(!best||gap<best.gap)best={gap,y:ys[i-1]+(ys[i]-ys[i-1])*t};
  }
  return best;
}

const endY=(e,node)=>e.from===node?e.y[0]:e.y.at(-1);

test("the street graph carries the drawn heights, split where the path crosses the quay",()=>{
  const graph=city.streets({levels:true});
  for(const e of graph.edges){
    assert.equal(e.y.length,e.points.length);
    assert.ok(["level","ramp","flight"].includes(e.grade));
    assert.ok(near(e.rise,e.y.at(-1)-e.y[0]));
    if(e.kind!=="path")continue;
    const runs=pathRuns(city,way(e.id));
    e.points.forEach(([x,z],k)=>{
      const hits=runs.map(r=>heightOn(r.points,r.y,x,z)).filter(h=>h.gap<1e-6);
      assert.ok(hits.length&&hits.some(h=>near(h.y,e.y[k])),e.id);
    });
  }
  const incident=new Map();
  for(const e of graph.edges)for(const n of [e.from,e.to])incident.set(n,[...(incident.get(n)??[]),e]);
  for(const [n,list] of incident){
    assert.equal(graph.nodes[n].flight,undefined);
    for(const e of list)assert.ok(near(endY(e,n),graph.nodes[n].y),"node "+n);
  }
  const stairs=graph.edges.filter(e=>e.id==="w30");
  assert.deepEqual(stairs.map(e=>e.grade).sort(),["flight","level"]);
  const reach=allowed=>{
    const start=graph.edges.find(e=>e.id==="w10").from,seen=new Set([start]),queue=[start];
    while(queue.length){
      const n=queue.pop();
      for(const e of incident.get(n)??[]){
        if(!allowed(e))continue;
        const m=e.from===n?e.to:e.from;
        if(!seen.has(m)){seen.add(m);queue.push(m);}
      }
    }
    return graph.edges.filter(e=>e.id==="w20").some(e=>seen.has(e.from));
  };
  assert.equal(reach(e=>e.grade!=="flight"),true);
  assert.equal(reach(e=>e.grade==="level"),false);
});

function trianglesOf(root,name){
  const out=[];
  root.traverse(o=>{
    if(!o.isMesh||o.name!==name)return;
    const p=o.geometry.getAttribute("position");
    for(let k=0;k<p.count;k+=3)out.push([0,1,2].map(j=>[p.getX(k+j),p.getY(k+j),p.getZ(k+j)]));
  });
  return out;
}

function heightsAt(tris,x,z){
  const out=[];
  for(const [a,b,c] of tris){
    const d=(b[2]-c[2])*(a[0]-c[0])+(c[0]-b[0])*(a[2]-c[2]);
    if(Math.abs(d)<1e-12)continue;
    const u=((b[2]-c[2])*(x-c[0])+(c[0]-b[0])*(z-c[2]))/d,v=((c[2]-a[2])*(x-c[0])+(a[0]-c[0])*(z-c[2]))/d,w=1-u-v;
    if(u<-1e-6||v<-1e-6||w<-1e-6)continue;
    out.push(u*a[1]+v*b[1]+w*c[1]);
  }
  return out;
}

const INSIDE=1e-3;

function insideSamples(e,step){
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

test("every path edge is drawn at the height the graph gives it, flights a riser at a time",()=>{
  const root=new T.Group(),release=city.build(T,root);
  try{
    const tris=trianglesOf(root,"City paths"),riser=RISER_M*s+1e-6;
    for(const e of city.streets({levels:true}).edges.filter(e=>e.kind==="path")){
      for(const [x,z,y] of insideSamples(e,.5*s)){
        const drawn=heightsAt(tris,x,z);
        assert.ok(drawn.some(h=>Math.abs(h-y)<=(e.grade==="flight"?riser:1e-4)),e.id+" at "+x.toFixed(2)+","+z.toFixed(2)+" wants "+y.toFixed(3)+" drawn "+drawn.map(h=>h.toFixed(3)));
      }
    }
    const bend=gradedRun("w37"),[a,joint,b]=bend.points,half=way("w37").w/2;
    const unit=([x,z])=>{const l=Math.hypot(x,z);return [x/l,z/l];},[d1x,d1z]=unit([joint[0]-a[0],joint[1]-a[1]]),[d2x,d2z]=unit([b[0]-joint[0],b[1]-joint[1]]);
    const [ox,oz]=unit([d1x-d2x,d1z-d2z]),outside=heightsAt(tris,joint[0]+ox*half*1.2,joint[1]+oz*half*1.2);
    assert.equal(bend.points.length,3);
    assert.ok(outside.length&&outside.every(h=>near(h,bend.y[1],1e-4)),"outside the bend "+outside);
    const risers=trianglesOf(root,"City quays").filter(t=>t.every(([x])=>Math.abs(x-(cx-100)*s)<1.5*s)&&t.every(([,,z])=>z>cz*s-1e-6&&z<(cz+6)*s+1e-6)
      &&Math.abs(t[0][2]-t[1][2])<1e-6&&Math.abs(t[1][2]-t[2][2])<1e-6);
    assert.ok(risers.length>=2*Math.ceil(5/RISER_M),"risers "+risers.length);
  }finally{release();}
});
