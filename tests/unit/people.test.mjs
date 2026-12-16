import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import * as T from "../../data/robots-10/three.module.min.js";
import {geometry as modelBuffers} from "../../scripts/model_loader.js";
import {actorKit} from "../../scripts/field_detail.js";
import {citySite,streetGraph,carriedStreets} from "../../scripts/city_layer.js";
import {cityLife} from "../../scripts/city_life.js";
import {PEOPLE_KINDS,PEOPLE_PARTS,PEOPLE_CLOTHES,gait,phaseOf,peopleLayer} from "../../scripts/people.js";

const read=path=>JSON.parse(readFileSync(new URL("../../assets/models/"+path+".json",import.meta.url)));
const tier=data=>({geometry:modelBuffers(T,data),materials:data.parts.map(p=>({userData:{family:p.material??"plastic"}})),source:data.source});
const NAMES=PEOPLE_KINDS.flatMap(p=>[p.model,...PEOPLE_PARTS.map(part=>p.model+"_"+part)]);
const LOADED=new Map(NAMES.map(name=>[name,{...tier(read(name)),far:tier(read("far/"+name))}]));
const library=(without=[])=>new Map([...LOADED].filter(([name])=>!without.includes(name)));
const LINEAR=v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
const TINTED=.8;
const DT=1/60;

function contract(){
  const text=readFileSync(new URL("../../assets/MODELS.md",import.meta.url),"utf8").replaceAll("−","-");
  const rows=new Map();
  for(const line of text.split("\n")){
    const m=line.match(/^\s*\|\s*(Commuter|Student|Elder|Shopper)\s*\|\s*([-\d., ]+)\|\s*([-\d., ]+)\|\s*([-\d., ]+)\|\s*([\d.]+)\s*\|\s*([\d.]+) m\s*\|/);
    if(!m)continue;
    const nums=s=>s.split(",").map(Number);
    const [A,K,B]=nums(m[2]),[hip,Lt,Ls,a]=nums(m[3]),[heel,toe]=nums(m[4]);
    rows.set("person_"+m[1].toLowerCase(),{A,K,B,hip,Lt,Ls,a,heel,toe,D:Number(m[5]),stride:Number(m[6])});
  }
  return rows;
}

function scene(walkers,assets=library()){
  const kit=actorKit(T,assets);
  const layer=peopleLayer(T,{kit,assets,walkers,scale:1});
  return {kit,layer};
}
const meshesOf=(kit,model)=>kit.group.children.filter(m=>m.userData.model===model||m.userData.model.startsWith(model+"_"));
const partMesh=(kit,model,part)=>kit.group.children.find(m=>m.userData.model===model+"_"+part&&m.userData.tier==="room");
const matrixAt=(mesh,i)=>new T.Matrix4().fromArray(mesh.instanceMatrix.array,i*16);
function lowest(kit,model){
  let y=Infinity;
  for(const part of PEOPLE_PARTS){
    const mesh=partMesh(kit,model,part),m=matrixAt(mesh,0),p=mesh.geometry.getAttribute("position"),v=new T.Vector3();
    for(let i=0;i<p.count;i++){v.fromBufferAttribute(p,i).applyMatrix4(m);if(v.y<y)y=v.y;}
  }
  return y;
}
const walkerOf=(build,x=0,z=0)=>({build,paint:build,way:{},pose:{x,z,yaw:0},stride:0,waiting:false,standing:false});
const EYE=[{x:-4,y:1.7,z:-3}];

function drawn(extra={}){
  const walkers=PEOPLE_KINDS.flatMap((p,build)=>[0,1,2].map(k=>({...walkerOf(build,build*3+k*.5,k*30),paint:build+3*k,stride:.4*k+build})));
  const kit=actorKit(T,library()),layer=peopleLayer(T,{kit,assets:library(),walkers,scale:1,...extra});
  layer.draw(EYE,DT);
  for(const w of walkers)w.stride+=.05;
  layer.draw(EYE,DT);
  return kit.group.children.map(m=>({name:m.name,count:m.count,matrices:[...m.instanceMatrix.array.slice(0,m.count*16)],colors:m.instanceColor?[...m.instanceColor.array.slice(0,m.count*3)]:null,stride:m.geometry.getAttribute("stride")?[...m.geometry.getAttribute("stride").array.slice(0,m.count)]:null}));
}

