import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import * as T from "../../data/robots-10/three.module.min.js";
import {geometry as modelBuffers} from "../../scripts/model_loader.js";
import {lightKinds,lightGlow} from "../../scripts/field_detail.js";
import {citySite} from "../../scripts/city_layer.js";
import {groundObstacles} from "../../scripts/ground.js";
import {cityTrains,cityBoats,motionLayer,TRAIN,BOAT_KINDS,FORWARD} from "../../scripts/city_motion.js";

const BOATS=[...new Map(Object.values(BOAT_KINDS).map(k=>[k.model,k])).values()];
const LIT=new Set(["glass","emissive"]);
const hex=(r,g,b)=>"#"+[r,g,b].map(v=>v.toString(16).padStart(2,"0")).join("");

function model(name){
  const data=JSON.parse(readFileSync(new URL("../../assets/models/"+name+".json",import.meta.url)));
  return {data,geometry:modelBuffers(T,data),materials:data.parts.map(p=>({userData:{family:p.material??"plastic"}}))};
}

function glowing({data,geometry,materials},forward,ends,role){
  const kinds=lightKinds(geometry,materials),P=data.position,C=data.color,I=data.index,lit={},parts=new Map();
  data.parts.forEach((part,p)=>{
    for(let k=part.start;k<part.start+part.count;k+=3){
      const [a,b,c]=[I[k],I[k+1],I[k+2]],at=i=>[P[i*3],P[i*3+1],P[i*3+2]],[A,B,D]=[at(a),at(b),at(c)];
      const u=[B[0]-A[0],B[1]-A[1],B[2]-A[2]],w=[D[0]-A[0],D[1]-A[1],D[2]-A[2]];
      const area=Math.hypot(u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0])/2;
      const centre=[0,1,2].map(j=>(A[j]+B[j]+D[j])/3),along=centre[0]*forward[0]+centre[1]*forward[1]+centre[2]*forward[2];
      const glow=lightGlow(Math.round((kinds[a]+kinds[b]+kinds[c])/3),along,role,ends);
      for(const [name,value] of Object.entries(glow)){
        if(value<=0)continue;
        const entry=lit[name]??={area:0,ahead:0,behind:0};
        entry.area+=area*value;entry[along>0?"ahead":"behind"]+=area*value;
        const key=part.name+" "+materials[p].userData.family+" "+hex(C[a*3],C[a*3+1],C[a*3+2]);
        parts.set(key,(parts.get(key)??0)+area*value);
      }
    }
  });
  return {lit,parts};
}

const ROLES={lead:[1,0],middle:[0,0],last:[0,1],alone:[1,1]};

test("at night the cabin windows of 'L' cars and boats light, and nothing but their glass and lamps ever glows",()=>{
  const wrong={},dark={};
  for(const [name,forward,ends,roles] of [[TRAIN.model,FORWARD[TRAIN.forward],true,["lead","middle","last"]],...BOATS.map(k=>[k.model,FORWARD[k.forward],false,["alone"]])]){
    const shape=model(name);
    for(const role of roles){
      const {lit,parts}=glowing(shape,forward,ends,ROLES[role]);
      const off=[...parts].filter(([key])=>!LIT.has(key.split(" ")[1])).map(([key,area])=>key+" "+area.toFixed(2));
      if(off.length)wrong[name+" "+role]=off;
      if(!((lit.window?.area??0)>.5))dark[name+" "+role]=+(lit.window?.area??0).toFixed(3);
    }
  }
  assert.deepEqual({wrong,dark},{wrong:{},dark:{}});
});

test("an 'L' train shows head lamps and its sign only at its leading end and tail lamps only at its trailing end",()=>{
  const car=model(TRAIN.model),forward=FORWARD[TRAIN.forward],seen={};
  for(const role of ["lead","middle","last"]){
    const {lit}=glowing(car,forward,true,ROLES[role]);
    seen[role]=Object.fromEntries(["head","tail","marker"].map(k=>[k,lit[k]?[lit[k].ahead>0?"front":"",lit[k].behind>0?"rear":""].filter(Boolean).join("+"):"off"]));
  }
  assert.deepEqual(seen,{
    lead:{head:"front",tail:"off",marker:"front"},
    middle:{head:"off",tail:"off",marker:"off"},
    last:{head:"off",tail:"rear",marker:"off"}});
});

test("the moving city marks each 'L' car as lead, middle or last, and gives every train and boat its lamp kinds",()=>{
  const city=citySite(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))))).city;
  const wet=groundObstacles({water:city.water.map(w=>w.rings)}).wet;
  const fleets=[cityTrains(city,{seed:2}),cityBoats(city,{seed:2,wet})];
  const assets=new Map([TRAIN.model,...BOATS.map(k=>k.model)].map(name=>{const m=model(name);return [name,{geometry:m.geometry,materials:m.materials}];}));
  const layer=motionLayer(T,{parent:new T.Group(),fleets,assets,scale:city.scale});
  const found={};
  for(const mesh of layer.group.children){
    const fleet=fleets.find(f=>f.vehicles.some(v=>v.spec.model===mesh.userData.model));
    const want=fleet.vehicles.filter(v=>v.spec.model===mesh.userData.model).flatMap(v=>v.spec.cars.map((_,i)=>v.spec.kind==="train"?[i===0?1:0,i===v.spec.cars.length-1?1:0]:[1,1]));
    const ends=mesh.geometry.getAttribute("ends"),lamps=mesh.geometry.getAttribute("lamp");
    found[mesh.userData.model]={
      ends:ends?Array.from({length:mesh.count},(_,k)=>[ends.getX(k),ends.getY(k)]).every((e,k)=>e[0]===want[k][0]&&e[1]===want[k][1]):false,
      windows:lamps?Array.from(lamps.array).filter(v=>v===4).length>0:false,
      lights:mesh.material.userData.lights??null};
  }
  assert.deepEqual(found,Object.fromEntries([[TRAIN.model,{ends:true,windows:true,lights:{forward:FORWARD[TRAIN.forward],ends:true}}],
    ...BOATS.filter(k=>k.model!=="city_tour_boat").map(k=>[k.model,{ends:true,windows:true,lights:{forward:FORWARD[k.forward],ends:false}}])]));
  layer.dispose();
});
