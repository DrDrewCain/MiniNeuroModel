import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {citySite,cityRequest} from "../../scripts/city_layer.js";
import {placeIndex} from "../../scripts/places.js";
import {airspace,packagesFor,createFleet} from "../../scripts/flight.js";
import {placeChargers} from "../../scripts/energy.js";
import {placeDeliveryPoints} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";
import {readCity} from "./city_file.mjs";

const json=path=>JSON.parse(readFileSync(new URL("../../"+path,import.meta.url)));
const frame=1/60,separationUnits={across:1.2,above:1};

function city(name,seed){
  const named=placeIndex(json("assets/places.json"))(name);
  const request=cityRequest(json("assets/cities/index.json").cities,name,named);
  return placeDeliveryPoints(placeChargers(citySite(readCity(request.city.slug),{area:request.city.area??0,seed,label:request.label,manifest:json("assets/models/manifest.json")})));
}

function tokyo(seed){
  return city("Tokyo",seed);
}

export function chicago(seed){
  return city("Chicago",seed);
}

export const bayAt439=[
  {at:[-320.393,72.647,-10.991],to:[-313.412,2.221,10.183],busy:true},
  {at:[-430.154,5.938,-91.948],to:[-430.154,5.938,-91.948]},
  {at:[-409.277,5.938,88.106],to:[-409.277,5.938,88.106]},
  {at:[-185.15,30.495,-119.948],to:[-188.15,5.938,-119.948],carrying:true,busy:true},
  {at:[-188.15,5.938,-119.948],to:[-185.15,5.938,-119.948]},
  {at:[-143.427,5.938,23.904],to:[-277.283,2.221,-24.6],busy:true}
];

export const bayAt1942=[
  {at:[-220.716,53.082,-185.586],to:[-303.684,2.221,-20.703],busy:true},
  {at:[-409.208,6.358,88.106],to:[-406.277,18.5,88.106]},
  {at:[-406.697,20.984,88.106],to:[-409.277,5.938,88.106],carrying:true,busy:true},
  {at:[-313.57,2.431,10.044],to:[-430.154,5.938,-91.948],carrying:true,busy:true},
  {at:[-2.41,2.774,-89.38],to:[-2.41,2.774,-89.38]},
  {at:[-403.277,19.25,88.106],to:[-403.277,19.25,88.106]}
];

export const trappedGroup=[
  {at:[-256.1,5.9,108.3],to:[-197.3,-0.9]},
  {at:[-167.2,2.6,13.9],to:[-172.9,-130.5]},
  {at:[-188.9,2.8,-179.6],to:null},
  {at:[-146.5,62.1,27.7],to:[-164.6,15.4]},
  {at:[-164.7,50.4,13.9],to:[-167.2,13.9]},
  {at:[-19.6,10.3,112.3],to:[-201.4,161.1]}
];

export const columnGroup=[
  {at:[-126.54,27.91,-22.34],to:[-139.25,-23.73]},
  {at:[-201.42,2.77,161.13],to:null},
  {at:[-167.26,63.37,12.14],to:[-167.24,13.89]},
  {at:[-193.67,28.08,-20.3],to:[-197.33,-0.88]},
  {at:[-188.91,2.77,-179.59],to:null},
  {at:[-167.25,48.05,12.98],to:[-172.89,-130.51]}
];

export const unplannedGroup=[
  {at:[-167.24,2.43,13.88],to:[-172.89,-130.51]},
  {at:[-18.97,10.25,110.78],to:null},
  {at:[-208.32,61.6,59.78],to:[-164.64,15.39]},
  {at:[-188.91,2.77,-179.59],to:null},
  {at:[-164.45,44.24,13.89],to:[-167.24,13.89]},
  {at:[-126.17,29.29,139.66],to:[-201.42,161.13]}
];

export function flyGroup(group,{lookCost=2,between=()=>{},settleEffort}={}){
  const site=tokyo(2),perMetre=site.city.scale;
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=group.map(({at:[x,y,z]})=>({x,y,z,yaw:0})),rows=[];
  let looks=0,n=0;
  const across=i=>Math.min(...poses.map((q,k)=>k===i?Infinity:Math.hypot(q.x-poses[i].x,q.z-poses[i].z)));
  const fleet=createFleet(space,poses,row=>rows.push({...row,frame:n,...(row.drone?{across:across(row.drone-1)}:{})}),()=>{},{timer:()=>looks+=lookCost,sliceMs:12,...(settleEffort?{settleEffort}:{})});
  const sent=group.flatMap(({to},i)=>to?[i]:[]);
  for(const i of sent){
    const [x,z]=group[i].to;
    assert.equal(fleet.sendTo([i],x,z,"T"+(i+1)),null);
  }
  const last=poses.map(p=>({...p})),standing=poses.map(()=>0),longest=poses.map(()=>0),setOff=poses.map(()=>null),starts=poses.map(()=>[]),stops=poses.map(()=>[]),wasStill=poses.map(()=>true),fastest=poses.map(()=>({across:0,up:0,down:0})),tooNear=new Set();
  const busy=i=>fleet.errands.some(errand=>errand.index===i&&!errand.arrived);
  for(n=0;n<600*60&&sent.some(busy);n++){
    fleet.tick(frame);
    between(space,n);
    poses.forEach((p,i)=>{
      const metres=Math.hypot(p.x-last[i].x,p.y-last[i].y,p.z-last[i].z)/perMetre,still=metres<0.05*frame;
      standing[i]=busy(i)&&still?standing[i]+frame:0;
      longest[i]=Math.max(longest[i],standing[i]);
      if(!still&&setOff[i]===null)setOff[i]=n;
      if(!still&&wasStill[i])starts[i].push(n);
      if(still&&!wasStill[i])stops[i].push(n);
      wasStill[i]=still;
      const across=Math.hypot(p.x-last[i].x,p.z-last[i].z)/perMetre/frame,rising=(p.y-last[i].y)/perMetre/frame,top=fastest[i];
      top.across=Math.max(top.across,across);top.up=Math.max(top.up,rising);top.down=Math.max(top.down,-rising);
      last[i]={x:p.x,y:p.y,z:p.z};
    });
    poses.forEach((p,i)=>poses.slice(i+1).forEach((q,k)=>{
      if(Math.abs(p.y-q.y)<separationUnits.above&&Math.hypot(p.x-q.x,p.z-q.z)<separationUnits.across)tooNear.add("D"+(i+1)+" and D"+(i+k+2));
    }));
  }
  return {sent,longest,setOff,starts,stops,rows,fastest,tooNear:[...tooNear],unfinished:sent.filter(busy)};
}
