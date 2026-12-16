import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite,HEDGE_SWAP_M,HEDGE_BOX_M,HEDGE_WIDTH_M,HEDGE_STEP_M} from "../../scripts/city_scene.js";
import {HEDGE,treeParts} from "../../scripts/city_trees.js";
import {tileOf,tileKey} from "../../scripts/city_tiles.js";
import {readCity} from "./city_file.mjs";

const PAGE=readFileSync(new URL("../../scripts/world_lab.html",import.meta.url),"utf8");
const PAGE_ROWS=800,PAGE_FOV=Number(PAGE.match(/new T\.PerspectiveCamera\((\d+),/)[1]),TOKYO_HEDGE_TRIANGLES=700000;

async function siteOf(slug,layer=readCity(slug)){
  const fetched=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>layer});
  return loadCitySite({city:{slug,area:0},seed:7,label:slug},null).finally(()=>{globalThis.fetch=fetched;});
}

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const dm=v=>Math.round(v*10);
const line=(...points)=>points.map(([x,z])=>[dm(cx+x),dm(cz+z)]).flatMap(([x,z],i,all)=>i?[x-all[i-1][0],z-all[i-1][1]]:[x,z]);
const rows=[{id:"w2",k:"hedge",h:1.8,g:line([-50,30],[50,30])},{id:"w3",k:"hedge",g:line([-20,60],[10,60],[10,65])}];
const city=(await siteOf("kyiv",{...base,areas:[{...first,rows},...base.areas.slice(1)]})).city,s=city.scale;
const segmentsOf=list=>list.flatMap(r=>r.line.slice(1).map((q,i)=>Math.hypot(q[0]-r.line[i][0],q[1]-r.line[i][1])));

function instances(root,prefix){
  const out=[],m=new T.Matrix4(),at=new T.Vector3(),turn=new T.Quaternion(),size=new T.Vector3();
  root.updateMatrixWorld(true);
  root.traverse(o=>{
    if(!o.isInstancedMesh||!o.name.startsWith(prefix))return;
    const swap=o.geometry.getAttribute("citySwap");
    for(let i=0;i<o.count;i++){
      o.getMatrixAt(i,m);
      m.premultiply(o.matrixWorld).decompose(at,turn,size);
      const place=swap?new T.Vector3(swap.getX(i),swap.getY(i),swap.getZ(i)).applyMatrix4(o.matrixWorld).toArray():null;
      const tint=o.instanceColor?[o.instanceColor.getX(i),o.instanceColor.getY(i),o.instanceColor.getZ(i)]:null;
      out.push({x:at.x,y:at.y,z:at.z,turn:2*Math.atan2(turn.y,turn.w),length:size.x,h:size.y,w:size.z,swap:place,tint,mesh:o});
    }
  });
  return out;
}

function within(box,p){
  const ux=Math.cos(box.turn),uz=-Math.sin(box.turn),dx=p.x-box.x,dz=p.z-box.z;
  return Math.abs(dx*uz-dz*ux)<1e-6&&Math.abs(dx*ux+dz*uz)<=box.length/2+1e-9;
}

const triangles=g=>(g.index?g.index.count:g.getAttribute("position").count)/3;
const keyOf=([x,,z])=>x.toFixed(4)+":"+z.toFixed(4);
const settle=(place,eye)=>{for(let k=0;k<5000&&place.focus([eye])>0;k++);};
const shown=o=>{for(let p=o;p;p=p.parent)if(!p.visible)return false;return true;};

function look(root,eye){
  const camera=new T.PerspectiveCamera(PAGE_FOV,1.7,.05,1000);
  camera.position.set(eye.x,eye.y,eye.z);
  camera.updateMatrixWorld();
  root.updateMatrixWorld(true);
  root.traverse(o=>{if(o.isLOD)o.update(camera);});
}

function cloud(){
  const p=treeParts(HEDGE).position,ys=[],zs=[];
  for(let i=0;i<p.length;i+=3){ys.push(p[i+1]);zs.push(Math.abs(p[i+2]));}
  const middle=[...zs].sort((a,b)=>a-b)[Math.floor(.5*(zs.length-1))];
  return {top:Math.max(...ys),width:2*middle};
}

