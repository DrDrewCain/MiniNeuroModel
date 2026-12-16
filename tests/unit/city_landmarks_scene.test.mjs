import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {drawnSolids,insideRings} from "../../scripts/city_layer.js";
import {landmarksFor,LANDMARK_COVER} from "../../scripts/city_landmarks.js";
import {readCity} from "./city_file.mjs";

const SLUG="chicago-downtown",layer=readCity(SLUG);
const models=new URL("../../assets/models/",import.meta.url);
const manifest=JSON.parse(readFileSync(new URL("manifest.json",models)));
const entry=name=>manifest.models.find(m=>m.name===name);
const modelFile=path=>{try{return JSON.parse(readFileSync(new URL(path,models)));}catch{return null;}};
const served={held:null};

globalThis.fetch=async url=>{
  const path=String(url);
  if(path.startsWith("/city/"))return {ok:true,status:200,json:async()=>layer};
  if(served.held)await served.held;
  const found=path.startsWith("/models/")?modelFile(path.slice("/models/".length)):null;
  return found?{ok:true,status:200,json:async()=>found}:{ok:false,status:404,json:async()=>null};
};

const site=await loadCitySite({city:{slug:SLUG,area:0},seed:7,label:SLUG},manifest),city=site.city,s=city.scale;
const ledger=landmarksFor(SLUG);
const byName=new Map(city.placed.map(p=>[p.name,p]));
const GREY=.3,BESIDE=new Set(["w1278678876","w1278678879","w1278678888","w1278678889"]);

function metresFromCentre(lat,lon){
  const [lat0,lon0]=layer.areas[0].center,phi=lat0*Math.PI/180;
  const ky=111132.954-559.822*Math.cos(2*phi)+1.175*Math.cos(4*phi),kx=111412.84*Math.cos(phi)-93.5*Math.cos(3*phi)+.118*Math.cos(5*phi);
  return [(lon-lon0)*kx,-(lat-lat0)*ky];
}

function ccw(yawDegrees,x,z){
  const a=yawDegrees*Math.PI/180;
  return [x*Math.cos(a)+z*Math.sin(a),z*Math.cos(a)-x*Math.sin(a)];
}

function footprintOf(l){
  const [ox,oz]=metresFromCentre(...l.at),out=[];
  const add=(name,[dx,,dz],shift=[0,0])=>{
    const data=modelFile(entry(name).file),p=data.position,idx=data.index;
    const at=i=>{const [x,z]=ccw(l.yaw,p[i*3]+dx+shift[0],p[i*3+2]+dz+shift[1]);return [ox+x,oz+z];};
    for(let k=0;k<idx.length;k+=3){
      const t=[at(idx[k]),at(idx[k+1]),at(idx[k+2])];
      if(Math.abs((t[1][0]-t[0][0])*(t[2][1]-t[0][1])-(t[2][0]-t[0][0])*(t[1][1]-t[0][1]))>1e-9)out.push(t);
    }
  };
  add(l.model,[0,0,0]);
  for(const d of l.dress??[]){
    if(!d.ring){add(d.model,d.offset);continue;}
    for(let k=0;k<d.ring.count;k++)add(d.model,d.offset,[0,d.ring.radius*Math.cos(2*Math.PI*k/d.ring.count)]);
  }
  return bucket(out);
}

function bucket(list,cell=2){
  const cells=new Map(),xs=list.flat().map(p=>p[0]),zs=list.flat().map(p=>p[1]);
  for(const t of list){
    const tx=t.map(p=>p[0]),tz=t.map(p=>p[1]);
    for(let i=Math.floor(Math.min(...tx)/cell);i<=Math.floor(Math.max(...tx)/cell);i++)for(let j=Math.floor(Math.min(...tz)/cell);j<=Math.floor(Math.max(...tz)/cell);j++){
      const key=i+":"+j;
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(t);
    }
  }
  const box=[Math.min(...xs),Math.max(...xs),Math.min(...zs),Math.max(...zs)];
  return {box,has:(x,z)=>(cells.get(Math.floor(x/cell)+":"+Math.floor(z/cell))??[]).some(t=>insideTriangle(t,x,z))};
}

