import {openGround} from "./city_layer.js";

export const chargerScale=1.15;
export const chargerKinds={
  deck:{name:"delivery_charge_deck",w:5.16,d:1.34,collide:.61,landing:.6,bays:[-1.3,-.2,.9,2]},
  nest:{name:"delivery_drone_nest",w:1.6,d:1.34,collide:.68,landing:.87,bays:[0]}
};
const coverReach=150,clearOfStart=4,nestsPerSite=3;
export const rates={hover:.12,distance:.035,climb:.2,payload:.05,charge:1.6};
export const policy={reserve:12,rotateAt:34,fullAt:95,maxAway:2,every:.25};

function turned(x,z,turn){
  const a=turn*Math.PI/2,c=Math.round(Math.cos(a)),s=Math.round(Math.sin(a));
  return [x*c+z*s,-x*s+z*c];
}

function footprint(spec,turn){
  const w=spec.w*chargerScale,d=spec.d*chargerScale;
  return turn%2?[d,w]:[w,d];
}

function river(u,v){
  return 1.65*Math.sin(-v*.39)+.8*Math.cos(v*.55);
}

function canyon(v){
  return -1.2*Math.sin(v*.43)+.56*Math.cos(v*.67)-2.45*Math.sin(v*.15);
}

export function dry(site,x,z){
  const scale=site.scale??1,u=x/scale,v=z/scale;
  if(site.kind==="camp"||site.kind==="valley")return Math.abs(u-river(u,v))>=3.7;
  if(site.kind==="coast")return (site.biome?.islands??[]).some(([cx,cz,rx,rz])=>Math.hypot((u-cx)/rx,(v-cz)/rz)<.7);
  if(site.kind==="synevyr")return Math.max(Math.abs(u),Math.abs(v))>=10.5;
  if(site.kind==="spider"||site.kind==="fields")return Math.abs(u)>=2.7;
  if(site.kind==="canyon")return Math.abs(u-canyon(v))>=2.3;
  return true;
}

function clearOfBoxes(site,x,z,w,d,margin){
  return site.boxes.every(([bx,bz,bw,bd])=>Math.abs(bx-x)>(bw+w)/2+margin||Math.abs(bz-z)>(bd+d)/2+margin);
}

function inside(site,x,z,w,d,margin){
  const [x0,x1,z0,z1]=site.extent;
  return x-w/2-margin>=x0&&x+w/2+margin<=x1&&z-d/2-margin>=z0&&z+d/2+margin<=z1;
}

function awayFromStart(site,x,z,w,d){
  const [sx,sz]=site.start;
  return Math.hypot(Math.max(0,Math.abs(sx-x)-w/2),Math.max(0,Math.abs(sz-z)-d/2))>=clearOfStart;
}

function fits(site,spec,x,z,turn){
  const [w,d]=footprint(spec,turn);
  if(!inside(site,x,z,w,d,2)||!awayFromStart(site,x,z,w,d)||!clearOfBoxes(site,x,z,w,d,.6))return false;
  const corners=[[0,0],[-1,-1],[-1,1],[1,-1],[1,1]].map(([a,b])=>[x+a*(w/2+.8),z+b*(d/2+.8)]);
  return corners.every(([cx,cz])=>dry(site,cx,cz));
}

function spotNear(site,spec,[ax,az]){
  for(let r=2;r<=18;r+=.75){
    for(let k=0;k<24;k++){
      const a=k*Math.PI/12,x=ax+r*Math.cos(a),z=az+r*Math.sin(a);
      for(const turn of [0,1])if(fits(site,spec,x,z,turn))return {x,z,turn,spec};
    }
  }
  return null;
}

function placeGenerated(site){
  const anchors=[site.start,...(site.stations??[]).map(i=>site.boxes[i])];
  for(const spec of [chargerKinds.deck,chargerKinds.nest]){
    const wanted=spec===chargerKinds.deck?1:nestsPerSite;
    for(let n=0;n<wanted;n++){
      const spot=anchors.map(anchor=>spotNear(site,spec,anchor)).find(Boolean);
      if(!spot)break;
      addCharger(site,spot);
    }
    if(site.chargers.length)return;
  }
}

function cells([x0,x1,z0,z1]){
  const side=coverReach*Math.SQRT2,cols=Math.ceil((x1-x0)/side),rows=Math.ceil((z1-z0)/side),out=[];
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++)out.push([x0+(c+.5)*(x1-x0)/cols,z0+(r+.5)*(z1-z0)/rows]);
  return out;
}

function placeMapped(site){
  const spec=chargerKinds.deck,[w,d]=footprint(spec,0),radius=Math.hypot(w,d)/2+.5;
  for(const centre of cells(site.extent)){
    const found=openGround(site.city,site.city.world,centre,radius,40)??openGround(site.city,site.city.world,centre,radius,40,{roads:false});
    if(!found)continue;
    const [x,z]=found;
    if(!awayFromStart(site,x,z,w,d)||!clearOfBoxes(site,x,z,w,d,1))continue;
    addCharger(site,{x,z,turn:0,spec});
  }
}

