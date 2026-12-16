import test from "node:test";
import assert from "node:assert/strict";
import * as layer from "../../scripts/city_layer.js";
import {railLanes} from "../../scripts/city_motion.js";
import {readCity} from "./city_file.mjs";

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const dm=v=>Math.round(v*10);
const line=(...points)=>points.map(([x,z])=>[dm(cx+x),dm(cz+z)]).flatMap(([x,z],i,all)=>i?[x-all[i-1][0],z-all[i-1][1]]:[x,z]);
const empty={buildings:[],parts:[],roads:[],paths:[],rail:[],water:[],waterways:[],green:[],surfaces:[],land:[],rows:[],trees:[],landmarks:[],places:[],stations:[]};
const areaOf=parts=>layer.cityArea({...base,areas:[{...first,...empty,...parts},...base.areas.slice(1)]},0);

const track=[
  {id:"w1",c:"rail",g:line([-400,0],[-20,0])},
  {id:"w2",c:"rail",e:1,b:1,l:1,y:5,g:line([-20,0],[20,0])},
  {id:"w3",c:"rail",g:line([20,0],[400,0])}];
const under={id:"w10",c:"residential",w:10,g:line([0,-60],[0,60])};
const levelAt=x=>({id:"w11",c:"residential",w:8,g:line([x,-60],[x,60])});
const tight=areaOf({rail:track,roads:[under,levelAt(40)]}),roomy=areaOf({rail:track,roads:[under,levelAt(70)]});
const portal=areaOf({rail:[{id:"w60",c:"subway",t:1,g:line([-300,0],[-40,0])},{id:"w61",c:"subway",g:line([-40,0],[-20,0])},{id:"w62",c:"subway",e:1,b:1,l:1,y:5,g:line([-20,0],[300,0])}],roads:[under]});
const s=tight.scale,cxW=cx*s,czW=cz*s;

function heightOn(ways,[x,z]){
  let best=Infinity,value=null;
  for(const w of ways)for(let i=1;i<w.line.length;i++){
    const [px,pz]=w.line[i-1],[qx,qz]=w.line[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz;
    const t=l2>0?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0,gap=Math.hypot(px+dx*t-x,pz+dz*t-z);
    if(gap<best){best=gap;value=w.ys[i-1]+(w.ys[i]-w.ys[i-1])*t;}
  }
  return best<1e-6+.01*s?value:null;
}
const railAt=(area,x)=>heightOn([...layer.elevatedRail(area),...layer.groundRail(area)],[cxW+x*s,czW]);

function steepest(ways){
  let worst=0;
  for(const w of ways)for(let i=1;i<w.line.length;i++){
    const l=Math.hypot(w.line[i][0]-w.line[i-1][0],w.line[i][1]-w.line[i-1][1]);
    if(l>1e-9)worst=Math.max(worst,Math.abs(w.ys[i]-w.ys[i-1])/l);
  }
  return worst;
}

test("when a street under a bridge cannot be cleared within 8%, its clearance drops to 4.5 m before the slope steepens",()=>{
  assert.ok(steepest([...layer.elevatedRail(roomy),...layer.groundRail(roomy)])<=.08+1e-9,"steepest "+(steepest([...layer.elevatedRail(roomy),...layer.groundRail(roomy)])*100).toFixed(1)+"%");
  const h=railAt(roomy,0)/s;
  assert.ok(h>=4.5-1e-6&&h<5.5-1e-6,"deck over the street "+h.toFixed(2)+" m");
  assert.deepEqual(layer.railYields(roomy).map(y=>[y.street,y.rail,y.to]),[["w10","w2",4.5]]);
});

test("when even 4.5 m needs more than 8%, that street becomes a level crossing with the rail flat through it",()=>{
  assert.ok(steepest([...layer.elevatedRail(tight),...layer.groundRail(tight)])<=.08+1e-9,"steepest "+(steepest([...layer.elevatedRail(tight),...layer.groundRail(tight)])*100).toFixed(1)+"%");
  for(const x of [-5,0,5])assert.ok(Math.abs(railAt(tight,x))<1e-6,"rail "+(railAt(tight,x)/s).toFixed(2)+" m at "+x+" m");
  assert.deepEqual(layer.railYields(tight).map(y=>[y.street,y.rail,y.to]),[["w10","w2",0]]);
  assert.equal(layer.railCounts(tight).yieldedLevel,1);
});

test("a train leaving a subway portal climbs under 6% because the climb starts inside the tunnel",()=>{
  const lanes=railLanes(portal);
  assert.ok(lanes.length>0);
  for(const lane of lanes)for(let i=1;i<lane.points.length;i++){
    const l=Math.hypot(lane.points[i][0]-lane.points[i-1][0],lane.points[i][1]-lane.points[i-1][1]);
    if(l>1e-9)assert.ok(Math.abs(lane.ys[i]-lane.ys[i-1])/l<=.06+1e-9,"train grade "+(Math.abs(lane.ys[i]-lane.ys[i-1])/l*100).toFixed(1)+"%");
  }
  assert.ok(steepest([...layer.elevatedRail(portal),...layer.groundRail(portal)])<=.06+1e-9);
  assert.ok(railAt(portal,0)/s>=5.5-1e-6,"deck over the street "+(railAt(portal,0)/s).toFixed(2)+" m");
  assert.ok(railAt(portal,-40)>0,"the track leaves the portal already climbing");
  assert.deepEqual(layer.railPortals(portal).map(p=>p.rail),["w61"]);
});

const viaduct=areaOf({rail:[
  {id:"w1",c:"rail",g:line([-400,0],[-20,0])},
  {id:"w2",c:"rail",e:1,b:1,l:1,y:5,g:line([-20,0],[200,0])},
  {id:"w3",c:"rail",g:line([200,0],[400,0])}],
  roads:[under,{id:"w11",c:"residential",w:8,g:line([-50,-60],[-50,60])},{id:"w12",c:"residential",w:10,g:line([100,-60],[100,60])}]});

test("beside a level crossing the low end of a viaduct stands on an embankment, and no steel deck is drawn below 1.5 m",()=>{
  assert.deepEqual(layer.railYields(viaduct).map(y=>[y.street,y.rail,y.to]),[["w10","w2",0]]);
  const least=layer.DECK_LEAST_M*s,low=layer.railBanks(viaduct).filter(b=>b.id==="w2");
  assert.ok(low.length>0,"no embankment carries the low end of the viaduct");
  assert.ok(low.every(b=>Math.max(...b.ys)<=least+1e-9),"embankment top "+Math.max(...low.flatMap(b=>b.ys))/s);
  const decks=layer.railDecks(viaduct);
  assert.ok(decks.some(r=>r.id==="w2"),"the viaduct keeps its deck where it is high");
  for(const r of decks)for(let i=1;i<r.line.length;i++)assert.ok(Math.max(r.ys[i-1],r.ys[i])>=least-1e-9,"steel deck at "+(Math.max(r.ys[i-1],r.ys[i])/s).toFixed(2)+" m");
  assert.ok(railAt(viaduct,100)/s>=5.5-1e-6);
});