function insideTriangle([[ax,az],[bx,bz],[cx,cz]],x,z){
  const d1=(x-bx)*(az-bz)-(ax-bx)*(z-bz),d2=(x-cx)*(bz-cz)-(bx-cx)*(z-cz),d3=(x-ax)*(cz-az)-(cx-ax)*(z-az);
  return !((d1<0||d2<0||d3<0)&&(d1>0||d2>0||d3>0));
}

function ringArea(ring){
  let total=0;
  for(let i=0;i<ring.length;i++){const [ax,az]=ring[i],[bx,bz]=ring[(i+1)%ring.length];total+=ax*bz-bx*az;}
  return Math.abs(total)/2;
}

function coverOf(rings,foot){
  const metres=rings.map(r=>r.map(([x,z])=>[x/s,z/s])),xs=metres[0].map(p=>p[0]),zs=metres[0].map(p=>p[1]);
  if(Math.max(...xs)<foot.box[0]||Math.min(...xs)>foot.box[1]||Math.max(...zs)<foot.box[2]||Math.min(...zs)>foot.box[3])return 0;
  const step=Math.max(.25,Math.sqrt(ringArea(metres[0]))/24);
  let inside=0,under=0;
  for(let x=Math.min(...xs)+step/2;x<Math.max(...xs);x+=step)for(let z=Math.min(...zs)+step/2;z<Math.max(...zs);z+=step){
    if(!insideRings(metres,x,z))continue;
    inside++;
    if(foot.has(x,z))under++;
  }
  return inside?under/inside:0;
}

const feet=new Map(ledger.map(l=>[l.name,footprintOf(l)]));
const solidsById=new Map([...city.buildings,...city.parts,...city.water,...city.surfaces].map(f=>[f.id,f]));

test("every ledger landmark is placed within 3 m of its ledger position, at its yaw, with its deck at street level",()=>{
  assert.equal(city.placed.length,ledger.length);
  for(const l of ledger){
    const p=byName.get(l.name),[x,z]=metresFromCentre(...l.at);
    assert.ok(p,l.name);
    assert.equal(p.model,l.model);
    assert.ok(Math.hypot(p.x/s-x,p.z/s-z)<=3,l.name+" is "+Math.hypot(p.x/s-x,p.z/s-z).toFixed(2)+" m off");
    assert.ok(Math.abs(p.yaw-l.yaw*Math.PI/180)<1e-9,l.name);
    assert.ok(Math.abs(p.y+(l.deck??0)*s)<1e-9,l.name);
  }
  const bridge=byName.get("DuSable Bridge");
  for(const id of ["w509026425","w751165455","w751165456","w751165457"]){
    const ring=solidsById.get(id).rings[0],cx=ring.reduce((t,p)=>t+p[0],0)/ring.length,cz=ring.reduce((t,p)=>t+p[1],0)/ring.length;
    assert.ok(bridge.solids.some(b=>b.h>10*s&&insideRings(b.rings,cx,cz)),"bridgehouse "+id+" stands in a bridge tower");
  }
  const south=bridge.dress.find(d=>d.model==="chicago_bascule_leaf_south");
  assert.ok(south.x<bridge.x-5*s&&south.z>bridge.z+38*s,"the south leaf swings west of south on a clockwise bridge");
  assert.equal(byName.get("Centennial Wheel").dress.find(d=>d.ring)?.ring.count,42);
});

