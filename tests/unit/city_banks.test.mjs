import test from "node:test";
import assert from "node:assert/strict";
import * as layer from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const dm=v=>Math.round(v*10);
const line=(...points)=>points.map(([x,z])=>[dm(cx+x),dm(cz+z)]).flatMap(([x,z],i,all)=>i?[x-all[i-1][0],z-all[i-1][1]]:[x,z]);
const ring=(...points)=>[line(...points)];
const empty={buildings:[],parts:[],roads:[],paths:[],rail:[],water:[],waterways:[],green:[],surfaces:[],land:[],rows:[],trees:[],landmarks:[],places:[],stations:[]};
const track=[
  {id:"w1",c:"rail",g:line([-400,0],[-20,0])},
  {id:"w2",c:"rail",e:1,b:1,l:1,y:5,g:line([-20,0],[20,0])},
  {id:"w3",c:"rail",g:line([20,0],[400,0])}];
const under={id:"w10",c:"residential",w:10,g:line([0,-60],[0,60])};
const level={id:"w11",c:"residential",w:8,g:line([100,-60],[100,60])};
const beside={id:"w20",h:12,g:ring([40,-5],[70,-5],[70,-25],[40,-25])};

function areaOf(parts){
  return layer.cityArea({...base,areas:[{...first,...empty,...parts},...base.areas.slice(1)]},0);
}

const abutment={id:"w12",c:"footway",w:3,g:line([20,-40],[20,0],[20,40])};
const tram=[{id:"w30",c:"tram",g:line([-300,0],[-20,0])},{id:"w31",c:"tram",e:1,b:1,l:1,y:5,g:line([-20,0],[20,0])},{id:"w32",c:"tram",g:line([20,0],[300,0])}];
const edge=areaOf({rail:track,roads:[under],paths:[abutment]}),trams=areaOf({rail:tram,roads:[under]});
const short=areaOf({rail:track,roads:[under]}),crossed=areaOf({rail:track,roads:[under,level]}),built=areaOf({rail:track,roads:[under],buildings:[beside]});
const s=short.scale,cxW=cx*s,czW=cz*s;
const at=x=>[cxW+x*s,czW];

