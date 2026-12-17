import {chargerScale,footprint,spotNear,mappedSpot,solidsOf,turned} from "./energy.js";

export const pointKinds={
  mat:{name:"delivery_courtyard_mat",w:2.62,d:1.8,height:.64,set:[-.42,.018,0],
    parts:[[-.42,0,1.76,1.8,.02,false],[-1.17,.77,.22,.22,.17,false],[-1.17,-.77,.22,.22,.17,false],[.33,.77,.22,.22,.17,false],[.33,-.77,.22,.22,.17,false],[.9,0,.82,1.02,.64,false]]},
  mailbox:{name:"delivery_pole_mailbox",w:.92,d:.92,height:3.43,set:[0,3.25,0],
    parts:[[0,0,.56,.56,.62,false],[0,.01,.72,.66,1.45,false],[0,0,.2,.2,2.64,false],[0,0,.92,.92,3.427,false]]}
};

export const parcelKinds=[
  {name:"delivery_food_bag",label:"food bag",kg:1.2,h:.4},
  {name:"delivery_pizza_stack",label:"pizza",kg:1.6,h:.16},
  {name:"delivery_pharmacy_tote",label:"pharmacy tote",kg:.9,h:.26},
  {name:"delivery_carton_small",label:"parcel",kg:1.5,h:.22}
];

const shopWords=/^(restaurant|fast_food|cafe|pharmacy)$/;
const pickupsPerSite=3,dropsPerSite=4,winchRise=2.2,minimumHover=.3;

function addPoint(site,{x,z,turn,spec},role,name,category=null){
  const [w,d]=footprint(spec,turn),k=chargerScale;
  site.boxes.push([x,z,w,d,spec.height*k]);
  site.tags.push(role==="pickup"?"pickup point":"drop point");
  site.models.push({name:spec.name,k,turn});
  const [sx,sz]=turned(spec.set[0]*k,spec.set[2]*k,turn);
  site.points.push({id:"P"+(site.points.length+1),role,name,category,model:spec.name,x,z,turn,box:site.boxes.length-1,
    set:{x:x+sx,y:spec.set[1]*k,z:z+sz},solids:solidsOf(spec,x,z,turn)});
}

function capital(text){
  return text.charAt(0).toUpperCase()+text.slice(1);
}

function centreOf({rect:[x0,x1,z0,z1]}){
  return [(x0+x1)/2,(z0+z1)/2];
}

function placeGenerated(site){
  const used=new Set();
  const fill=(kind,role,suffix,count)=>{
    for(const zone of site.zones.filter(zone=>zone.rect&&!used.has(zone))){
      if(site.points.filter(point=>point.role===role).length>=count)return;
      const spot=spotNear(site,kind,centreOf(zone));
      if(!spot)continue;
      used.add(zone);
      addPoint(site,spot,role,capital(zone.name)+suffix);
    }
  };
  fill(pointKinds.mat,"pickup"," pickup",2);
  fill(pointKinds.mailbox,"drop"," mailbox",3);
}

function apart(site,x,z,gap){
  return site.points.every(point=>Math.hypot(point.x-x,point.z-z)>=gap);
}

function placeFrom(site,candidates,kind,role,count,reach,gap){
  let placed=0;
  for(const place of candidates){
    if(placed>=count)return;
    if(!apart(site,place.x,place.z,gap))continue;
    const spot=mappedSpot(site,kind,[place.x,place.z],reach);
    if(!spot)continue;
    addPoint(site,spot,role,place.n??place.a,place.c??null);
    placed++;
  }
}

function placeMapped(site){
  const [sx,sz]=site.start,places=site.city.places??[];
  const from=place=>Math.hypot(place.x-sx,place.z-sz);
  const shops=places.filter(place=>place.n&&shopWords.test(place.c)).sort((a,b)=>from(a)-from(b));
  placeFrom(site,shops,pointKinds.mat,"pickup",pickupsPerSite,24,20);
  const homes=places.filter(place=>(place.n||place.a)&&!shopWords.test(place.c)&&from(place)>=60&&from(place)<=260);
  const quarter=place=>Math.floor(((Math.atan2(place.z-sz,place.x-sx)+Math.PI)/(2*Math.PI))*dropsPerSite)%dropsPerSite;
  const spread=[...homes].sort((a,b)=>Math.abs(from(a)-150)-Math.abs(from(b)-150));
  for(let q=0;q<dropsPerSite;q++)placeFrom(site,spread.filter(place=>quarter(place)===q),pointKinds.mailbox,"drop",1,20,40);
}