function addCharger(site,{x,z,turn,spec}){
  const [w,d]=footprint(spec,turn),h=spec.collide*chargerScale;
  const y=Math.max(h+.52,spec.landing*chargerScale+.3);
  site.boxes.push([x,z,w,d,h]);
  site.tags.push("drone charger");
  site.models.push({name:spec.name,k:chargerScale,turn});
  const bays=spec.bays.map(offset=>{
    const [dx,dz]=turned(offset*chargerScale,0,turn);
    return {x:x+dx,y,z:z+dz};
  });
  site.chargers.push({id:"C"+(site.chargers.length+1),kind:"drone",model:spec.name,x,z,turn,box:site.boxes.length-1,bays});
}

export function placeChargers(site){
  if(site.chargers)return site;
  site.models??=site.boxes.map(()=>null);
  site.chargers=[];
  if(site.city)placeMapped(site);
  else placeGenerated(site);
  return site;
}

export function startingLevels(count){
  return Array.from({length:count},(_,i)=>100-i*64/Math.max(1,count-1));
}

function baysOf(chargers){
  return chargers.flatMap((charger,c)=>charger.bays.map((bay,b)=>({...bay,charger:c,id:charger.id,bay:b,holder:-1})));
}

export function createEnergy(space,count,{levels=startingLevels(count),tuning={}}={}){
  const rate={...rates,...tuning};
  const chargers=space.site.chargers??[];
  const bays=baysOf(chargers);
  const charge=Float64Array.from(levels),used=new Float64Array(count);
  const holding=new Map();
  let last=null,since=0;
  const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
  const docked=(i,pose)=>holding.has(i)&&gap(pose,holding.get(i).bay)<.02;
  function highest(from,to){
    const length=Math.hypot(to.x-from.x,to.z-from.z),n=Math.min(48,Math.ceil(length/3)+1);
    let top=0;
    for(let k=0;k<=n;k++)top=Math.max(top,space.height(from.x+(to.x-from.x)*k/n,from.z+(to.z-from.z)*k/n));
    return top;
  }
  function legCost(from,to){
    const length=Math.hypot(to.x-from.x,to.z-from.z)*1.25+2,top=highest(from,to);
    const climb=Math.max(0,top+.3-from.y)+Math.max(0,to.y-Math.max(from.y,top+.3));
    return rate.hover*(length/4+climb/2)+rate.distance*length+rate.climb*climb;
  }
  function nearestFree(pose){
    let best=null;
    for(const bay of bays)if(bay.holder<0&&(!best||gap(pose,bay)<gap(pose,best)))best=bay;
    return best;
  }
  function spend(i,from,pose,dt,payload,wind){
    const air=Math.hypot(pose.x-from.x-wind.x*dt,pose.z-from.z-wind.z*dt);
    const cost=rate.hover*dt+rate.distance*air+rate.climb*Math.max(0,pose.y-from.y)+rate.payload*payload*dt;
    charge[i]=Math.max(0,charge[i]-cost);
    used[i]+=cost;
  }
  function step(poses,dt,{payload=[],wind={x:0,z:0}}={}){
    if(!last){last=poses.map(({x,y,z})=>({x,y,z}));return;}
    poses.forEach((pose,i)=>{
      const from=last[i],entry=holding.get(i);
      if(docked(i,pose)&&gap(pose,from)<1e-9)charge[i]=Math.min(100,charge[i]+rate.charge*dt);
      else spend(i,from,pose,dt,payload[i]??0,wind);
      if(entry?.done&&gap(pose,entry.bay)>.6){entry.bay.holder=-1;holding.delete(i);}
      from.x=pose.x;from.y=pose.y;from.z=pose.z;
    });
  }
  function finished(poses){
    const back=[];
    for(const [i,entry] of holding){
      if(entry.done||charge[i]<policy.fullAt||!docked(i,poses[i]))continue;
      entry.done=true;
      back.push(i);
    }
    return back;
  }
  function leaving(poses){
    const away=[...holding.values()].filter(entry=>!entry.done).length,leave=[];
    const order=poses.map((_,i)=>i).filter(i=>!holding.has(i)).sort((a,b)=>charge[a]-charge[b]||a-b);
    for(const i of order){
      const bay=nearestFree(poses[i]);
      if(!bay)break;
      const critical=charge[i]<=legCost(poses[i],bay)+policy.reserve;
      const rotate=charge[i]<=policy.rotateAt&&away+leave.length<policy.maxAway;
      if(!critical&&!rotate)continue;
      bay.holder=i;
      holding.set(i,{bay,done:false});
      leave.push({index:i,bay:{x:bay.x,y:bay.y,z:bay.z},charger:bay.id,charge:charge[i],critical});
      if(!critical)break;
    }
    return leave;
  }
  function due(poses,dt){
    since+=dt;
    if(since<policy.every||!bays.length)return {leave:[],back:[]};
    since=0;
    return {back:finished(poses),leave:leaving(poses)};
  }
  function affords(i,from,to){
    const bay=nearestFree(to)??bays.find(b=>b.holder===i);
    if(!bay)return false;
    return charge[i]-legCost(from,to)-legCost(to,bay)>=policy.reserve;
  }
  function snapshot(poses){
    return {
      charge:[...charge],used:[...used],
      drones:[...charge].map((_,i)=>!holding.has(i)?"working":holding.get(i).done?"charged":docked(i,poses[i])?"charging":"to charger"),
      chargers:chargers.map((c,k)=>({id:c.id,bays:bays.filter(b=>b.charger===k).map(b=>b.holder)}))
    };
  }
  return {step,due,affords,snapshot,legCost,charge:i=>charge[i],get used(){return [...used];},get chargers(){return chargers;}};
}