test("far hedges are one plain box for each mapped hedge segment, at most 12 m, as tall as the highest leaf card and as wide as the middle half of them",()=>{
  const root=new T.Group(),release=city.build(T,root);
  try{
    const far=instances(root,"City hedges far"),lengths=segmentsOf(city.rows.filter(r=>r.k==="hedge"));
    assert.equal(far.length,lengths.reduce((a,l)=>a+Math.ceil(l/(HEDGE_BOX_M*s)-1e-9),0));
    assert.equal(far.length,9+3+1);
    const {top,width}=cloud(),geometry=far[0].mesh.geometry;
    geometry.computeBoundingBox();
    const box=geometry.boundingBox;
    assert.ok(Math.abs(box.max.y-top)<1e-6&&Math.abs(box.min.y)<1e-6,JSON.stringify(box));
    assert.ok(Math.abs(box.max.z-box.min.z-width)<1e-6&&Math.abs(box.max.x-box.min.x-1)<1e-6,JSON.stringify(box));
    for(const b of far){
      assert.equal(triangles(b.mesh.geometry),12);
      assert.ok(b.length<=HEDGE_BOX_M*s+1e-9);
      assert.ok(Math.abs(b.y)<1e-9);
      assert.deepEqual(b.swap.map(v=>+v.toFixed(5)),[b.x,0,b.z].map(v=>+v.toFixed(5)));
    }
    assert.ok(far.filter(b=>Math.abs(b.z-(cz+30)*s)<1e-6).every(b=>Math.abs(b.length-100*s/9)<1e-6&&Math.abs(b.h-1.8*s)<1e-6));
  }finally{release();}
});

test("each detailed hedge piece belongs to one far box, lives in that box's tile, covers it, and the box wears their mean colour",()=>{
  const root=new T.Group(),release=city.build(T,root);
  try{
    for(const [x,z] of [[cx,cz+30],[cx-10,cz+62]])settle(city,{x:x*s,y:1,z:z*s});
    const far=instances(root,"City hedges far"),near=instances(root,"City hedges near");
    const boxes=new Map(far.map(b=>[keyOf(b.swap),b]));
    assert.ok(near.length>=Math.floor(130/HEDGE_STEP_M));
    const covered=new Map();
    for(const piece of near){
      const box=boxes.get(keyOf(piece.swap));
      assert.ok(box,"piece without a box");
      assert.equal(piece.mesh.name,"City hedges near "+tileKey(...tileOf(piece.swap[0],piece.swap[2])));
      assert.ok(within(box,piece));
      if(!covered.has(box))covered.set(box,[]);
      covered.get(box).push(piece);
    }
    assert.equal(covered.size,far.length);
    for(const [box,pieces] of covered){
      assert.ok(Math.abs(pieces.reduce((a,p)=>a+p.length/1.12,0)-box.length)<1e-6);
      const mean=[0,1,2].map(c=>pieces.reduce((a,p)=>a+p.tint[c],0)/pieces.length);
      assert.ok(mean.every((v,c)=>Math.abs(v-box.tint[c])<1e-5),JSON.stringify([mean,box.tint]));
      assert.ok(new Set(pieces.map(p=>p.tint.join())).size>1||pieces.length===1);
    }
  }finally{release();}
});

function compiled(material){
  const program={uniforms:{},vertexShader:"#include <common>\n#include <color_vertex>\n#include <project_vertex>\n",fragmentShader:"#include <color_fragment>\n#include <normal_fragment_begin>\n#include <emissivemap_fragment>\n"};
  material.onBeforeCompile(program);
  return program;
}

test("the detailed hedge is drawn only where its narrowest leaf card spans two pixels of the page's 800-row view, the box beyond",()=>{
  assert.equal(PAGE_FOV,Number(PAGE.match(/camera\.fov = (\d+);/)[1]));
  const card=2*HEDGE.card*HEDGE_WIDTH_M,pixels=distance=>card*PAGE_ROWS/(2*Math.tan(PAGE_FOV/2*Math.PI/180)*distance);
  assert.ok(Math.abs(pixels(HEDGE_SWAP_M)-2)<.01,String(pixels(HEDGE_SWAP_M)));
  const root=new T.Group(),release=city.build(T,root);
  try{
    settle(city,{x:cx*s,y:1,z:(cz+30)*s});
    const near=compiled(instances(root,"City hedges near")[0].mesh.material),far=compiled(instances(root,"City hedges far")[0].mesh.material);
    for(const program of [near,far]){
      assert.ok(Math.abs(program.uniforms.cityTreeSwap.value-HEDGE_SWAP_M*s)<1e-9);
      assert.match(program.vertexShader,/attribute vec3 citySwap;/);
      assert.match(program.vertexShader,/cityTreeAt=\(modelMatrix\*vec4\(citySwap,1\.\)\)\.xyz/);
    }
    assert.match(near.vertexShader,/length\(cityTreeAt-cameraPosition\)>=cityTreeSwap/);
    assert.match(far.vertexShader,/length\(cityTreeAt-cameraPosition\)<cityTreeSwap&&texelFetch/);
  }finally{release();}
});

