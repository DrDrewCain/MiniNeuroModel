const kindWords={water:"Water",street:"Street",plaza:"Plaza",pier:"Pier",bridge:"Bridge",park:"Park",building:"Building"};
const nearWords={water:"By ",street:"Beside ",plaza:"By ",pier:"By ",bridge:"By ",park:"By ",building:"Next to "};

const generic=name=>name===name.toLowerCase();
const capital=name=>name.charAt(0).toUpperCase()+name.slice(1);

function neighbour(city,x,z,wanted){
  for(const reach of [3,6,12,24,48]){
    for(let k=0;k<12;k++){
      const a=k*Math.PI/6,found=city.at(x+reach*Math.cos(a),z+reach*Math.sin(a));
      if(found&&found.kind!=="ground"&&found.name&&!generic(found.name)&&wanted(found))return found;
    }
  }
  return null;
}

function genericName(city,here){
  const street=here.kind==="street";
  const near=neighbour(city,here.x,here.z,found=>!street||found.kind==="street");
  if(!near)return capital(here.name);
  return capital(here.name)+(street?" off ":" by ")+near.name;
}

export function placeName(site,x,z){
  const city=site.city;
  if(!city?.at)return {name:"X "+x.toFixed(1)+" · Z "+z.toFixed(1),line:"Open ground"};
  const here=city.at(x,z);
  const area=here?.kind==="ground"?here.name:site.place??site.name??null;
  if(here&&here.kind!=="ground"&&here.name){
    const name=generic(here.name)?genericName(city,here):here.name;
    return {name,line:[kindWords[here.kind]??"Place",area].filter(Boolean).join(" · ")};
  }
  const near=neighbour(city,x,z,()=>true);
  if(near)return {name:nearWords[near.kind]+near.name,line:["Open ground",area].filter(Boolean).join(" · ")};
  return {name:area?"Open ground in "+area:"Open ground",line:"Open ground"};
}

function percent(value){
  return Math.round(Math.max(0,value))+"%";
}

export const bidWeights={energy:1.5,load:60,wind:2};

function legsOf(vehicle,order){
  const stops=order.from?[order.from,order.to]:[order.to];
  const legs=[];
  let at=vehicle.pose();
  for(const stop of stops){
    const leg=vehicle.routeTo(stop,at,{payload:order.from&&stop===order.to?order.payload??0:0,handling:Boolean(order.from)});
    if(!leg)return null;
    legs.push(leg);
    at=stop;
  }
  return legs;
}

function total(legs,key){
  return legs.reduce((sum,leg)=>sum+(leg[key]??0),0);
}

function priced(legs){
  return legs.reduce((sum,leg)=>sum+(leg.price??leg.energy),0);
}

function spareAfter(legs){
  return (legs.at(-1).spare??Infinity)-priced(legs.slice(0,-1));
}

function nearness(vehicle,point){
  const at=vehicle.pose();
  return Math.hypot(point.x-at.x,point.z-at.z);
}

function soonest(order){
  return order.kind==="click";
}

function lowestPossible(vehicle,order){
  const travel=nearness(vehicle,order.from??order.to)/vehicle.speed;
  return soonest(order)?travel:travel+bidWeights.load*(vehicle.load??0);
}

function rank(offer,order){
  return soonest(order)?offer.features.seconds:offer.value;
}

function ruleOf(order){
  return soonest(order)?"soonest":"typed weights";
}

export const deliveryChoice="frugal";

export const whPerKm=Object.freeze({drone:60,rover:25,walker:75,android:90});

export function wattHours(vehicle,percent){
  return percent/100*vehicle.rangeKm*(vehicle.whPerKm??whPerKm[vehicle.kind]);
}

export function onTime(offer){
  return !(offer.features.slack<0);
}

function frugalBetter(offer,best){
  if(onTime(offer)!==onTime(best))return onTime(offer);
  return onTime(offer)?offer.wh<best.wh:offer.features.seconds<best.features.seconds;
}

function slackOf(order,seconds){
  return Number.isFinite(order.due)?order.due-(order.at??0)-seconds:null;
}

function windOf(legs){
  return legs.find(leg=>leg.windy)?.windy??null;
}

function shortOf(vehicle,legs){
  const windy=windOf(legs);
  if(windy)return {cause:"wind",reason:vehicle.id+" is nearer but "+windy.reason};
  if(!Number.isFinite(priced(legs)))return {cause:"wind",reason:vehicle.id+" is nearer but cannot make it there in this wind"};
  if(spareAfter(legs)>=0)return null;
  return {cause:"charge",reason:Number.isFinite(vehicle.charge)?vehicle.id+" is nearer but at "+percent(vehicle.charge):vehicle.id+" is nearer but lacks the charge"};
}

export const QUOTE_VERSION=2;

