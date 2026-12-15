import {detour,routeLength} from "./flight.js";

const kindWords={water:"Water",street:"Street",plaza:"Plaza",pier:"Pier",bridge:"Bridge",park:"Park",building:"Building"};
const nearWords={water:"By ",street:"Beside ",plaza:"By ",pier:"By ",bridge:"By ",park:"By ",building:"Next to "};

function neighbour(city,x,z){
  for(const reach of [3,6,12,24,48]){
    for(let k=0;k<12;k++){
      const a=k*Math.PI/6,found=city.at(x+reach*Math.cos(a),z+reach*Math.sin(a));
      if(found&&found.kind!=="ground"&&found.name)return found;
    }
  }
  return null;
}

export function placeName(site,x,z){
  const city=site.city;
  if(!city?.at)return {name:"X "+x.toFixed(1)+" · Z "+z.toFixed(1),line:"Open ground"};
  const here=city.at(x,z);
  const area=here?.kind==="ground"?here.name:site.place??site.name??null;
  if(here&&here.kind!=="ground"&&here.name)return {name:here.name,line:[kindWords[here.kind]??"Place",area].filter(Boolean).join(" · ")};
  const near=neighbour(city,x,z);
  if(near)return {name:nearWords[near.kind]+near.name,line:["Open ground",area].filter(Boolean).join(" · ")};
  return {name:area?"Open ground in "+area:"Open ground",line:"Open ground"};
}

function straight(from,target){
  return Math.hypot(target.x-from.x,target.z-from.z)+Math.abs(target.y-from.y);
}

function routeOf(space,poses,index,target){
  const path=detour(space,poses[index],target);
  if(!path)return {index,path:null,length:Infinity};
  return {index,path,length:routeLength(poses[index],path)+Math.abs(target.y-poses[index].y)};
}

export function routesFrom(space,poses,candidates,target){
  return candidates.map(index=>routeOf(space,poses,index,target)).sort((a,b)=>a.length-b.length||a.index-b.index);
}

function percent(value){
  return Math.round(Math.max(0,value))+"%";
}

export const bidWeights={energy:1.5,climb:.3,load:60,wind:2};

function legsOf(vehicle,order){
  const stops=order.from?[order.from,order.to]:[order.to];
  const legs=[];
  let at=vehicle.pose();
  for(const stop of stops){
    const leg=vehicle.routeTo(stop,at);
    if(!leg)return null;
    legs.push(leg);
    at=stop;
  }
  return legs;
}

function total(legs,key){
  return legs.reduce((sum,leg)=>sum+(leg[key]??0),0);
}

function nearness(vehicle,point){
  const at=vehicle.pose();
  return Math.hypot(point.x-at.x,point.z-at.z);
}

function lowestPossible(vehicle,order){
  return nearness(vehicle,order.from??order.to)/vehicle.speed+bidWeights.load*(vehicle.load??0);
}

function shortOf(vehicle,legs){
  const spare=(legs.at(-1).spare??Infinity)-total(legs.slice(0,-1),"energy");
  if(spare>=0)return null;
  return Number.isFinite(vehicle.charge)?vehicle.id+" is nearer but at "+percent(vehicle.charge):vehicle.id+" is nearer but lacks the charge";
}

export function bid(vehicle,order){
  const base={vehicle:vehicle.id,kind:vehicle.kind,nearness:nearness(vehicle,order.from??order.to)};
  if((order.payload??0)>vehicle.payload)return {...base,value:Infinity,reason:vehicle.id+" cannot carry "+order.payload+" kg"};
  const legs=legsOf(vehicle,order);
  if(!legs)return {...base,value:Infinity,reason:vehicle.id+" has no way there"};
  const short=shortOf(vehicle,legs);
  const features={seconds:total(legs,"seconds"),length:total(legs,"length"),energy:total(legs,"energy"),climb:total(legs,"climb"),
    wind:Math.max(0,...legs.map(leg=>leg.wind??0)),load:vehicle.load??0,payload:order.payload??0,capacity:vehicle.payload,charge:vehicle.charge??null};
  if(short)return {...base,value:Infinity,reason:short,features,legs};
  const w=bidWeights;
  const value=features.seconds+w.energy*features.energy+w.climb*features.climb+w.load*features.load+w.wind*features.wind;
  return {...base,value,features,legs};
}

export function chooseVehicle(vehicles,order){
  const free=vehicles.filter(vehicle=>!vehicle.busy).map(vehicle=>({vehicle,floor:lowestPossible(vehicle,order)})).sort((a,b)=>a.floor-b.floor);
  const bids=[];
  let best=null;
  for(const {vehicle,floor} of free){
    if(best&&best.value<=floor)break;
    const offer=bid(vehicle,order);
    bids.push(offer);
    if(Number.isFinite(offer.value)&&(!best||offer.value<best.value))best=offer;
  }
  if(best){
    const passed=bids.filter(offer=>!Number.isFinite(offer.value)&&offer.nearness<best.nearness).map(offer=>({vehicle:offer.vehicle,reason:offer.reason}));
    return {vehicle:free.find(entry=>entry.vehicle.id===best.vehicle).vehicle,bid:best,bids,passed};
  }
  if(!vehicles.length||!free.length)return {vehicle:null,bids,passed:[],reason:"Every vehicle is busy or charging"};
  const reachable=bids.filter(offer=>offer.features);
  if(!reachable.length)return {vehicle:null,bids,passed:[],reason:"No vehicle has a way there from where it is"};
  const closest=reachable.reduce((a,b)=>b.legs.at(-1).spare-total(b.legs.slice(0,-1),"energy")>a.legs.at(-1).spare-total(a.legs.slice(0,-1),"energy")?b:a);
  const short=total(closest.legs.slice(0,-1),"energy")-closest.legs.at(-1).spare;
  return {vehicle:null,bids,passed:[],reason:"Waiting for charge: the best placed "+closest.kind+", "+closest.vehicle+(closest.features.charge===null?"":" at "+percent(closest.features.charge))+", is "+percent(short)+" short of "+(closest.kind==="drone"?"flying":"going")+" there and back to a charger"};
}