test("people drawn with no kinds or clothes given come out exactly as with the people rows and their clothes, near and far, and a kind drawn in white keeps its model's own colours",()=>{
  const plain=drawn(),given=drawn({kinds:PEOPLE_KINDS,clothes:PEOPLE_CLOTHES});
  assert.ok(plain.some(m=>m.count>0&&m.colors)&&plain.some(m=>m.stride&&m.count>0),"nothing drawn");
  assert.deepEqual(plain,given);
  const white=drawn({kinds:[PEOPLE_KINDS[0]],clothes:[0xffffff]});
  assert.ok(white.length>0&&white.every(m=>!m.colors||m.colors.every(c=>c===1)),"a white kind tinted its model");
});

test("the people table matches the contract and the models it draws",()=>{
  const rows=contract();
  assert.equal(rows.size,4);
  for(const p of PEOPLE_KINDS){
    const row=rows.get(p.model);
    for(const key of Object.keys(row))assert.ok(Math.abs(row[key]-p[key])<1e-9,p.model+" "+key+" "+p[key]+" against "+row[key]);
    const pivot=part=>LOADED.get(p.model+"_"+part).source.pivot.split(",").map(Number);
    assert.ok(Math.abs(pivot("thigh_l")[1]-p.hip)<1e-3);
    assert.ok(Math.abs(pivot("thigh_l")[1]-pivot("shin_l")[1]-p.Lt)<1e-3);
    assert.ok(Math.abs(pivot("shin_l")[1]-pivot("foot_l")[1]-p.Ls)<1e-3);
    assert.ok(Math.abs(pivot("foot_l")[1]-p.a)<1e-3);
    const box=LOADED.get(p.model+"_foot_l").geometry;box.computeBoundingBox();
    assert.ok(Math.abs(box.boundingBox.min.x-p.heel)<2e-3&&Math.abs(box.boundingBox.max.x-p.toe)<2e-3,p.model+" sole "+box.boundingBox.min.x+" "+box.boundingBox.max.x);
  }
  for(const p of PEOPLE_KINDS){
    const L=p.Lt+p.Ls,A=p.A*Math.PI/180;
    assert.ok(Math.abs(L*(1-Math.cos(A))-p.D)<1e-3,p.model+" D");
    assert.ok(Math.abs(4*L*Math.sin(A)-p.stride)<.01,p.model+" stride "+4*L*Math.sin(A));
  }
  const student=PEOPLE_KINDS.find(p=>p.model==="person_student"),elder=PEOPLE_KINDS.find(p=>p.model==="person_elder");
  assert.ok(elder.pace<student.pace);
});

function walk(build,metres,step=.002){
  const p=PEOPLE_KINDS[build],w=walkerOf(build),{kit,layer}=scene([w]);
  w.stride=3;w.pose.x=3;layer.draw(EYE,1);
  const frames=[];
  for(let d=0;d<metres;d+=step){
    w.stride+=step;w.pose.x+=step;
    layer.draw(EYE,step/(1.35*p.pace));
    const body=matrixAt(partMesh(kit,p.model,"body"),0).elements[13]-p.hip;
    const soles=[];
    for(const side of ["l","r"]){
      const m=matrixAt(partMesh(kit,p.model,"foot_"+side),0);
      for(const [label,x] of [["heel",p.heel],["toe",p.toe]]){const v=new T.Vector3(x,-p.a,0).applyMatrix4(m);soles.push({label:side+label,x:v.x,y:v.y,own:v.x-w.pose.x});}
    }
    frames.push({phase:phaseOf(w.stride,p),bob:body,low:lowest(kit,p.model),sole:soles.reduce((a,b)=>b.y<a.y?b:a)});
  }
  return frames;
}

test("every person keeps a foot on the ground and nothing below it through two strides, as drawn",()=>{
  for(const [build,p] of PEOPLE_KINDS.entries()){
    const lows=walk(build,2*p.stride,.01).map(f=>f.low);
    const low=Math.min(...lows),high=Math.max(...lows);
    assert.ok(low>=-.001&&high<=.002,p.model+" lowest point from "+low.toFixed(4)+" to "+high.toFixed(4));
  }
});