test("walking along a hedge past the switch, every stretch is drawn exactly once and no piece is sent beyond its reach",()=>{
  const root=new T.Group(),release=city.build(T,root);
  try{
    const swap=HEDGE_SWAP_M*s;
    let switched=0;
    for(let x=cx-400;x<=cx+400;x+=20){
      const eye={x:x*s,y:.45,z:(cz+28)*s};
      settle(city,eye);
      look(root,eye);
      const far=instances(root,"City hedges far"),near=instances(root,"City hedges near");
      const built=new Set();
      root.traverse(o=>{if(o.name.startsWith("City tile "))built.add(o.name.slice("City tile ".length));});
      const close=at=>Math.hypot(at[0]-eye.x,at[1]-eye.y,at[2]-eye.z)<swap;
      for(const box of far){
        const label="box at "+[box.x,box.z].map(v=>(v/s).toFixed(1))+" eye "+(x-cx);
        const boxDrawn=!(close(box.swap)&&built.has(tileKey(...tileOf(box.x,box.z))));
        const pieces=near.filter(p=>within(box,p));
        if(!boxDrawn){
          switched++;
          assert.ok(Math.abs(pieces.reduce((a,p)=>a+p.length/1.12,0)-box.length)<1e-6,label+" left bare");
        }
        for(const p of pieces){
          assert.notEqual(shown(p.mesh)&&close(p.swap),boxDrawn,label+" drawn twice or not at all");
          if(close(p.swap))assert.ok(shown(p.mesh),label+" piece inside the switch is not sent");
        }
      }
      const sent=near.filter(p=>shown(p.mesh));
      assert.ok(sent.every(p=>Math.hypot(p.swap[0]-eye.x,p.swap[2]-eye.z)<swap+2*16*Math.SQRT2+1e-6),"piece sent from beyond its cell's reach at eye "+(x-cx));
    }
    assert.ok(switched>0);
  }finally{release();}
});

function densest(far,swap,step){
  const grid=new Map(),cell=swap;
  for(const b of far){
    const key=Math.floor(b.x/cell)+":"+Math.floor(b.z/cell);
    if(!grid.has(key))grid.set(key,[]);
    grid.get(key).push(b);
  }
  let best={count:-1,at:null};
  for(const centre of far){
    let count=0;
    const i=Math.floor(centre.x/cell),j=Math.floor(centre.z/cell);
    for(let di=-1;di<=1;di++)for(let dj=-1;dj<=1;dj++)for(const b of grid.get((i+di)+":"+(j+dj))??[])
      if(Math.hypot(b.x-centre.x,b.z-centre.z)<swap)count+=Math.max(1,Math.round(b.length/step));
    if(count>best.count)best={count,at:centre};
  }
  return best.at;
}

test("Tokyo's hedges, the city with the most, stay under a fixed number of sent triangles where the page opens and at their densest place",async()=>{
  const site=await siteOf("tokyo"),tokyo=site.city,t=tokyo.scale,root=new T.Group(),release=tokyo.build(T,root);
  try{
    const far=instances(root,"City hedges far"),at=densest(far,HEDGE_SWAP_M*t,HEDGE_STEP_M*t);
    for(const eye of [{x:site.start[0],y:.45,z:site.start[1]},{x:at.x,y:.45,z:at.z}]){
      settle(tokyo,eye);
      look(root,eye);
      let sent=0;
      root.traverse(o=>{if(o.isInstancedMesh&&o.name.startsWith("City hedges")&&shown(o))sent+=o.count*triangles(o.geometry);});
      assert.ok(sent<TOKYO_HEDGE_TRIANGLES,"sent "+sent+" at "+[eye.x,eye.z].map(v=>(v/t).toFixed(0)));
    }
  }finally{release();}
});