export function bid(vehicle,order){
  const base={vehicle:vehicle.id,kind:vehicle.kind,nearness:nearness(vehicle,order.from??order.to)};
  if((order.payload??0)>vehicle.payload)return {...base,value:Infinity,cause:"payload",reason:vehicle.id+" cannot carry "+order.payload+" kg"};
  if(vehicle.carries&&order.parcel&&!vehicle.carries.includes(order.parcel.name))return {...base,value:Infinity,cause:"parcel",reason:vehicle.id+" does not carry the "+order.parcel.label};
  const legs=legsOf(vehicle,order);
  if(!legs)return {...base,value:Infinity,cause:"route",reason:vehicle.id+" has no way there"};
  const short=shortOf(vehicle,legs);
  const features={seconds:total(legs,"seconds"),length:total(legs,"length"),energy:total(legs,"energy"),climb:total(legs,"climb"),
    wind:Math.max(0,...legs.map(leg=>leg.wind??0)),load:vehicle.load??0,payload:order.payload??0,capacity:vehicle.payload,charge:vehicle.charge??null,slack:slackOf(order,total(legs,"seconds"))};
  if(short)return {...base,value:Infinity,...short,features,legs};
  const w=bidWeights;
  const value=features.seconds+w.energy*features.energy+w.load*features.load+w.wind*features.wind;
  return {...base,value,features,legs,wh:wattHours(vehicle,features.energy)};
}

function pickWithin(vehicles,order){
  const free=vehicles.filter(vehicle=>!vehicle.busy).map(vehicle=>({vehicle,floor:lowestPossible(vehicle,order)})).sort((a,b)=>a.floor-b.floor);
  const bids=[];
  let best=null;
  for(const {vehicle,floor} of free){
    if(best&&rank(best,order)<=floor)break;
    const offer=bid(vehicle,order);
    bids.push(offer);
    if(Number.isFinite(offer.value)&&(!best||rank(offer,order)<rank(best,order)))best=offer;
  }
  return {vehicle:best&&free.find(entry=>entry.vehicle.id===best.vehicle).vehicle,bid:best,bids,rule:ruleOf(order),busy:vehicles.length-free.length,unseen:free.length-bids.length};
}

function placed({vehicle,bid:best,bids,rule,busy,unseen}){
  const passed=bids.filter(offer=>!Number.isFinite(offer.value)&&offer.nearness<best.nearness).map(offer=>({vehicle:offer.vehicle,reason:offer.reason}));
  return {vehicle,bid:best,bids,passed,rule,busy,unseen};
}

const thousandths=v=>Math.round(v*1000)/1000;
const rounded=v=>Number.isFinite(v)?thousandths(v):null;

export function bidRow(offer){
  return {vehicle:offer.vehicle,kind:offer.kind,value:rounded(offer.value),reason:offer.reason??null,cause:offer.cause??null,
    seconds:rounded(offer.features?.seconds),energy:rounded(offer.features?.energy),wh:rounded(offer.wh),late:offer.features?!onTime(offer):null};
}

function unplaced(vehicles,bids){
  if(!vehicles.length||vehicles.every(vehicle=>vehicle.busy))return {vehicle:null,bids,passed:[],reason:"Every vehicle is busy or charging"};
  const reachable=bids.filter(offer=>offer.features);
  if(!reachable.length)return {vehicle:null,bids,passed:[],reason:"No vehicle has a way there from where it is"};
  const flyable=reachable.filter(offer=>offer.cause!=="wind");
  if(!flyable.length)return {vehicle:null,bids,passed:[],reason:tooWindy(reachable)};
  const closest=flyable.reduce((a,b)=>spareAfter(b.legs)>spareAfter(a.legs)?b:a);
  const short=-spareAfter(closest.legs);
  return {vehicle:null,bids,passed:[],reason:"Waiting for charge: the best placed "+closest.kind+", "+closest.vehicle+(closest.features.charge===null?"":" at "+percent(closest.features.charge))+", is "+percent(short)+" short of "+(closest.kind==="drone"?"flying":"going")+" there and back to a charger"};
}

function tooWindy(offers){
  const windy=offers.map(offer=>windOf(offer.legs)).find(Boolean);
  return windy?windy.reason[0].toUpperCase()+windy.reason.slice(1):"Too windy to fly there now";
}

function frugalAcrossKinds(vehicles,order){
  const picks=[...new Set(vehicles.map(vehicle=>vehicle.kind))].map(kind=>pickWithin(vehicles.filter(vehicle=>vehicle.kind===kind),order));
  const bids=picks.flatMap(pick=>pick.bids),offered=picks.filter(pick=>pick.vehicle);
  if(!offered.length)return unplaced(vehicles,bids);
  const busy=picks.reduce((sum,pick)=>sum+pick.busy,0),unseen=picks.reduce((sum,pick)=>sum+pick.unseen,0);
  return placed({...offered.reduce((best,pick)=>frugalBetter(pick.bid,best.bid)?pick:best),bids,rule:"frugal",busy,unseen});
}

export function chooseVehicle(vehicles,order,choice=deliveryChoice){
  if(choice==="frugal"&&order.kind==="deliver")return frugalAcrossKinds(vehicles,order);
  const pick=pickWithin(vehicles,order);
  return pick.vehicle?placed(pick):unplaced(vehicles,pick.bids);
}
