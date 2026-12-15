import {openGround} from "./city_layer.js";

export const chargerScale=1.15;
export const chargerKinds={
  deck:{name:"delivery_charge_deck",w:5.16,d:1.34,height:1.34,landing:.61,bays:[-1.3,-.2,.9,2],rate:1.6,
    parts:[[.35,0,4.4,1.3,.61,true],[-2.25,.005,.66,.67,1.34,false]]},
  nest:{name:"delivery_drone_nest",w:1.6,d:1.34,height:1.574,landing:.9,bays:[0],rate:1.6,
    parts:[[0,0,1.32,1.24,.9,true],[-.6804,0,.2409,1.24,1.574,false],[.6804,0,.2409,1.24,1.574,false],[-.3,-.64,.2,.12,1.574,false]]},
  swap:{name:"delivery_swap_cabinet",w:1.3,d:1.18,height:2.23,landing:2.23,bays:[0],rate:9,
    parts:[[0,.01,1.14,.76,2.12,true],[0,0,1.3,1.1,2.23,true],[0,-.488,.48,.276,2.2,true]]},
  mast:{name:"delivery_mast_charger",w:.92,d:.92,height:4.21,landing:4.202,bays:[0],rate:1.2,
    parts:[[0,0,.56,.56,1.03,false],[0,0,.2,.2,4,true],[0,0,.916,.916,4.202,true]]}
};
export const skids=.19;
const coverReach=150,clearOfStart=4,cabinetsPerSite=3,airGap=.5;
export const rates={hover:.07,distance:.018,climb:.07,payload:.05,charge:1.6};
export const policy={reserve:12,rotateAt:34,fullAt:95,maxAway:1,every:.25};

export function turned(x,z,turn){
  const a=turn*Math.PI/2,c=Math.round(Math.cos(a)),s=Math.round(Math.sin(a));
  return [x*c+z*s,-x*s+z*c];
}