test("each landmark stands in a collision solid built from its model, deck subtracted",()=>{
  const willis=byName.get("Willis Tower"),bean=byName.get("Cloud Gate"),bridge=byName.get("DuSable Bridge");
  assert.ok(Math.abs(city.roofAt(willis.x,willis.z,40*s)/s-entry("chicago_willis_tower").collision.height)<1.5);
  assert.ok(Math.abs(city.roofAt(bean.x,bean.z,.5*s)/s-entry("chicago_cloud_gate").collision.height)<1);
  const towers=Math.max(...bridge.solids.map(b=>b.h))/s;
  assert.ok(Math.abs(towers-(entry("chicago_bascule_bridge").collision.height-8.6))<.5,"bridge towers top out at "+towers.toFixed(1)+" m");
  for(const p of city.placed){
    assert.ok(p.solids.length>0,p.name);
    assert.ok(p.solids.every(r=>r.rings[0].length===4&&r.h>0),p.name);
  }
  const wheel=byName.get("Centennial Wheel");
  assert.ok(Math.abs(Math.max(...wheel.solids.map(b=>b.h))/s-63)<.05,"the wheel stands 63 m tall");
  assert.ok(city.roofAt(wheel.x,wheel.z,.5*s)/s>60);
  assert.ok(city.roofAt(bridge.x,bridge.z,.5*s)>0,"the leaves meeting mid-river are solid");
  const [dx,dz]=ccw(1.1,-29,-29);
  assert.ok(Math.abs(city.roofAt(willis.x+dx*s,willis.z+dz*s,.5*s)/s-201.1)<1.5,"the setback reads at the model's 201 m, not the map's 442 m");
});

test("nothing mapped is drawn under a landmark, and what stands beside one stays",()=>{
  assert.deepEqual([...city.hidden].sort(),[...new Set(ledger.flatMap(l=>l.hides))].sort());
  const {outlines,parts}=drawnSolids(city,city.hidden);
  const drawn=[...outlines,...parts,...city.water.filter(w=>!city.hidden.has(w.id))];
  for(const l of ledger){
    const foot=feet.get(l.name);
    for(const f of drawn){
      const cover=coverOf(f.rings,foot);
      assert.ok(cover<LANDMARK_COVER,f.id+" "+(f.n??"")+" is "+(cover*100).toFixed(0)+"% under "+l.name);
    }
    for(const id of l.hides){
      const f=solidsById.get(id);
      assert.ok(f,id);
      assert.ok(BESIDE.has(id)||coverOf(f.rings,foot)>=GREY,id+" is hidden but hardly under "+l.name);
    }
  }
  const kept=new Set(drawn.map(f=>f.id));
  for(const id of ["w1178212995","w1178226264","w685519266","w150407241","w751499070","w542934108","w763100743","w753631586","w95486968","w685493610"])
    assert.ok(kept.has(id),id+" stands beside a landmark and must stay drawn");
});

test("no building or pool mesh is drawn over a landmark's centre",()=>{
  const root=new T.Group(),release=city.build(T,root);
  try{
    const crossing=(name,x,z)=>{
      let hit=0;
      root.traverse(o=>{
        if(!o.isMesh||o.isInstancedMesh||!name.test(o.name))return;
        const p=o.geometry.getAttribute("position");
        for(let k=0;k<p.count;k+=3){
          const tri=[0,1,2].map(j=>[p.getX(k+j),p.getZ(k+j)]);
          if(insideRings([tri],x,z)&&[0,1,2].some(j=>p.getY(k+j)>1e-6))hit++;
        }
      });
      return hit;
    };
    for(const name of ["Willis Tower","Marina City west tower","Chicago Board of Trade Building","Navy Pier","Crown Fountain north tower"]){
      const p=byName.get(name);
      assert.equal(crossing(/^City buildings/,p.x,p.z),0,name);
    }
    const flatAt=(x,z)=>{
      let hit=0;
      root.traverse(o=>{
        if(o.name!=="City water")return;
        const p=o.geometry.getAttribute("position");
        for(let k=0;k<p.count;k+=3)if(insideRings([[0,1,2].map(j=>[p.getX(k+j),p.getZ(k+j)])],x,z))hit++;
      });
      return hit;
    };
    for(const id of ["w561821879","w762937609","w762937610","w762937611"]){
      const ring=solidsById.get(id).rings[0],[x,z]=ring.reduce(([a,b],p)=>[a+p[0]/ring.length,b+p[1]/ring.length],[0,0]);
      assert.equal(flatAt(x,z),0,id);
    }
  }finally{release();}
});