export function placeDeliveryPoints(site){
  if(site.points)return site;
  site.models??=site.boxes.map(()=>null);
  site.points=[];
  if(site.city)placeMapped(site);
  else placeGenerated(site);
  return site;
}

export function hoverOver(space,{x,y,z}){
  return {x,y:Math.max(space.height(x,z)+minimumHover,y+winchRise),z};
}

function seededRandom(seed){
  let state=(seed>>>0)||1;
  return ()=>{
    state=(state*1664525+1013904223)>>>0;
    return state/4294967296;
  };
}

const parcelsFor={pharmacy:["delivery_pharmacy_tote"],restaurant:["delivery_food_bag","delivery_pizza_stack"],fast_food:["delivery_food_bag","delivery_pizza_stack"],cafe:["delivery_food_bag"]};

function parcelFrom(point,random){
  const names=parcelsFor[point.category]??parcelKinds.map(kind=>kind.name);
  const name=names[Math.floor(random()*names.length)];
  return parcelKinds.find(kind=>kind.name===name);
}

export const STANDARD_ALLOWANCE=730,STANDARD_PACE=1;
export const standardParcels=Object.freeze([["delivery_carton_small",.4],["delivery_pharmacy_tote",.4],["delivery_food_bag",.1],["delivery_pizza_stack",.1]]);

function weightedParcel(random){
  let left=random();
  const [name]=standardParcels.slice(0,-1).find(([,weight])=>(left-=weight)<0)??standardParcels.at(-1);
  return parcelKinds.find(kind=>kind.name===name);
}

export function createStandardStream(site,{seed=1,allowance=STANDARD_ALLOWANCE,pause=[20,60]}={}){
  const pickups=(site.points??[]).filter(point=>point.role==="pickup");
  const drops=(site.points??[]).filter(point=>point.role==="drop");
  const random=seededRandom((seed^0x5bd1e995)>>>0),perMetre=site.city?.scale??1;
  let readyAt=null,count=0;
  function next(clock,room,able){
    if(!pickups.length||!drops.length||room<=0){readyAt=null;return null;}
    readyAt??=clock+pause[0]+(pause[1]-pause[0])*random();
    if(clock<readyAt)return null;
    readyAt=null;
    const from=pickups[Math.floor(random()*pickups.length)],to=drops[Math.floor(random()*drops.length)];
    const parcel=weightedParcel(random),metres=Math.hypot(to.x-from.x,to.z-from.z)/perMetre;
    const order={id:"T"+(count+1),kind:"deliver",tier:"standard",from,to,parcel,payload:parcel.kg,due:Math.round(clock+allowance+metres/STANDARD_PACE),placed:"auto"};
    if(!able(order))return null;
    count++;
    return order;
  }
  function wait(seconds){
    if(readyAt!==null)readyAt+=seconds;
  }
  return {next,wait,get placed(){return count;}};
}

export function createOrderStream(site,{seed=1,every=30,first=6,open=3}={}){
  const pickups=(site.points??[]).filter(point=>point.role==="pickup"),perMetre=site.city?.scale??1;
  const drops=(site.points??[]).filter(point=>point.role==="drop");
  const random=seededRandom(seed);
  let dueAt=first,count=0;
  function next(clock,waiting){
    if(!pickups.length||!drops.length||clock<dueAt||waiting>=open)return null;
    dueAt=clock+every*(.6+.8*random());
    const from=pickups[Math.floor(random()*pickups.length)],to=drops[Math.floor(random()*drops.length)];
    const parcel=parcelFrom(from,random);
    const span=Math.hypot(to.x-from.x,to.z-from.z)/perMetre;
    count++;
    return {id:"S"+count,kind:"deliver",from,to,parcel,payload:parcel.kg,due:Math.round(clock+60+span/2.5),placed:"auto"};
  }
  function wait(seconds){
    dueAt+=seconds;
  }
  return {next,wait,get placed(){return count;}};
}