test("the planted foot never slides forward under the body and stays within a centimetre on the ground, and the body bobs smoothly, as drawn",()=>{
  for(const [build,p] of PEOPLE_KINDS.entries()){
    const frames=walk(build,2*p.stride);
    let slide=0,drift=0,anchor=null;
    for(let k=1;k<frames.length;k++){
      const a=frames[k-1].sole,b=frames[k].sole;
      if(a.label===b.label){slide+=Math.max(0,b.own-a.own);anchor??=a.x;drift=Math.max(drift,Math.abs(b.x-anchor));}
      else anchor=null;
    }
    assert.ok(slide<=.001,p.model+" planted foot slid forward under the body "+slide.toFixed(4));
    assert.ok(drift<=.01,p.model+" planted foot moved "+drift.toFixed(4)+" on the ground");
    let worst=0;
    for(let i=0;i<frames.length;i++)for(let j=i+1;j<frames.length&&frames[j].phase-frames[i].phase<=5*Math.PI/180;j++)worst=Math.max(worst,Math.abs(frames[j].bob-frames[i].bob));
    assert.ok(worst<=.01,p.model+" bob moves "+worst.toFixed(4)+" within 5 degrees");
  }
});

test("each foot is planted one stride after the last time it was planted",()=>{
  for(const [build,p] of PEOPLE_KINDS.entries()){
    const frames=walk(build,4*p.stride,.005),plants={l:[],r:[]};
    for(let k=1;k<frames.length;k++){
      const a=frames[k-1].sole,b=frames[k].sole;
      if(a.label[0]!==b.label[0])plants[b.label[0]].push(b.x);
    }
    for(const side of ["l","r"]){
      const list=plants[side];
      assert.ok(list.length>=3,p.model+" "+side+" plants "+list.length);
      for(let k=1;k<list.length;k++)assert.ok(Math.abs(list[k]-list[k-1]-p.stride)<.02,p.model+" "+side+" footprints "+(list[k]-list[k-1]).toFixed(3)+" m apart against stride "+p.stride);
    }
  }
});

test("a person who stops stands in the rest pose with its feet on the ground",()=>{
  for(const [build,p] of PEOPLE_KINDS.entries()){
    const w=walkerOf(build),{kit,layer}=scene([w]),speed=1.35*p.pace;
    for(let f=0;f<47;f++){w.stride+=speed*DT;w.pose.x+=speed*DT;layer.draw(EYE,DT);}
    w.waiting=true;
    for(let f=0;f<90;f++)layer.draw(EYE,DT);
    const pose=matrixAt(partMesh(kit,p.model,"body"),0);
    for(const part of PEOPLE_PARTS){
      const m=matrixAt(partMesh(kit,p.model,part),0).elements,pivot=LOADED.get(p.model+"_"+part).source.pivot.split(",").map(Number);
      const want=[1,0,0,0,0,1,0,0,0,0,1,0,w.pose.x+pivot[0],pivot[1],w.pose.z+pivot[2],1];
      assert.ok(m.every((v,i)=>Math.abs(v-want[i])<1e-4),p.model+" "+part+" not at rest: "+Array.from(m).map(v=>v.toFixed(3)).join(","));
    }
    assert.ok(pose);
    assert.ok(Math.abs(lowest(kit,p.model))<.002);
  }
});

test("only the top garment takes the person's colour, every part of one person carries the same colour, and the colours are street colours",()=>{
  for(const p of PEOPLE_KINDS){
    for(const part of PEOPLE_PARTS){
      const c=LOADED.get(p.model+"_"+part).geometry.getAttribute("color");
      let tinted=0,near=0;
      for(let i=0;i<c.count;i++){const m=Math.min(c.getX(i),c.getY(i),c.getZ(i));if(m>=TINTED)tinted++;else if(m>.65)near++;}
      const top=part==="body"||part.startsWith("arm");
      assert.ok(top?tinted>0:tinted===0,p.model+" "+part+" tinted "+tinted);
      assert.equal(near,0,p.model+" "+part+" has colours close to the tint threshold");
    }
  }
  const walkers=PEOPLE_KINDS.map((_,b)=>({...walkerOf(b,b*3),paint:b+3}));
  const {kit,layer}=scene(walkers);
  layer.draw(EYE,DT);
  for(const [b,p] of PEOPLE_KINDS.entries()){
    const want=new T.Color().setHex(PEOPLE_CLOTHES[(b+3)%PEOPLE_CLOTHES.length]);
    for(const part of PEOPLE_PARTS){
      const mesh=partMesh(kit,p.model,part),got=new T.Color().fromArray(mesh.instanceColor.array,0);
      assert.ok(Math.abs(got.r-want.r)+Math.abs(got.g-want.g)+Math.abs(got.b-want.b)<1e-6,p.model+" "+part+" colour");
    }
  }
  for(const hex of PEOPLE_CLOTHES){
    const c=new T.Color().setHex(hex),hsl={};c.getHSL(hsl,T.SRGBColorSpace);
    assert.ok(hsl.s<=.6&&hsl.l<=.6&&hsl.l>=.12,"not a street colour: #"+hex.toString(16)+" "+JSON.stringify(hsl));
  }
  assert.ok(PEOPLE_CLOTHES.length>=6);
});