function heightOn(ways,[x,z]){
  let best=Infinity,value=null;
  for(const w of ways)for(let i=1;i<w.line.length;i++){
    const [px,pz]=w.line[i-1],[qx,qz]=w.line[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz;
    const t=l2>0?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0,gap=Math.hypot(px+dx*t-x,pz+dz*t-z);
    if(gap<best){best=gap;value=w.ys[i-1]+(w.ys[i]-w.ys[i-1])*t;}
  }
  return best<1e-6+.01*s?value:null;
}

function railAt(area,x){
  return heightOn([...layer.elevatedRail(area),...(layer.groundRail?.(area)??[])],at(x));
}

function grades(ways){
  return ways.flatMap(w=>w.line.slice(1).map((q,i)=>{
    const p=w.line[i],length=Math.hypot(q[0]-p[0],q[1]-p[1]);
    return {id:w.id,from:p,to:q,grade:length>1e-9?Math.abs(w.ys[i+1]-w.ys[i])/length:0};
  }));
}

test("a short bridge between two ground ends clears the street under it by 5.5 m across its width",()=>{
  for(const x of [-5,-2.5,0,2.5,5]){
    const h=railAt(short,x);
    assert.ok(h!==null&&h/s>=5.5-1e-6,"deck "+(h===null?"missing":(h/s).toFixed(2)+" m")+" at "+x+" m over the street");
  }
  const ground=layer.groundRail?.(short);
  assert.ok(ground,"ground rail heights are exported");
  for(const end of [-20,20])assert.ok(Math.abs(railAt(short,end)-heightOn(ground,at(end)))<1e-9,"the bridge end at "+end+" m stands on the embankment top");
  assert.ok(grades([...layer.elevatedRail(short),...ground]).every(g=>g.grade<=.04+1e-9),"no grade above 4% where nothing forces it");
  assert.equal(heightOn(ground,at(-400)),0);
  assert.equal(heightOn(ground,at(400)),0);
});

test("a level crossing 100 m from a bridge stays at 0 while the bridge clears its street, and the steep stretch between them is reported",()=>{
  for(const x of [96,100,104])assert.ok(Math.abs(railAt(crossed,x))<1e-9,"rail at "+x+" m is at street level: "+(railAt(crossed,x)/s).toFixed(2)+" m");
  for(const x of [-5,0,5])assert.ok(railAt(crossed,x)/s>=5.5-1e-6,"deck at "+x+" m clears 5.5 m");
  const steep=layer.railSteep?.(crossed);
  assert.ok(Array.isArray(steep),"steep stretches are reported");
  const over=grades([...layer.elevatedRail(crossed),...layer.groundRail(crossed)]).filter(g=>g.grade>.04+1e-9);
  assert.ok(over.length>0,"the stretch between the pins is steeper than 4%");
  assert.ok(over.every(g=>Math.min(g.from[0],g.to[0])>=cxW-1e-6&&Math.max(g.from[0],g.to[0])<=cxW+100*s+1e-6),"only the stretch between the bridge and the crossing exceeds 4%");
  assert.equal(steep.length,1);
  const worst=Math.max(...over.map(g=>g.grade));
  assert.ok(Math.abs(steep[0].grade-worst)<1e-9,"the reported grade is the steepest segment's");
  assert.ok(steep[0].grade>.04&&steep[0].grade<.08,"grade "+steep[0].grade.toFixed(4));
});

test("an embankment beside a building is retained by a wall on that side and slopes on the open side",()=>{
  const banks=layer.railBanks?.(built);
  assert.ok(Array.isArray(banks)&&banks.length>0,"embankments are built");
  const sides=banks.flatMap(b=>b.line.slice(1).map((q,i)=>({p:b.line[i],q,left:b.sides[i][0],right:b.sides[i][1],h:Math.max(b.ys[i],b.ys[i+1])})));
  const nearBuilding=sides.filter(e=>e.h>0&&Math.max(e.p[0],e.q[0])>cxW+40*s&&Math.min(e.p[0],e.q[0])<cxW+70*s);
  assert.ok(nearBuilding.length>0,"the embankment reaches the building's stretch");
  for(const e of nearBuilding){
    const north=(e.q[0]-e.p[0])>0?e.left:e.right,south=(e.q[0]-e.p[0])>0?e.right:e.left;
    assert.equal(north,"wall");
    assert.equal(south,"slope");
  }
  const rings=built.buildings.flatMap(b=>b.rings);
  for(const b of banks)for(const foot of b.footprint)
    assert.ok(!rings.some(r=>r.some(([x,z])=>layer.insideRings([foot],x,z))),"no footprint covers a building corner");
});

const railLayer=r=>r.l>0?r.l:r.b?1:0;

function crossing(p,q,a,b){
  const dx=q[0]-p[0],dz=q[1]-p[1],ex=b[0]-a[0],ez=b[1]-a[1],den=dx*ez-dz*ex;
  if(Math.abs(den)<1e-12)return null;
  const t=((a[0]-p[0])*ez-(a[1]-p[1])*ex)/den,u=((a[0]-p[0])*dz-(a[1]-p[1])*dx)/den;
  return t>=0&&t<=1&&u>=0&&u<=1?u:null;
}

test("no street edge passes through rail: under raised rail it clears 5.5 m, and across ground rail the rail is at 0",()=>{
  for(const area of [short,crossed,built]){
    const graph=layer.streetGraph(area),ground=layer.groundRail?.(area)??area.rail.filter(r=>!r.e&&!r.t).map(r=>({...r,ys:r.line.map(()=>0)}));
    const surface=layer.bankSurface?.(area)??(()=>0);
    let through=0,low=0,raisedLevel=0;
    for(const e of graph.edges)for(let i=1;i<e.points.length;i++){
      const p=e.points[i-1],q=e.points[i],length=Math.hypot(q[0]-p[0],q[1]-p[1]);
      for(let d=0;d<=length;d+=.25*s){
        const k=d/Math.max(length,1e-9);
        if(surface(p[0]+(q[0]-p[0])*k,p[1]+(q[1]-p[1])*k)>1e-3*s)through++;
      }
      for(const r of layer.elevatedRail(area))for(let j=1;j<r.line.length;j++){
        const u=crossing(p,q,r.line[j-1],r.line[j]);
        if(u===null||e.tunnel||(e.layer??0)>=railLayer(r))continue;
        if(r.ys[j-1]+(r.ys[j]-r.ys[j-1])*u<5.5*s-1e-6)low++;
      }
      for(const r of ground)for(let j=1;j<r.line.length;j++){
        const u=crossing(p,q,r.line[j-1],r.line[j]);
        if(u===null||e.tunnel)continue;
        const h=r.ys[j-1]+(r.ys[j]-r.ys[j-1])*u;
        if(r.open?.[j-1]?h<5.5*s-1e-6:h>1e-9)raisedLevel++;
      }
    }
    assert.equal(through,0,"street samples inside an embankment above 0");
    assert.equal(low,0,"streets passing under raised rail with less than 5.5 m");
    assert.equal(raisedLevel,0,"streets crossing ground rail above street level");
  }
});

test("a path crossing at the bridge's end node passes under deck, not through an embankment",()=>{
  for(const x of [18.5,20,21.5]){
    const h=railAt(edge,x);
    assert.ok(h!==null&&h/s>=5.5-1e-6,"rail "+(h===null?"missing":(h/s).toFixed(2)+" m")+" at "+x+" m over the path");
  }
  const surface=layer.bankSurface(edge);
  for(let z=-40;z<=40;z+=.5)assert.ok(surface(cxW+20*s,czW+z*s)<=1e-3*s,"embankment over the path at "+z+" m");
});

test("a tram mapped on a bridge stays on its street rather than climbing over the road it shares",()=>{
  assert.equal(layer.elevatedRail(trams).length,0);
  for(const x of [-20,0,20])assert.equal(railAt(trams,x),0);
  assert.equal(layer.railBanks(trams).length,0);
});
