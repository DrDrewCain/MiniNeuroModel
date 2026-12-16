import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as T from "../../data/robots-10/three.module.min.js";
import {geometry as modelBuffers} from "../../scripts/model_loader.js";
import {lampKinds,lampGlow,LAMP} from "../../scripts/field_detail.js";

const VEHICLES=["city_hatchback","city_taxi","city_van","city_truck","city_bus"];
const hex=(r,g,b)=>"#"+[r,g,b].map(v=>v.toString(16).padStart(2,"0")).join("");

function vehicle(name,tier=""){
  const data=JSON.parse(readFileSync(new URL("../../assets/models/"+tier+name+".json",import.meta.url)));
  return {data,geometry:modelBuffers(T,data),materials:data.parts.map(p=>({userData:{family:p.material??"plastic"}}))};
}

function glowing({data,geometry,materials}){
  const kinds=lampKinds(geometry,materials),P=data.position,N=data.normal,C=data.color,I=data.index;
  const lit=new Map(),lamps={head:{area:0,nose:true},tail:{area:0,tail:true}};
  data.parts.forEach(part=>{
    for(let k=part.start;k<part.start+part.count;k+=3){
      const [a,b,c]=[I[k],I[k+1],I[k+2]],at=i=>[P[i*3],P[i*3+1],P[i*3+2]],[A,B,D]=[at(a),at(b),at(c)];
      const u=[B[0]-A[0],B[1]-A[1],B[2]-A[2]],w=[D[0]-A[0],D[1]-A[1],D[2]-A[2]];
      const area=Math.hypot(u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0])/2;
      const x=(A[0]+B[0]+D[0])/3,y=(A[1]+B[1]+D[1])/3,z=(A[2]+B[2]+D[2])/3,kind=(kinds[a]+kinds[b]+kinds[c])/3;
      const glow=lampGlow(Math.round(kind),y,z,N[a*3]/127);
      if(glow.head+glow.tail<=0)continue;
      const key=part.name+" "+hex(C[a*3],C[a*3+1],C[a*3+2]);
      lit.set(key,(lit.get(key)??0)+area*(glow.head+glow.tail));
      if(glow.head>0){lamps.head.area+=area*glow.head;lamps.head.nose&&=x>0;}
      if(glow.tail>0){lamps.tail.area+=area*glow.tail;lamps.tail.tail&&=x<0;}
    }
  });
  return {lit,lamps};
}

test("at night only the head and tail lamp glass of the street vehicles glows, never their cab faces, bumpers or mud flaps",()=>{
  const wrong={};
  for(const name of VEHICLES)for(const tier of ["","far/"]){
    const {lit}=glowing(vehicle(name,tier));
    const parts=new Map();
    for(const [key,area] of lit){const part=key.split(" ")[0];if(part!=="glass")parts.set(part,(parts.get(part)??0)+area);}
    if(parts.size)wrong[tier+name]=[...parts].sort((x,y)=>y[1]-x[1]).map(([part,area])=>part+" "+area.toFixed(2)+" m2").join(", ");
  }
  assert.deepEqual(wrong,{});
});

test("every street vehicle still shows head lamps on its nose facing forward and tail lamps on its tail facing back",()=>{
  for(const name of VEHICLES)for(const tier of ["","far/"]){
    const {lamps}=glowing(vehicle(name,tier));
    assert.ok(lamps.head.area>.01&&lamps.head.nose,tier+name+" head lamps "+JSON.stringify(lamps.head));
    assert.ok(lamps.tail.area>.01&&lamps.tail.tail,tier+name+" tail lamps "+JSON.stringify(lamps.tail));
  }
});

test("a body painted in a lamp colour does not glow, so an instance tint can never light a vehicle's paint",()=>{
  for(const name of VEHICLES){
    const truck=vehicle(name),color=truck.geometry.getAttribute("color"),paint=truck.data.parts.findIndex(p=>p.name==="paint");
    const group=truck.geometry.groups[paint],index=truck.geometry.getIndex();
    for(let k=group.start;k<group.start+group.count;k++){const v=index.getX(k),[r,g,b]=k%2?[1,.879,.539]:[.546,.028,.012];color.setXYZ(v,r,g,b);}
    const kinds=lampKinds(truck.geometry,truck.materials);
    for(let k=group.start;k<group.start+group.count;k++)assert.equal(kinds[index.getX(k)],LAMP.none,name+" paint vertex "+index.getX(k));
  }
});