export function footprint(spec,turn){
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

export function spotNear(site,spec,[ax,az]){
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
  for(const spec of [chargerKinds.deck,chargerKinds.swap]){
    const wanted=spec===chargerKinds.deck?1:cabinetsPerSite;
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

function openFootprint(site,spec,x,z,turn,roads){
  const long=spec.w*chargerScale,half=spec.d*chargerScale/2+.5,count=Math.max(1,Math.ceil((long+1)/(2*half)));
  for(let k=0;k<count;k++){
    const along=count===1?0:(k/(count-1)-.5)*(long+1-2*half);
    const [dx,dz]=turned(along,0,turn);
    if(!openGround(site.city,site.city.world,[x+dx,z+dz],half,0,{roads}))return false;
  }
  return true;
}

export function mappedSpot(site,spec,[cx,cz],reach){
  for(const roads of [true,false]){
    for(let r=0;r<=reach;r+=1.5){
      const steps=Math.max(1,Math.round(Math.PI*r));
      for(let k=0;k<steps;k++){
        const a=2*Math.PI*k/steps,x=cx+r*Math.cos(a),z=cz+r*Math.sin(a);
        for(const turn of [0,1]){
          const [w,d]=footprint(spec,turn);
          if(awayFromStart(site,x,z,w,d)&&clearOfBoxes(site,x,z,w,d,1)&&openFootprint(site,spec,x,z,turn,roads))return {x,z,turn,spec};
        }
      }
    }
  }
  return null;
}

function placeMapped(site){
  const home=mappedSpot(site,chargerKinds.deck,site.start,30);
  if(home)addCharger(site,home);
  const kinds=[chargerKinds.swap,chargerKinds.deck,chargerKinds.mast];
  cells(site.extent).forEach((centre,k)=>{
    const spot=mappedSpot(site,kinds[k%kinds.length],centre,40);
    if(spot&&site.chargers.every(c=>Math.hypot(c.x-spot.x,c.z-spot.z)>60))addCharger(site,spot);
  });
}

export function solidsOf(spec,x,z,turn){
  return spec.parts.map(([px,pz,pw,pd,top,landing])=>{
    const [dx,dz]=turned(px*chargerScale,pz*chargerScale,turn);
    const [w,d]=turn%2?[pd,pw]:[pw,pd];
    const h=landing?top*chargerScale+skids-airGap:top*chargerScale;
    return [x+dx,z+dz,w*chargerScale,d*chargerScale,h];
  });
}

function addCharger(site,{x,z,turn,spec}){
  const [w,d]=footprint(spec,turn),h=spec.height*chargerScale;
  const y=spec.landing*chargerScale+skids+.02;
  site.boxes.push([x,z,w,d,h]);
  site.tags.push("drone charger");
  site.models.push({name:spec.name,k:chargerScale,turn});
  const bays=spec.bays.map(offset=>{
    const [dx,dz]=turned(offset*chargerScale,0,turn);
    return {x:x+dx,y,z:z+dz};
  });
  site.chargers.push({id:"C"+(site.chargers.length+1),kind:"drone",model:spec.name,rate:spec.rate,x,z,turn,box:site.boxes.length-1,bays,solids:solidsOf(spec,x,z,turn)});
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
  return Array.from({length:count},(_,i)=>100-i*36/Math.max(1,count-1));
}

function baysOf(chargers){
  return chargers.flatMap((charger,c)=>charger.bays.map((bay,b)=>({...bay,charger:c,id:charger.id,rate:charger.rate,bay:b,holder:-1})));
}

function spotsOf(space,chargers){
  return chargers.flatMap((charger,c)=>{
    const [ax,az]=turned(1,0,charger.turn),reach=2.6;
    const sides=charger.bays.length>1?[[-az,ax],[az,-ax]]:[[1,0],[-1,0],[0,1],[0,-1]];
    return charger.bays.flatMap(bay=>sides.map(([px,pz])=>{
      const x=bay.x+px*reach,z=bay.z+pz*reach,ground=space.height(x,z);
      return {x,y:ground+.02,z,ground,charger:c,id:charger.id,holder:-1};
    })).filter(spot=>spot.ground<1&&space.safe(spot.x,spot.y,spot.z));
  });
}

export function createEnergy(space,count,{levels=startingLevels(count),tuning={}}={}){
  const rate={...rates,...tuning};
  const chargers=space.site.chargers??[];
  const bays=baysOf(chargers),spots=spotsOf(space,chargers);
  const charge=Float64Array.from(levels),used=new Float64Array(count);
  const holding=new Map();
  let last=null,since=0;
  const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
  const docked=(i,pose)=>Boolean(holding.get(i)?.bay)&&gap(pose,holding.get(i).bay)<.02;
  const parked=(i,pose)=>Boolean(holding.get(i)?.spot)&&gap(pose,holding.get(i).spot)<.02;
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
  function pathCost(from,path){
    let cost=0,at=from;
    for(const point of path){cost+=legCost(at,point);at=point;}
    return cost;
  }
  function nearest(pose,usable){
    let best=null;
    for(const bay of bays)if(usable(bay)&&(!best||gap(pose,bay)<gap(pose,best)))best=bay;
    return best;
  }
  const nearestFree=pose=>nearest(pose,bay=>bay.holder<0);
  function nearestSpot(pose){
    let best=null;
    for(const spot of spots)if(spot.holder<0&&(!best||gap(pose,spot)<gap(pose,best)))best=spot;
    return best;
  }
  const pose=({x,y,z})=>({x,y,z});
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
      const still=gap(pose,from)<1e-9;
      if(docked(i,pose)&&still)charge[i]=Math.min(100,charge[i]+(entry.bay.rate??rate.charge)*dt);
      else if(!(parked(i,pose)&&still))spend(i,from,pose,dt,payload[i]??0,wind);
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
  function leaving(poses,keep){
    const away=[...holding.values()].filter(entry=>!entry.done).length,leave=[];
    const order=poses.map((_,i)=>i).filter(i=>!holding.has(i)).sort((a,b)=>charge[a]-charge[b]||a-b);
    for(const i of order){
      const bay=nearestFree(poses[i]),closest=bay??nearest(poses[i],()=>true);
      if(!closest)break;
      const critical=charge[i]<=legCost(poses[i],closest)+policy.reserve;
      const rotate=Boolean(bay)&&!keep(i)&&charge[i]<=policy.rotateAt&&away+leave.length<policy.maxAway;
      if(!critical&&!rotate)continue;
      const place=bay??nearestSpot(closest);
      if(!place)continue;
      place.holder=i;
      holding.set(i,bay?{bay,done:false}:{bay:null,spot:place,done:false});
      leave.push({index:i,bay:pose(place),charger:place.id,charge:charge[i],critical,queued:!bay});
      if(!critical)break;
    }
    return leave;
  }
  function landing(){
    const moves=[];
    for(const [i,entry] of holding){
      if(entry.bay)continue;
      const bay=nearestFree(entry.spot);
      if(!bay)continue;
      entry.spot.holder=-1;
      bay.holder=i;
      holding.set(i,{bay,done:false});
      moves.push({index:i,bay:pose(bay),charger:bay.id});
    }
    return moves;
  }
  function due(poses,dt,keep=()=>false){
    since+=dt;
    if(since<policy.every||!bays.length)return {leave:[],back:[],moves:[],checked:false};
    since=0;
    const back=finished(poses);
    return {back,moves:landing(),leave:leaving(poses,keep),checked:true};
  }
  function margin(i,from,path){
    const bay=nearest(path.at(-1),()=>true);
    if(!bay)return -Infinity;
    return charge[i]-pathCost(from,path)-legCost(path.at(-1),bay)-policy.reserve;
  }
  function request(i,pose){
    if(holding.has(i)&&!holding.get(i).done)return null;
    if(holding.has(i))release(i);
    const bay=nearestFree(pose),place=bay??nearestSpot(nearest(pose,()=>true)??pose);
    if(!place)return null;
    place.holder=i;
    holding.set(i,bay?{bay,done:false}:{bay:null,spot:place,done:false});
    return {index:i,bay:{x:place.x,y:place.y,z:place.z},charger:place.id,charge:charge[i],critical:false,queued:!bay};
  }
  function release(i){
    const entry=holding.get(i);
    if(!entry)return false;
    if(entry.bay)entry.bay.holder=-1;
    if(entry.spot)entry.spot.holder=-1;
    holding.delete(i);
    return true;
  }
  function snapshot(poses){
    return {
      charge:[...charge],used:[...used],
      drones:[...charge].map((_,i)=>!holding.has(i)?"working":holding.get(i).done?"charged":!holding.get(i).bay?"queued":docked(i,poses[i])?"charging":"to charger"),
      chargers:chargers.map((c,k)=>({id:c.id,bays:bays.filter(b=>b.charger===k).map(b=>b.holder)}))
    };
  }
  const recharging=i=>holding.has(i)&&!holding.get(i).done;
  return {step,due,margin,request,release,recharging,snapshot,legCost,pathCost,range:100/(rate.distance+rate.hover/4),charge:i=>charge[i],get used(){return [...used];},get chargers(){return chargers;}};
}