test("a bridge model carries its own deck: no mapped ground, park, plaza, street or path is drawn level with it, and the avenue resumes beyond it",()=>{
  const bridge=byName.get("DuSable Bridge");
  assert.ok(bridge.deck?.ring.length===4);
  const [ax,az]=bridge.deck.across;
  assert.ok(Math.abs(Math.hypot(ax,az)-1)<1e-9&&Math.abs(ax*Math.sin(bridge.yaw)+az*Math.cos(bridge.yaw))<1e-9,"across is square to the span");
  assert.ok(city.hidden.has("w548266139"));
  const root=new T.Group(),release=city.build(T,root);
  try{
    const at=(d,c=0)=>{const [dx,dz]=ccw(bridge.yaw*180/Math.PI,c,d);return [bridge.x+dx*s,bridge.z+dz*s];};
    const along=[-54,-45,-30,-15,0,15,30,45,54].flatMap(d=>[-13,-7,0,7,13].map(c=>at(d,c))),beyond=[-75,-55.8,55.8,75].map(d=>at(d,-5));
    assert.ok(along.every(([x,z])=>insideRings([bridge.deck.ring],x,z)));
    assert.ok([-15,15].every(c=>!insideRings([bridge.deck.ring],...at(0,c))),"the deck is the roadway, not the bridgehouses beside it");
    const level=new Map();
    const resumed=new Set();
    root.traverse(o=>{
      if(!o.isMesh||o.isInstancedMesh||!/^City (ground|parks|plazas and piers|streets|paths|rail beds|rails|bridge decks)$/.test(o.name))return;
      const p=o.geometry.getAttribute("position");
      for(let k=0;k<p.count;k+=3){
        const tri=[0,1,2].map(j=>[p.getX(k+j),p.getZ(k+j)]),y=Math.max(p.getY(k),p.getY(k+1),p.getY(k+2));
        for(const [x,z] of along)if(y>-.5*s&&insideRings([tri],x,z))level.set(o.name,(level.get(o.name)??0)+1);
        if(o.name==="City streets")beyond.forEach(([x,z],i)=>{if(y>-.5*s&&insideRings([tri],x,z))resumed.add(i);});
      }
    });
    assert.deepEqual([...level],[],"drawn on the bridge deck");
    assert.equal(resumed.size,beyond.length,"Michigan Avenue meets both ends of the deck and runs on beyond them");
  }finally{release();}
});

test("kerbs stop where the bridge model's deck begins and carry on off its ends",async()=>{
  const bridge=byName.get("DuSable Bridge"),[ux,uz]=bridge.deck.across;
  const local=(x,z)=>[((x-bridge.x)*ux+(z-bridge.z)*uz)/s,((x-bridge.x)*-uz+(z-bridge.z)*ux)/s];
  const root=new T.Group(),release=city.build(T,root);
  try{
    for(let k=0;k<60;k++){city.focus([{x:bridge.x,y:3,z:bridge.z}]);await new Promise(r=>setTimeout(r,14));}
    let on=0,off=0;
    root.traverse(o=>{
      if(!o.isMesh||!o.name.startsWith("City kerbs and tree pits"))return;
      const p=o.geometry.getAttribute("position");
      for(let k=0;k<p.count;k++){
        const [c,d]=local(p.getX(k),p.getZ(k));
        if(Math.abs(c)<12.8&&Math.abs(d)<54.3)on++;
        if(Math.abs(c)<12&&Math.abs(d)>57&&Math.abs(d)<90)off++;
      }
    });
    assert.equal(on,0,"kerbs drawn on the bridge deck");
    assert.ok(off>0,"kerbs run on along Michigan Avenue off both ends");
  }finally{release();}
});

