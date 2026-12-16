import test from "node:test";
import assert from "node:assert/strict";
import * as layer from "../../scripts/city_layer.js";
import {bankOverlaps} from "../../scripts/city_banks.js";
import {readCity} from "./city_file.mjs";

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const dm=v=>Math.round(v*10);
const line=(...points)=>points.map(([x,z])=>[dm(cx+x),dm(cz+z)]).flatMap(([x,z],i,all)=>i?[x-all[i-1][0],z-all[i-1][1]]:[x,z]);
const ring=(...points)=>[line(...points)];
const empty={buildings:[],parts:[],roads:[],paths:[],rail:[],water:[],waterways:[],green:[],surfaces:[],land:[],rows:[],trees:[],landmarks:[],places:[],stations:[]};
const areaOf=parts=>layer.cityArea({...base,areas:[{...first,...empty,...parts},...base.areas.slice(1)]},0);

const track=[
  {id:"w1",c:"rail",g:line([-400,0],[-20,0])},
  {id:"w2",c:"rail",e:1,b:1,l:1,y:5,g:line([-20,0],[20,0])},
  {id:"w3",c:"rail",g:line([20,0],[400,0])}];
const under={id:"w10",c:"residential",w:10,g:line([0,-60],[0,60])};
const monorail=areaOf({rail:[{id:"w40",c:"monorail",e:1,b:1,l:1,y:5,g:line([-300,0],[0,0])},{id:"w41",c:"monorail",g:line([0,0],[60,0])}]});
const yielding=areaOf({
  rail:[{id:"w1",c:"rail",g:line([-400,0],[-5,0])},{id:"w2",c:"rail",e:1,b:1,l:1,y:5,g:line([-5,0],[5,0])},{id:"w3",c:"rail",g:line([5,0],[400,0])},
    {id:"w50",c:"light_rail",g:line([0,-100],[0,100])}],
  roads:[{id:"w14",c:"secondary",w:4,g:line([-9,-60],[-9,60])},{id:"w15",c:"secondary",w:4,g:line([9,-60],[9,60])}]});
const intruding={id:"w21",h:12,g:ring([40,1.5],[70,1.5],[70,20],[40,20])};
const housed=areaOf({rail:track,roads:[under],buildings:[intruding]});
const alongside={id:"w13",c:"footway",w:2,g:line([30,1.5],[90,1.5])};
const walked=areaOf({rail:track,roads:[under],paths:[alongside]});
const s=monorail.scale,cxW=cx*s,czW=cz*s;
const at=(x,z=0)=>[cxW+x*s,czW+z*s];

function heightOn(ways,[x,z]){
  let best=Infinity,value=null;
  for(const w of ways)for(let i=1;i<w.line.length;i++){
    const [px,pz]=w.line[i-1],[qx,qz]=w.line[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz;
    const t=l2>0?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0,gap=Math.hypot(px+dx*t-x,pz+dz*t-z);
    if(gap<best){best=gap;value=w.ys[i-1]+(w.ys[i]-w.ys[i-1])*t;}
  }
  return best<1e-6+.01*s?value:null;
}

const railAt=(area,x)=>heightOn([...layer.elevatedRail(area),...layer.groundRail(area)],at(x));

function insideRing(ring,[x,z]){
  let odd=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [xi,zi]=ring[i],[xj,zj]=ring[j];
    if((zi>z)!==(zj>z)&&x<(xj-xi)*(z-zi)/(zj-zi)+xi)odd=!odd;
  }
  return odd;
}

test("a monorail mapped without a bridge tag stays on its beam at deck height, with no embankment",()=>{
  assert.ok(layer.elevatedRail(monorail).some(r=>r.id==="w41"),"the untagged monorail is drawn raised");
  for(const x of [10,30,59.9])assert.ok(railAt(monorail,x)/s>=5.5,"monorail "+(railAt(monorail,x)/s).toFixed(2)+" m at "+x+" m");
  assert.equal(layer.railBanks(monorail).length,0);
  assert.equal(layer.railSteep(monorail).length,0);
});

test("a raised track crossing over another track yields to level crossings beside it instead of forming a cliff",()=>{
  for(const x of [-9,9])assert.ok(Math.abs(railAt(yielding,x))<1e-6,"rail at the level crossing "+x+" m is "+(railAt(yielding,x)/s).toFixed(2)+" m");
  const steep=layer.railSteep(yielding);
  assert.ok(steep.every(x=>x.grade<=.08),"steepest "+Math.max(0,...steep.map(x=>x.grade*100)).toFixed(1)+"%");
  assert.ok(layer.railCounts(yielding).yielded>=1,"yielded lifts "+layer.railCounts(yielding).yielded);
});

test("where a building stands inside the track's own band the raised stretch is an open span on pillars, not earth",()=>{
  assert.equal(bankOverlaps(housed,layer.railBanks(housed)).counts.buildings,0);
  const spans=layer.railSpans(housed);
  for(const x of [42,55,68]){
    const h=heightOn(spans,at(x));
    assert.ok(h!==null&&h>0,"open span at "+x+" m: "+(h===null?"none":(h/s).toFixed(2)+" m"));
  }
  const pillars=layer.railPillars(housed).filter(p=>p.kind==="span"&&p.x>=cxW+40*s&&p.x<=cxW+70*s);
  assert.ok(pillars.length>=2,"span pillars "+pillars.length);
  for(const p of pillars){
    const deck=heightOn(spans,[p.x,czW]);
    assert.ok(deck!==null&&Math.abs(p.top-(deck-.32))<1e-6,"pillar top "+(p.top/s).toFixed(2));
    assert.ok(!insideRing(housed.buildings[0].rings[0],[p.x,p.z]),"pillar inside the building");
  }
});

test("a path running inside the track's band never passes through an embankment",()=>{
  const surface=layer.bankSurface(walked);
  for(let x=30;x<=90;x+=2)assert.ok(surface(...at(x,1.5))<=.01*s,"embankment "+(surface(...at(x,1.5))/s).toFixed(2)+" m over the path at "+x+" m");
  assert.ok(heightOn(layer.railSpans(walked),at(60))>0,"the stretch beside the path is an open span");
});