test("no person is drawn with a missing part: a kind short of a part is drawn whole, and far people are drawn whole from the far tier",()=>{
  const walkers=[...PEOPLE_KINDS.map((_,b)=>walkerOf(b,b*2)),...PEOPLE_KINDS.map((_,b)=>walkerOf(b,200+b*2))];
  const full=scene(walkers);
  full.layer.draw(EYE,DT);
  for(const p of PEOPLE_KINDS){
    for(const part of PEOPLE_PARTS)assert.equal(partMesh(full.kit,p.model,part).count,1,p.model+" "+part);
    const far=full.kit.group.children.find(m=>m.userData.model===p.model&&m.userData.tier==="far");
    assert.equal(far.count,1,p.model+" far");
    const whole=full.kit.group.children.filter(m=>m.userData.model===p.model&&m.userData.tier==="room");
    assert.ok(whole.every(m=>m.count===0));
  }
  const short=scene(walkers,library(["person_elder_shin_r"]));
  short.layer.draw(EYE,DT);
  const elder=meshesOf(short.kit,"person_elder");
  assert.ok(elder.every(m=>m.userData.model==="person_elder"),"elder parts drawn: "+elder.map(m=>m.userData.model).join(","));
  assert.equal(elder.reduce((t,m)=>t+m.count,0),2);
  for(const p of PEOPLE_KINDS.filter(p=>p.model!=="person_elder"))for(const part of PEOPLE_PARTS)assert.equal(partMesh(short.kit,p.model,part).count,1);
  const hidden=scene([{...walkerOf(0),way:null}]);
  hidden.layer.draw(EYE,DT);
  assert.ok(hidden.kit.group.children.every(m=>m.count===0));
});

test("people of all four builds share the street, and the elder walks slower than the student",()=>{
  const city=citySite(JSON.parse(gunzipSync(readFileSync(process.env.CHICAGO_LAYER ?? new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))))).city;
  const life=cityLife(carriedStreets(streetGraph(city),city),{scale:city.scale,seed:4,builds:PEOPLE_KINDS.map(p=>p.pace)});
  const mean=b=>{const list=life.walkers.filter(w=>w.build===b).map(w=>w.pace/city.scale);return list.reduce((t,v)=>t+v,0)/list.length;};
  for(const b of PEOPLE_KINDS.keys())assert.ok(life.walkers.filter(w=>w.build===b).length>=8,"build "+b);
  const student=PEOPLE_KINDS.findIndex(p=>p.model==="person_student"),elder=PEOPLE_KINDS.findIndex(p=>p.model==="person_elder");
  assert.ok(mean(elder)<mean(student)*.8,"elder "+mean(elder).toFixed(2)+" student "+mean(student).toFixed(2));
});

test("the gait comes from one function of the phase and the person, and is still at rest",()=>{
  for(const p of PEOPLE_KINDS){
    const rest=gait(1.3,p,0);
    assert.deepEqual([...rest.thigh,...rest.shin,...rest.foot,...rest.arm].map(v=>Math.abs(v)<1e-12),Array(8).fill(true));
    assert.ok(Math.abs(rest.bob)<1e-9);
    const a=gait(.7,p),b=gait(.7+2*Math.PI,p);
    assert.ok(Math.abs(a.thigh[0]-b.thigh[0])<1e-9&&Math.abs(a.bob-b.bob)<1e-9);
    assert.ok(Math.abs(a.thigh[0]+a.thigh[1])<1e-9);
  }
});