test("the landmark models load near and far, stand at their placements with their dress, and are disposed on release",async()=>{
  const root=new T.Group(),release=city.build(T,root);
  let landmarks=null;
  const disposed=new Set(),made=new Set();
  try{
    assert.equal(await city.drawnLandmarks(),ledger.length);
    root.traverse(o=>{if(o.name==="City landmarks")landmarks=o;});
    assert.ok(landmarks);
    assert.equal(landmarks.children.length,ledger.length);
    for(const g of landmarks.children){
      const p=byName.get(g.name.replace(/^Landmark /,""));
      assert.ok(p,g.name);
      g.updateMatrixWorld(true);
      const at=new T.Vector3().setFromMatrixPosition(g.matrixWorld);
      assert.ok(Math.hypot(at.x-p.x,at.y-p.y,at.z-p.z)<1e-9,g.name);
      assert.ok(Math.abs(g.rotation.y-p.yaw)<1e-12&&Math.abs(g.scale.x-s)<1e-12,g.name);
      const parts=g.children.filter(c=>c.isLOD);
      assert.equal(parts.length,1+p.dress.length,g.name);
      for(const lod of parts){
        const model=lod.name.replace(/^Landmark part /,"");
        assert.equal(lod.levels.length,entry(model).far?2:1,lod.name);
        assert.ok(lod.levels.every(l=>l.object.isMesh),lod.name);
        if(lod.levels.length===2)assert.ok(lod.levels[1].distance>=400*s,lod.name);
      }
    }
    const bridge=landmarks.children.find(g=>g.name==="Landmark DuSable Bridge"),leaf=bridge.children.find(c=>c.name.endsWith("chicago_bascule_leaf_south"));
    leaf.updateMatrixWorld(true);
    const leafAt=new T.Vector3().setFromMatrixPosition(leaf.matrixWorld),south=byName.get("DuSable Bridge").dress.find(d=>d.model==="chicago_bascule_leaf_south");
    assert.ok(Math.hypot(leafAt.x-south.x,leafAt.y-south.y,leafAt.z-south.z)<1e-6);
    let gondolas=null;
    landmarks.traverse(o=>{if(o.isInstancedMesh&&o.name.includes("chicago_centennial_gondola near"))gondolas=o;});
    assert.equal(gondolas?.count,42);
    const hung=Array.from({length:42},(_,k)=>{const m=new T.Matrix4();gondolas.getMatrixAt(k,m);return new T.Vector3().setFromMatrixPosition(m);});
    assert.ok(hung.every(v=>Math.abs(v.x)<1e-9&&Math.abs(Math.hypot(v.y,v.z)-28)<1e-6),"every gondola hangs on the 28 m ring in the wheel's plane");
    assert.equal(new Set(hung.map(v=>v.y.toFixed(3)+":"+v.z.toFixed(3))).size,42);
    landmarks.traverse(o=>{
      if(!o.isMesh)return;
      for(const thing of [o.geometry,...[].concat(o.material)]){
        if(made.has(thing))continue;
        made.add(thing);
        thing.addEventListener("dispose",()=>disposed.add(thing));
      }
    });
  }finally{release();}
  assert.equal(landmarks.parent,null);
  assert.ok(made.size>ledger.length);
  assert.equal(disposed.size,made.size);
});

test("a city released before its landmark models arrive adds nothing and leaks nothing",async()=>{
  let open;
  served.held=new Promise(resolve=>{open=resolve;});
  const root=new T.Group(),release=city.build(T,root);
  const pending=city.drawnLandmarks();
  release();
  open();
  served.held=null;
  assert.equal(await pending,0);
  let found=false;
  root.traverse(o=>{if(o.name==="City landmarks")found=true;});
  assert.equal(found,false);
  assert.equal(root.children.length,0);
});

test("without the model manifest the city keeps its mapped outlines and places nothing",async()=>{
  const bare=(await loadCitySite({city:{slug:SLUG,area:0},seed:7,label:SLUG},null)).city;
  assert.equal(bare.placed.length,0);
  assert.equal(bare.hidden.size,0);
  assert.equal(await bare.drawnLandmarks(),0);
});
