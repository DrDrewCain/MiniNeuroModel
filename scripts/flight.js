import {bidRow,chooseVehicle,onTime,wattHours} from "./dispatch.js";
import {hoverOver} from "./delivery.js";
import {droneLimits} from "./drone_limits.js";
import {policy} from "./energy.js";
export const parcels = [
  ["red",0xe13a39,45], ["blue",0x2471ef,114], ["green",0x27bc78,153],
  ["yellow",0xf9bf20,198], ["purple",0x9041de,135], ["orange",0xff7325,90]
];
const clearance = .45;
const maxAltitude = site => site.ceiling ?? (site.kind==="city"?36:16);
const floorHeight = .85;
const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
const norm = text => text.toLowerCase().replace(/[_-]+/g," ").replace(/\s+/g," ").trim();
const names = site => site.boxes.map(([x,z,w,d,h],i)=>({x,z,w,d,h,i,name:norm(site.tags[i])}));
const isInside = ({extent:[x0,x1,z0,z1]},x,z) =>
  x>=x0+clearance && x<=x1-clearance && z>=z0+clearance && z<=z1-clearance;

export function packagesFor(site, random) {
  const pool = names(site).filter(b => (!site.stations || site.stations.includes(b.i))
    && Math.min(b.w,b.d)>=.56 && isInside(site,b.x,b.z)
    && !["column","wall","barrier","door frame","fence","pine","aspen","stone"].includes(b.name)
    && !site.boxes.some(([x,z,w,d,h])=>h>b.h+.85 && Math.abs(x-b.x)<w/2+.5 && Math.abs(z-b.z)<d/2+.5));
  const origin = {x:site.start[0],z:site.start[1]};
  const chosen = [];
  let from = origin;
  while (pool.length && chosen.length<parcels.length) {
    pool.sort((a,b)=>distance(from,a)-distance(from,b));
    const index = Math.floor(random()*Math.min(pool.length,3));
    const item = pool.splice(index,1)[0];
    if(chosen.some(p=>distance(item,p)<1.35))continue;
    chosen.push(item);
    from = item;
  }
  for(const [x,z] of site.waypoints??[]){
    if(chosen.length===parcels.length)break;
    if(!isInside(site,x,z)||distance(origin,{x,z})<1.5||chosen.some(p=>distance(p,{x,z})<1.35))continue;
    if(site.boxes.some(([bx,bz,w,d])=>Math.abs(bx-x)<w/2+.5&&Math.abs(bz-z)<d/2+.5))continue;
    chosen.push({x,z,h:0});
  }
  const colors = parcels.slice(0,chosen.length);
  for(let i=colors.length-1;i>0;i--){
    const j=Math.floor(random()*(i+1));
    [colors[i],colors[j]]=[colors[j],colors[i]];
  }
  return chosen.map(({x,z,h},i)=>({x,z,top:h+.32,color:colors[i]}));
}

export function labelCells(id) {
  return Array.from({length:36},(_,i)=>{
    const x=i%6,y=Math.floor(i/6);
    if(x===0||x===5||y===0||y===5)return "#00f0ff";
    const k=4*(y-1)+x-1;
    return ((id >> (k%8))&1) !== Number(k>=8) ? "#ffffff" : "#050505";
  });
}

export function readLabel(pixels,w,h) {
  const cyan = i => pixels[i]<70 && pixels[i+1]>180 && pixels[i+2]>190;
  const at=(x,y)=>4*(y*w+x);
  const cx=Math.floor(w/2),cy=Math.floor(h/2);
  const edge=(dx,dy)=>{
    for(let k=2;k<Math.min(w,h)/2;k++){
      if(cyan(at(cx+k*dx,cy+k*dy))){
        while(k+1<Math.min(w,h)/2 && cyan(at(cx+(k+1)*dx,cy+(k+1)*dy)))k++;
        return k;
      }
    }
    return -1;
  };
  const l=edge(-1,0),r=edge(1,0),t=edge(0,-1),b=edge(0,1);
  const width=l+r+1,height=t+b+1;
  if(Math.min(l,r,t,b)<6 || Math.abs(l-r)>3 || Math.abs(t-b)>3 || Math.abs(width-height)>2)return null;
  let word=0;
  for(let y=0;y<6;y++)for(let x=0;x<6;x++){
    const i=at(cx-l+Math.floor((x+.5)*width/6),cy-t+Math.floor((y+.5)*height/6));
    if(x===0||y===0||x===5||y===5){
      if(!cyan(i))return null;
    } else {
      if(Math.min(pixels[i],pixels[i+1],pixels[i+2])>200)word|=1<<(4*(y-1)+x-1);
      else if(Math.max(pixels[i],pixels[i+1],pixels[i+2])>60)return null;
    }
  }
  const id=word&255;
  if((word>>8)!==(255^id)||!parcels.some(p=>p[2]===id))return null;
  return {id,rect:[cx-l,cy-t,width,height]};
}

const scanCell=8;
const cellKey=(x,z)=>(Math.floor(x/scanCell)+32768)*65536+Math.floor(z/scanCell)+32768;

function boxCells(boxes){
  const cells=new Map();
  for(const box of boxes){
    const [bx,bz,w,d]=box,rx=w/2+clearance,rz=d/2+clearance;
    for(let i=Math.floor((bx-rx)/scanCell);i<=Math.floor((bx+rx)/scanCell);i++)
      for(let j=Math.floor((bz-rz)/scanCell);j<=Math.floor((bz+rz)/scanCell);j++){
        const key=(i+32768)*65536+j+32768;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(box);
      }
  }
  return cells;
}

export function airspace(site,packages) {
  const pads=packages.map(({x,z,top})=>({x,z,y:top+1.12}));
  const solids=new Map([...(site.chargers??[]),...(site.points??[])].map(item=>[item.box,item.solids]));
  const local=[...site.boxes.flatMap((box,i)=>solids.get(i)??[box]),...packages.map(({x,z,top})=>[x,z,.54,.5,top])];
  const boxes=[...(site.city?.solids??[]),...local];
  const cells=boxCells(local);
  const scan=(x,z)=>(cells.get(cellKey(x,z))??[]).reduce((y,[bx,bz,w,d,h])=>
    Math.abs(bx-x)<=w/2+clearance && Math.abs(bz-z)<=d/2+clearance ? Math.max(y,h+.5) : y,floorHeight);
  const height=site.city?(x,z)=>Math.max(scan(x,z),site.city.roofAt(x,z,clearance+1e-7)+.5):scan;
  const safe=(x,y,z)=>[x,y,z].every(Number.isFinite)&&isInside(site,x,z)&&y<=maxAltitude(site)&&y>=height(x,z);
  const home={x:site.start[0],z:site.start[1]};
  home.y=Math.max(2.3,height(home.x,home.z));
  const [x0,x1,z0,z1]=site.extent;
  home.x=Math.max(x0+clearance,Math.min(x1-clearance,home.x));
  home.z=Math.max(z0+clearance,Math.min(z1-clearance,home.z));
  home.y=Math.max(home.y,height(home.x,home.z));
  return {site,pads,height,safe,home,boxes};
}

const across=motion=>({speed:motion.cruise,acceleration:Math.min(motion.speedUp,motion.braking)});
const upward=motion=>({speed:motion.climb,acceleration:Math.min(motion.liftUp,motion.liftBraking)});
const downward=motion=>({speed:motion.descent,acceleration:Math.min(motion.liftUp,motion.liftBraking)});
function travelSeconds(length,speed,speedUp,braking,initial=0){
  if(initial<0)return -initial/braking+travelSeconds(length+initial*initial/(2*braking),speed,speedUp,braking);
  const stopping=initial*initial/(2*braking);
  if(stopping>length)return initial/braking+travelSeconds(stopping-length,speed,speedUp,braking);
  const cruising=(speed*speed-initial*initial)/(2*speedUp)+speed*speed/(2*braking);
  if(length>=cruising)return (speed-initial)/speedUp+speed/braking+(length-cruising)/speed;
  const peak=Math.sqrt((length+initial*initial/(2*speedUp))/(1/(2*speedUp)+1/(2*braking)));
  return (peak-initial)/speedUp+peak/braking;
}

function acrossSeconds(motion,length,from,path,velocity){
  const ahead=path.find(p=>Math.hypot(p.x-from.x,p.z-from.z)>1e-9)??from,gap=Math.hypot(ahead.x-from.x,ahead.z-from.z)||1;
  const ux=(ahead.x-from.x)/gap,uz=(ahead.z-from.z)/gap,along=velocity.x*ux+velocity.z*uz;
  const sideways=Math.hypot(velocity.x-along*ux,velocity.z-along*uz),{cruise,speedUp,braking}=motion;
  return Math.max(travelSeconds(length,cruise,speedUp,braking,along),travelSeconds(0,cruise,speedUp,braking,sideways));
}
const smoothstepSeconds=(length,{speed,acceleration})=>Math.max(1.5*length/speed,Math.sqrt(6*length/acceleration));

export function flightPlan(space,pose,to) {
  return drain(flightPlanning(space,pose,to));
}

function* flightPlanning(space,pose,to) {
  if(!space.safe(to.x,to.y,to.z)||!space.safe(pose.x,pose.y,pose.z))throw Error("Outside flight bounds or too close to an obstacle");
  let cruise=Math.max(pose.y,to.y);
  const boxes=space.boxes;
  for(let k=0;k<boxes.length;k++){
    if((k&4095)===4095)yield;
    const [x,z,w,d,h]=boxes[k];
    let first=0,last=1;
    for(const [a,b,c,r] of [[pose.x,to.x,x,w/2+clearance],[pose.z,to.z,z,d/2+clearance]]){
      if(a===b){if(Math.abs(a-c)>r)last=-1;continue;}
      const left=(c-r-a)/(b-a),right=(c+r-a)/(b-a);
      first=Math.max(first,Math.min(left,right));last=Math.min(last,Math.max(left,right));
    }
    if(first<=last && h+.5>cruise)cruise=h+.85;
  }
  if(cruise>maxAltitude(space.site))throw Error("No overhead clearance");
  const stages=[];
  let from={x:pose.x,y:pose.y,z:pose.z};
  const motion=motionOf(space),leg=(end,phase,limits)=>{
    const length=Math.hypot(distance(from,end),end.y-from.y);
    if(length>1e-7)stages.push({from,end,phase,elapsed:0,duration:Math.max(.45,smoothstepSeconds(length,limits))});
    from=end;
  };
  leg({x:pose.x,y:cruise,z:pose.z},"Climbing",upward(motion));
  leg({x:to.x,y:cruise,z:to.z},"Flying",across(motion));
  leg(to,"Descending",downward(motion));
  return stages;
}

export function advanceFlight(stages,pose,dt) {
  while(stages.length&&dt>0){
    const leg=stages[0],{from,end,duration}=leg;
    const step=Math.min(dt,duration-leg.elapsed);
    dt-=step;leg.elapsed+=step;
    const t=leg.elapsed/duration,blend=t*t*(3-2*t);
    for(const key of ["x","y","z"])pose[key]=from[key]+(end[key]-from[key])*blend;
    if(distance(from,end)>.001){
      const delta=Math.atan2(end.z-from.z,end.x-from.x)-pose.yaw;
      pose.yaw+=Math.max(-droneLimits.yaw*step,Math.min(droneLimits.yaw*step,Math.atan2(Math.sin(delta),Math.cos(delta))));
    }
    if(leg.elapsed>=duration){
      for(const key of ["x","y","z"])pose[key]=end[key];
      stages.shift();
    }
  }
  return !stages.length;
}

export function destination(space,x,z,label,y) {
  const to={x,z,y:y??Math.max(2.3,space.height(x,z)+.65)};
  if(!space.safe(x,to.y,z))throw Error("Outside the map or unsafe altitude");
  return {type:"fly",label,to};
}

const everyone="(?:all(?: (?:the|of the|my))?(?: drones)?|everyone|everybody|every drone|the fleet|fleet|all of you)";
const vehicleActions=[
  ["charge",/^(?:(?:go|please)(?: and)? )?(?:re)?charge(?: up| now)?$|^go (?:to )?(?:re)?charg(?:e|ing|er)$|^(?:go )?to (?:a |the )?charger$/],
  ["home",/^(?:(?:come|go|fly|head|return)(?: back)? )?home$|^return(?: to base)?$|^come back$/],
  ["survey",/^(?:go )?back to (?:the )?survey(?:ing)?$|^(?:resume |go )?survey(?:ing)?$|^back to work$/],
  ["stop",/^(?:stop|hold|hover|wait)(?: there| here| now)?$/]
];

function vehicleAction(rest){
  for(const [action,pattern] of vehicleActions)if(pattern.test(rest))return {action,place:null};
  const go=rest.match(/^(?:(?:go|fly|head|move|travel) )?to (.+)$/);
  return go?{action:"go",place:go[1].replace(/^the /,"")}:null;
}

export function vehicleCommand(raw){
  const text=raw.toLowerCase().trim().replace(/[.!?]+$/,"").replace(/^please\s+/,"").replace(/\s+/g," ");
  const sent=text.match(/^send (?:d|drone ?)(\d+) (.+)$/);
  if(sent){
    const rest=/^(?:to |home$|back )/.test(sent[2])?sent[2]:"to "+sent[2];
    const act=vehicleAction(rest.replace(/^to (home|(?:a |the )?charger|charge|recharge)$/,"$1"));
    return act?{drones:[+sent[1]-1],...act}:null;
  }
  const one=text.match(/^(?:d|drone ?)(\d+)[,:]? (.+)$/);
  const all=one?null:text.match(new RegExp("^"+everyone+"[,:]? (.+)$"));
  const rest=one?.[2]??all?.[1];
  if(!rest)return null;
  const act=vehicleAction(rest);
  return act?{drones:one?[+one[1]-1]:"all",...act}:null;
}

export function command(space,pose,raw) {
  const text=raw.toLowerCase().trim().replace(/[.!?]+$/,"").replace(/^please\s+/,"").replace(/\s+/g," ");
  const addressed=vehicleCommand(text);
  if(addressed?.action==="go"){
    const inner=command(space,pose,"fly to "+addressed.place);
    if(inner.type!=="fly")throw Error("Send a drone to a place, e.g. “D4 go to Cloud Gate”");
    return {type:"vehicle",...addressed,to:inner.to,label:inner.label};
  }
  if(addressed)return {type:"vehicle",...addressed,label:addressed.action};
  if(/^(stop|halt|pause|hover|hold|cancel|abort)( now)?$/.test(text))return {type:"stop"};
  if(text==="resume")return {type:"resume"};
  if(/^(survey|patrol|survey the area|patrol the area|scan the area|monitor parcels)$/.test(text))return {type:"survey",label:"Survey"};
  if(/^(?:return(?: to)?|go|fly|go back to|fly back to)?\s*(home|start|base)$/.test(text))return {type:"fly",label:"Home",to:space.home};
  const name=text.replace(/^(?:go to|fly to|head to|navigate to|move to|visit|inspect|locate|find|look for|search for|show me|check|patrol|monitor|survey|go|fly|move) /,"").replace(/^the /,"");
  const coord=name.match(/^x?\s*(-?\d+(?:\.\d+)?)(?:\s*,\s*|\s+)z?\s*(-?\d+(?:\.\d+)?)$/);
  if(coord)return destination(space,+coord[1],+coord[2],"X "+coord[1]+" · Z "+coord[2]);
  const relative=name.match(/^(forward|forwards|back|backward|left|right|up|down|higher|lower) (\d+(?:\.\d+)?)\s*(?:m|metres?|meters?)?$/);
  if(relative){
    const [,direction,n]=relative;
    if(!(+n>0))throw Error("Choose a positive distance");
    if(["up","down","higher","lower"].includes(direction)){
      const height=pose.y+(["up","higher"].includes(direction)?1:-1)*+n;
      return destination(space,pose.x,pose.z,name,height);
    }
    const angle=pose.yaw+({left:-.5,right:.5,back:1,backward:1}[direction]??0)*Math.PI;
    const x=pose.x+Math.cos(angle)*+n,z=pose.z+Math.sin(angle)*+n;
    return destination(space,x,z,name,Math.max(pose.y,space.height(x,z)+.1));
  }
  const color=parcels.find(([c])=>new RegExp("^"+c+"(?: parcel| package| box)?$").test(name));
  if(color){
    if(parcels.indexOf(color)>=space.pads.length)throw Error("That parcel is absent from this site");
    return {type:"search",id:color[2],label:color[0]+" parcel"};
  }
  const key=norm(name).replace(/\b0+(\d+)/g,"$1");
  const zones=space.site.zones.filter(z=>norm(z.name).replace(/\b0+(\d+)/g,"$1")===key || norm(z.kind)===key);
  if(zones.length>1)throw Error("Specify a zone, e.g. "+norm(zones[0].name));
  if(zones.length){
    const {rect:[a,b,c,d],name}=zones[0];
    return destination(space,(a+b)/2,(c+d)/2,norm(name));
  }
  const [,nearest,tag,index]=key.match(/^(nearest )?([a-z ]+?)(?: #?(\d+))?$/)??[];
  const objects=names(space.site).filter(o=>o.name===tag);
  if(nearest)objects.sort((a,b)=>distance(a,pose)-distance(b,pose));
  if(objects.length>1&&!nearest&&!index)throw Error("Choose "+tag+" 1–"+objects.length+" or nearest "+tag);
  const item=objects[Number(index??1)-1];
  if(item)return destination(space,item.x,item.z,key);
  throw Error("I couldn’t match that. Try a place name, “Factory”, “Find the red parcel” or “D3 go recharge”.");
}


export const regions = {coast:"Beacon Isles", canyon:"Copper Basin", camp:"Pine Crossing",city:"City blocks",
  valley:"River Valley", spider:"Silkwood", fields:"Farmland · simulation", synevyr:"Lake Synevyr"};

export function worldRequest(raw){
  const text=norm(raw).replace(/[.!?]+$/,"").replace(/^please /,"");
  if(/^(?:find|inspect|monitor|patrol|fly|go|survey|return|stop|hold|resume|move|visit|locate|head|check)\b/.test(text))return null;
  if(/^(?:river|river camp|ridge|camp tent|solar array|pine|farmhouse|lake)$/.test(text))return null;
  const rules=[
    ["synevyr",/\b(synevyr|synevir|carpathians?|lake|real ukraine|mapped ukraine)\b/],
    ["spider",/\b(spiders?|arachnids?|webbed|silkwood|cobwebs?)\b/],
    ["fields",/\b(battlefield|battle field|ruins?|farmland)\b/],
    ["synevyr",/\b(ukraine|ukrainian)\b/],
    ["canyon",/\b(mesa|desert|canyon|badlands|copper basin)\b/],
    ["coast",/\b(beach|coast|coastal|islands?|ocean|harbou?r|beacon isles)\b/],
    ["camp",/\b(pine|camp|forest|campsite|woodland|mountain|river)\b/],
    ["valley",/\bvalley\b/],
    ["city",/\b(town|city|urban|downtown|streets?|village|suburb|neighbou?rhood)\b/],
    ["workshop",/\b(factory|factories|workshop|production floor|manufacturing|assembly line|industrial plant)\b/],
    ["offices",/\b(offices?|office building)\b/],
    ["yard",/\b(yard|depot|shipping port|container terminal)\b/],
    ["racking",/\b(warehouses?|storage|racking|stockroom|distribution cent(?:er|re))\b/]
  ];
  const kind=rules.find(([,pattern])=>pattern.test(text))?.[0];
  if(!kind)return /\b(biome|world|environment|scenario|landscape|scene)\b/.test(text)?{kind:null}:null;
  const large=/\b(large|big|huge|vast|massive)\b/.test(text);
  const size=!Object.hasOwn(regions,kind)?(large?"x60":"x9"):large?"large":/\bmedium\b/.test(text)?"medium":"small";
  return {kind,size};
}

function district(seed,size,random,manifest,profile){
  const map=profile?.map;
  const cols=({small:8,medium:10,large:12})[size]??8,rows=cols;
  const w=map?map.width/2:cols*12,d=map?map.depth/2:rows*10;
  const roads=map?.roads??[],parks=map?.parks??[];
  const site={kind:"city",seed,size,scale:1,shell:"field",terrain:"street_grid",
    extent:[-w,w,-d,d],start:[0,0,0],boxes:[],tags:[],models:[],stations:[],zones:[],goals:[[0,0]],
    district:{mapped:Boolean(map),roads,parks,water:map?.water??[],width:w*2,depth:d*2}};
  const assets=new Map(manifest.models.map(a=>[a.name,a.box]));
  const choose=values=>values[Math.floor(random()*values.length)];
  const population=profile?.population??1200000,lat=Math.abs(profile?.latitude??45);
  const tree=lat>55?"field_pine":lat>30?"field_aspen":"fan_palm";
  const free=(x,z,a,b,gap=.12)=>Math.abs(x)+a/2<w && Math.abs(z)+b/2<d &&
    !site.boxes.some(([cx,cz,cw,cd])=>Math.abs(x-cx)<(a+cw)/2+gap && Math.abs(z-cz)<(b+cd)/2+gap);
  function place(name,x,z,turn=0,k=1,fit=null,tag=name.replace(/^field_/,"")){
    const box=assets.get(name);
    if(!box)throw Error("Missing Blender model "+name);
    const [a,b,h]=fit??[box[turn%2]*k,box[1-turn%2]*k,box[2]*k];
    if(!free(x,z,a,b))return false;
    const stretch=fit?[a/box[0],h/box[2],b/box[1]]:null;
    site.boxes.push([x,z,a,b,h]);
    site.models.push({name,k,turn,stretch});
    site.tags.push(tag);
    return true;
  }
  function building(x,z,a,b,height){
    const h=Math.min(26,Math.max(2.2,height));
    const style=h>12?choose(["city_silver","city_copper","city_night","city_limestone","city_terrace"]):
      h<4?"city_shop":choose(["city_brick","city_stone","city_glass","city_terrace","city_limestone"]);
    if(Math.min(a,b)<1.1)return;
    for(const factor of [.965,.87,.72,.54]){
      if(place(style,x,z,random()<.5?0:2,1,[a*factor,b*factor,h]))return;
    }
  }
  if(map){
    const sites=map.buildings.slice().sort((a,b)=>b[2]*b[3]-a[2]*a[3]);
    for(const [x,z,a,b,h] of sites){
      building(x,z,Math.min(a,2*(w-Math.abs(x))),Math.min(b,2*(d-Math.abs(z))),
        h?2+Math.pow(h,.66)*.68:3+random()*Math.min(11,a+b));
    }
  }else{
    for(let i=0;i<=cols;i++){
      const x=-w+i*24,z=-d+i*20;
      const width=i%4?3.3:5.4;
      roads.push([width,[[x,-d],[x,d]]],[width,[[-w,z],[w,z]]]);
    }
    for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
      const x=-w+12+col*24,z=-d+10+row*20;
      const centre=1-Math.min(1,Math.hypot(x/w,z/d));
      if(random()<(population>800000?.09:.19)){
        parks.push([[x-8,z-6],[x+8,z-6],[x+8,z+6],[x-8,z+6]]);
        for(let n=0;n<13;n++)place(tree,x+random()*14-7,z+random()*10-5,n%4,.5+random()*.56);
        continue;
      }
      for(const dx of [-5.6,0,5.6])for(const dz of [-3,3]){
        if(random()<.12)place(tree,x+dx,z+dz,0,1.3);
        else building(x+dx,z+dz,4.1+random()*1.42,4.3+random()*1.46,
          2.4+random()*(population>800000?7+centre*16:population>120000?4+centre*7:3));
      }
    }
  }
  site.district.buildings=site.models.filter(m=>m.stretch).length;
  const streets=[];
  for(const [width,line] of roads){
    if(width<2)continue;
    for(let i=1;i<line.length;i++){
      const [x,z]=line[i-1],dx=line[i][0]-x,dz=line[i][1]-z;
      const length=Math.hypot(dx,dz);
      for(let t=1;t<length;t+=3){
        const px=x+dx*t/length,pz=z+dz*t/length;
        if(Math.abs(px)<w-3&&Math.abs(pz)<d-3)streets.push([px,pz,dx/length,dz/length,width]);
      }
    }
  }
  function closest(tx,tz,r){
    const best=streets.slice().sort(([x,z],[a,b])=>Math.hypot(tx-x,tz-z)-Math.hypot(tx-a,tz-b))
      .find(([x,z])=>free(x,z,r,r));
    if(!best)throw Error("No clear street in this district");
    return best;
  }
  const [hx,hz]=closest(0,0,4);
  site.start=[hx,hz,-Math.PI/2];
  for(const sx of [-.42,0,.42])for(const sz of [-.34,.34]){
    const [x,z]=closest(sx*w,sz*d,2.6);
    if(!place(choose(["crate_slatted","crate_low","crate_painted"]),x,z,0,1,null,"supply crate"))
      throw Error("Cannot fit inspection point");
    site.stations.push(site.boxes.length-1);
  }
  const lanes=[];
  for(const [width,line] of roads){
    if(width<3)continue;
    for(let i=1;i<line.length;i++){
      const [x,z]=line[i-1],[u,v]=line[i];
      lanes.push([Math.min(x,u),Math.max(x,u),Math.min(z,v),Math.max(z,v)]);
    }
  }
  function roadside(name,x,z,turn,k){
    const box=assets.get(name),w=box[turn%2]*k/2+1.68,d=box[1-turn%2]*k/2+1.68;
    if(!lanes.some(([a,b,c,e])=>x>a-w&&x<b+w&&z>c-d&&z<e+d))place(name,x,z,turn,k);
  }
  for(const [x,z,dx,dz,width] of streets){
    if(Math.hypot(x-hx,z-hz)<4)continue;
    const side=random()<.5?1:-1;
    const turn=Math.abs(dx)>Math.abs(dz)?0:1;
    const curb=side*(width/2+.59);
    if(random()<.065)roadside("vehicle_van",x-dz*curb,z+dx*curb,turn,.49);
    if(random()<.19){
      const offset=side*(width/2+1.05);
      roadside(random()<.85?tree:"planter_trough",x-dz*offset,z+dx*offset,turn,.45+random()*.23);
    }
  }
  for(let i=0;i<cols*rows;i++){
    const col=(i*(cols===12?5:3))%cols,row=(Math.floor(i/cols)+3*col)%rows;
    const x=-w+col*2*w/cols,z=-d+row*2*d/rows;
    site.zones.push({name:"sector "+String.fromCharCode(65+row)+(col+1),kind:"yard",rect:[x,x+2*w/cols,z,z+2*d/rows]});
  }
  return site;
}

function populateBiome(site,place,random){
  const {kind,scale,biome:{width,depth,islands}}=site;
  const w=width/2,d=depth/2,coast=kind==="coast",desert=kind==="canyon";
  const river=kind==="camp"||kind==="valley",farm=kind==="fields";
  const lake=kind==="synevyr",silk=kind==="spider";
  const between=(a,b)=>a+random()*(b-a);
  const choose=values=>values[Math.floor(random()*values.length)];
  const outer=[];
  for(const sign of [-1,1]){
    const side=sign<0?"west":"east";
    const [x0,x1]=sign<0?[-w,-18]:[18,w];
    for(const [z0,z1,label] of [[-d,-14,"north"],[-14,14,""],[14,d,"south"]]){
      outer.push({name:label+side+" reach",kind:"yard",rect:[x0,x1,z0,z1].map(v=>v*scale)});
    }
    for(let j=0;j<3;j++){
      const [z0,z1]=sign<0?[-d,-14]:[14,d];
      outer.push({name:(sign<0?"north":"south")+" "+["west","central","east"][j]+" pass",
        kind:"yard",rect:[-18+j*12,-6+j*12,z0,z1].map(v=>v*scale)});
    }
  }
  site.zones.unshift(...[0,4,2,6,10,8,3,1,5,9,7,11].map(i=>outer[i]));
  const turn=()=>Math.floor(random()*4);
  if(desert){
    for(const [x,z] of [[-30,-22],[26,-25],[33,9],[-32,19],[-16,27],[18,22]]){
      const a=between(-2,2),b=between(-2,2);
      place("mesa",x+a,z+b,turn(),between(1.18,1.84));
      for(let i=0;i<7;i++){
        const angle=between(0,2*Math.PI),r=between(5.8,10.2);
        place("sandstone_ledge",x+a+Math.cos(angle)*r,z+b+Math.sin(angle)*r,turn(),between(.61,1.5));
      }
    }
    for(const sign of [-1,1]){
      const x=sign*22,z=sign*-15;
      for(let j=0;j<4;j++)place("solar_array",x+(j%2)*4,z+Math.floor(j/2)*2.5,0,.94);
      place("container_teal",x-1,z-4,0,.86);
    }
  }else if(coast){
    for(const [i,[x,z,rx,rz]] of islands.entries()){
      if(i<2)continue;
      if(i===2||i===6)place("ranger_cabin",x,z,turn());
      for(let j=0;j<rx*rz*.43;j++){
        const t=random()*Math.PI*2,r=Math.sqrt(random())*.74;
        place(random()<.7?"fan_palm":"field_stone",x+rx*r*Math.cos(t),z+rz*r*Math.sin(t),turn(),between(.45,1.08));
      }
    }
    for(const [x,z] of [[-12,13],[-24,-3],[21,14],[6,-20],[31,-27],[-38,-23]]){
      place("harbour_boat",x,z,turn(),between(.69,1.12));
    }
  }else if(farm){
    for(const x of [-35,-25,-14,12,26,38])for(const z of [-27,19,28]){
      for(let j=0;j<3;j++)place("hay_bale",x+j*1.67,z+between(-.35,.35),0,between(.72,.91));
    }
    for(const x of [-22.4,22.4])for(let z=-33;z<34;z+=3.25)place("field_aspen",x,z,turn(),between(.57,.92));
  }else if(river){
    for(const z of [-24,23]){
      const x=1.65*Math.sin(-z*.39)+.8*Math.cos(z*.55);
      place("timber_bridge",x,z,0,scale);
      place("camp_tent",x-7,z-2,turn());
      place("ranger_cabin",x+8,z+3,turn());
    }
  }else if(silk){
    for(const [x,z] of [[-24,11],[29,21],[-13,-23],[21,-19]]){
      place("silk_web",x,z,turn(),1.6);
      place("orb_weaver",x-3.6,z+3,turn(),1.45);
      place("violet_caps",x+3.5,z-2,turn(),1.3);
    }
  }else if(lake){
    for(const [x,z] of [[-24,14],[13,26],[-16,-20]])place("ranger_cabin",x,z,turn(),.91);
  }
  const trees=["field_pine","field_pine","field_pine","field_aspen","field_stone","field_stump"];
  const scatter=desert?["sandstone_ledge","mesa","saguaro","saguaro","desert_agave","field_stone","desert_agave"]:
    farm?["field_aspen","field_stone","earth_hollow","field_stump","hay_bale"]:
    silk?[...trees,"silk_web","violet_caps","violet_caps","orb_weaver"]:
    coast?["fan_palm","field_stone","field_stone"]:trees;
  const pitch=desert?3.1:farm?4.3:coast?2.65:2.8;
  for(let u=-w;u<w;u+=pitch)for(let v=-d;v<d;v+=pitch){
    const dense=Math.sin(u*.23+site.seed)+Math.cos(v*.39-u*.14)>.35;
    const attempts=Math.round((dense?2.7:1.2)*Math.min(scale*scale,2.5));
    for(let j=0;j<attempts;j++){
      const x=u+random()*pitch,z=v+random()*pitch;
      if(Math.hypot(x,z-site.start[1]/scale)<3.5||Math.abs(x)>=w||Math.abs(z)>=d)continue;
      if(river&&Math.abs(x-(1.65*Math.sin(-z*.39)+.8*Math.cos(z*.55)))<3.45)continue;
      if(lake&&Math.max(Math.abs(x),Math.abs(z))<10.1)continue;
      if((silk||farm)&&Math.abs(x)<2.4)continue;
      if(desert&&Math.abs(x-(-1.2*Math.sin(z*.43)+.56*Math.cos(z*.67)-2.45*Math.sin(z*.15)))<2)continue;
      if(coast&&!islands.some(([cx,cz,rx,rz])=>Math.hypot((x-cx)/rx,(z-cz)/rz)<.77))continue;
      const name=choose(scatter);
      const k=name==="mesa"?between(.58,1.45):name==="sandstone_ledge"?between(.52,1.2):
        name==="field_pine"&&dense?between(.86,1.67):between(.42,1.12);
      place(name,x,z,turn(),k);
    }
  }
  return site;
}

export function expedition(kind,seed,size,random,manifest,profile){
  const meadow=kind==="valley"?valley(seed,size,random):null;
  if(kind==="city")return district(seed,size,random,manifest,profile);
  const coast=kind==="coast",camp=kind==="camp"||!!meadow,spider=kind==="spider",fields=kind==="fields";
  const scale=meadow?.scale??({small:1,medium:1.35,large:1.8})[size]??1;
  const lake=kind==="synevyr";
  const terrain=lake?"lake_synevyr":spider?"silk_forest":fields?"golden_fields":coast?"island_sound":camp?"river_valley":"sandstone_basin";
  const assets=new Map(manifest.models.map(a=>[a.name,a.box]));
  const [width,depth]=assets.get(terrain);
  const w=width*scale/2,d=depth*scale/2;
  const biome={width,depth,islands:coast?manifest.islands:[]};
  const site={kind,seed,size,scale,terrain,biome,shell:"field",extent:[-w,w,-d,d],
    start:[0,(camp?3.5:4.6)*scale,-Math.PI/2],boxes:[],tags:[],models:[],stations:[],zones:[],goals:[[0,0]]};
  const free=(x,z,width,depth)=>Math.abs(x)+width/2<w && Math.abs(z)+depth/2<d &&
    !site.boxes.some(([bx,bz,bw,bd])=>Math.abs(x-bx)<(width+bw)/2+.22 && Math.abs(z-bz)<(depth+bd)/2+.22);
  function place(name,x,z,turn=0,k=1,tag=name.replace(/^field_/,"")){
    const box=assets.get(name);
    if(!box)throw Error("Missing Blender model "+name);
    const width=box[turn%2]*k,depth=box[1-turn%2]*k;
    x*=scale;z*=scale;
    if(!free(x,z,width,depth))return false;
    site.boxes.push([x,z,width,depth,box[2]*k]);
    site.tags.push(tag);
    site.models.push({name,turn,k});
    return true;
  }
  const choose=values=>values[Math.floor(random()*values.length)];
  const between=(a,b)=>a+random()*(b-a);
  const turn=()=>Math.floor(4*random());
  function landmark(name,x,z,angle=0,k=1){
    if(!place(name,x,z,angle,k))throw Error("Cannot fit "+name);
  }
  if(meadow){
    site.start=meadow.start;
    site.tags=meadow.tags;
    site.boxes=meadow.boxes;
    site.models=Array(meadow.boxes.length).fill(null);
    site.zones=meadow.zones;
    site.stations=[0,1,2,3,4,5];
    return populateBiome(site,place,random);
  }
  if(lake){
    landmark("field_pine",2.62,-1.46,0,.42);
    landmark("ranger_cabin",11,5);
    place("field_aspen",-11,5);
  }else if(spider){
    landmark("silk_web",-.6,-.8);
    landmark("silk_web",-5.1,3.8,1);
    landmark("silk_web",5.1,4,3);
    landmark("orb_weaver",1.8,2);
    landmark("orb_weaver",-3.1,6.7,3,.9);
    landmark("violet_caps",4.3,.35);
    landmark("violet_caps",-2.9,1.1);
    landmark("field_pine",3.4,-4.25,2,1.45);
  }else if(fields){
    landmark("farm_ruin",4.4,.6);
    landmark("farm_ruin",-5.7,-3.4,2);
    landmark("earth_hollow",-3.1,4.7);
    landmark("earth_hollow",.8,-4.2);
    landmark("field_aspen",4.2,5.9);
    landmark("fence_mesh_panel",4.6,3.3);
    place("barrier_water",-5.2,1.1);
    place("ranger_cabin",-12,5,2);
  }else if(coast){
    landmark("lighthouse",3,.6);
    landmark("timber_bridge",-8,4.1,0,.84);
    landmark("harbour_boat",-10.6,6,0);
    landmark("harbour_boat",-13.5,-5,1,.88);
    landmark("ranger_cabin",.5,-7.3,0);
    landmark("fan_palm",-2.85,6.95);
    landmark("fan_palm",4.7,7.3,1,.85);
    landmark("fan_palm",3.75,-3.4,2,.84);
    place("pallet_wrapped",-4,2.5);
    place("crate_open",-2,3);
    place("pallet_drums",2,-10.2);
    place("harbour_boat",8.25,3.6,1,.84);
    place("ranger_cabin",14,4.8,3,.82);
  }else if(camp){
    landmark("timber_bridge",.75,0,0,scale);
    landmark("ranger_cabin",-6.8,-3.5);
    landmark("camp_tent",4.75,3.8);
    landmark("camp_tent",7.95,5.2,3,.91);
    landmark("vehicle_van",-6.5,5.3,0);
    landmark("bench_joiner",4.6,6.3);
    place("tote_dolly",3.3,7.7);
    place("crate_tarp",-3.6,3.7);
    place("pallet_sacks",-8.9,-6.3);
    place("ranger_cabin",12,-5.3,2);
    place("field_pine",-3.9,-2);
    place("field_aspen",5.3,-2.7);
  }else{
    landmark("observatory",3.75,-.35);
    landmark("mesa",-5.5,-3.8,0,1.28);
    landmark("vehicle_van",2.7,8.7,0);
    landmark("saguaro",-2.65,3.65,0,1.18);
    landmark("saguaro",4.3,5.25);
    landmark("solar_array",-5.8,6.7);
    landmark("solar_array",-5.8,4.25);
    place("container_teal",9,-4.8);
    place("pallet_drums",6.6,-2.4);
    place("barrier_cone",.65,7.1);
    place("barrier_cone",.13,7.7);
    place("solar_array",3.35,-6.3);
    place("solar_array",3.35,-8.75);
  }
  const names=lake?["north shore","west trail","south shore","east ridge","east trail","grove"]:
    spider?["moss grove","web hollow","glade","east canopy","fungus grove","silk grove"]:
    fields?["orchard","west field","mill","farmhouse","east field","pasture"]:
    coast?["north quay","west beach","lagoon","reef","east cove","south point"]:
    camp?["north grove","west meadow","south grove","ridge","east meadow","river camp"]:
         ["mesa trail","solar farm","south bluff","summit","east road","base camp"];
  for(let i=0;i<6;i++){
    const right=i>=3,row=i%3,z=(row-1)*9;
    const [a,b]=coast?(right?[11.8,14.8]:[-4.8,-2.8]):lake?(right?[10.7,13.8]:[-13.8,-10.7]):right?[7.5,12.5]:[-12.5,-7.5];
    const x=between(a,b),y=z+between(-1,1);
    const name=choose(["crate_low","crate_painted","crate_slatted","crate_wide_low","crate_pallet"]);
    let placed=place(name,x,y,turn(),1,"supply crate");
    for(let j=0;j<40&&!placed;j++){
      placed=place(name,between(a,b),z+between(-2.8,2.8),turn(),1,"supply crate");
    }
    if(!placed)throw Error("No space for supply crate");
    site.stations.push(site.boxes.length-1);
    const [left,end]=right?[coast?8:3,18]:[coast?-7:-18,coast?8:-3];
    site.zones.push({name:names[i],kind:"yard",rect:[left*scale,end*scale,(row*28/3-14)*scale,((row+1)*28/3-14)*scale]});
  }
  if(!coast)site.zones.push({name:lake?"lake":camp?"river":spider?"silk trail":fields?"farm road":"canyon road",kind:"yard",rect:[-3*scale,3*scale,-14*scale,14*scale]});
  return populateBiome(site,place,random);
}

export function valley(seed, size, random) {
  const scale=({small:1,medium:1.55,large:2.4})[size]??1;
  const w=18*scale,d=14*scale;
  const layout={kind:"valley",size,seed,extent:[-w,w,-d,d],start:[0,7*scale,-Math.PI/2],
    zones:[],boxes:[],tags:[],goals:[[0,0]],shell:"field",scale};
  const put=(x,z,a,b,h,name)=>{
    if(layout.boxes.some(([cx,cz,dx,dz])=>Math.abs(cx-x)<(dx+a)/2+.34 && Math.abs(cz-z)<(dz+b)/2+.34))return false;
    layout.boxes.push([x,z,a,b,h]);layout.tags.push(name);return true;
  };
  for(const sign of [-1,1]){
    const [left,right]=sign<0?[-w,-3*scale]:[3*scale,w];
    for(let k=0;k<3;k++){
      const name=(sign===-1?["north grove","west meadow","south grove"]:["ridge","east meadow","river camp"])[k];
      const low=-d+2*d*k/3;
      layout.zones.push({kind:"yard",name,rect:[left,right,low,low+2*d/3]});
      put(sign*(6+random()*7)*scale,low+(3+random()*3)*scale,1,1,.56,"stump");
    }
  }
  layout.zones.push({kind:"yard",name:"river",rect:[-3*scale,3*scale,-d,d]});
  for(let i=0;i<Math.round(220*scale*scale);i++){
    const x=(random()*2-1)*(w-1.3),z=(random()*2-1)*(d-1.3);
    if(Math.abs(x)<4.9*scale||Math.hypot(x,z-7*scale)<4.7)continue;
    const stone=random()<.25;
    const name=stone?"stone":random()<.61?"pine":"aspen";
    const k=.46+.55*random(),a=(stone?1.8:2.8)*k;
    put(x,z,a,a,k*(stone?.9:name==="pine"?4.6:3.7),name);
  }
  return layout;
}

export function formation(space,anchor,count,angle=0,spread=2.5) {
  const points=[anchor];
  for(let slot=0;slot<count-1;slot++){
    const direction=angle+slot*2*Math.PI/(count-1);
    let best=null,score=Infinity;
    for(let layer=0;layer<6 && score>layer*1.5;layer++){
      const radius=spread+layer*1.5;
      for(let step=0;step<24;step++){
        const offset=Math.ceil(step/2)*Math.PI/12;
        const cost=layer*1.5+offset*spread;
        if(cost>=score)break;
        const a=direction+(step%2?offset:-offset);
        const x=anchor.x+Math.cos(a)*radius,z=anchor.z+Math.sin(a)*radius;
        if(!isInside(space.site,x,z)||points.some(p=>distance(p,{x,z})<=1.3))continue;
        const y=Math.max(2.3,space.height(x,z)+.65);
        const penalty=cost+3*(y-2.3);
        if(penalty<score&&space.safe(x,y,z)){best={x,y,z};score=penalty;}
      }
    }
    if(!best)throw Error("Insufficient separation for formation");
    points.push(best);
  }
  return points;
}

function assign(poses,points,fixed=-1){
  const costs=poses.map(p=>points.map(q=>distance(p,q)));
  const memo=new Map();
  function solve(i,used){
    if(i===poses.length)return {cost:0,targets:[]};
    if(memo.has(used))return memo.get(used);
    let best;
    for(let j=0;j<points.length;j++){
      if((used & (1<<j)) || (i===fixed)!==(j===fixed))continue;
      const next=solve(i+1,used | (1<<j));
      const cost=costs[i][j]+next.cost;
      if(!best||cost<best.cost)best={cost,targets:[points[j],...next.targets]};
    }
    memo.set(used,best);
    return best;
  }
  return solve(0,0).targets;
}

export function fleetPlan(space,poses,targets) {
  return drain(fleetPlanning(space,poses,targets));
}

const separation={across:1.2,above:1};
const tooClose=(ax,ay,az,bx,by,bz)=>Math.abs(ay-by)<separation.above&&Math.hypot(ax-bx,az-bz)<separation.across;
const keeps=(pose,target)=>pose.x===target.x&&pose.y===target.y&&pose.z===target.z;
const crowdedTargets=(targets,stays=()=>false)=>targets.some((p,i)=>targets.slice(i+1).some((q,k)=>stays(i)&&stays(i+1+k)?tooClose(p.x,p.y,p.z,q.x,q.y,q.z):distance(p,q)<separation.across));

function* fleetPlanning(space,poses,targets) {
  if(poses.length!==targets.length)throw Error("Incomplete assignment");
  if([...poses,...targets].some(p=>!space.safe(p.x,p.y,p.z))||crowdedTargets(targets,i=>keeps(poses[i],targets[i]))||
    poses.some((p,i)=>poses.slice(i+1).some(q=>tooClose(p.x,p.y,p.z,q.x,q.y,q.z))))throw Error("Insufficient clearance");
  const legs=[];
  for(const [i,p] of poses.entries())legs.push(yield* flightPlanning(space,p,targets[i]));
  const base=Math.max(...poses.map(p=>p.y),...targets.map(p=>p.y),...legs.flatMap(l=>l.map(s=>s.end.y)));
  if(base+(poses.length-1)*1.05>maxAltitude(space.site))throw Error("Not enough airspace for this formation");
  const fixed=poses.map((p,i)=>distance(p,targets[i])<1e-8 && p.y===targets[i].y),first=fixed.filter(Boolean).length;
  const rising=poses.map((_,i)=>i).filter(i=>!fixed[i]).sort((i,j)=>poses[i].y-poses[j].y||i-j);
  const lanes=new Map(rising.map((i,k)=>[i,base+(first+k)*1.05]));
  const routes=poses.map((p,i)=>{
    const y=fixed[i]?p.y:lanes.get(i);
    return [{x:p.x,y:p.y,z:p.z},{x:p.x,y,z:p.z},{x:targets[i].x,y,z:targets[i].z},targets[i]];
  });
  const motion=motionOf(space);
  return ["Climbing","Crossing","Descending"].map((phase,k)=>{
    const lengths=routes.map(route=>Math.hypot(distance(route[k],route[k+1]),route[k].y-route[k+1].y));
    const length=Math.max(...lengths);
    const duration=Math.max(.01,smoothstepSeconds(length,[upward,across,downward][k](motion)));
    return {phase,paths:routes.map(route=>[{from:route[k],end:route[k+1],phase,elapsed:0,duration}])};
  });
}

const xyz=p=>[p.x,p.y,p.z].map(v=>Math.round(v*1000)/1000);

const heardFor=8,winchDown=1.6,winchUp=1.4,capitalFirst=text=>text.charAt(0).toUpperCase()+text.slice(1);
const droneLift=2.5,flightStep=1/60;
const driftMargin=1.5,laneGap=1.05,stride=7,syncSteps=9000,frameSteps=7000,effort={units:0};
const sliceTime=4,now=()=>performance.now();
const terrains=new WeakMap(),motions=new WeakMap();
const frameAt=clock=>Math.floor(clock/flightStep+1e-6);
const thousandths=v=>Math.round(v*1000)/1000;

function bucketsOf(space){
  const [x0,x1,z0,z1]=space.site.extent,size=Math.max(2,Math.sqrt((x1-x0)*(z1-z0)/40000));
  const cols=Math.max(1,Math.ceil((x1-x0)/size)),rows=Math.max(1,Math.ceil((z1-z0)/size));
  const column=x=>Math.min(cols-1,Math.max(0,Math.floor((x-x0)/size)));
  const row=z=>Math.min(rows-1,Math.max(0,Math.floor((z-z0)/size)));
  const cells=Array.from({length:cols*rows},()=>[]);
  for(const box of space.boxes){
    const [x,z,w,d]=box,rx=w/2+clearance+1e-6,rz=d/2+clearance+1e-6;
    for(let r=row(z-rz);r<=row(z+rz);r++)for(let c=column(x-rx);c<=column(x+rx);c++)cells[r*cols+c].push(box);
  }
  function at(x,z){
    const found=cells[row(z)*cols+column(x)];
    effort.units+=.05*found.length;
    return found;
  }
  function each(xa,xb,za,zb,visit){
    for(let r=row(za);r<=row(zb);r++)for(let c=column(xa);c<=column(xb);c++){
      const found=cells[r*cols+c];
      effort.units+=.05*found.length;
      for(const box of found)visit(box);
    }
  }
  function corridor(ax,az,bx,bz,margin,visit){
    const count=Math.max(1,Math.ceil(Math.hypot(bx-ax,bz-az)/size)),reach=margin+size/2;
    for(let k=0;k<=count;k++){
      const x=ax+(bx-ax)*k/count,z=az+(bz-az)*k/count;
      each(x-reach,x+reach,z-reach,z+reach,visit);
    }
  }
  return {at,each,corridor};
}

function boxTerrain(space){
  const {at,each,corridor}=bucketsOf(space);
  function height(x,z){
    let y=floorHeight;
    for(const [bx,bz,w,d,h] of at(x,z))if(Math.abs(bx-x)<=w/2+clearance&&Math.abs(bz-z)<=d/2+clearance)y=Math.max(y,h+.5);
    return y;
  }
  function blocked(x,z,ux,uz,length,floor,margin=0){
    const ex=x+ux*length,ez=z+uz*length;
    let first=Infinity,top=0;
    corridor(x,z,ex,ez,margin,box=>{
      if(box[4]+.5<=floor)return;
      const at=entry(x,z,ux,uz,length,box,margin);
      if(at<first||at===first&&box[4]+.5>top){first=at;top=box[4]+.5;}
    });
    return [first,top];
  }
  function top(a,b){
    let y=floorHeight;
    corridor(a.x,a.z,b.x,b.z,driftMargin,box=>{
      if(box[4]+.85>y&&crosses(a,b,box,driftMargin))y=box[4]+.85;
    });
    return y;
  }
  function tall(xa,xb,za,zb,floor,margin){
    let found=false;
    each(xa-margin,xb+margin,za-margin,zb+margin,([bx,bz,w,d,h])=>{
      if(found||h+.5<=floor)return;
      found=Math.abs(bx-(xa+xb)/2)<=w/2+clearance+margin+(xb-xa)/2&&Math.abs(bz-(za+zb)/2)<=d/2+clearance+margin+(zb-za)/2;
    });
    return found;
  }
  return {height,blocked,top,tall};
}

function sampledTerrain(space){
  function height(x,z){
    effort.units+=3.8;
    return space.height(x,z);
  }
  const offsets=margin=>margin>0?[0,-margin,margin]:[0];
  function blocked(x,z,ux,uz,length,floor,margin=0){
    for(let s=0;s<=length+1e-9;s+=.25){
      for(const o of offsets(margin)){
        const h=height(x+ux*s-uz*o,z+uz*s+ux*o);
        if(h>floor)return [Math.max(0,s-.25),h];
      }
    }
    return [Infinity,0];
  }
  function top(a,b){
    const gap=distance(a,b),ux=gap?(b.x-a.x)/gap:0,uz=gap?(b.z-a.z)/gap:0;
    let y=floorHeight;
    for(let s=0;s<=gap+.5;s+=.5)for(const o of offsets(driftMargin)){
      const along=Math.min(s,gap),h=height(a.x+ux*along-uz*o,a.z+uz*along+ux*o);
      if(h>floorHeight)y=Math.max(y,h+.35);
    }
    return y;
  }
  function tall(xa,xb,za,zb,floor,margin){
    for(let i=0;i<=2;i++)for(let j=0;j<=2;j++){
      if(height(xa-margin+(xb-xa+2*margin)*i/2,za-margin+(zb-za+2*margin)*j/2)>floor)return true;
    }
    return false;
  }
  return {height,blocked,top,tall};
}

function agrees(space,height){
  const [x0,x1,z0,z1]=space.site.extent;
  for(let i=0;i<17;i++)for(let j=0;j<17;j++){
    const x=x0+(x1-x0)*(i+.37)/17,z=z0+(z1-z0)*(j+.61)/17;
    if(Math.abs(height(x,z)-space.height(x,z))>1e-9)return false;
  }
  return true;
}

export function motionOf(space){
  const site=space.site;
  if(motions.has(site))return motions.get(site);
  const perMetre=site.city?.scale??1,{yaw,belowLane,...lengths}=droneLimits;
  const motion=Object.freeze({...Object.fromEntries(Object.entries(lengths).map(([name,value])=>[name,value*perMetre])),belowLane:belowLane.map(cap=>cap*perMetre),yaw});
  motions.set(site,motion);
  return motion;
}

function terrainOf(space){
  if(terrains.has(space))return terrains.get(space);
  const boxed=Array.isArray(space.boxes)&&!space.site.city?boxTerrain(space):null;
  const exact=Boolean(boxed&&agrees(space,boxed.height));
  const parts=exact?boxed:sampledTerrain(space);
  const top=maxAltitude(space.site);
  const safe=exact
    ?(x,y,z)=>Number.isFinite(x)&&Number.isFinite(y)&&Number.isFinite(z)&&isInside(space.site,x,z)&&y<=top&&y>=parts.height(x,z)
    :(x,y,z)=>{effort.units+=3.4;return space.safe(x,y,z);};
  const [x0,x1,z0,z1]=space.site.extent;
  const terrain={...parts,safe,cells:new Map(),reach:Math.hypot(x1-x0,z1-z0),motion:motionOf(space)};
  terrains.set(space,terrain);
  return terrain;
}

function entry(x,z,ux,uz,length,[bx,bz,w,d],margin=0){
  let first=0,last=length;
  for(const [p,u,c,r] of [[x,ux,bx,w/2+clearance+margin],[z,uz,bz,d/2+clearance+margin]]){
    if(Math.abs(u)<1e-12){
      if(Math.abs(p-c)>r)return Infinity;
      continue;
    }
    const a=(c-r-p)/u,b=(c+r-p)/u;
    first=Math.max(first,Math.min(a,b));
    last=Math.min(last,Math.max(a,b));
  }
  return first<=last?first:Infinity;
}

function crosses(a,b,[x,z,w,d],margin){
  let first=0,last=1;
  for(const [p,q,c,r] of [[a.x,b.x,x,w/2+clearance+margin],[a.z,b.z,z,d/2+clearance+margin]]){
    if(p===q){
      if(Math.abs(p-c)>r)return false;
      continue;
    }
    const left=(c-r-p)/(q-p),right=(c+r-p)/(q-p);
    first=Math.max(first,Math.min(left,right));
    last=Math.min(last,Math.max(left,right));
  }
  return first<=last;
}

function nearSegment(p,a,b){
  const dx=b.x-a.x,dz=b.z-a.z,length=dx*dx+dz*dz;
  const t=length?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/length)):0;
  return Math.hypot(p.x-a.x-t*dx,p.z-a.z-t*dz);
}

const side=(a,b,c)=>Math.sign((b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x));

function segmentGap(a,b,c,d){
  if(side(a,b,c)*side(a,b,d)<0&&side(c,d,a)*side(c,d,b)<0)return 0;
  return Math.min(nearSegment(a,c,d),nearSegment(b,c,d),nearSegment(c,a,b),nearSegment(d,a,b));
}

const routeLegs=(start,path)=>path.map((p,k)=>[k?path[k-1]:start,p]);
const routeNear=(p,start,path)=>Math.min(...routeLegs(start,path).map(([a,b])=>nearSegment(p,a,b)));
const routeGap=(a,pathA,b,pathB)=>
  Math.min(...routeLegs(a,pathA).flatMap(([p,q])=>routeLegs(b,pathB).map(([r,t])=>segmentGap(p,q,r,t))));
const routeTop=(terrain,start,path)=>Math.max(...routeLegs(start,path).map(([a,b])=>terrain.top(a,b)));
export const routeLength=(start,path)=>routeLegs(start,path).reduce((sum,[a,b])=>sum+distance(a,b),0);

function gridOf(space){
  const [x0,x1,z0,z1]=space.site.extent,size=Math.min(4,Math.max(1,Math.max(x1-x0,z1-z0)/1000));
  const cols=Math.ceil((x1-x0)/size),rows=Math.ceil((z1-z0)/size);
  const id=(x,z)=>Math.min(rows-1,Math.max(0,Math.floor((z-z0)/size)))*cols+Math.min(cols-1,Math.max(0,Math.floor((x-x0)/size)));
  const centre=cell=>({x:x0+(cell%cols+.5)*size,z:z0+(Math.floor(cell/cols)+.5)*size});
  return {size,cols,rows,id,centre};
}

function openCells(space,terrain,grid,floor){
  const key=grid.size+":"+floor;
  if(!terrain.cells.has(key))terrain.cells.set(key,new Uint8Array(grid.cols*grid.rows));
  const known=terrain.cells.get(key),half=grid.size/2;
  return cell=>{
    if(known[cell])return known[cell]===1;
    const {x,z}=grid.centre(cell);
    const open=isInside(space.site,x,z)&&!terrain.tall(x-half,x+half,z-half,z+half,floor,driftMargin);
    known[cell]=open?1:2;
    return open;
  };
}

function heapPush(heap,item){
  heap.push(item);
  for(let k=heap.length-1;k>0;){
    const up=(k-1)>>1;
    if(heap[up][0]<=heap[k][0])break;
    [heap[up],heap[k]]=[heap[k],heap[up]];
    k=up;
  }
}

function heapPop(heap){
  const first=heap[0],last=heap.pop();
  if(!heap.length)return first;
  heap[0]=last;
  for(let k=0;;){
    const left=2*k+1,right=left+1;
    let low=k;
    if(left<heap.length&&heap[left][0]<heap[low][0])low=left;
    if(right<heap.length&&heap[right][0]<heap[low][0])low=right;
    if(low===k)break;
    [heap[low],heap[k]]=[heap[k],heap[low]];
    k=low;
  }
  return first;
}

const gridSteps=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];

const searchPool=3;

function searchBuffers(terrain,total){
  const key="search:"+total;
  if(!terrain.cells.has(key))terrain.cells.set(key,[]);
  const pool=terrain.cells.get(key),free=pool.find(buffers=>!buffers.busy);
  if(free)return free;
  const fresh={cost:new Float64Array(total),parent:new Int32Array(total),seen:new Uint32Array(total),shut:new Uint32Array(total),generation:0,busy:false};
  if(pool.length<searchPool)pool.push(fresh);
  return fresh;
}

function* searchCells(grid,goal,starts,open,buffers){
  buffers.busy=true;
  try{return yield* searchWith(grid,goal,starts,open,buffers);}
  finally{buffers.busy=false;}
}

function* searchWith({cols,rows,size},goal,starts,open,buffers){
  const {cost,parent,seen,shut}=buffers,mark=++buffers.generation;
  const costOf=cell=>seen[cell]===mark?cost[cell]:Infinity,closed=cell=>shut[cell]===mark;
  const wanted=new Set(starts),points=[...wanted].map(cell=>[cell%cols,Math.floor(cell/cols)]);
  const estimate=cell=>{
    const c=cell%cols,r=Math.floor(cell/cols);
    let best=Infinity;
    for(const [sc,sr] of points){
      const dx=Math.abs(c-sc),dz=Math.abs(r-sr);
      best=Math.min(best,Math.max(dx,dz)+(Math.SQRT2-1)*Math.min(dx,dz));
    }
    return 1.5*best*size;
  };
  const passable=cell=>cell===goal||wanted.has(cell)||open(cell);
  const heap=[[estimate(goal),goal]];
  cost[goal]=0;
  seen[goal]=mark;
  let remaining=wanted.size;
  for(let expanded=0;heap.length&&remaining&&expanded<1500000;expanded++){
    effort.units+=.5;
    if(expanded%256===255)yield;
    const [,cell]=heapPop(heap);
    if(closed(cell))continue;
    shut[cell]=mark;
    if(wanted.has(cell))remaining--;
    const c=cell%cols,r=Math.floor(cell/cols);
    for(const [dc,dr] of gridSteps){
      const nc=c+dc,nr=r+dr,next=nr*cols+nc;
      if(nc<0||nr<0||nc>=cols||nr>=rows||closed(next)||!passable(next))continue;
      if(dc&&dr&&!(passable(r*cols+nc)&&passable(nr*cols+c)))continue;
      const reached=cost[cell]+(dc&&dr?Math.SQRT2:1)*size;
      if(reached>=costOf(next))continue;
      cost[next]=reached;
      seen[next]=mark;
      parent[next]=cell;
      heapPush(heap,[reached+estimate(next),next]);
    }
  }
  const trace=start=>{
    if(!closed(start))return null;
    const cells=[start];
    while(cells.at(-1)!==goal)cells.push(parent[cells.at(-1)]);
    return cells;
  };
  const found=new Map([...wanted].map(start=>[start,trace(start)]));
  return start=>found.get(start)??null;
}

function turningCells(cells){
  return cells.filter((cell,k)=>k===0||k===cells.length-1||cell-cells[k-1]!==cells[k+1]-cell);
}

function pulled(points,visible){
  const kept=[points[0]];
  let anchor=0;
  for(let k=2;k<points.length;k++){
    if(visible(points[anchor],points[k]))continue;
    anchor=k-1;
    kept.push(points[anchor]);
  }
  kept.push(points.at(-1));
  return kept.slice(1);
}

function pullRoute(terrain,grid,floor,from,cells,to){
  const points=[from,...turningCells(cells).slice(1).map(cell=>({...grid.centre(cell),y:to.y})),to];
  const visible=(a,b)=>{
    const gap=distance(a,b);
    return gap<1e-9||terrain.blocked(a.x,a.z,(b.x-a.x)/gap,(b.z-a.z)/gap,gap,floor,driftMargin)[0]===Infinity;
  };
  return pulled(points,visible);
}

function* detours(space,poses,targets,still,ceiling){
  const terrain=terrainOf(space),grid=gridOf(space),floor=ceiling-.35,open=openCells(space,terrain,grid,floor);
  const paths=targets.map(target=>[target]),groups=[];
  for(const [i,p] of poses.entries()){
    yield;
    if(still[i]||terrain.top(p,targets[i])<=ceiling)continue;
    const group=groups.find(members=>distance(targets[members[0]],targets[i])<=20);
    if(group)group.push(i);
    else groups.push([i]);
  }
  for(const group of groups){
    const lead=targets[group[0]],cellOf=p=>grid.id(p.x,p.z);
    const route=yield* searchCells(grid,cellOf(lead),group.map(i=>cellOf(poses[i])),open,searchBuffers(terrain,grid.cols*grid.rows));
    for(const i of group){
      const cells=route(cellOf(poses[i]));
      if(!cells)return null;
      yield;
      paths[i]=pullRoute(terrain,grid,floor,poses[i],cells,targets[i]);
    }
  }
  return paths;
}

export function detour(space,from,to,ceiling=maxAltitude(space.site)-.5){
  return drain(detours(space,[from],[to],[false],ceiling))?.[0]??null;
}

export function flownPath(space,from,to){
  const terrain=terrainOf(space),line=terrain.top(from,to)<=maxAltitude(space.site)?[to]:detour(space,from,to);
  if(!line)return null;
  const lane=Math.max(to.y,routeTop(terrain,from,line));
  return [{x:from.x,y:lane,z:from.z},...line.map(p=>({x:p.x,y:lane,z:p.z})),{x:to.x,y:to.y,z:to.z}];
}

function targetProblem(space,targets,count,stays){
  if(!Array.isArray(targets)||targets.length!==count)return "Give one target for each drone";
  if(targets.some(p=>!p||!space.safe(p.x,p.y,p.z)))return "Outside the map or unsafe altitude";
  if(crowdedTargets(targets,stays))return "Insufficient clearance";
  return "";
}

function laneHeights(poses,paths,still,settle,ceiling,spread,tops){
  const targets=paths.map(path=>path.at(-1));
  const reach=poses.map((p,i)=>routeLength(p,paths[i]));
  const order=poses.map((_,i)=>i).filter(i=>!still[i]).sort((i,j)=>poses[i].y-poses[j].y||reach[i]-reach[j]||i-j);
  const lanes=poses.map(p=>p.y);
  order.forEach((i,k)=>{
    let y=Math.max(targets[i].y,tops[i],settle?.[i]??0);
    poses.forEach((p,j)=>{
      if(j===i)return;
      if(routeNear(targets[j],poses[i],paths[i])<=1.2+driftMargin)y=Math.max(y,targets[j].y+laneGap);
      if(still[j]&&routeNear(p,poses[i],paths[i])<=1.2+driftMargin)y=Math.max(y,p.y+laneGap);
    });
    for(const j of order.slice(0,k)){
      if(routeGap(poses[i],paths[i],poses[j],paths[j])<=spread)y=Math.max(y,lanes[j]+laneGap);
    }
    lanes[i]=y;
  });
  if(order.every(i=>lanes[i]<=ceiling))return lanes;
  if(settle)return laneHeights(poses,paths,still,null,ceiling,spread,tops);
  throw Error("Not enough airspace for this formation");
}

function steer(motion,vx,vz,wx,wz){
  const {speedUp,braking}=motion;
  let ax=(wx-vx)/flightStep,az=(wz-vz)/flightStep;
  const size=Math.hypot(ax,az);
  if(size>braking){ax*=braking/size;az*=braking/size;}
  const speed=Math.hypot(vx,vz);
  if(speed>1e-9){
    const along=(ax*vx+az*vz)/speed;
    if(along>speedUp){ax-=(along-speedUp)*vx/speed;az-=(along-speedUp)*vz/speed;}
  }else{
    const capped=Math.hypot(ax,az);
    if(capped>speedUp){ax*=speedUp/capped;az*=speedUp/capped;}
  }
  return [vx+ax*flightStep,vz+az*flightStep];
}

function climbToward(motion,y,goal){
  const gap=goal-y,size=Math.abs(gap),rate=gap>0?motion.climb:motion.descent;
  return Math.sign(gap)*Math.min(rate,Math.sqrt(1.6*motion.liftBraking*size),size/flightStep);
}

function lift(motion,vy,want){
  const limit=(vy===0||Math.sign(want-vy)===Math.sign(vy)?motion.liftUp:motion.liftBraking)*flightStep;
  return vy+Math.max(-limit,Math.min(limit,want-vy));
}

function turnToward(motion,yaw,vx,vz){
  if(Math.hypot(vx,vz)<motion.turning)return yaw;
  const delta=Math.atan2(vz,vx)-yaw,limit=droneLimits.yaw*flightStep;
  return yaw+Math.max(-limit,Math.min(limit,Math.atan2(Math.sin(delta),Math.cos(delta))));
}

function climbTime({climb,liftUp},rise,v0){
  if(v0>=climb)return rise/v0;
  const t=(climb-v0)/liftUp,d=(v0+climb)*t/2;
  return rise<=d?(Math.sqrt(v0*v0+2*liftUp*rise)-v0)/liftUp:t+(rise-d)/climb;
}

function riseTime(motion,rise,vy){
  const dip=vy<0?vy*vy/(2*motion.liftBraking):0,need=rise+dip;
  if(need<=0)return 0;
  return 1.15*((vy<0?-vy/motion.liftBraking:0)+climbTime(motion,need,Math.max(0,vy)))+.1;
}

function passage(terrain,{x,y,z,vy},ux,uz,speed,cruise,gap){
  const motion=terrain.motion,low=y-(vy<0?vy*vy/(2*motion.liftBraking):0);
  const look=Math.min(gap,speed*speed/(1.6*motion.braking)+1+Math.max(speed,motion.crawl)*riseTime(motion,cruise-low,vy));
  const [hit,top]=terrain.blocked(x,z,ux,uz,look,low);
  if(hit===Infinity)return gap/flightStep;
  const room=Math.min(gap,Math.max(0,hit-.1));
  const glide=room>0?room/Math.max(1e-9,riseTime(motion,top-y,vy)):0;
  return Math.min(Math.sqrt(1.6*motion.braking*room),glide,room/flightStep);
}

function aim(terrain,state,from,goal,lane,cruise,cap,corner){
  const dx=goal.x-state.x,dz=goal.z-state.z,gap=Math.hypot(dx,dz);
  if(gap<1e-12)return [0,0];
  const motion=terrain.motion,{braking}=motion;
  const ux=dx/gap,uz=dz/gap,speed=Math.hypot(state.vx,state.vz);
  const limit=Math.min(motion.cruise,state.y<lane-.3?cap:Infinity);
  const low=state.y-(state.vy<0?state.vy*state.vy/(2*motion.liftBraking):0);
  const open=low>=cruise&&nearSegment(state,from,goal)<=driftMargin-.1?gap/flightStep:passage(terrain,state,ux,uz,speed,cruise,gap);
  const straight=Math.min(limit,Math.sqrt(corner*corner+1.6*braking*gap),open);
  let best=[ux*straight,uz*straight],progress=straight;
  if(straight>=motion.sliding)return best;
  for(const [sx,sz,weight,span] of [[Math.sign(ux),0,Math.abs(ux),Math.abs(dx)],[0,Math.sign(uz),Math.abs(uz),Math.abs(dz)]]){
    if(weight<.2)continue;
    const along=Math.min(limit,Math.sqrt(1.6*braking*span),passage(terrain,state,sx,sz,speed,cruise,span));
    if(along*weight<=progress)continue;
    progress=along*weight;
    best=[sx*along,sz*along];
  }
  return best;
}

export function cornerSpeed(motion,turn){
  const sideways=turn>=0?1-turn*turn:1;
  return Math.min(motion.cruise*Math.max(.2,(1+turn)/2),Math.sqrt(2*motion.braking*driftMargin/Math.max(sideways,1e-12)));
}

function cornersOf(motion,start,path){
  return path.map((p,k)=>{
    if(k===path.length-1)return 0;
    const a=k?path[k-1]:start,b=path[k+1];
    const ax=p.x-a.x,az=p.z-a.z,bx=b.x-p.x,bz=b.z-p.z;
    const turn=(ax*bx+az*bz)/Math.max(1e-9,Math.hypot(ax,az)*Math.hypot(bx,bz));
    return cornerSpeed(motion,turn);
  });
}

const passed=(s,from,to)=>Math.hypot(to.x-s.x,to.z-s.z)<.5||(s.x-to.x)*(to.x-from.x)+(s.z-to.z)*(to.z-from.z)>=0;

function* flyTrack(terrain,start,path,lane,cruise,{cap=Infinity,depart=0,linger=0,early:glide=false,limit=Infinity}){
  const motion=terrain.motion,target=path.at(-1),corners=cornersOf(motion,start,path);
  const steps=(depart+linger+terrain.reach/motion.cruise+2*(routeLength(start,path)/motion.cruise+(2*lane-start.y-target.y)/Math.min(motion.climb,motion.descent)))/flightStep;
  const s={x:start.x,y:start.y,z:start.z,vx:start.velocity.x,vy:start.velocity.y,vz:start.velocity.z,yaw:start.yaw};
  let data=new Float64Array(stride*1024),size=0;
  const keep=()=>{
    if(size+stride>data.length){
      const grown=new Float64Array(data.length*2);
      grown.set(data);
      data=grown;
    }
    data[size]=s.x;data[size+1]=s.y;data[size+2]=s.z;data[size+3]=s.vx;data[size+4]=s.vy;data[size+5]=s.vz;data[size+6]=s.yaw;
    size+=stride;
  };
  keep();
  const reach=motion.cruise*((lane-target.y)/motion.descent+.4)+5;
  let top=-1,topAt=0,topY=lane,time=0,leg=0,floor=lane,floorAt=0;
  for(let n=0;n<steps;n++){
    if(n>=limit)return {data:data.slice(0,size),top,end:size/stride-1};
    effort.units++;
    if(n%64===63)yield;
    time+=flightStep;
    while(leg<path.length-1&&passed(s,leg?path[leg-1]:start,path[leg]))leg++;
    const waiting=time<=depart+1e-9,descending=top>=0&&time>=topAt+linger-1e-9;
    const gap=Math.hypot(target.x-s.x,target.z-s.z),final=glide&&top<0&&leg===path.length-1&&gap<=reach;
    if(final&&n>=floorAt){
      floor=Math.min(lane,Math.max(target.y,terrain.top(s,target)));
      floorAt=n+15;
    }
    const early=final&&gap<=Math.max(motion.crawl,Math.hypot(s.vx,s.vz))*((s.y-floor)/motion.descent+.4);
    const [wx,wz]=waiting||top>=0?[0,0]:aim(terrain,s,leg?path[leg-1]:start,path[leg],lane,cruise,cap,corners[leg]);
    const was={x:s.vx,y:s.vy,z:s.vz};
    [s.vx,s.vz]=steer(motion,s.vx,s.vz,wx,wz);
    s.vy=lift(motion,s.vy,waiting?0:climbToward(motion,s.y,descending?target.y:top>=0?topY:early?floor:lane));
    s.x+=s.vx*flightStep;s.y+=s.vy*flightStep;s.z+=s.vz*flightStep;
    const settled=top<0&&!waiting&&settles(Math.min(motion.speedUp,motion.braking),[target.x-s.x,target.z-s.z],[s.vx,s.vz],[was.x,was.z]);
    if(settled){
      s.vx+=(target.x-s.x)/flightStep;s.vz+=(target.z-s.z)/flightStep;
      s.x=target.x;s.z=target.z;top=size/stride;topAt=time;topY=s.y;
    }
    const done=descending&&settles(Math.min(motion.liftUp,motion.liftBraking),[target.y-s.y],[s.vy],[was.y]);
    if(done){s.y=target.y;s.vy=0;}
    s.yaw=turnToward(motion,s.yaw,s.vx,s.vz);
    if(!terrain.safe(s.x,s.y,s.z))return null;
    keep();
    if(settled)s.vx=s.vz=0;
    if(done)return {data:data.slice(0,size),top,end:size/stride-1};
  }
  return null;
}

function settles(limit,gaps,velocities,before){
  const landing=velocities.map((v,k)=>v+gaps[k]/flightStep);
  return Math.hypot(...landing)<=limit*flightStep&&Math.hypot(...landing.map((v,k)=>v-before[k]))<=limit*flightStep;
}

const stillTrack=p=>({data:Float64Array.of(p.x,p.y,p.z,0,0,0,p.yaw),top:0,end:0});

function conflictAt(track,planned){
  const length=Math.max(track.end,...planned.map(other=>other.end))+1,mine=track.data;
  for(let n=0;n<length;n++){
    const a=Math.min(n,track.end)*stride;
    for(const other of planned){
      const b=Math.min(n,other.end)*stride,theirs=other.data;
      if(tooClose(mine[a],mine[a+1],mine[a+2],theirs[b],theirs[b+1],theirs[b+2]))return n;
    }
  }
  return -1;
}

function parkedAt(track,planned,n){
  const a=Math.min(n,track.end)*stride,mine=track.data;
  return planned.some(({data,end})=>n>=end&&tooClose(mine[a],mine[a+1],mine[a+2],data[end*stride],data[end*stride+1],data[end*stride+2]));
}

function* planDrone(terrain,start,path,lane,cruise,planned,early=true,after=0){
  const {x,y,z}=start.velocity;
  const halt=Math.hypot(x,z)/terrain.motion.braking+Math.abs(y)/terrain.motion.liftBraking+.1;
  const [slow,slower,stopped]=terrain.motion.belowLane;
  const variants=[{cap:Infinity,early:true},{cap:Infinity},{cap:slow},{cap:slower},{cap:stopped},{cap:slower,depart:halt}].filter(v=>early||!v.early);
  for(const [k,variant] of variants.entries()){
    let depart=(variant.depart??0)+after,linger=0;
    for(let tries=0;tries<60;tries++){
      const track=yield* flyTrack(terrain,start,path,lane,cruise,{cap:variant.cap,depart,linger,early:variant.early});
      if(!track)break;
      const hit=conflictAt(track,planned);
      if(hit<0)return track;
      if(variant.early||parkedAt(track,planned,hit))break;
      if(track.top>=0&&hit>track.top)linger+=.25;
      else if(k===variants.length-1)depart+=.25;
      else break;
    }
  }
  return null;
}

function* planInOrder(terrain,starts,paths,lanes,cruise,still,order,early,fixed,after){
  const tracks=starts.map((p,i)=>fixed?.[i]??(still[i]?stillTrack(p):null));
  for(const i of order){
    tracks[i]=yield* planDrone(terrain,starts[i],paths[i],lanes[i],cruise[i],tracks.filter(Boolean),early,after);
    if(!tracks[i])return {failed:i};
  }
  return {tracks};
}

function toward(data,k,target){
  const dx=target.x-data[k],dz=target.z-data[k+2],gap=Math.hypot(dx,dz);
  if(gap>.05)return (data[k+3]*dx+data[k+5]*dz)/gap;
  return Math.sign(target.y-data[k+1])*data[k+4];
}

function adaptationOf(tracks,targets,aims){
  const headingAfter=[],extraDistance=[],arrivalAfter=[];
  tracks.forEach(({data,end},i)=>{
    const target=targets[i],first=aims[i];
    let flown=0,heading=null;
    for(let n=1;n<=end;n++){
      const k=n*stride,j=k-stride;
      flown+=Math.hypot(data[k]-data[j],data[k+1]-data[j+1],data[k+2]-data[j+2]);
      if(heading===null&&toward(data,k,first)>1e-3)heading=n*flightStep;
    }
    const direct=Math.hypot(target.x-data[0],target.y-data[1],target.z-data[2]);
    headingAfter.push(thousandths(heading??end*flightStep));
    extraDistance.push(thousandths(Math.max(0,flown-direct)));
    arrivalAfter.push(thousandths(end*flightStep));
  });
  return {headingAfter,extraDistance,arrivalAfter};
}

const flightOf=(tracks,targets,aims=targets)=>({tracks,end:Math.max(...tracks.map(t=>t.end)),adaptation:adaptationOf(tracks,targets,aims)});

function* routeAlong(terrain,poses,paths,velocities,moving,still,settle,ceiling,fixed,after){
  const attempts=[[1.5,true],[1.2+2*driftMargin,true],[1.2+2*driftMargin,false]];
  for(const [k,[spread,early]] of attempts.entries()){
    try{return yield* routeSpread(terrain,poses,paths,velocities,moving,still,settle,ceiling,spread,early,fixed,after);}
    catch(error){if(k===attempts.length-1)throw error;}
  }
}

function* routeSpread(terrain,poses,paths,velocities,moving,still,settle,ceiling,spread,early,fixed,after){
  const cruise=[];
  for(const [i,p] of poses.entries()){
    cruise.push(routeTop(terrain,p,paths[i]));
    yield;
  }
  const lanes=laneHeights(poses,paths,still,settle,ceiling,spread,cruise);
  const starts=poses.map((p,i)=>({x:p.x,y:p.y,z:p.z,yaw:p.yaw??0,velocity:velocities[i]}));
  let order=poses.map((_,i)=>i).filter(i=>!still[i]&&!fixed?.[i])
    .sort((i,j)=>Number(moving[j])-Number(moving[i])||lanes[i]-lanes[j]||i-j);
  for(let round=0;round<=order.length;round++){
    const {tracks,failed}=yield* planInOrder(terrain,starts,paths,lanes,cruise,still,order,early,fixed,after);
    if(tracks)return flightOf(tracks,paths.map(path=>path.at(-1)),paths.map(path=>path[0]));
    order=[failed,...order.filter(i=>i!==failed)];
  }
  throw Error("No separated route from here");
}

function stateAt({data,end},index){
  const k=Math.min(index,end)*stride,moving=index<end;
  return {pose:{x:data[k],y:data[k+1],z:data[k+2],yaw:data[k+6]},
    velocity:moving?{x:data[k+3],y:data[k+4],z:data[k+5]}:{x:0,y:0,z:0}};
}

function oldPrefix(previous,delay){
  return previous.tracks.map(track=>{
    const data=new Float64Array(delay*stride);
    for(let n=0;n<delay;n++){
      const k=Math.min(previous.index+n,track.end)*stride;
      data.set(track.data.subarray(k,k+stride),n*stride);
      if(previous.index+n>=track.end)data.fill(0,n*stride+3,n*stride+6);
    }
    return data;
  });
}

function trackPoint({data,end},at){
  const a=Math.min(Math.floor(at),end),b=Math.min(a+1,end),f=Math.min(1,Math.max(0,at-a)),ka=a*stride,kb=b*stride;
  return [0,1,2].map(c=>data[ka+c]+(data[kb+c]-data[ka+c])*f).concat(data[ka+6]);
}

function withinStep(motion,[vx,vy,vz],[wx,wy,wz]){
  const room=flightStep*(1+1e-9);
  return Math.hypot(wx-vx,wz-vz)<=motion.braking*room&&Math.hypot(wx,wz)-Math.hypot(vx,vz)<=motion.speedUp*room
    &&Math.abs(wy-vy)<=(Math.abs(wy)<Math.abs(vy)?motion.liftBraking:motion.liftUp)*room;
}

function brakingPrefix(motion,{tracks,index}){
  let at=index,rate=1;
  const frames=[tracks.map(track=>{
    const [x,y,z,yaw]=trackPoint(track,at),{velocity}=stateAt(track,index);
    return [x,y,z,velocity.x,velocity.y,velocity.z,yaw];
  })];
  const stepTo=advance=>tracks.map((track,i)=>{
    const [x,y,z,yaw]=trackPoint(track,at+advance),[px,py,pz]=frames.at(-1)[i];
    return [x,y,z,(x-px)/flightStep,(y-py)/flightStep,(z-pz)/flightStep,yaw];
  });
  const fits=advance=>stepTo(advance).every((row,i)=>withinStep(motion,frames.at(-1)[i].slice(3,6),row.slice(3,6)));
  while(rate>0){
    rate=slowestFitting(fits,rate);
    frames.push(stepTo(rate));
    at+=rate;
  }
  const prefix=tracks.map((_,i)=>Float64Array.from(frames.flatMap(rows=>rows[i])));
  return {prefix,frames:frames.length-1};
}

function straightStop(motion,tracks,index){
  const states=tracks.map(track=>stateAt(track,index));
  const frames=Math.max(0,...states.map(({velocity:v})=>Math.ceil(Math.max(Math.hypot(v.x,v.z)/motion.braking,Math.abs(v.y)/motion.liftBraking)/flightStep)));
  const prefix=states.map(({pose,velocity})=>{
    const out=new Float64Array((frames+1)*stride);
    let {x,y,z}=pose,{x:vx,y:vy,z:vz}=velocity;
    for(let n=0;n<=frames;n++){
      if(n){
        const flat=Math.hypot(vx,vz),kept=flat>0?Math.max(0,flat-motion.braking*flightStep)/flat:0;
        vx*=kept;vz*=kept;vy=Math.sign(vy)*Math.max(0,Math.abs(vy)-motion.liftBraking*flightStep);
        x+=vx*flightStep;y+=vy*flightStep;z+=vz*flightStep;
      }
      out.set([x,y,z,vx,vy,vz,pose.yaw],n*stride);
    }
    return out;
  });
  return {prefix,frames};
}

function stoppingPrefix(space,previous){
  const motion=motionOf(space),straight=straightStop(motion,previous.tracks,previous.index);
  try{
    drain(verifiedTracks(terrainOf(space),straight.prefix.map(data=>({data,top:-1,end:straight.frames}))));
    return straight;
  }catch{
    return brakingPrefix(motion,previous);
  }
}

function slowestFitting(fits,rate){
  if(fits(0))return 0;
  let low=0,high=rate;
  for(let k=0;k<40;k++){
    const middle=(low+high)/2;
    if(fits(middle))high=middle;
    else low=middle;
  }
  return high;
}

function spliced(plan,prefix,delay){
  const tracks=plan.tracks.map((track,i)=>{
    const data=new Float64Array((delay+track.end+1)*stride);
    data.set(prefix[i].subarray(0,delay*stride));
    data.set(track.data,delay*stride);
    return {data,top:track.top>=0?track.top+delay:-1,end:track.end+delay};
  });
  const later=values=>values.map(value=>thousandths(value+delay*flightStep));
  const {headingAfter,extraDistance,arrivalAfter}=plan.adaptation;
  return {tracks,end:plan.end+delay,adaptation:{headingAfter:later(headingAfter),extraDistance,arrivalAfter:later(arrivalAfter)}};
}

const restingAt=(prefix,frames)=>prefix.map(data=>({x:data[frames*stride],y:data[frames*stride+1],z:data[frames*stride+2],yaw:data[frames*stride+6]}));

function* fromRest(space,prefix,frames,targets){
  const poses=restingAt(prefix,frames);
  const still=poses.map(()=>({x:0,y:0,z:0}));
  try{return spliced(yield* routeNow(space,poses,targets,still),prefix,frames);}
  catch{return spliced(yield* synchronising(space,poses,targets),prefix,frames);}
}

function* withinEffort(steps,limit,tally){
  const from=tally.spent;
  try{
    for(;;){
      const before=effort.units,{value,done}=steps.next();
      tally.spent+=effort.units-before;
      if(done)return {plan:value};
      if(tally.spent-from>=limit){steps.return();return {reason:PLANNING_LIMIT};}
      yield;
    }
  }catch(error){return {reason:error.message};}
}

function heldFor(track,frames){
  if(!frames)return track;
  const data=new Float64Array((track.end+1+frames)*stride);
  for(let n=0;n<frames;n++){
    data.set(track.data.subarray(0,stride),n*stride);
    data.fill(0,n*stride+3,n*stride+6);
  }
  data.set(track.data,frames*stride);
  return {data,top:track.top>=0?track.top+frames:-1,end:track.end+frames};
}

const onward=(track,from)=>from>=track.end?stillTrack(stateAt(track,track.end).pose):{data:track.data.subarray(from*stride),top:track.top>=from?track.top-from:-1,end:track.end-from};

export function asideSpots(space,poses,i,flyable){
  const p=poses[i],near=poses.filter((q,k)=>k!==i&&around(p,q));
  const away=[2,4].flatMap(k=>Array.from({length:8},(_,n)=>({dx:Math.cos(n*Math.PI/4),dz:Math.sin(n*Math.PI/4),k})))
    .filter(({dx,dz})=>near.every(q=>dx*(p.x-q.x)+dz*(p.z-q.z)>=0))
    .map(({dx,dz,k})=>({x:p.x+k*separation.across*dx,y:p.y,z:p.z+k*separation.across*dz}));
  const up=near.some(q=>q.y>p.y)?[]:[2,4].map(k=>({x:p.x,y:p.y+k*separation.above,z:p.z}));
  return [...away,...up].filter(spot=>space.safe(spot.x,spot.y,spot.z)&&flyable(spot));
}

export const asideFlyable=(space,energy,i,from,target,payload)=>spot=>{
  if(!energy)return true;
  const onwards=flownPath(space,spot,target);
  return Boolean(onwards)&&energy.margin(i,from,[spot,...onwards],{payload})>=0;
};

export const PLANNING_LIMIT="its way could not be found within the planning limit";

export function* oneAtATime(space,prefix,frames,targets,turn,{elapsed,going,flyable,limit,wider=new Map()},flying=[],asideFirst=[]){
  const poses=restingAt(prefix,frames),atRest=poses.map(()=>({x:0,y:0,z:0})),tally={spent:0};
  const tracks=poses.map((p,i)=>flying[i]??stillTrack(p)),aims=poses.map((p,i)=>flying[i]?targets[i]:p);
  const moved=new Set([...poses.keys()].filter(i=>flying[i])),aside=new Set(),reasons=new Map();
  const room=turn.filter(i=>wider.has(i)&&!moved.has(i)).reduce((sum,i)=>sum+(wider.get(i)-1)*limit.each,0);
  const left=()=>limit.all+room-tally.spent;
  const waiting=()=>turn.filter(i=>!moved.has(i)&&!keeps(poses[i],targets[i]));
  const planFor=(goals,after)=>routeNow(space,poses,aims.map((aim,k)=>goals.get(k)??aim),atRest,tracks.map((track,k)=>goals.has(k)?null:track),after);
  function* send(goals,cap){
    for(;;){
      const began=elapsed();
      const {plan,reason}=yield* withinEffort(planFor(goals,began),Math.min(cap,left()),tally);
      if(!plan){for(const i of goals.keys())reasons.set(i,reason);return false;}
      const group=[...goals.keys()],late=frameAt(elapsed())-frameAt(began),leaving=group.map(i=>heldFor(plan.tracks[i],late));
      const others=tracks.filter((_,k)=>!goals.has(k));
      if(leaving.some((track,n)=>conflictAt(track,[...others,...leaving.slice(n+1)])>=0))continue;
      group.forEach((i,n)=>{tracks[i]=leaving[n];aims[i]=goals.get(i);moved.add(i);reasons.delete(i);});
      going(group,spliced(flightOf(tracks,aims),prefix,frames));
      return true;
    }
  }
  function stacked(group){
    return group.some(i=>group.some(k=>k!==i&&distance(poses[i],poses[k])<separation.across));
  }
  function* together(){
    const {plan,reason}=yield* withinEffort(synchronising(space,poses,targets),Math.min(limit.each,left()),tally);
    if(!plan){for(const i of waiting())reasons.set(i,reason);return;}
    const late=frameAt(elapsed());
    poses.forEach((_,i)=>{tracks[i]=heldFor(plan.tracks[i],late);aims[i]=targets[i];moved.add(i);});
    going([...poses.keys()],spliced(flightOf(tracks,aims),prefix,frames));
  }
  function* stepAside(round){
    for(const i of round){
      for(const spot of asideSpots(space,poses,i,flyable(i,poses[i],targets[i]))){
        if(left()<=0)return false;
        if(yield* send(new Map([[i,spot]]),limit.each)){aside.add(i);return true;}
      }
    }
    return false;
  }
  for(const i of turn.filter(k=>asideFirst.includes(k)))yield* stepAside([i]);
  if(!moved.size&&stacked(waiting()))yield* together();
  for(let round=waiting();round.length&&left()>0;round=waiting()){
    for(const i of round)yield* send(new Map([[i,targets[i]]]),limit.each*(wider.get(i)??1));
    if(waiting().length===round.length&&!(yield* stepAside(round)))break;
  }
  const rest=waiting();
  if(rest.length&&left()>0)yield* send(new Map(rest.map(i=>[i,targets[i]])),Infinity);
  return {waiting:waiting(),aside:[...aside],reasons:new Map(waiting().map(i=>[i,reasons.get(i)??PLANNING_LIMIT]))};
}

export function planningOrder(count,loaded,busy){
  return Array.from({length:count},(_,i)=>i).sort((i,j)=>Number(loaded(j))-Number(loaded(i))||Number(busy(j))-Number(busy(i))||i-j);
}

export const SETTLE_EFFORT=Object.freeze({each:8e6,all:12e6});
export const STAND_BY="it waits while the drones around it go first, and plans again once they have moved off",STAND_BY_S=10;
export const LONG_WAY="its way is long to plan",KEEPS_SEARCHING="it keeps searching",WIDEST=8,CAPPED_ASK_S=60;
export const NO_WAY_TO_CHARGER="no way to its charger was found",NO_WAY_THERE="no way there was found",ASKS_AGAIN="it asks again every "+CAPPED_ASK_S+" s";
export function standWords(reason,{crowded,capped,charging}){
  if(capped)return (charging?NO_WAY_TO_CHARGER:NO_WAY_THERE)+": "+ASKS_AGAIN;
  if(crowded)return reason+": "+STAND_BY;
  return (reason===PLANNING_LIMIT?LONG_WAY:reason)+": "+KEEPS_SEARCHING;
}
const around=(p,q)=>distance(p,q)<6*separation.across;
export function crowdsAround(poses,i){
  return poses.some((q,k)=>k!==i&&around(poses[i],q));
}
export const MOVE_ASIDE="it moves aside first, out of the way of the drones around it, and plans again from there";
const FLY_A_LITTLE="it flies a little way first and plans again from there";

function stoppingFrames(motion){
  return Math.ceil(Math.max(motion.cruise/motion.braking,motion.climb/motion.liftBraking,motion.descent/motion.liftBraking)/flightStep);
}

function drain(steps){
  for(;;){
    const {value,done}=steps.next();
    if(done)return value;
  }
}

export function routeFleet(space,poses,targets,velocities=poses.map(()=>({x:0,y:0,z:0})),previous=null){
  return drain(routeSteps(space,poses,targets,velocities,previous));
}

export function headStart(space,poses,targets,velocities,length){
  const terrain=terrainOf(space),tracks=[];
  for(const [i,p] of poses.entries()){
    const v=velocities[i],lane=Math.max(p.y+v.y*Math.abs(v.y)/(1.6*terrain.motion.liftBraking),targets[i].y);
    const start={x:p.x,y:p.y,z:p.z,yaw:p.yaw??0,velocity:v};
    const track=drain(flyTrack(terrain,start,[targets[i]],lane,lane,{limit:length}));
    if(!track||conflictAt(track,tracks)>=0)return null;
    tracks.push(track);
  }
  return tracks;
}

export function heldTracks(space,previous,poses,window){
  if(!previous)return poses.map(({x,y,z,yaw})=>({data:Float64Array.from({length:(window+1)*stride},(_,k)=>[x,y,z,0,0,0,yaw??0][k%stride]),top:-1,end:window}));
  const braking=stoppingPrefix(space,{tracks:previous.tracks,index:previous.index+window});
  return oldPrefix(previous,window).map((copied,i)=>{
    const data=new Float64Array((window+braking.frames+1)*stride);
    data.set(copied);
    data.set(braking.prefix[i],window*stride);
    return {data,top:-1,end:window+braking.frames};
  });
}

export {stateAt,spliced};

export function* routeSteps(space,poses,targets,velocities=poses.map(()=>({x:0,y:0,z:0})),previous=null){
  try{return yield* routeNow(space,poses,targets,velocities);}
  catch(error){
    if(!previous)throw error;
    for(const delay of [15,30,60]){
      const ahead=previous.tracks.map(track=>stateAt(track,previous.index+delay));
      try{return spliced(yield* routeNow(space,ahead.map(a=>a.pose),targets,ahead.map(a=>a.velocity)),oldPrefix(previous,delay),delay);}
      catch{}
    }
    const {prefix,frames}=stoppingPrefix(space,previous);
    try{return yield* fromRest(space,prefix,frames,targets);}
    catch{throw error;}
  }
}

function* routeNow(space,poses,targets,velocities,fixed=null,after=0){
  const moving=velocities.map(v=>Math.hypot(v.x,v.y,v.z)>1e-9),stays=i=>!moving[i]&&keeps(poses[i],targets[i]);
  const problem=targetProblem(space,targets,poses.length,stays);
  if(problem)throw Error(problem);
  if(poses.some(p=>!space.safe(p.x,p.y,p.z)))throw Error("Outside flight bounds or too close to an obstacle");
  const terrain=terrainOf(space);
  const still=poses.map((_,i)=>stays(i));
  const settle=poses.map((p,i)=>p.y+velocities[i].y*Math.abs(velocities[i].y)/(1.6*terrain.motion.liftBraking));
  const ceiling=maxAltitude(space.site),straight=targets.map(target=>[target]);
  try{
    return yield* routeAlong(terrain,poses,straight,velocities,moving,still,settle,ceiling,fixed,after);
  }catch(error){
    const stack=ceiling-laneGap*(still.filter(s=>!s).length-1)-.5;
    const paths=yield* detours(space,poses,targets,still,stack);
    if(!paths)throw Error("No way around the towers from here");
    if(paths.every(path=>path.length===1))throw error;
    return yield* routeAlong(terrain,poses,paths,velocities,moving,still,settle,ceiling,fixed,after);
  }
}

function* verifiedTracks(terrain,tracks){
  for(const [i,{data,end}] of tracks.entries()){
    for(let n=0;n<=end;n++){
      if(n%256===255)yield;
      if(!terrain.safe(data[n*stride],data[n*stride+1],data[n*stride+2]))throw Error("Outside flight bounds or too close to an obstacle");
    }
    yield;
    if(conflictAt(tracks[i],tracks.slice(i+1))>=0)throw Error("Insufficient clearance");
  }
  return tracks;
}

function* synchronising(space,poses,targets){
  const stages=yield* fleetPlanning(space,poses,targets);
  const current=poses.map(({x,y,z,yaw})=>({x,y,z,yaw:yaw??0}));
  const samples=current.map(p=>[p.x,p.y,p.z,0,0,0,p.yaw]);
  let top=0,frames=0;
  for(const {phase,paths} of stages){
    if(phase==="Descending")top=samples[0].length/stride-1;
    while(paths.some(path=>path.length)){
      if(++frames%256===0)yield;
      paths.forEach((path,i)=>{
        const p=current[i],{x,y,z}=p;
        if(path.length)advanceFlight(path,p,flightStep);
        samples[i].push(p.x,p.y,p.z,(p.x-x)/flightStep,(p.y-y)/flightStep,(p.z-z)/flightStep,p.yaw);
      });
    }
  }
  const tracks=samples.map(data=>({data:Float64Array.from(data),top,end:data.length/stride-1}));
  tracks.forEach(({data,end})=>data.fill(0,end*stride+3,end*stride+6));
  return flightOf(yield* verifiedTracks(terrainOf(space),tracks),targets);
}

const synchronised=(space,poses,targets)=>drain(synchronising(space,poses,targets));

function flightPhase({tracks},index){
  let phase="Descending";
  for(const {data,top,end} of tracks){
    if(index>=end||index>=top&&top>=0)continue;
    const k=index*stride;
    if(Math.hypot(data[k+3],data[k+5])>.3)return "Crossing";
    if(data[k+4]>.05)phase="Climbing";
  }
  return phase;
}

export function createFleet(space,poses,record,report,{energy=null,ledger=null,air=()=>null,sliceMs=sliceTime,timer=now,settleEffort=()=>SETTLE_EFFORT}={}){
  const count=poses.length;
  const pins=new Map(),errands=new Map(),asked=new Map(),dropped=[];
  let orders=0,clock=0,heard=null;
  function book(event){ledger?.record({...event,at:thousandths(clock)});}
  function where(point){return {name:point.name,x:thousandths(point.x),z:thousandths(point.z)};}
  function enrol(vehicle){
    if(!ledger)return {accepted:true};
    return ledger.enrol?.({id:vehicle.id,kind:vehicle.kind})??{accepted:false,reason:"The ledger did not enrol "+vehicle.id+", so it cannot join the fleet"};
  }
  let slots=null,spentAt=null,waiting=[],stalled=false,surveyStalled=false;
  const pinGap=1.3,standReach=[3,4.5,6,8],clickHold=6;
  const freed=new Set(),sentDuringStop=new Set(),windbound=new Set(),chargerOf=new Map(),said=new Map(),steppedAside=new Set(),widened=new Map(),capped=new Map();
  const homes=poses.map(({x,y,z})=>({x,y,z}));
  const velocities=poses.map(()=>({x:0,y:0,z:0}));
  const checks=new Set();
  terrainOf(space);
  const coverage=space.site.zones.map(({rect:[x0,x1,z0,z1]})=>{
    const x=(x0+x1)/2,z=(z0+z1)/2,y=Math.max(2.3,space.height(x,z)+.75);
    return {x,y,z};
  }).filter(p=>space.safe(p.x,p.y,p.z));
  let state={kind:"hold"},order=null,pass=0,visits=0,matches=0,focus=0,lock=null,cursor=0;
  const log=(event,details={})=>record({event,pass,...details});
  function halt(){
    for(const v of velocities)v.x=v.y=v.z=0;
  }
  function hold(message="Holding position"){
    if(state.kind!=="hold"){
      const paused=state.held?state.held.paused:state;
      state=stopping(paused,message)??{kind:"hold",paused,message};
    }
    if(state.kind==="hold")halt();
    heard=null;sentDuringStop.clear();
    log("hold",{positions:poses.map(xyz)});
    report(message,chargeLine());
  }
  function stopAll(){
    const plain=heldState();
    if(plain&&!plain.paused){
      const held={kind:"hold",paused:plain,message:"Holding position"};
      state=state===plain?held:{...state,held};
    }
    hold();
  }
  function stopping(paused,message){
    if(state.kind!=="transit"||velocities.every(v=>!v.x&&!v.y&&!v.z))return null;
    const {prefix,frames}=stoppingPrefix(space,{tracks:state.plan.tracks,index:frameAt(state.clock)});
    const points=prefix.map(data=>({x:data[frames*stride],y:data[frames*stride+1],z:data[frames*stride+2]}));
    return {kind:"transit",plan:{tracks:prefix.map(data=>({data,top:-1,end:frames})),end:frames,adaptation:null},points,clock:0,purpose:"stop",held:{kind:"hold",paused,message}};
  }
  function working(steps,units,until){
    const from=effort.units;
    for(;;){
      const {value,done}=steps.next();
      if(done)return {plan:value};
      if(effort.units-from>=units||timer()>=until)return null;
    }
  }
  function begun(points){
    const previous=state.kind==="transit"?{tracks:state.plan.tracks,index:frameAt(state.clock)}:null;
    const steps=routeSteps(space,poses,points,velocities,previous);
    try{
      const started=working(steps,syncSteps,Infinity);
      if(!started)steps.return();
      return started;
    }catch(error){
      if(velocities.some(v=>v.x||v.y||v.z)||space.site.city)throw error;
      return {plan:synchronised(space,poses,points)};
    }
  }
  function planningWindow(points){
    const steps=2*points.reduce((sum,p,i)=>sum+Math.hypot(p.x-poses[i].x,p.y-poses[i].y,p.z-poses[i].z),0)/(motionOf(space).cruise*flightStep);
    return Math.min(300,Math.max(30,Math.ceil(3*steps/frameSteps)));
  }
  function later(points,label,flying,purpose,quiet){
    const previous=flying?{tracks:state.plan.tracks,index:frameAt(state.clock)}:null;
    const window=planningWindow(points),length=window+stoppingFrames(motionOf(space));
    const prefix=headStart(space,poses,points,velocities,length)??heldTracks(space,previous,poses,window);
    const ahead=prefix.map(track=>stateAt(track,window));
    const steps=routeSteps(space,ahead.map(a=>a.pose),points,ahead.map(a=>a.velocity));
    const planning=thousandths(window*flightStep);
    if(!quiet&&flying)log("redirect",{command:label,from:poses.map(xyz),to:points.map(xyz),planning});
    else if(!quiet)log("assignment",{objective:label,targets:points.map(xyz),planning});
    const end=Math.max(...prefix.map(track=>track.end));
    state={kind:"transit",plan:{tracks:prefix,end,adaptation:null},points,clock:0,purpose,pending:{steps,window,label,prefix,announce:flying&&!quiet}};
    checks.clear();
  }
  function refine(){
    const pending=state.pending,index=frameAt(state.clock);
    let finished;
    try{finished=working(pending.steps,Infinity,timer()+sliceMs);}
    catch(error){
      if(pending.settling){stuck(error);return;}
      brake(index);
      return;
    }
    if(finished){adopt(finished.plan);return;}
    if(!pending.settling&&index>=pending.window-1)brake(index);
  }
  function stuck(error){
    const {held}=state;
    halt();
    if(!surveyStalled)log("retrying",{message:error.message});
    surveyStalled=true;
    if(held){state=held;return;}
    watch();
  }
  function adopt(plan){
    const {label,announce,window,settling}=state.pending;
    state.pending=null;surveyStalled=false;
    if(settling){
      standBy(plan);
      return;
    }
    const later=values=>values.map(value=>thousandths(value+window*flightStep));
    const {headingAfter,extraDistance,arrivalAfter}=plan.adaptation;
    widened.clear();capped.clear();
    state.next=plan;
    state.switchAt=window;
    if(announce)log("route",{command:label,headingAfter:later(headingAfter),extraDistance:extraDistance.map(inMetres),arrivalAfter:later(arrivalAfter)});
  }
  function standBy({waiting,aside,reasons}){
    for(const i of waiting)widen(i,reasons.get(i));
    state.standing=[...new Set([...waiting,...aside,...capped.keys()])];
    if(state.standing.length)state.again=clock+STAND_BY_S;
    for(const i of [...steppedAside])if(!aside.includes(i))steppedAside.delete(i);
    for(const i of aside){steppedAside.add(i);say(i,crowdsAround(poses,i)?MOVE_ASIDE:FLY_A_LITTLE);}
    for(const i of waiting)say(i,standWords(reasons.get(i),{crowded:crowdsAround(poses,i),capped:capped.has(i),charging:chargeTrip(i)}));
  }
  function widen(i,reason){
    if(capped.has(i)){capped.set(i,clock+CAPPED_ASK_S);return;}
    if(reason!==PLANNING_LIMIT)return;
    const factor=(widened.get(i)??1)*2;
    if(factor<=WIDEST){widened.set(i,factor);return;}
    widened.set(i,2);capped.set(i,clock+CAPPED_ASK_S);
  }
  function say(i,message){
    if(!errands.has(i)||said.get(i)===message)return;
    said.set(i,message);
    log("retrying",{drone:i+1,message});
  }
  function regroup(){
    const index=frameAt(state.clock),current=state.plan.tracks.map(track=>onward(track,index));
    const resting=state.standing.filter(i=>current[i].end===0&&!(capped.get(i)>clock));
    if(!resting.length){state.again=clock+STAND_BY_S;return;}
    state.plan={tracks:current,end:Math.max(...current.map(track=>track.end)),adaptation:null};
    state.clock-=index*flightStep;
    const prefix=current.map(track=>track.data.subarray(0,stride)),flying=current.map((track,i)=>resting.includes(i)?null:track);
    const elapsed=()=>frameAt(state.clock)*flightStep;
    state.pending={steps:oneAtATime(space,prefix,0,state.points,turnOrder(),{elapsed,going,flyable,limit:settleEffort(),wider:widened},flying,resting.filter(i=>!steppedAside.has(i))),window:0,prefix:current,label:null,announce:false,settling:true,moving:true};
  }
  function inMetres(length){
    return thousandths(length/perMetre);
  }
  function metresIn(adaptation){
    return adaptation&&{...adaptation,extraDistance:adaptation.extraDistance.map(inMetres)};
  }
  function brake(index){
    const {prefix,steps,label,announce}=state.pending;
    steps.return();
    const stopping=stoppingPrefix(space,{tracks:prefix,index});
    settle(stopping.prefix,stopping.frames,label,announce);
    state.clock-=index*flightStep;
  }
  function settle(prefix,frames,label,announce){
    const tracks=prefix.map(data=>({data,top:-1,end:frames}));
    state.plan={tracks,end:frames,adaptation:null};
    state.next=null;
    const elapsed=()=>Math.max(0,frameAt(state.clock)-frames)*flightStep;
    state.pending={steps:oneAtATime(space,prefix,frames,state.points,turnOrder(),{elapsed,going,flyable,limit:settleEffort(),wider:widened}),window:frames,prefix:tracks,label,announce,settling:true,moving:false};
  }
  function flyable(i,from,target){
    return asideFlyable(space,energy,i,from,target,carrying(i)?.payload??0);
  }
  function going(group,plan){
    for(const i of group){state.plan.tracks[i]=plan.tracks[i];said.delete(i);widened.delete(i);capped.delete(i);}
    state.plan.end=Math.max(state.plan.end,...group.map(i=>plan.tracks[i].end));
    const {pending}=state;
    if(!pending.moving&&pending.announce)log("route",{command:pending.label,...metresIn(plan.adaptation)});
    pending.moving=true;
  }
  function turnOrder(){
    const order=planningOrder(poses.length,i=>Boolean(carrying(i)),i=>errands.has(i));
    return [...order.filter(i=>widened.has(i)),...order.filter(i=>!widened.has(i))];
  }
  function release(pending){
    pending?.steps.return();
  }
  function crowds(point,others){
    return others.some(other=>other&&distance(point,other)<pinGap);
  }
  function otherPins(index){
    const taken=[...pins].filter(([i])=>i!==index).map(([,point])=>point);
    return lock&&lock.index!==index?[...taken,lock.point]:taken;
  }
  function standNear(point,taken){
    for(const reach of standReach){
      for(let k=0;k<12;k++){
        const x=point.x+reach*Math.cos(k*Math.PI/6),z=point.z+reach*Math.sin(k*Math.PI/6);
        const spot={x,y:Math.max(point.y,space.height(x,z)+.75),z};
        if(space.safe(spot.x,spot.y,spot.z)&&!crowds(spot,taken))return spot;
      }
    }
    return null;
  }
  function pinErrand(index,job){
    const taken=[...otherPins(index),...standingBesides(index)],stand=crowds(job.point,taken)?standNear(job.point,taken):null;
    if(stand&&job.kind!=="deliver")job.point=stand;
    job.stand=job.kind==="deliver"?stand:null;
    pins.set(index,job.stand??job.point);
  }
  function standingBesides(index){
    return stopped()?poses.map((_,i)=>i).filter(i=>i!==index&&!excused(i)).map(here):[];
  }
  function apart(points){
    const fixed=new Set(lock?[...pins.keys(),lock.index]:pins.keys());
    const placed=points.filter((_,i)=>fixed.has(i));
    return points.map((point,i)=>{
      if(fixed.has(i)||!point)return point;
      const spot=placed.some(other=>other&&distance(point,other)<separation.across)?standNear(point,placed)??point:point;
      placed.push(spot);
      return spot;
    });
  }
  function depart(wanted,label=order.label,purpose="order",quiet=purpose==="energy"){
    const points=quiet&&stopped()?wanted:apart(wanted),flying=state.kind==="transit",replaced=state.kind==="hold"?state.paused?.pending:state.pending;
    let started;
    try{started=begun(points);}
    catch(error){
      const resting=stopped()?{kind:"hold"}:null;
      state=stopping(resting,error.message)??{kind:"hold",paused:resting,message:error.message};
      throw error;
    }
    release(replaced);
    if(!started){
      later(points,label,flying,purpose,quiet);
      return;
    }
    const {plan}=started;
    surveyStalled=false;
    if(!quiet&&flying)log("redirect",{command:label,from:poses.map(xyz),to:points.map(xyz),...metresIn(plan.adaptation)});
    else if(!quiet)log("assignment",{objective:label,targets:points.map(xyz)});
    state={kind:"transit",plan,points,clock:0,purpose};
    checks.clear();
  }
  function dispatch(){
    pass++;
    const angle=pass*.74;
    if(order.type==="fly"){
      slots=order.label==="Home"?homes:spread(formation(space,order.to,count,angle,pass%2?2.5:3.5));
      depart(withPins(slots));
      return;
    }
    const free=freeDrones(),pads=space.pads,points=Array(free.length).fill(null);
    const fixed=lock?free.indexOf(lock.index):-1;
    if(fixed>=0)points[fixed]=lock.point;
    const inspect=pass%2===1||(order.type==="search"&&!lock);
    const candidates=[];
    if(inspect&&pads.length){
      for(let i=0;i<pads.length;i++)candidates.push(pads[(cursor+i)%pads.length]);
      cursor=(cursor+Math.min(count,Math.max(1,pads.length-1)))%pads.length;
    }else if(coverage.length){
      const start=(space.site.district||space.site.biome)?(pass/2-1)*count:Math.floor(pass/2);
      for(let i=0;i<coverage.length;i++)candidates.push(coverage[(i+start)%coverage.length]);
    }
    const place=p=>{
      if([...points,...pins.values()].some(q=>q&&distance(p,q)<1.3))return;
      const index=points.indexOf(null);
      if(index>=0)points[index]=p;
    };
    for(const p of candidates)place(p);
    if(points.includes(null)){
      for(const p of formation(space,space.home,count+6,angle,2.2))place(p);
    }
    if(points.includes(null))throw Error("No separated survey positions");
    depart(assignFree(free,points,fixed));
  }
  function freeDrones(){
    return poses.map((_,i)=>i).filter(i=>!pins.has(i));
  }
  function withPins(points){
    return points.map((p,i)=>pins.get(i)??p);
  }
  function assignFree(free,points,fixed){
    const chosen=assign(free.map(i=>poses[i]),points,fixed),out=withPins(Array(count).fill(null));
    free.forEach((i,k)=>{out[i]=chosen[k];});
    return out;
  }
  function spread(spots){
    const free=freeDrones(),out=assignFree(free,spots,free.indexOf(0));
    const left=spots.filter(p=>!free.some(i=>out[i]===p));
    return out.map((p,i)=>pins.has(i)?left.shift():p);
  }
  function begin(next){
    order=next;pass=visits=matches=focus=cursor=0;lock=null;
    spentAt=energy?.used??null;
    log("command",{command:order.label,agents:count});
    const by="by the command: "+order.label;
    for(const [index,job] of errands){
      if(job.kind==="deliver")continue;
      errands.delete(index);pins.delete(index);
      if(visiting(job))dropVisit(index,job,by,workOf(order));
    }
    for(const job of waiting)if(job.kind!=="deliver")cancelVisit(job,null,by);
    asked.clear();waiting=waiting.filter(job=>job.kind==="deliver");
    dispatch();
  }
  function resume(){
    if(state.purpose==="stop"){state.held.resumeAsked=true;return;}
    if(state.held){state.held=null;log("resumed",{command:order?.label??"Errand"});carryOn();return;}
    if(state.kind!=="hold")return;
    const {paused}=state;
    if(!paused){begin({type:"survey",label:"Survey"});return;}
    state=paused;
    if(paused.kind==="transit"){
      release(paused.pending);
      state={...paused,points:withPins(paused.points),clock:0};
      settle(poses.map(({x,y,z,yaw})=>Float64Array.of(x,y,z,0,0,0,yaw??0)),0,order.label,false);
    }
    log("resumed",{command:order?.label??"Errand"});
    carryOn();
  }
  function carryOn(){
    const strayed=order?.type==="fly"&&slots&&poses.some((p,i)=>!pins.has(i)&&distance(p,slots[i])>1e-6);
    if(strayed||poses.some((_,i)=>pinOpen(i)))retask();
  }
  function start(next){
    if(next.type==="stop"){stopAll();return;}
    if(next.type==="resume"){resume();return;}
    begin(next);
  }
  function attempt(fn){
    try{fn();}catch(error){hold(error.message);log("rejected",{message:error.message});}
  }
  function watch(){state={kind:"watch",remaining:3};}
  function redispatch(){
    try{dispatch();}
    catch(error){
      if(!surveyStalled)log("retrying",{message:error.message});
      surveyStalled=true;
      watch();
    }
  }
  function arrived(points,purpose){
    if(purpose==="energy"){
      if(order?.type==="fly")state=order.label==="Home"?{kind:"hold"}:{kind:"station"};
      else if(!order)state={kind:"hold"};
      return;
    }
    if(order.type==="fly"){
      log("arrived",{command:order.label,xyz:xyz(poses[0]),...spent()});
      if(order.label==="Home"){state={kind:"hold"};report("Fleet home");return;}
      state={kind:"station"};return;
    }
    const queue=[];
    points.forEach((point,index)=>{
      if(space.pads.includes(point))queue.push({point,index,reads:0,last:null,stable:0});
    });
    if(queue.length)state={kind:"scan",queue};
    else watch();
  }
  function advance(dt){
    if(state.kind==="watch"){
      state.remaining-=dt;
      if(state.remaining<=0)redispatch();
    }else if(state.kind==="transit"){
      state.clock+=dt;
      if(state.pending)refine();
      if(state.kind!=="transit")return;
      if(state.next&&frameAt(state.clock)>=state.switchAt){
        state.plan=state.next;
        state.clock-=state.switchAt*flightStep;
        state.next=null;
      }
      if(state.pending?.settling&&!state.pending.moving)state.clock=Math.min(state.clock,state.pending.window*flightStep);
      const index=frameAt(state.clock);
      state.plan.tracks.forEach((track,i)=>place(i,track,index));
      if(clock>=state.again&&!state.pending){state.again=Infinity;regroup();return;}
      if(index<state.plan.end||state.pending||state.again<Infinity)return;
      const {points,purpose,held}=state;
      if(held){state=held;if(held.resumeAsked)resume();else if(poses.some((_,i)=>excused(i)&&pinOpen(i)))retask();return;}
      watch();
      arrived(points,purpose);
    }
  }
  function spent(){
    if(!energy||!spentAt)return {};
    return {energy:energy.used.map((value,i)=>thousandths(value-spentAt[i]))};
  }
  function covering(index){
    const free=freeDrones().filter(i=>i!==index);
    if(!free.length)return -1;
    const near=free.reduce((a,b)=>distance(poses[b],poses[index])<distance(poses[a],poses[index])?b:a);
    if(lock?.index===index){lock.index=near;focus=near;}
    return near;
  }
  function fleetHeld(){
    const held=state.kind==="hold"?state:state.held;
    return !order||Boolean(held)&&(Boolean(held.paused)||order.label!=="Home");
  }
  function surveySpot(i,points){
    const taken=points.filter((_,k)=>k!==i);
    let best=null;
    for(const spot of [...space.pads,...coverage])if(!crowds(spot,taken)&&(!best||distance(spot,poses[i])<distance(best,poses[i])))best=spot;
    return best;
  }
  function standingPoint(i,points){
    if(fleetHeld())return null;
    if(order.type==="fly")return slots?.[i]??null;
    return surveySpot(i,points);
  }
  function workOf(next){
    return next.type!=="fly"?next.type:next.label==="Home"?"home":"place";
  }
  function nextWork(index){
    if(errands.has(index))return null;
    const base=state.kind==="transit"?state.points:poses;
    return standingPoint(index,base)?workOf(order):"hold";
  }
  function here(i){
    return {x:poses[i].x,y:poses[i].y,z:poses[i].z};
  }
  function regrouped(){
    const purpose=state.kind==="transit"?state.purpose:"energy";
    if(stopped())return {points:poses.map((_,i)=>(excused(i)?pins.get(i):null)??here(i)),purpose};
    if(order?.type==="fly"&&slots&&!fleetHeld())return {points:withPins(slots),purpose};
    const base=state.kind==="transit"?state.points:poses.map((_,i)=>here(i));
    const points=withPins(base.map((point,i)=>freed.has(i)?standingPoint(i,base)??here(i):point));
    if(lock)points[lock.index]=lock.point;
    return {points,purpose};
  }
  function aboard(i){
    const job=errands.get(i);
    return job?.carrying?job.payload:0;
  }
  function energize(dt){
    energy.step(poses,dt,{payload:poses.map((_,i)=>aboard(i)),air:air()});
    if(state.kind==="scan")return;
    const {leave,back,moves,checked}=energy.due(poses,dt,i=>errands.has(i));
    for(const {index,bay,charger} of [...leave,...moves]){pins.set(index,bay);chargerOf.set(index,charger);}
    for(const index of back){pins.delete(index);asked.delete(index);}
    const backToWork=back.filter(index=>errands.has(index));
    for(const index of backToWork)setOff(index);
    for(const {index,charge,charger,queued} of leave){
      const job=keepsParcel(index)?null:errands.get(index);
      if(job)errands.delete(index);
      const cover=job?leaveJob(index,job):covering(index);
      log("charge",{drone:index+1,charge:Math.round(charge),charger,covering:cover>=0?cover+1:null,queued});
    }
    for(const {index,charger} of moves)log("bay",{drone:index+1,charger,charge:Math.round(energy.charge(index))});
    for(const index of back)log("charged",{drone:index+1,charge:Math.round(energy.charge(index)),...(windbound.has(index)?{waiting:errands.get(index).label}:{})});
    const taken=checked?[...waiting].filter(job=>assignErrand(job)).length:0,windChanged=checked&&tendWindbound();
    if(leave.length||moves.length||taken||backToWork.length||back.length&&state.kind==="station"||checked&&stalled||windChanged)retask();
  }
  function keepsParcel(index){
    const job=errands.get(index);
    return job?.stage==="drop"&&!job.winch;
  }
  function dropLeg(index){
    const job=errands.get(index),from=here(index),path=flownPath(space,from,job.point);
    return path&&{from,path,options:{payload:job.payload}};
  }
  function marginToDrop(index){
    const leg=dropLeg(index);
    return Boolean(leg)&&energy.margin(index,leg.from,leg.path,leg.options)>=0;
  }
  function outOfReach(index){
    const leg=dropLeg(index),cost=leg?energy.pathCost(leg.from,leg.path,leg.options):Infinity;
    return !leg||Number.isFinite(cost)&&energy.charge(index)-cost<=policy.reserve;
  }
  function setOff(index){
    const job=errands.get(index);
    if(job.kind!=="deliver"||job.stage!=="drop"){pinErrand(index,job);return;}
    if(outOfReach(index)){giveUp(index,job);return;}
    if(!marginToDrop(index)){windbound.add(index);pins.set(index,here(index));return;}
    windbound.delete(index);
    pinErrand(index,job);
  }
  function giveUp(index,job){
    errands.delete(index);
    windbound.delete(index);
    book({type:"failed",id:job.id,vehicle:"D"+(index+1),reason:"Cannot reach the drop from the charger"});
    log("failed",{drone:index+1,command:job.label,reason:"Cannot reach the drop from the charger"});
    tripEnd(index,job,"failed");
  }
  function tendWindbound(){
    const states=energy.snapshot(poses).drones;
    let changed=false;
    for(const index of [...windbound]){
      if(!errands.has(index)){windbound.delete(index);continue;}
      if(chargeTrip(index))continue;
      if(marginToDrop(index)){windbound.delete(index);pinErrand(index,errands.get(index));changed=true;continue;}
      if(states[index]==="charged"&&othersQueue(index,states)&&!pinOpen(index))changed=giveWay(index)||changed;
    }
    return changed;
  }
  function othersQueue(index,states){
    return states.some((state,j)=>j!==index&&state==="queued"&&chargerOf.get(j)===chargerOf.get(index));
  }
  function giveWay(index){
    const spot=standNear(here(index),otherPins(index));
    if(spot)pins.set(index,spot);
    return Boolean(spot);
  }
  function leaveJob(index,job){
    const name="D"+(index+1);
    if(job.kind==="deliver"&&job.stage==="drop"){
      book({type:"failed",id:job.id,vehicle:name,reason:"Battery low while carrying"});
      log("failed",{drone:index+1,command:job.label,reason:"Battery low while carrying"});
      tripEnd(index,job,"failed");
      return covering(index);
    }
    if(job.kind==="deliver"||job.kind==="click"&&!job.arrived){
      job.winch=null;job.carrying=false;
      handBack(job,name,"had to charge",{drone:index+1});
      if(job.trip)tripEnd(index,job,"released");
      return assignErrand(job,name)?.index??-1;
    }
    if(visiting(job))dropVisit(index,job,name+" had to charge",null);
    return covering(index);
  }
  function heldState(){
    return state.kind==="hold"?state:state.held;
  }
  function stopped(){
    return Boolean(heldState()?.paused);
  }
  function chargeTrip(i){
    return pins.has(i)&&Boolean(energy?.recharging(i));
  }
  function excused(i){
    return chargeTrip(i)||sentDuringStop.has(errands.get(i));
  }
  function pinOpen(i){
    const point=pins.get(i);
    return Boolean(point)&&(poses[i].x!==point.x||poses[i].y!==point.y||poses[i].z!==point.z);
  }
  function chargeLine(){
    const named=indices=>indices.map(i=>"D"+(i+1)).join(" ");
    const charging=named(poses.map((_,i)=>i).filter(chargeTrip)),waiting=named([...windbound].filter(i=>!chargeTrip(i)));
    return [charging&&charging+" charging",waiting&&waiting+" waiting at the charger for the wind"].filter(Boolean).join(" · ");
  }
  function retask(cause=null){
    if(state.purpose==="stop")return;
    const {points,purpose}=regrouped(),before=state,held=before.kind==="hold"?before:before.held??null;
    try{
      depart(points,order?.label??"Errand",purpose,true);stalled=false;freed.clear();
      if(held&&state.kind==="transit")state.held=held;
    }
    catch(error){
      state=before;
      if(!stalled||cause)log("retrying",{message:error.message,...cause});
      stalled=true;
    }
  }
  function droneRoute(i,point,from,payload,hover=0){
    const path=flownPath(space,from,point);
    if(!path)return null;
    let climb=0,descent=0,at=from;
    for(const p of path){climb+=Math.max(0,p.y-at.y);descent+=Math.max(0,at.y-p.y);at=p;}
    const length=routeLength(from,path);
    const moving=from.x===poses[i].x&&from.y===poses[i].y&&from.z===poses[i].z?velocities[i]:{x:0,y:0,z:0};
    return {length:length/perMetre,seconds:acrossSeconds(motion,length,from,path,moving)+travelSeconds(climb,motion.climb,motion.liftUp,motion.liftBraking)+travelSeconds(descent,motion.descent,motion.liftUp,motion.liftBraking),climb:climb/perMetre,crossings:0,energy:energy?energy.expectedCost(from,path,{payload,hover}):0,price:energy?energy.pathCost(from,path,{payload}):0,spare:energy?energy.margin(i,from,path,{payload}):Infinity,windy:energy?energy.tooWindy(from,path):null,path};
  }
  function sendErrand(i,job){
    const recalled=energy?.release(i)??false;
    job.arrived=false;job.spentAt=energy?.used[i]??0;job.track=here(i);job.distance=0;
    errands.set(i,job);pinErrand(i,job);asked.delete(i);
    return {recalled};
  }
  const perMetre=space.site.city?.scale??1,motion=motionOf(space);
  const fleetVehicles=poses.map((_,i)=>({id:"D"+(i+1),kind:"drone",air:true,speed:motion.cruise,payload:droneLift,range:energy?.range??Infinity,whPerKm:energy?.whPerKm,index:i,rangeKm:energy?energy.range/perMetre/1000:0,
    pose:()=>({x:poses[i].x,y:poses[i].y,z:poses[i].z,yaw:poses[i].yaw}),
    get standing(){return stopped()&&!excused(i);},
    routeTo:(point,from,{payload,handling=false})=>droneRoute(i,point,from??poses[i],payload,handling?winchDown+winchUp:0),
    assign:job=>sendErrand(i,job),
    get busy(){return errands.has(i)||i===lock?.index||asked.has(i);},
    get charging(){return energy?.recharging(i)??false;},
    get charge(){return energy?energy.charge(i):undefined;}}));
  let tripFailures=0;
  const guests=[],guestJobs=new Map(),declinedBy=new WeakMap(),tripListeners=new Set(),placings=new Set(["auto","click","demo"]);
  function guestOf(machine,kerb){
    const street=point=>({x:point.x,z:point.z,stop:kerb(point.x,point.z)});
    const guest={id:machine.id,kind:machine.kind,speed:machine.speed,payload:machine.payload,rangeKm:machine.range/perMetre/1000,whPerKm:machine.whPerKm,carries:machine.carries,
      pose:()=>machine.pose(),
      get busy(){return machine.busy;},
      get charge(){return machine.charge;},
      routeTo(point,from){
        const to=street(point),quote=to.stop?machine.routeTo(to,street(from)):null;
        return quote&&{...quote,length:quote.length/perMetre};
      },
      assign:job=>handTo(guest,machine,job,street)};
    return guest;
  }
  function handTo(guest,machine,job,street){
    const from={name:job.from.name,...street(job.from.set)},to={name:job.to.name,...street(job.to.set)};
    const kerb={pickup:thousandths(from.stop.metres),drop:thousandths(to.stop.metres)};
    if(!machine.assign({id:job.id,kind:job.kind,from,to,payload:job.payload,parcel:job.parcel,at:job.placedAt,due:job.due,offer:job.offer,placed:job.placed},toldFor(guest,job,kerb)))return false;
    guestJobs.set(guest.id,job);
    return true;
  }
  function toldFor(guest,job,kerb){
    return {
      arrived(){},
      pickup(){collected(guest.id,job,kerb.pickup);},
      delivered(done){handedOver(guest,job,done,kerb.drop);reportGuest(job,done);},
      failed(reason,done){guestFailed(guest.id,job,reason,done);},
      released(done){guestReleased(guest.id,job,done);}
    };
  }
  function collected(vehicle,job,kerb){
    job.stage="drop";job.carrying=true;
    book({type:"pickup",id:job.id,vehicle,kerb});
    log("pickup",{vehicle,command:job.label,from:job.from.name,kerb});
  }
  function handedOver(guest,job,{distance,energy:spent},kerb){
    const vehicle=guest.id,wh=thousandths(wattHours(guest,spent));
    guestJobs.delete(vehicle);
    job.carrying=false;
    setDown(job);
    book({type:"delivered",id:job.id,vehicle,distance:thousandths(distance),energy:thousandths(spent),wh,kerb});
    log("delivered",{vehicle,command:job.label,to:job.to.name,distance:thousandths(distance),energy:thousandths(spent),wh,seconds:thousandths(clock-job.placedAt),kerb});
  }
  function guestFailed(vehicle,job,reason,done){
    guestJobs.delete(vehicle);
    if(job.carrying){
      book({type:"failed",id:job.id,vehicle,reason});
      log("failed",{vehicle,command:job.label,reason});
      reportGuest(job,done);
      return;
    }
    declinedBy.set(job,new Set([...(declinedBy.get(job)??[]),vehicle]));
    handBack(job,vehicle,reason,{vehicle});
    reportGuest(job,done);
    attempt(()=>{if(assignErrand(job)?.kind==="drone")retask();});
  }
  function guestReleased(vehicle,job,done){
    guestJobs.delete(vehicle);
    handBack(job,vehicle,vehicle+" gave the order back",{vehicle});
    reportGuest(job,done);
    attempt(()=>{if(assignErrand(job,vehicle)?.kind==="drone")retask();});
  }
  function handBack(job,vehicle,reason,who,shown=reason){
    if(job.id)book({type:"released",id:job.id,vehicle,reason});
    log("released",{...who,command:job.label,waited:thousandths(clock-job.assignedAt),...(shown?{reason:shown}:{})});
    job.holder=null;
  }
  function tripLeg(i,job){
    return {distance:job.distance,energy:energy?.used[i]??0,seconds:0,moved:false,waits:{signal:0,giveWay:0,start:0,handling:0,held:0,pointTaken:0,planner:0,charging:0,wind:0}};
  }
  function legClosed(i,job){
    const open=job.trip.open;
    return {distance:(job.distance-open.distance)/perMetre,energy:(energy?.used[i]??0)-open.energy,seconds:open.seconds,waits:{...open.waits}};
  }
  function tripStep(index,job,dt,step){
    const open=job.trip.open;
    open.seconds+=dt;
    if(stopped())open.waits.held+=dt;
    if(job.winch)open.waits.handling+=dt;
    else if(step>0)open.moved=true;
    else if(!open.moved)open.waits.start+=dt;
    else if(!stopped())open.waits[stillFor(index,job)]+=dt;
  }
  function stillFor(index,job){
    if(chargeTrip(index))return "charging";
    if(windbound.has(index))return "wind";
    if(job.stand)return "pointTaken";
    return state.kind==="transit"&&!state.pending&&!state.next?"giveWay":"planner";
  }
  function reportGuest(job,done){
    if(done)tripEnded({...withGroundWaits(done),quoted:job.quoted,homeEnergy:homeOf(done.quoted),held:0});
  }
  function withGroundWaits(done){
    return Array.isArray(done.legs)?{...done,legs:done.legs.map(leg=>({...leg,waits:{...leg.waits,charging:0,wind:0}}))}:done;
  }
  function homeOf(planned){
    return planned?.legs?planned.energy-planned.legs.reduce((sum,leg)=>sum+leg.energy,0):null;
  }
  function tripEnd(i,job,outcome){
    const legs=[...job.trip.legs,legClosed(i,job)],quoted=job.trip.quoted,sum=key=>legs.reduce((total,leg)=>total+leg[key],0);
    job.trip=null;
    tripEnded({id:"D"+(i+1),kind:"drone",outcome,distance:sum("distance"),energy:sum("energy"),seconds:sum("seconds"),held:legs.reduce((total,leg)=>total+leg.waits.held,0),legs,quoted,homeEnergy:null,job:jobOf(job)});
  }
  function jobOf(job){
    return {id:job.id??null,kind:job.kind??null,at:job.placedAt??null,due:job.due??null,offer:job.offer??null,placed:job.placed??null};
  }
  function quotedOf(bid){
    const {length,seconds,climb,energy:spent,charge}=bid.features;
    return {length,seconds,climb,energy:spent,charge,legs:bid.legs.map(leg=>({length:leg.length,seconds:leg.seconds,climb:leg.climb,energy:leg.energy}))};
  }
  function tripEnded(report){
    for(const listener of tripListeners){
      try{listener(report);}
      catch{tripFailures++;}
    }
  }
  function openOf(tier){
    return [...errands.values(),...waiting,...guestJobs.values()].filter(job=>job.kind==="deliver"&&job.tier===tier).length;
  }
  function guestWords(){
    return [...guestJobs].map(([vehicle,job])=>vehicle+" keeps its delivery of the "+job.parcel.label+" to "+job.to.name+".");
  }
  function biddersFor(job){
    return [...fleetVehicles,...(job.kind==="deliver"?guests:[])];
  }
  function quotedLegs(legs){
    const [pickup,drop]=legs.length>1?legs:[null,legs[0]];
    const crossings=legs.every(leg=>Number.isInteger(leg.crossings))?legs.reduce((sum,leg)=>sum+leg.crossings,0):null;
    return {pickup:pickup&&thousandths(pickup.length),drop:thousandths(drop.length),climb:thousandths(legs.reduce((sum,leg)=>sum+leg.climb,0)),crossings};
  }
  function featuresOf(offer){
    return Object.fromEntries(Object.entries(offer.features??{}).map(([key,value])=>[key,typeof value==="number"&&Number.isFinite(value)?thousandths(value):value]));
  }
  const passedFor={payload:"cannot carry it",parcel:"does not carry it",route:"no way there",charge:"short of charge",wind:"cannot make it there in this wind"};
  function whyPassed(vehicle,offer,wanted,best){
    const job=vehicle.kind==="drone"?errands.get(vehicle.index):null;
    if(job?.kind==="deliver")return "on a delivery";
    if(job)return "on another errand";
    if(vehicle.kind==="drone"&&lock?.index===vehicle.index)return "watching a confirmed label";
    if(vehicle.kind==="drone"&&asked.has(vehicle.index))return "charging as you asked";
    if(vehicle.busy)return "busy";
    if(offeredNot(vehicle,wanted))return "charging, "+Math.round(vehicle.charge)+"%";
    if(wanted.tier==="standard"&&vehicle.kind==="drone"&&best.kind!=="drone")return "kept for ground machines";
    if(offer&&!Number.isFinite(offer.value))return passedFor[offer.cause]??"cannot take it";
    if(!offer)return "not priced, slower to reach";
    if(wanted.kind!=="deliver")return "slower trip";
    if(vehicle.kind===best.kind)return offer.features.seconds>best.features.seconds?"slower trip":"uses more energy";
    if(onTime(best)&&!onTime(offer))return "would miss the due time";
    return onTime(offer)&&offer.wh>=best.wh?"uses more energy":"slower trip";
  }
  function offeredNot(vehicle,job){
    return (job.kind==="click"&&Boolean(vehicle.charging))||(vehicle.kind==="drone"&&Boolean(energy?.held(vehicle.index)));
  }
  function passedOver(pick,taker,job){
    const point=job.point,reach=vehicle=>distance(vehicle.pose(),point),limit=reach(taker),states=energy?energy.snapshot(poses).drones:[];
    return biddersFor(job).filter(vehicle=>vehicle!==taker&&reach(vehicle)<limit).map(vehicle=>{
      const charging=vehicle.kind==="drone"&&Boolean(states[vehicle.index])&&states[vehicle.index]!=="working";
      return {vehicle:vehicle.id,distance:inMetres(reach(vehicle)),nearerBy:inMetres(limit-reach(vehicle)),why:whyPassed(vehicle,pick.bids.find(offer=>offer.vehicle===vehicle.id),job,pick.bid),
        charge:Number.isFinite(vehicle.charge)?Math.round(vehicle.charge):null,charging};
    });
  }
  function retireClicks(by){
    const done=[];
    for(const [index,job] of errands){
      if(job.kind!=="click")continue;
      errands.delete(index);pins.delete(index);freed.add(index);
      if(job.arrived){done.push([index,job]);continue;}
      book({type:"cancelled",id:job.id,vehicle:job.holder,reason:"Replaced by a later click"});
      log("superseded",{id:job.id,drone:index+1,command:job.label,by});
    }
    for(const job of waiting.filter(job=>job.kind==="click")){
      book({type:"cancelled",id:job.id,vehicle:job.holder??null,reason:"Replaced by a later click"});
      log("superseded",{id:job.id,drone:null,command:job.label,by});
    }
    waiting=waiting.filter(job=>job.kind!=="click");
    return done;
  }
  function requestedOf(job){
    return job.asked&&distance(job.asked,job.point)>1e-6?{requested:xyz(job.asked)}:{};
  }
  function pickFor(job,legs,turnedDown){
    const among=bidders=>chooseVehicle(bidders.filter(vehicle=>!turnedDown.has(vehicle.id)&&!offeredNot(vehicle,job)),{id:job.id,kind:job.kind,...legs,payload:job.payload??0,parcel:job.parcel,due:job.due,at:clock});
    if(job.tier!=="standard")return among(biddersFor(job));
    const ground=among(guests);
    return ground.vehicle&&onTime(ground.bid)?{...ground,rule:"ground first"}:among(biddersFor(job));
  }
  function assignErrand(job,without=null){
    if(stopped()&&!sentDuringStop.has(job))return waitFor(job,heldState().message);
    const legs=job.kind==="deliver"&&job.stage==="pickup"?{from:job.point,to:hoverOver(space,job.to.set)}:{to:job.point};
    const turnedDown=new Set([without,...(declinedBy.get(job)??[])]);
    for(;;){
      const pick=pickFor(job,legs,turnedDown);
      if(!pick.vehicle)return waitFor(job,pick.reason);
      job.offer=(job.offer??0)+1;
      const result=pick.vehicle.assign(job);
      if(result===false){turnedDown.add(pick.vehicle.id);continue;}
      return dispatched(job,pick,result);
    }
  }
  function waitFor(job,reason){
    job.reason=reason;
    if(!waiting.includes(job)){waiting.push(job);log("waiting",{id:job.id??null,command:job.label,message:reason});}
    return null;
  }
  function dispatched(job,pick,result){
    waiting=waiting.filter(other=>other!==job);
    job.passed=pick.passed.map(p=>p.reason);
    job.assignedAt=clock;job.patience=60+3*pick.bid.features.seconds;
    const vehicle=pick.vehicle,drone=vehicle.kind==="drone"?vehicle.index:-1;
    const bids=pick.bids.map(bidRow);
    log("dispatch",{id:job.id??null,vehicle:vehicle.id,drone:drone>=0?drone+1:null,command:job.label,from:xyz(vehicle.pose()),to:xyz(job.point),...requestedOf(job),route:thousandths(pick.bid.features.length),quote:quotedLegs(pick.bid.legs),
      bid:{value:thousandths(pick.bid.value),...featuresOf(pick.bid)},wh:thousandths(pick.bid.wh),bids,passed:job.passed,nearer:passedOver(pick,vehicle,job),recalled:result?.recalled??false,charge:drone>=0&&energy?Math.round(energy.charge(drone)):null,
      rule:pick.rule,busy:pick.busy,unseen:pick.unseen,allowed:Number.isFinite(job.due)?thousandths(job.due-clock):null});
    if(job.id)book({type:"assigned",id:job.id,vehicle:vehicle.id,bid:{value:thousandths(pick.bid.value),features:featuresOf(pick.bid)},wh:thousandths(pick.bid.wh)});
    job.holder=vehicle.id;job.quoted=quotedOf(pick.bid);
    if(drone>=0&&job.kind==="deliver")job.trip={quoted:job.quoted,legs:[],open:tripLeg(drone,job)};
    return vehicle;
  }
  function carrying(i){
    const job=errands.get(i);
    return job?.kind==="deliver"&&(job.stage==="drop"||job.carrying)?job:null;
  }
  function dropSeconds(i,job){
    const winch=winchDown+winchUp,winching=job.winch?winch-job.winch.t:0;
    if(job.winch?.stage==="drop")return Math.max(1,Math.round(winching));
    const route=droneRoute(i,hoverOver(space,job.to.set),poses[i],job.payload);
    return route?Math.max(1,Math.round(winching+route.seconds+winch)):null;
  }
  function carryingWords(i){
    const job=errands.get(i);
    if(windbound.has(i))return "D"+(i+1)+" is carrying the "+job.parcel.label+" to "+job.to.name+", and waits for the wind with it aboard: it flies it there once the wind eases.";
    const left=dropSeconds(i,job);
    return "D"+(i+1)+" is carrying the "+job.parcel.label+" to "+job.to.name+" and will set it down first"+(left===null?"":", in about "+left+" s")+".";
  }
  function stillCarrying(i,after){
    return carryingWords(i)+" "+after;
  }
  function handOff(i,reason){
    const job=errands.get(i);
    if(job?.kind!=="deliver")return;
    errands.delete(i);pins.delete(i);job.winch=null;
    handBack(job,"D"+(i+1),reason,{drone:i+1});
    tripEnd(i,job,"released");
    assignErrand(job,"D"+(i+1));
  }
  function giveBack(index,job){
    errands.delete(index);pins.delete(index);
    handBack(job,"D"+(index+1),"had not reached the pickup in time",{drone:index+1},null);
    tripEnd(index,job,"released");
    assignErrand(job,"D"+(index+1));
  }
  function visiting(job){
    return job.kind==="click"||job.kind==="typed";
  }
  function visit(kind,asked,label,taken){
    const stand=crowds(asked,taken)?standNear(asked,taken):null;
    const job={id:"O"+(++orders),kind,point:stand??asked,asked,label,arrived:false,passed:[]};
    book({type:"order",id:job.id,kind:"visit",from:null,to:{name:label,x:thousandths(job.point.x),z:thousandths(job.point.z)},by:"user"});
    return job;
  }
  function cancelVisit(job,index,reason){
    book({type:"cancelled",id:job.id,vehicle:job.holder??null,reason});
    log("cancelled",{id:job.id,drone:index===null?null:index+1,command:job.label,reason});
  }
  function visitDone(index,job,then){
    log("finished",{id:job.id,drone:index+1,command:job.label,then,...(then==="place"||then==="search"?{place:order.label}:{})});
  }
  function dropVisit(index,job,reason,then){
    if(job.arrived)visitDone(index,job,then);
    else cancelVisit(job,index,reason);
  }
  function relieve(i,command,reason){
    const job=errands.get(i);
    if(!job)return;
    if(job.kind==="deliver"){handOff(i,reason);return;}
    errands.delete(i);pins.delete(i);
    if(visiting(job))dropVisit(i,job,"by the command: "+command,null);
  }
  function obey(next){
    const carriers=poses.map((_,i)=>i).filter(i=>carrying(i));
    attempt(()=>start(next));
    if(next.type==="stop"||next.type==="resume")return null;
    const words=[...carriers.map(carryingWords),...guestWords()];
    return words.length?words.join(" "):null;
  }
  function addressed(next){
    const drones=next.drones==="all"?poses.map((_,i)=>i):next.drones;
    const missing=drones.find(i=>!(i>=0&&i<count));
    if(missing!==undefined)return "There is no D"+(missing+1)+"; this fleet has "+count+" drones";
    if(next.drones==="all"&&next.action==="survey")return obey({type:"survey",label:"Survey"});
    if(next.drones==="all"&&next.action==="go")return obey({type:"fly",label:next.label,to:next.to});
    if(next.drones==="all"&&next.action==="stop"){stopAll();return null;}
    if(next.drones==="all"&&next.action==="home")return obey({type:"fly",label:"Home",to:space.home});
    const carriers=drones.filter(i=>carrying(i));
    if(carriers.length&&next.drones!=="all")return stillCarrying(carriers[0],"Nothing was changed; ask again after the drop"+(drones.length>1?", or leave D"+(carriers[0]+1)+" out.":"."));
    if(next.action==="charge"){
      const rest=drones.filter(i=>!carriers.includes(i)),others=rest.length?chargeNow(rest):null;
      return carriers.length?[...carriers.map(i=>stillCarrying(i,"It was left out; ask again after the drop.")),...(others?[others]:[])].join(" "):others;
    }
    if(next.action==="survey"){
      const command=drones.map(i=>"D"+(i+1)).join(" ")+" back to survey";
      log("command",{command,agents:drones.length});
      for(const i of drones){relieve(i,command,"sent back to survey by you");energy?.release(i);pins.delete(i);asked.delete(i);freed.add(i);}
      attempt(()=>retask());
      return null;
    }
    const point=i=>next.action==="home"?homes[i]:next.action==="stop"?here(i):next.to;
    const label=next.action==="home"?"Home":next.action==="stop"?"Holding":next.label;
    const kind=next.action==="home"?"home":next.action==="stop"?"hold":"typed";
    const paths=drones.map(i=>kind==="hold"?[point(i)]:flownPath(space,poses[i],point(i)));
    const refused=kind==="hold"?null:drones.map((i,k)=>refusal(i,paths[k],label)).find(Boolean);
    if(refused)return refused;
    drones.forEach((i,k)=>sendOne(i,point(i),label,kind,paths[k]));
    return null;
  }
  function refusal(i,path,label){
    if(!path)return "D"+(i+1)+" has no way to "+label+" from where it is";
    if(energy&&!Number.isFinite(energy.pathCost(poses[i],path,{payload:aboard(i)})))return "D"+(i+1)+" cannot make it to "+label+" in this wind";
    const windy=energy?.tooWindy(poses[i],path);
    if(windy)return "D"+(i+1)+" cannot make it to "+label+", "+windy.reason;
    if(energy&&energy.margin(i,poses[i],path,{payload:aboard(i)})<0)return "D"+(i+1)+" is at "+Math.round(energy.charge(i))+"% and could not reach "+label+" and still get back to a charger";
    return null;
  }
  function sendOne(i,point,label,kind,path){
    const name="D"+(i+1),command=name+" to "+label;
    const job=kind==="typed"?visit(kind,point,label,otherPins(i)):{id:null,kind,point:{x:point.x,y:point.y,z:point.z},asked:{x:point.x,y:point.y,z:point.z},label,arrived:false,passed:[]};
    log("command",{...(job.id?{id:job.id}:{}),command,agents:1});
    relieve(i,command,label==="Home"?"sent home by you":kind==="hold"?"told to hold by you":"sent to "+label+" by you");
    energy?.release(i);asked.delete(i);
    if(job.id)book({type:"assigned",id:job.id,vehicle:name});
    job.holder=name;job.assignedAt=clock;job.spentAt=energy?.used[i]??0;job.track=here(i);
    if(stopped())sentDuringStop.add(job);
    errands.set(i,job);pinErrand(i,job);hear(i,job);
    log("dispatch",{id:job.id,vehicle:name,drone:i+1,command:label,from:xyz(poses[i]),to:xyz(job.point),...requestedOf(job),route:thousandths(routeLength(poses[i],path)/perMetre),routes:[],passed:[],asked:true});
    attempt(()=>retask({...(job.id?{id:job.id}:{}),drone:i+1}));
  }
  function unrouted(name){
    return name+" cannot find a safe route there yet; it will keep trying";
  }
  function chargeNow(drones){
    if(!energy||!energy.chargers.length)return "There are no chargers on this site";
    const sent=[];
    for(const i of drones){
      const leave=energy.request(i,poses[i]);
      if(!leave)continue;
      relieve(i,"D"+(i+1)+" to charge","sent to charge by you");
      pins.set(i,leave.bay);
      asked.set(i,{charger:leave.charger});
      hear(i);
      sent.push(leave);
      log("charge",{drone:i+1,charge:Math.round(leave.charge),charger:leave.charger,covering:null,queued:leave.queued,asked:true});
    }
    if(!sent.length)return "Every charger bay and waiting spot is taken";
    attempt(()=>retask());
    return null;
  }
  function watchErrands(dt){
    let moved=false;
    for(const [index,job] of errands){
      const p=poses[index],v=velocities[index];
      if(job.track){
        const step=Math.hypot(p.x-job.track.x,p.y-job.track.y,p.z-job.track.z);
        job.distance=(job.distance??0)+step;job.track={x:p.x,y:p.y,z:p.z};
        if(job.trip)tripStep(index,job,dt,step);
      }
      if(job.winch){winching(index,job,dt);continue;}
      if(chargeTrip(index))continue;
      if(waitsForPickup(job)&&stopped())job.patience+=dt;
      if(waitsForPickup(job)&&clock-job.assignedAt>job.patience){giveBack(index,job);moved=true;continue;}
      if(job.stand&&!crowds(job.point,otherPins(index))){job.stand=null;pins.set(index,job.point);moved=true;continue;}
      if(visiting(job)&&job.arrived){
        job.held=(job.held??0)+dt;
        if(job.held>=clickHold){errands.delete(index);pins.delete(index);freed.add(index);visitDone(index,job,nextWork(index));moved=true;}
        continue;
      }
      if(job.arrived||p.x!==job.point.x||p.y!==job.point.y||p.z!==job.point.z||v.x||v.y||v.z)continue;
      job.arrived=true;
      log("arrived",{command:job.label,drone:index+1,xyz:xyz(p),...(energy?{energy:thousandths(energy.used[index]-job.spentAt)}:{})});
      if(job.kind==="deliver")job.winch={stage:job.stage,t:0};
      if(visiting(job))book({type:"arrived",id:job.id,vehicle:"D"+(index+1),distance:thousandths((job.distance??0)/perMetre),energy:energy?thousandths(energy.used[index]-job.spentAt):0});
    }
    if(moved)retask();
  }
  function waitsForPickup(job){
    return job.kind==="deliver"&&job.stage==="pickup"&&!job.arrived;
  }
  function winching(index,job,dt){
    job.winch.t+=dt;
    const {stage,t}=job.winch;
    if(stage==="pickup"&&!job.carrying&&t>=winchDown)job.carrying=true;
    if(stage==="drop"&&job.carrying&&t>=winchDown){
      job.carrying=false;
      setDown(job);
    }
    if(t<winchDown+winchUp)return;
    job.winch=null;
    const vehicle="D"+(index+1);
    if(stage==="pickup"){
      book({type:"pickup",id:job.id,vehicle});
      log("pickup",{drone:index+1,command:job.label,from:job.from.name});
      job.trip.legs.push(legClosed(index,job));job.trip.open=tripLeg(index,job);
      job.stage="drop";job.point=hoverOver(space,job.to.set);job.arrived=false;pinErrand(index,job);
      retask();
      return;
    }
    const spentEnergy=energy?thousandths(energy.used[index]-job.spentAt):0,distance=thousandths(job.distance/perMetre),wh=thousandths(wattHours(fleetVehicles[index],spentEnergy));
    book({type:"delivered",id:job.id,vehicle,distance,energy:spentEnergy,wh});
    log("delivered",{drone:index+1,command:job.label,to:job.to.name,distance,energy:spentEnergy,wh,seconds:thousandths(clock-job.placedAt)});
    errands.delete(index);pins.delete(index);
    tripEnd(index,job,"delivered");
    retask();
  }
  function setDown(job){
    dropped.push({parcel:job.parcel.name,h:job.parcel.h,at:{...job.to.set},clock});
    if(dropped.length>8)dropped.shift();
  }
  function deliveryStatus(index,job){
    const name="D"+(index+1),parcel=job.parcel.label,charging=chargeTrip(index),waits=windbound.has(index)&&!charging;
    const title=job.winch?(job.winch.stage==="pickup"?"Collecting · ":"Setting down · ")+(job.winch.stage==="pickup"?job.from.name:job.to.name):
      job.stage==="pickup"?"To pickup · "+job.from.name:waits?"Waiting for the wind · "+job.to.name:charging?"Charging on the way · "+job.to.name:"Carrying to "+job.to.name;
    report(title,[(waits?name+" waits at the charger for the wind":name)+" · "+parcel,others()].join(" · "));
    return true;
  }
  function place(i,{data,end},index){
    const k=Math.min(index,end)*stride,pose=poses[i],velocity=velocities[i];
    pose.x=data[k];pose.y=data[k+1];pose.z=data[k+2];pose.yaw=data[k+6];
    velocity.x=data[k+3];velocity.y=data[k+4];velocity.z=data[k+5];
  }
  function observe(pixels,w,h){
    const reading=readLabel(pixels,w,h);
    if(state.kind!=="scan")return reading;
    const check=state.queue[0];
    check.reads++;
    check.stable=reading?(reading.id===check.last?check.stable+1:1):0;check.last=reading?.id;
    if(check.stable<2&&check.reads<5)return reading;
    const {index,point}=check,id=check.stable>=2?check.last:null;
    visits++;
    const at={drone:index+1,xyz:xyz(poses[index])};
    log("scan",{...at,expected:order.id??null,observed:id,frames:check.reads,consecutive:check.stable});
    if(id!==null&&(!order.id||id===order.id)){
      checks.add(index);
      if(order.id){
        lock={point,index};focus=index;matches++;
        log("confirmed",{...at,command:order.label,id});
      }
    }else if(lock?.index===index){
      log("lost",{...at,expected:order.id,observed:id});lock=null;
    }
    state.queue.shift();
    if(!state.queue.length)watch();
    return reading;
  }
  function others(){
    if(stopped())return "others holding";
    return order?.type==="survey"?"others surveying":order?(order.type==="fly"?"others on ":"others with ")+order.label:"others holding";
  }
  function askedStatus(index=[...asked.keys()].at(-1)){
    if(index===undefined||!asked.has(index)||!energy)return false;
    const {charger}=asked.get(index),name="D"+(index+1);
    const charging=energy.snapshot(poses).drones[index]==="charging";
    report((charging?"Charging · ":"To charger · ")+name,[name+(charging?" charging at ":" heading to ")+charger,Math.round(energy.charge(index))+"%",others()].join(" · "));
    return true;
  }
  function errandLine(index,job){
    if(job.kind==="deliver")return deliveryStatus(index,job);
    const name="D"+(index+1),v=velocities[index];
    if(!job.arrived&&(stalled||surveyStalled)&&!v.x&&!v.y&&!v.z){report("No route yet · "+job.label,[unrouted(name),others()].join(" · "));return true;}
    report((job.arrived?"On station · ":"Flying to ")+job.label,[name+" sent",...(job.passed??[]).slice(0,1),others()].join(" · "));
    return true;
  }
  function errandStatus(){
    if(waiting.length){report("Waiting · "+waiting[0].label,waiting[0].reason);return true;}
    const latest=[...errands].at(-1);
    if(!latest)return askedStatus();
    return errandLine(...latest);
  }
  function hear(index,job=null){
    heard={index,job,until:clock+heardFor};
  }
  function heardStatus(){
    if(!heard)return false;
    const {index,job,until}=heard;
    const waits=job&&waiting.includes(job),flies=job&&errands.get(index)===job&&(!job.arrived||clock<until),charges=!job&&asked.has(index);
    if(!waits&&!flies&&!charges||stopped()&&clock>=until){
      if(clock>=until)heard=null;
      return false;
    }
    if(waits){report("Waiting · "+job.label,job.reason);return true;}
    return flies?errandLine(index,job):askedStatus(index);
  }
  function status(){
    if(heardStatus())return;
    const held=heldState();
    if(stopped()){report(held.message,chargeLine());return;}
    if(errandStatus())return;
    if(held?.message){report(held.message,chargeLine());return;}
    if(held||!order)return;
    const moving=state.kind==="transit"&&!(state.purpose==="energy"&&order.type==="fly");
    const phase=moving?flightPhase(state.plan,frameAt(state.clock)):state.kind==="scan"?"Reading labels":order.type==="fly"?"On station":"Monitoring";
    const charging=chargeLine();
    const summary=(lock?"D"+(lock.index+1)+" · ID "+order.id+" confirmed ×"+matches:
      "Pass "+pass+" · "+visits+" checks"+(matches?" · reacquiring":""))+(charging?" · "+charging:"");
    const activity=order.type==="survey"?"Surveying":
      order.type==="search"?(lock?"Watching ":"Finding ")+order.label:
      (phase==="On station"?"On station · ":"Flying to ")+order.label;
    report(activity,phase+" · "+summary);
  }
  return {
    tick:dt=>attempt(()=>{clock+=dt;advance(dt);watchErrands(dt);if(energy)energize(dt);}),observe,status,stop:stopAll,
    deliver(order){
      const job={id:order.id,kind:"deliver",tier:order.tier??"express",label:capitalFirst(order.parcel.label)+" to "+order.to.name,from:order.from,to:order.to,parcel:order.parcel,
        payload:order.payload??order.parcel.kg,due:order.due,placed:placings.has(order.placed)?order.placed:null,stage:"pickup",point:hoverOver(space,order.from.set),placedAt:clock,distance:0,carrying:false,winch:null};
      if(!space.safe(job.point.x,job.point.y,job.point.z))return "No safe hover over "+order.from.name;
      book({type:"order",id:job.id,kind:"deliver",from:where(order.from),to:where(order.to),due:order.due,tier:job.tier});
      log("order",{id:job.id,command:job.label,from:order.from.name,to:order.to.name,parcel:order.parcel.name,tier:job.tier});
      attempt(()=>{if(assignErrand(job)?.kind==="drone")retask();});
      return null;
    },
    get clock(){return clock;},
    onTrip(listener){tripListeners.add(listener);return ()=>tripListeners.delete(listener);},
    get tripFailures(){return tripFailures;},
    get dropped(){return dropped.map(item=>({...item,at:{...item.at}}));},
    get openDeliveries(){return openOf("express");},
    get standardRoom(){return guests.filter(guest=>!guest.busy).length-waiting.filter(job=>job.tier==="standard").length;},
    ableFor(order){
      const pick=chooseVehicle(guests,{id:order.id,kind:"deliver",from:hoverOver(space,order.from.set),to:hoverOver(space,order.to.set),payload:order.payload,parcel:order.parcel,due:order.due,at:clock});
      return Boolean(pick.vehicle)&&onTime(pick.bid);
    },
    get standing(){return [...guestJobs.values()].filter(job=>!job.carrying).map(job=>({parcel:job.parcel.name,h:job.parcel.h,at:{...job.from.set},clock}));},
    send(text){
      let next;
      try{ next=command(space,poses[0],text); }
      catch(error){
        log("unrecognized",{message:error.message});
        return error.message;
      }
      if(next.type==="vehicle")return addressed(next);
      return obey(next);
    },
    sendTo(numbers,x,z,label){
      let to;
      try{to=destination(space,x,z,label).to;}
      catch(error){log("unrecognized",{message:error.message});return error.message;}
      return addressed({type:"vehicle",drones:numbers,action:"go",to,label});
    },
    go(x,z,label){
      let next;
      try{next=destination(space,x,z,label);}
      catch(error){
        log("unrecognized",{message:error.message});
        return error.message;
      }
      return obey(next);
    },
    errand(x,z,label){
      let asked;
      try{asked=destination(space,x,z,label).to;}
      catch(error){
        log("unrecognized",{message:error.message});
        return error.message;
      }
      const ended=retireClicks(label);
      const job=visit("click",asked,label,otherPins(-1));
      if(stopped())sentDuringStop.add(job);
      attempt(()=>{
        log("command",{id:job.id,command:label,agents:1});
        const taker=assignErrand(job);
        hear(taker?.index??-1,job);
        for(const [index,done] of ended)visitDone(index,done,nextWork(index));
        if(taker?.kind==="drone"||freed.size)retask(taker?.kind==="drone"?{id:job.id,drone:taker.index+1}:null);
      });
      return null;
    },
    redirect(targets,label="Redirect"){
      const problem=targetProblem(space,targets,count);
      if(problem){
        log("unrecognized",{message:problem});
        return problem;
      }
      const points=targets.map(({x,y,z})=>({x,y,z}));
      order??={type:"fly",label,to:points[0]};
      attempt(()=>depart(points,label));
      return null;
    },
    reset(text){release(state.pending??state.paused?.pending);state={kind:"hold"};halt();log("restart");attempt(()=>begin(command(space,poses[0],text)));},
    follow(i){if(poses[i])focus=i;},
    highlighted:i=>checks.has(i)||lock?.index===i,
    get focus(){return poses[focus];},
    get holding(){return state.kind==="hold"||Boolean(state.held);},
    get stopped(){return stopped();},
    get cameraIndex(){return state.kind==="scan"?state.queue[0].index:focus;},
    get targets(){return state.kind==="transit"?state.points:[];},
    get scanning(){return state.kind==="scan";},
    get velocities(){return velocities.map(v=>({...v}));},
    get vehicles(){return [...fleetVehicles,...guests];},
    join(vehicle,kerb){
      if(!(vehicle.range>0))return {accepted:false,reason:vehicle.id+" gives no range, so its watt-hours cannot be priced"};
      const enrolled=enrol(vehicle);
      if(enrolled.accepted&&!guests.some(other=>other.id===vehicle.id))guests.push(guestOf(vehicle,kerb));
      return enrolled;
    },
    get errands(){return [...errands].map(([index,job])=>({index,id:job.id??null,point:{...job.point},label:job.label,arrived:job.arrived,kind:job.kind,
      carrying:Boolean(job.carrying),winch:job.winch?{stage:job.winch.stage,t:job.winch.t,down:winchDown,up:winchUp}:null,
      parcel:job.parcel?{name:job.parcel.name,h:job.parcel.h}:null,set:job.kind==="deliver"?{...(job.stage==="pickup"?job.from.set:job.to.set)}:null}));},
    get adaptation(){return state.kind==="transit"?state.plan.adaptation:null;}
  };
}

const vehicles={
  hatchback:{length:1.14,share:.38},taxi:{length:1.25,share:.16},van:{length:1.53,share:.2},
  truck:{length:2.08,share:.12},bus:{length:3.12,share:.14}
};
const signalCycle=16,signalGreen=6.4;

function roadGraph({roads,mapped},minimum){
  const nodes=new Map();
  const vertex=(x,z)=>{
    const key=x+","+z;
    if(!nodes.has(key))nodes.set(key,{x,z,edges:new Map(),key});
    return nodes.get(key);
  };
  const usable=roads.filter(([width])=>width>=minimum);
  for(const [width,line] of usable){
    const vertical=line[0][0]===line.at(-1)[0];
    const path=mapped?line:usable.filter(([,other])=>vertical!==(other[0][0]===other.at(-1)[0]))
      .map(([,other])=>vertical?[line[0][0],other[0][1]]:[other[0][0],line[0][1]])
      .sort((p,q)=>vertical?p[1]-q[1]:p[0]-q[0]);
    for(let i=1;i<path.length;i++){
      const a=vertex(...path[i-1]),b=vertex(...path[i]);
      if(a===b)continue;
      a.edges.set(b,Math.max(width,a.edges.get(b)??0));
      b.edges.set(a,a.edges.get(b));
    }
  }
  return nodes;
}

function disconnect(nodes,a,b){
  a.edges.delete(b);b.edges.delete(a);
  for(const v of [a,b])if(!v.edges.size)nodes.delete(v.key);
}

function prune(nodes,keep){
  for(let changed=true;changed;){
    changed=false;
    for(const v of [...nodes.values()]){
      if(v.edges.size>1||keep(v))continue;
      for(const u of [...v.edges.keys()])disconnect(nodes,v,u);
      nodes.delete(v.key);
      changed=true;
    }
  }
}

function faceWalks(nodes){
  const order=new Map();
  for(const v of nodes.values()){
    order.set(v,[...v.edges.keys()].sort((p,q)=>Math.atan2(p.z-v.z,p.x-v.x)-Math.atan2(q.z-v.z,q.x-v.x)));
  }
  const seen=new Set(),walks=[];
  for(const a of nodes.values())for(const b of order.get(a)){
    if(seen.has(a.key+">"+b.key))continue;
    const walk=[];
    let p=a,q=b,area=0;
    do{
      seen.add(p.key+">"+q.key);
      area+=p.x*q.z-p.z*q.x;
      walk.push(p);
      const ring=order.get(q);
      const next=ring[(ring.indexOf(p)+ring.length-1)%ring.length];
      p=q;q=next;
    }while(p!==a||q!==b);
    walks.push({walk,area:area/2});
  }
  return walks;
}

function legsOf(points,hidden=[]){
  const legs=[];
  let length=0;
  for(let i=0;i<points.length;i++){
    const [x,z]=points[i],[u,v]=points[(i+1)%points.length];
    const span=Math.hypot(u-x,v-z);
    if(span<1e-4)continue;
    legs.push({x,z,dx:(u-x)/span,dz:(v-z)/span,start:length,hidden:Boolean(hidden[i])});
    length+=span;
  }
  return {legs,length};
}

function offsetLoop(walk,offset,portal,round=1.8){
  const points=[],hidden=[],corners=[];
  const width=(a,b)=>offset(a.edges.get(b)??b.edges.get(a)??0);
  for(let i=0;i<walk.length;i++){
    const a=walk.at(i-1),b=walk[i],c=walk[(i+1)%walk.length];
    const ab=Math.hypot(b.x-a.x,b.z-a.z),bc=Math.hypot(c.x-b.x,c.z-b.z);
    const dx=(b.x-a.x)/ab,dz=(b.z-a.z)/ab,ux=(c.x-b.x)/bc,uz=(c.z-b.z)/bc;
    const o1=width(a,b),o2=width(b,c),dot=dx*ux+dz*uz;
    corners.push({node:b,index:points.length,dx,dz});
    if(a===c||dot<-.94){
      const back=portal(b)?Math.min(1.6,ab*.45):0,cx=b.x-dx*back,cz=b.z-dz*back;
      for(let j=0;j<=10;j++){
        const t=Math.PI*j/10;
        points.push([cx+o1*(-dz*Math.cos(t)+dx*Math.sin(t)),cz+o1*(dx*Math.cos(t)+dz*Math.sin(t))]);
        hidden.push(back>0&&j<10);
      }
      continue;
    }
    const px=b.x-o1*dz,pz=b.z+o1*dx,qx=b.x-o2*uz,qz=b.z+o2*ux;
    const det=dx*uz-dz*ux;
    if(Math.abs(det)<.02){points.push([(px+qx)/2,(pz+qz)/2]);hidden.push(false);continue;}
    const t=((qx-px)*uz-(qz-pz)*ux)/det;
    const x=px+dx*t,z=pz+dz*t;
    const r=Math.min(round,ab*.38,bc*.38);
    for(let j=0;j<=8;j++){
      const k=j/8,s=1-k;
      points.push([x+r*(k*k*ux-s*s*dx),z+r*(k*k*uz-s*s*dz)]);
      hidden.push(false);
    }
  }
  return {...legsOf(points,hidden),points,hidden,corners:corners.map(c=>({...c,point:points[c.index]}))};
}

function onGround(route,[x0,x1,z0,z1],margin){
  const inside=([x,z])=>x>=x0+margin&&x<=x1-margin&&z>=z0+margin&&z<=z1-margin;
  const points=[],hidden=[];
  const {points:source}=route,flags=route.hidden;
  for(let i=0;i<source.length;i++){
    const a=source[i],b=source[(i+1)%source.length];
    points.push(a);hidden.push(flags[i]||!inside(a));
    const cuts=[];
    for(const [axis,edge] of [[0,x0+margin],[0,x1-margin],[1,z0+margin],[1,z1-margin]]){
      const t=(edge-a[axis])/(b[axis]-a[axis]);
      if(t>1e-6&&t<1-1e-6)cuts.push(t);
    }
    for(const t of cuts.sort((p,q)=>p-q)){
      const p=[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
      const after=[a[0]+(b[0]-a[0])*Math.min(1,t+1e-4),a[1]+(b[1]-a[1])*Math.min(1,t+1e-4)];
      points.push(p);hidden.push(flags[i]||!inside(after));
    }
  }
  return {...route,...legsOf(points,hidden),points,hidden,corners:route.corners.map(c=>({...c,point:source[c.index]}))};
}

export function onStreet(route,distance,out={x:0,z:0,dx:1,dz:0,hidden:false}){
  const d=((distance%route.length)+route.length)%route.length;
  let lo=0,hi=route.legs.length;
  while(lo+1<hi){
    const mid=(lo+hi)>>1;
    if(route.legs[mid].start<=d)lo=mid;else hi=mid;
  }
  const leg=route.legs[lo];
  out.x=leg.x+(d-leg.start)*leg.dx;out.z=leg.z+(d-leg.start)*leg.dz;
  out.dx=leg.dx;out.dz=leg.dz;out.hidden=leg.hidden;
  return out;
}

function sampleRoute(route,step,visit){
  for(let s=0;s<route.length;s+=step){
    const p=onStreet(route,s);
    if(!p.hidden&&visit(p,s))return p;
  }
  return null;
}

function streetHazards(site,parcels){
  const [x0,x1,z0,z1]=site.extent;
  const stations=new Set(site.stations??[]);
  const crates=site.boxes.filter((_,i)=>stations.has(i));
  const others=site.boxes.filter((_,i)=>!stations.has(i));
  const cell=8,grid=new Map();
  others.forEach(box=>{
    const [x,z,w,d]=box;
    for(let i=Math.floor((x-w/2-1)/cell);i<=Math.floor((x+w/2+1)/cell);i++)
      for(let j=Math.floor((z-d/2-1)/cell);j<=Math.floor((z+d/2+1)/cell);j++){
        const key=i+","+j;
        if(!grid.has(key))grid.set(key,[]);
        grid.get(key).push(box);
      }
  });
  return (x,z,body,offMap=true)=>{
    if(offMap&&(x<x0+.3||x>x1-.3||z<z0+.3||z>z1-.3))return true;
    if(crates.some(([cx,cz,w,d])=>Math.abs(cx-x)<w/2+.83&&Math.abs(cz-z)<d/2+.83))return true;
    if(parcels.some(p=>Math.hypot(p.x-x,p.z-z)<1.1))return true;
    for(const [bx,bz,w,d] of grid.get(Math.floor(x/cell)+","+Math.floor(z/cell))??[]){
      if(Math.hypot(Math.max(0,Math.abs(x-bx)-w/2),Math.max(0,Math.abs(z-bz)-d/2))<body+.02)return true;
    }
    return false;
  };
}

const laneOffset=width=>width>=3.3?.85:width*.25;

function laneRoutes(site,blocked,random){
  const [x0,x1,z0,z1]=site.extent;
  const nodes=roadGraph(site.district,2.4);
  const portal=v=>v.edges.size===1&&(v.x<x0+3||v.x>x1-3||v.z<z0+3||v.z>z1-3);
  for(const v of [...nodes.values()])for(const u of [...v.edges.keys()]){
    if(!nodes.has(v.key)||!v.edges.has(u))continue;
    const o=laneOffset(v.edges.get(u)),length=Math.hypot(u.x-v.x,u.z-v.z);
    const dx=(u.x-v.x)/length,dz=(u.z-v.z)/length,trim=Math.min(2.2,length/2);
    for(let t=trim;t<=length-trim;t+=.3){
      const x=v.x+dx*t,z=v.z+dz*t;
      if(blocked(x-o*dz,z+o*dx,.45,false)||blocked(x+o*dz,z-o*dx,.45,false)){disconnect(nodes,v,u);break;}
    }
  }
  prune(nodes,portal);
  let routes=[];
  for(let pass=0;pass<24;pass++){
    routes=[];
    let cut=false;
    for(const {walk,area} of faceWalks(nodes)){
      if(walk.length<2)continue;
      const route=onGround(offsetLoop(walk,laneOffset,portal),site.extent,.3);
      const fault=sampleRoute(route,.3,p=>blocked(p.x,p.z,.45));
      if(!fault){
        if(route.legs.some(l=>!l.hidden))routes.push({...route,walk,area});
        continue;
      }
      if(area<0&&Math.abs(area)>site.district.width*site.district.depth*.25)continue;
      let best=null,near=Infinity;
      for(let i=0;i<walk.length;i++){
        const a=walk[i],b=walk[(i+1)%walk.length],l=Math.hypot(b.x-a.x,b.z-a.z)||1;
        const t=Math.max(0,Math.min(1,((fault.x-a.x)*(b.x-a.x)+(fault.z-a.z)*(b.z-a.z))/(l*l)));
        const gap=Math.hypot(a.x+(b.x-a.x)*t-fault.x,a.z+(b.z-a.z)*t-fault.z);
        if(gap<near&&a!==b){near=gap;best=[a,b];}
      }
      if(best&&best[0].edges.has(best[1])){disconnect(nodes,...best);cut=true;}
    }
    if(!cut)break;
    prune(nodes,portal);
  }
  return {routes,nodes};
}

function walkRoutes(site,blocked){
  const full=roadGraph(site.district,0);
  const side=width=>width/2+(width<2?.2:.38);
  const routes=[];
  const runs=(route)=>{
    const step=.25,clear=[];
    for(let s=0;s<route.length;s+=step){
      const p=onStreet(route,s);
      clear.push(!p.hidden&&!blocked(p.x,p.z,.25));
    }
    if(clear.every(Boolean))return [route.points];
    const start=clear.indexOf(false),out=[];
    let run=[];
    for(let k=1;k<=clear.length;k++){
      const i=(start+k)%clear.length;
      if(clear[i]){const p=onStreet(route,i*step);run.push([p.x,p.z]);continue;}
      if(run.length*step>=6)out.push(run.slice(2,-2));
      run=[];
    }
    return out;
  };
  for(const {walk} of faceWalks(full)){
    if(walk.length<3)continue;
    const loop=offsetLoop(walk,side,()=>false,.9);
    for(const path of runs(loop)){
      if(path===loop.points){
        routes.push({...loop,kind:"walk"});
        routes.push({...legsOf(loop.points.slice().reverse()),kind:"walk"});
      }else routes.push({...pingPong(path,.12),kind:"walk"});
    }
  }
  return routes.filter(route=>route.length>=6&&!sampleRoute(route,.3,p=>blocked(p.x,p.z,.25)));
}

function pingPong(path,side){
  const out=[],back=[];
  for(let i=0;i<path.length;i++){
    const [x,z]=path[i],[u,v]=path[Math.min(path.length-1,i+1)],[a,b]=path[Math.max(0,i-1)];
    const dx=u-a,dz=v-b,l=Math.hypot(dx,dz)||1;
    out.push([x-dz/l*side,z+dx/l*side]);
    back.push([x+dz/l*side,z-dx/l*side]);
  }
  return legsOf(out.concat(back.reverse()));
}

function signalStops(routes,nodes,random){
  const signals=new Map();
  for(const v of nodes.values()){
    if(v.edges.size<3)continue;
    const [first]=v.edges.keys();
    const axis=Math.atan2(first.z-v.z,first.x-v.x);
    signals.set(v,{x:v.x,z:v.z,axis,offset:random()*signalCycle,index:signals.size,width:Math.max(...v.edges.values())});
  }
  for(const route of routes){
    route.stops=[];
    for(const {node,point:[px,pz],dx,dz} of route.corners){
      const signal=signals.get(node);
      if(!signal)continue;
      let at=0;
      for(const leg of route.legs)if(Math.hypot(leg.x-px,leg.z-pz)<1e-6){at=leg.start;break;}
      const phase=Math.abs(dx*Math.cos(signal.axis)+dz*Math.sin(signal.axis))>Math.SQRT1_2?0:1;
      route.stops.push({at:(at-.5+route.length)%route.length,signal:signal.index,phase});
    }
    route.stops.sort((a,b)=>a.at-b.at);
  }
  return [...signals.values()];
}

function signalClock(signal,phase,time){
  return ((time+signal.offset)%signalCycle+signalCycle)%signalCycle-phase*signalCycle/2;
}

export function signalOpen(signal,phase,time){
  const t=signalClock(signal,phase,time);
  return t>=0&&t<signalGreen;
}

export function signalLight(signal,phase,time){
  const t=signalClock(signal,phase,time);
  if(t<0||t>=signalGreen)return "red";
  return t>signalGreen-1.6?"amber":"green";
}

function vehicleKind(random,length){
  let r=random();
  for(const [kind,{share}] of Object.entries(vehicles)){
    if(kind==="bus"&&length<60)continue;
    if((r-=share)<0)return kind;
  }
  return "hatchback";
}

export function cityTraffic(site,random,parcels=[]){
  if(!site.district)return {routes:[],cars:[],walkers:[],signals:[]};
  const blocked=streetHazards(site,parcels);
  const {routes:lanes,nodes}=laneRoutes(site,blocked,random);
  const walks=walkRoutes(site,blocked);
  const routes=[...lanes.map(({walk,area,...route})=>({...route,kind:"lane"})),...walks];
  const signals=signalStops(routes.filter(r=>r.kind==="lane"),nodes,random);
  const cars=[],walkers=[];
  routes.forEach((route,index)=>{
    if(route.kind==="walk"){
      for(let s=random()*16;s<route.length-1;s+=16+random()*30){
        walkers.push({route:index,distance:s,speed:.3+random()*.14,kind:"pedestrian",paint:Math.floor(random()*8)});
      }
      return;
    }
    const visible=route.legs.reduce((sum,leg)=>sum+(leg.hidden?0:route.legs[route.legs.indexOf(leg)+1]?.start-leg.start||0),0);
    const cruise=2.5+random()*.9;
    let s=random()*6,first=null;
    while(true){
      const kind=vehicleKind(random,visible),length=vehicles[kind].length;
      const at=s+length/2;
      if(first!==null&&at+length/2+1.2>first+route.length)break;
      if(at>route.length)break;
      if(first===null)first=at-length/2;
      cars.push({route:index,distance:at,speed:cruise,cruise:cruise*(.92+random()*.16),kind,length,
        paint:kind==="taxi"?0:Math.floor(random()*8)});
      s=at+length/2+3.2+random()*7;
    }
  });
  const queues=new Map();
  cars.forEach(car=>{
    if(!queues.has(car.route))queues.set(car.route,[]);
    queues.get(car.route).push(car);
  });
  return {routes,cars,walkers,signals,queues:[...queues.values()]};
}

let moves=new Float64Array(64);

export function stepTraffic(traffic,time,dt){
  const {routes,signals}=traffic;
  for(const queue of traffic.queues){
    if(queue.length>moves.length)moves=new Float64Array(queue.length*2);
    const route=routes[queue[0].route],length=route.length,stops=route.stops;
    for(let i=0;i<queue.length;i++){
      const car=queue[i],ahead=queue[(i+1)%queue.length];
      let room=ahead===car?Infinity:((ahead.distance-car.distance)%length+length)%length-(car.length+ahead.length)/2-.25;
      const nose=car.distance+car.length/2;
      for(const stop of stops){
        const to=((stop.at-nose)%length+length)%length;
        if(to>14)continue;
        if(signalOpen(signals[stop.signal],stop.phase,time))continue;
        if(to<car.speed*(car.speed/12-dt))continue;
        room=Math.min(room,to);
      }
      const safe=Math.sqrt(6*Math.max(0,room));
      const target=Math.min(car.cruise,safe);
      const speed=room<=.02?0:car.speed<target?Math.min(target,car.speed+2.2*dt):target;
      moves[i]=Math.max(0,Math.min(speed*dt,room));
    }
    for(let i=0;i<queue.length;i++){
      queue[i].speed=moves[i]>0?moves[i]/dt:0;
      queue[i].distance+=moves[i];
    }
  }
  for(const walker of traffic.walkers)walker.distance+=walker.speed*dt;
}

export function streetCoverage(site,routes){
  const nodes=roadGraph(site.district,2.4),[x0,x1,z0,z1]=site.extent;
  const cell=2,grid=new Map();
  for(const route of routes){
    if(route.kind!=="lane")continue;
    sampleRoute(route,.4,p=>{
      const key=Math.floor(p.x/cell)+","+Math.floor(p.z/cell);
      if(!grid.has(key))grid.set(key,[]);
      grid.get(key).push(p);
    });
  }
  let total=0,covered=0;
  const near=(x,z,dx,dz)=>{
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      for(const p of grid.get((Math.floor(x/cell)+i)+","+(Math.floor(z/cell)+j))??[]){
        if(Math.hypot(p.x-x,p.z-z)<.45&&p.dx*dx+p.dz*dz>.7)return true;
      }
    }
    return false;
  };
  for(const v of nodes.values())for(const [u,width] of v.edges){
    const o=laneOffset(width),length=Math.hypot(u.x-v.x,u.z-v.z),dx=(u.x-v.x)/length,dz=(u.z-v.z)/length;
    for(let t=Math.min(2.2,length/2);t<=length-Math.min(2.2,length/2);t+=1){
      const x=v.x+dx*t-o*dz,z=v.z+dz*t+o*dx;
      if(x<x0+.5||x>x1-.5||z<z0+.5||z>z1-.5)continue;
      total++;
      if(near(x,z,dx,dz))covered++;
    }
  }
  return total?covered/total:0;
}

export const footprint={
  forklift:{radius:.72,width:1.1,length:2.4,height:2,speed:1.5},
  tugger:{radius:.6,width:.9,length:1.6,height:1.7,speed:1.3},
  cart:{radius:.6,width:.9,length:1.45,height:1.35,speed:1.3},
  agv:{radius:.62,width:.95,length:1.15,height:1.75,speed:1.05},
  scrubber:{radius:.55,width:.8,length:1.25,height:1.42,speed:.7},
  trolley:{radius:.5,width:.75,length:1.5,height:1.71,speed:.95},
  worker:{radius:.36,width:.5,length:.5,height:1.8,speed:1.15}
};
const crews={
  racking:["forklift","tugger","agv","forklift","worker","agv","tugger","worker","forklift","worker","agv","forklift","worker"],
  workshop:["tugger","forklift","agv","worker","trolley","worker","forklift","agv","worker","forklift","agv","worker"],
  offices:["scrubber","trolley","worker","worker","trolley","worker","scrubber","worker","worker","trolley","worker"],
  yard:["forklift","tugger","worker","forklift","agv","worker","tugger","worker","forklift","agv","forklift","worker"],
  site:["forklift","tugger","agv","scrubber","worker","trolley","worker","forklift","worker","agv","forklift","worker"]
};

function floorRoom(site,parcels){
  const [x0,x1,z0,z1]=site.extent,cell=2,grid=new Map();
  const put=(item,lx,hx,lz,hz)=>{
    for(let i=Math.floor(lx/cell);i<=Math.floor(hx/cell);i++)for(let j=Math.floor(lz/cell);j<=Math.floor(hz/cell);j++){
      const key=(i+512)*1024+j+512;
      if(!grid.has(key))grid.set(key,[]);
      grid.get(key).push(item);
    }
  };
  for(const [bx,bz,w,d] of site.boxes)put({box:[bx,bz,w,d]},bx-w/2,bx+w/2,bz-d/2,bz+d/2);
  for(const p of parcels){
    const pad=p.top<.5?1.25:.65;
    put({parcel:p,pad},p.x-pad,p.x+pad,p.z-pad,p.z+pad);
  }
  return (x,z)=>{
    let room=Math.min(x-x0,x1-x,z-z0,z1-z,2*cell);
    const gx=Math.floor(x/cell),gz=Math.floor(z/cell);
    for(let i=gx-2;i<=gx+2;i++)for(let j=gz-2;j<=gz+2;j++){
      for(const item of grid.get((i+512)*1024+j+512)??[]){
        if(item.box){
          const [bx,bz,w,d]=item.box;
          room=Math.min(room,Math.hypot(Math.max(0,Math.abs(x-bx)-w/2),Math.max(0,Math.abs(z-bz)-d/2)));
        }else room=Math.min(room,Math.hypot(item.parcel.x-x,item.parcel.z-z)-item.pad);
      }
    }
    return room;
  };
}

function bodyClear(route,room,{radius,width,length},step=.2){
  return !sampleRoute(route,step,({x,z,dx,dz})=>{
    if(room(x,z)<radius)return true;
    for(const [a,b] of [[1,1],[1,-1],[-1,1],[-1,-1],[0,1],[0,-1]]){
      const u=a*length/2,v=b*width/2;
      if(room(x+dx*u-dz*v,z+dz*u+dx*v)<.06)return true;
    }
    return false;
  });
}

function rounded(points,radius){
  const out=[];
  for(let i=0;i<points.length;i++){
    const a=points.at(i-1),b=points[i],c=points[(i+1)%points.length];
    const ab=Math.hypot(b[0]-a[0],b[1]-a[1]),bc=Math.hypot(c[0]-b[0],c[1]-b[1]);
    const dx=(b[0]-a[0])/ab,dz=(b[1]-a[1])/ab,ux=(c[0]-b[0])/bc,uz=(c[1]-b[1])/bc;
    const r=Math.min(radius,ab*.45,bc*.45);
    if(dx*ux+dz*uz>.995||r<.05){out.push(b);continue;}
    for(let j=0;j<=8;j++){
      const k=j/8,s=1-k;
      out.push([b[0]+r*(k*k*ux-s*s*dx),b[1]+r*(k*k*uz-s*s*dz)]);
    }
  }
  return out;
}

function aisleGraph(site,room){
  const points=site.waypoints??[];
  const adjacent=points.map(()=>[]);
  const links=[];
  for(const [i,j] of site.edges??[]){
    const [x,z]=points[i],[u,v]=points[j],length=Math.hypot(u-x,v-z);
    if(length<.05)continue;
    let clear=Infinity;
    for(let t=0;t<=length;t+=.15)clear=Math.min(clear,room(x+(u-x)*t/length,z+(v-z)*t/length));
    clear=Math.min(clear,room(u,v));
    const link={i,j,length,clear,id:links.length};
    links.push(link);
    adjacent[i].push(link);adjacent[j].push(link);
  }
  return {points,adjacent,links};
}

function shortestLoop({points,adjacent},start,ok){
  const {i:a,j:b}=start,best=new Map([[b,0]]),from=new Map(),queue=[[0,b]];
  while(queue.length){
    queue.sort((p,q)=>p[0]-q[0]);
    const [cost,n]=queue.shift();
    if(n===a)break;
    if(cost>best.get(n))continue;
    for(const link of adjacent[n]){
      if(link===start||!ok(link))continue;
      const m=link.i===n?link.j:link.i,next=cost+link.length;
      if(next<(best.get(m)??Infinity)){best.set(m,next);from.set(m,link);queue.push([next,m]);}
    }
  }
  if(!from.has(a))return null;
  const nodes=[a],used=[start];
  for(let n=a;n!==b;){
    const link=from.get(n);
    used.push(link);
    n=link.i===n?link.j:link.i;
    nodes.push(n);
  }
  nodes.reverse();
  return {nodes,used,length:start.length+best.get(a)};
}

function openPath({adjacent},start,ok,limit=14){
  const used=[start],nodes=[start.i,start.j];
  let length=start.length;
  for(const end of [0,1]){
    while(length<limit){
      const tip=end?nodes.at(-1):nodes[0];
      const options=adjacent[tip].filter(l=>ok(l)&&!used.includes(l)&&![l.i,l.j].some(n=>n!==tip&&nodes.includes(n)));
      if(!options.length)break;
      const link=options[0],next=link.i===tip?link.j:link.i;
      used.push(link);
      length+=link.length;
      if(end)nodes.push(next);else nodes.unshift(next);
    }
  }
  return {nodes,used};
}

function nearFirst({points},links,[hx,hz],random){
  return links.map(link=>{
    const [x,z]=points[link.i],[u,v]=points[link.j];
    return {link,key:Math.hypot((x+u)/2-hx,(z+v)/2-hz)+random()*6};
  }).sort((a,b)=>a.key-b.key).map(({link})=>link);
}

function shuffled(list,random){
  const out=list.slice();
  for(let i=out.length-1;i>0;i--){
    const j=Math.floor(random()*(i+1));
    [out[i],out[j]]=[out[j],out[i]];
  }
  return out;
}

function conflictZones(movers,routes){
  const reach=m=>Math.max(footprint[m.kind].radius,footprint[m.kind].length/2);
  const cell=3,grid=new Map(),samples=[];
  movers.forEach((mover,i)=>{
    if(mover.leader!==undefined)return;
    const route=routes[mover.route],r=reach(mover);
    for(let s=0;s<route.length;s+=.25){
      const {x,z}=onStreet(route,s),key=Math.floor(x/cell)+","+Math.floor(z/cell);
      if(!grid.has(key))grid.set(key,[]);
      grid.get(key).push(samples.length);
      samples.push({i,s,x,z,r});
    }
  });
  const parent=new Int32Array(samples.length).map((_,k)=>k),hit=new Uint8Array(samples.length);
  const find=k=>{
    while(parent[k]!==k){parent[k]=parent[parent[k]];k=parent[k];}
    return k;
  };
  for(const [key,list] of grid){
    const [gx,gz]=key.split(",").map(Number);
    for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++){
      const other=grid.get((gx+a)+","+(gz+b));
      if(!other)continue;
      for(const u of list){
        const p=samples[u];
        for(const v of other){
          const q=samples[v];
          if(q.i<=p.i)continue;
          const dx=p.x-q.x,dz=p.z-q.z,limit=p.r+q.r+.3;
          if(dx*dx+dz*dz>=limit*limit)continue;
          hit[u]=1;hit[v]=1;
          parent[find(u)]=find(v);
        }
      }
    }
  }
  const zones=new Map(),groups=movers.map(()=>new Map());
  samples.forEach((p,k)=>{
    if(!hit[k])return;
    const zone=find(k);
    if(!groups[p.i].has(zone))groups[p.i].set(zone,[]);
    groups[p.i].get(zone).push(p.s);
  });
  movers.forEach((mover,i)=>{
    if(mover.leader!==undefined)return;
    const L=routes[mover.route].length,train=mover.train??0;
    mover.zones=[...groups[i]].map(([zone,list])=>{
      let gap=L-list.at(-1)+list[0],at=0;
      for(let k=1;k<list.length;k++)if(list[k]-list[k-1]>gap){gap=list[k]-list[k-1];at=k;}
      if(!zones.has(zone))zones.set(zone,zones.size);
      return {zone:zones.get(zone),start:list[at]-.1,span:Math.min(L,L-gap+.2+train)};
    }).sort((a,b)=>a.start-b.start);
  });
  return zones.size;
}

const ahead=(from,to,length)=>((to-from)%length+length)%length;

export function floorTraffic(site,random,parcels=[]){
  const crew=crews[site.kind];
  if(!crew||!site.waypoints?.length)return {routes:[],movers:[],holders:[]};
  const room=floorRoom(site,parcels);
  const graph=aisleGraph(site,room);
  const used=new Set(),routes=[],movers=[];
  const area=(site.extent[1]-site.extent[0])*(site.extent[3]-site.extent[2]);
  const count=Math.max(4,Math.min(crew.length,Math.round(area/50)));
  const plan=crew.slice(0,count);
  const add=(nodes,kind,closed)=>{
    const body=footprint[kind];
    const path=nodes.map(n=>graph.points[n]);
    const route=closed?legsOf(rounded(path,kind==="worker"?.35:.9)):pingPong(path,.2);
    if(route.length<6||!bodyClear(route,room,body))return false;
    if(kind==="tugger"&&sampleRoute(route,.2,(p,s)=>{
      const back=onStreet(route,s-footprint.cart.length-.2);
      return Math.hypot(p.x-back.x,p.z-back.z)<footprint.cart.length;
    }))return false;
    routes.push({...route,kind:"aisle"});
    const index=movers.length;
    movers.push({route:routes.length-1,distance:random()*route.length,speed:0,kind,cruise:body.speed*(.9+random()*.2)});
    if(kind==="tugger"){
      movers[index].train=(body.length+footprint.cart.length)/2+footprint.cart.length+.6;
      for(let k=1;k<=2;k++)movers.push({route:routes.length-1,distance:0,speed:0,kind:"cart",leader:index,
        gap:(body.length+footprint.cart.length)/2+.2+(k-1)*(footprint.cart.length+.2)});
    }
    conflictZones(movers,routes);
    const hog=movers.some(m=>m.leader===undefined&&m.zones.some(z=>z.span-(m.train??0)>9));
    if(!hog&&placeOutside(movers[index],routes,random))return true;
    movers.splice(index);
    routes.pop();
    return false;
  };
  for(const kind of plan){
    const body=footprint[kind];
    const ok=link=>!used.has(link.id)&&link.clear>=body.radius;
    let placed=false;
    for(const start of nearFirst(graph,graph.links.filter(ok),site.start,random).slice(0,24)){
      const loop=shortestLoop(graph,start,ok);
      if(loop&&loop.length>=10&&loop.length<=90&&add(loop.nodes,kind,true)){
        loop.used.forEach(l=>used.add(l.id));placed=true;break;
      }
      if(kind!=="worker"&&kind!=="trolley")continue;
      const path=openPath(graph,start,ok);
      if(add(path.nodes,kind,false)){path.used.forEach(l=>used.add(l.id));placed=true;break;}
    }
    if(!placed&&kind!=="worker"){
      const ok2=link=>!used.has(link.id)&&link.clear>=footprint.worker.radius;
      for(const start of shuffled(graph.links.filter(ok2),random).slice(0,24)){
        const path=openPath(graph,start,ok2);
        if(add(path.nodes,"worker",false)){path.used.forEach(l=>used.add(l.id));break;}
      }
    }
  }
  const walkable=link=>!used.has(link.id)&&link.clear>=footprint.worker.radius;
  for(const start of shuffled(graph.links.filter(walkable),random)){
    if(!walkable(start)||movers.length>=count*3)continue;
    const path=openPath(graph,start,walkable);
    if(add(path.nodes,"worker",false))path.used.forEach(l=>used.add(l.id));
  }
  for(let guard=0;guard<64;guard++){
    conflictZones(movers,routes);
    const hog=movers.findLastIndex(m=>m.leader===undefined&&m.zones.some(z=>z.span-(m.train??0)>9));
    const drop=hog>=0?hog:movers.findLastIndex(m=>m.leader===undefined&&!placeOutside(m,routes,random));
    if(drop<0)break;
    const route=movers[drop].route,index=[];
    let n=0;
    movers.forEach((m,i)=>{index[i]=m.route===route?-1:n++;});
    const kept=movers.filter(m=>m.route!==route).map(m=>({...m,route:m.route>route?m.route-1:m.route,
      ...(m.leader===undefined?{}:{leader:index[m.leader]})}));
    movers.splice(0,movers.length,...kept);
    routes.splice(route,1);
  }
  movers.forEach(m=>{m.held=[];m.wants=[];});
  const traffic={routes,movers,holders:[],ticket:0};
  follow(traffic);
  return traffic;
}

const inside=(zone,distance,length)=>ahead(zone.start,distance,length)<=zone.span;

function placeOutside(mover,routes,random){
  const L=routes[mover.route].length;
  const free=s=>mover.zones.every(z=>!inside(z,s,L)&&!inside(z,s+.6,L));
  for(let k=0;k<40&&!free(mover.distance);k++)mover.distance=random()*L;
  return free(mover.distance);
}

function follow({movers}){
  for(const mover of movers){
    if(mover.leader===undefined)continue;
    const lead=movers[mover.leader];
    mover.distance=lead.distance-mover.gap;
    mover.speed=lead.speed;
  }
}

function chainAhead(mover,L){
  const zones=mover.zones;
  if(!zones.length)return null;
  const order=zones.map(z=>({z,to:ahead(mover.distance,z.start,L)})).filter(({z})=>!mover.held.includes(z.zone))
    .sort((a,b)=>a.to-b.to);
  if(!order.length)return null;
  const chain=[order[0].z];
  let reach=order[0].to+order[0].z.span;
  for(const {z,to} of order.slice(1)){
    if(to-reach>.5)break;
    chain.push(z);
    reach=Math.max(reach,to+z.span);
  }
  return {to:order[0].to,chain};
}

export function stepFloor(traffic,time,dt){
  const {routes,movers,holders}=traffic;
  movers.forEach((mover,i)=>{
    if(mover.leader!==undefined)return;
    const L=routes[mover.route].length;
    mover.held=mover.held.filter(id=>{
      const z=mover.zones.find(q=>q.zone===id);
      const now=inside(z,mover.distance,L);
      if(now){z.entered=true;return true;}
      if(z.entered){z.entered=false;holders[id]=undefined;return false;}
      return true;
    });
    let room=Infinity;
    const next=chainAhead(mover,L);
    if(next&&next.to<=mover.speed*mover.speed/3+.6){
      const ids=next.chain.map(z=>z.zone),mine=mover.ticket??Infinity;
      const free=ids.every(id=>holders[id]===undefined||holders[id]===i);
      const first=!movers.some(m=>m!==mover&&m.ticket!==undefined&&m.ticket<mine&&m.wants.some(id=>ids.includes(id)));
      if(free&&first){
        for(const id of ids){holders[id]=i;if(!mover.held.includes(id))mover.held.push(id);}
        mover.ticket=undefined;mover.wants=[];
      }else{
        if(mover.ticket===undefined)mover.ticket=traffic.ticket++;
        mover.wants=ids;
        room=Math.max(0,next.to-.02);
      }
    }else if(next)room=next.to;
    const target=Math.min(mover.cruise,Math.sqrt(3*room));
    const speed=room<=.01?0:mover.speed<target?Math.min(target,mover.speed+1.4*dt):target;
    const move=Math.max(0,Math.min(speed*dt,room));
    mover.speed=move/dt;
    mover.distance+=move;
  });
  follow(traffic);
}

export function floorCoverage(site,routes,parcels=[]){
  const room=floorRoom(site,parcels),graph=aisleGraph(site,room);
  const cell=1,grid=new Map();
  for(const route of routes)sampleRoute(route,.25,p=>{
    const key=Math.floor(p.x/cell)+","+Math.floor(p.z/cell);
    if(!grid.has(key))grid.set(key,[]);
    grid.get(key).push(p);
  });
  const near=(x,z)=>{
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)
      for(const p of grid.get((Math.floor(x/cell)+i)+","+(Math.floor(z/cell)+j))??[])if(Math.hypot(p.x-x,p.z-z)<.45)return true;
    return false;
  };
  let total=0,covered=0;
  for(const link of graph.links){
    if(link.clear<footprint.worker.radius)continue;
    const [x,z]=graph.points[link.i],[u,v]=graph.points[link.j];
    for(let t=.25;t<link.length;t+=.5){
      total++;
      if(near(x+(u-x)*t/link.length,z+(v-z)*t/link.length))covered++;
    }
  }
  return total?covered/total:0;
}

export function floorFixtures(site,routes,parcels,random){
  const room=floorRoom(site,parcels),[x0,x1,z0,z1]=site.extent;
  const samples=new Map(),key=(i,j)=>(i+512)*1024+j+512;
  for(const route of routes)sampleRoute(route,.3,p=>{
    const k=key(Math.floor(p.x),Math.floor(p.z));
    if(!samples.has(k))samples.set(k,[]);
    samples.get(k).push(p);
  });
  const near=(x,z,limit)=>{
    const r=Math.ceil(limit),gx=Math.floor(x),gz=Math.floor(z);
    for(let i=gx-r;i<=gx+r;i++)for(let j=gz-r;j<=gz+r;j++){
      for(const p of samples.get(key(i,j))??[])if(Math.hypot(p.x-x,p.z-z)<limit)return true;
    }
    return false;
  };
  const conveyors=site.kind==="offices"?[]:conveyorLoops(site,room,near,random);
  const onBelt=(x,z,margin)=>conveyors.some(c=>Math.abs(x-c.x)<c.reach[0]+margin&&Math.abs(z-c.z)<c.reach[1]+margin);
  const fans=[];
  for(let k=0;k<160&&fans.length<4;k++){
    const edge=Math.floor(random()*4),t=random();
    const x=edge<2?x0+(x1-x0)*t:edge===2?x0+.75:x1-.75;
    const z=edge>=2?z0+(z1-z0)*t:edge===0?z0+.75:z1-.75;
    if(room(x,z)<.55||near(x,z,1.25)||onBelt(x,z,1)||fans.some(f=>Math.hypot(f.x-x,f.z-z)<5))continue;
    fans.push({x,z,yaw:Math.atan2(-(z-(z0+z1)/2),-(x-(x0+x1)/2))});
  }
  const wrappers=[];
  for(let k=0;k<400&&wrappers.length<2&&site.kind!=="offices";k++){
    const x=x0+1.6+(x1-x0-3.2)*random(),z=z0+1.6+(z1-z0-3.2)*random();
    if(room(x,z)<1.35||near(x,z,2.1)||onBelt(x,z,1.6)||fans.some(f=>Math.hypot(f.x-x,f.z-z)<2.5)
      ||wrappers.some(w=>Math.hypot(w.x-x,w.z-z)<4))continue;
    const yaw=[0,Math.PI/2,Math.PI,-Math.PI/2].find(a=>room(x-Math.cos(a)*1.1,z+Math.sin(a)*1.1)>.25);
    if(yaw===undefined)continue;
    wrappers.push({x,z,yaw,speed:1.1+random()*.3});
  }
  const lights=[];
  const holding=new Set(parcels.map(p=>site.boxes.findIndex(([bx,bz,w,d])=>Math.abs(p.x-bx)<w/2&&Math.abs(p.z-bz)<d/2)));
  site.boxes.forEach(([x,z,w,d,h],i)=>{
    if(!["machine","bench","cabinet","rack","container"].includes(site.tags[i])||holding.has(i))return;
    if(h<.6||h>1.75||lights.length>=10)return;
    lights.push({x:x+w/2-.08,z:z+d/2-.08,y:h,cycle:6+random()*6,offset:random()*12});
  });
  return {fans,lights,wrappers,conveyors};
}

const BELT={segment:2,width:.84,lane:.5};

function conveyorLoops(site,room,near,random){
  const [sx,sz]=site.start,[x0,x1,z0,z1]=site.extent,loops=[];
  for(let k=0;k<700&&loops.length<2;k++){
    const runs=2+Math.floor(random()*4),length=BELT.width*2+runs*BELT.segment;
    const along=random()<.5,close=k<450;
    const cx=close?sx+(random()*2-1)*12:x0+(x1-x0)*random(),cz=close?sz+(random()*2-1)*10:z0+(z1-z0)*random();
    const half=[length/2,BELT.segment/2+.05];
    const reach=along?half:[half[1],half[0]];
    if(cx-reach[0]<x0+.4||cx+reach[0]>x1-.4||cz-reach[1]<z0+.4||cz+reach[1]>z1-.4)continue;
    if(loops.some(l=>Math.abs(l.x-cx)<l.reach[0]+reach[0]+1.5&&Math.abs(l.z-cz)<l.reach[1]+reach[1]+1.5))continue;
    let clear=true;
    for(let u=-reach[0];u<=reach[0]+1e-6&&clear;u+=.25)for(let v=-reach[1];v<=reach[1]+1e-6&&clear;v+=.25){
      const x=cx+u,z=cz+v;
      if(room(x,z)<.15||near(x,z,.85))clear=false;
    }
    if(!clear)continue;
    const turn=along?0:-Math.PI/2,c=Math.cos(turn),s=Math.sin(turn);
    const at=(u,v)=>[cx+u*c+v*s,cz-u*s+v*c];
    const segments=[];
    for(let i=0;i<runs;i++){
      const u=-length/2+BELT.width+BELT.segment*(i+.5);
      for(const side of [-1,1]){const [x,z]=at(u,side*BELT.lane);segments.push({x,z,yaw:turn});}
    }
    for(const side of [-1,1]){const [x,z]=at(side*(length/2-BELT.width/2),0);segments.push({x,z,yaw:turn+Math.PI/2});}
    const u=length/2-BELT.width/2,corners=[[-u,-BELT.lane],[u,-BELT.lane],[u,BELT.lane],[-u,BELT.lane]].map(([p,q])=>at(p,q));
    const route={...legsOf(rounded(corners,.42)),kind:"belt"};
    const totes=[];
    for(let d=random()*.6;d<route.length-.7;d+=.85+random()*.5)totes.push({distance:d,paint:Math.floor(random()*5)});
    loops.push({x:cx,z:cz,reach,segments,route,totes,speed:.7});
  }
  return loops;
}

export function fieldRows(site,random,parcels=[]){
  const [x0,x1,z0,z1]=site.extent,stations=new Set(site.stations??[]);
  const clear=(x,z)=>{
    if(x<x0+3||x>x1-3||z<z0+3||z>z1-3)return false;
    if(Math.hypot(x-site.start[0],z-site.start[1])<6)return false;
    if(parcels.some(p=>Math.hypot(p.x-x,p.z-z)<3.2))return false;
    return site.boxes.every(([bx,bz,w,d],i)=>Math.hypot(Math.max(0,Math.abs(x-bx)-w/2),Math.max(0,Math.abs(z-bz)-d/2))>=(stations.has(i)?2.6:1.2));
  };
  const rows=[];
  for(let k=0;k<2400&&rows.length<3;k++){
    const angle=random()*Math.PI,length=3+random()*9,turn=1.5;
    const cx=x0+(x1-x0)*random(),cz=z0+(z1-z0)*random();
    const dx=Math.cos(angle),dz=Math.sin(angle);
    const ends=[[cx-dx*length/2,cz-dz*length/2],[cx+dx*length/2,cz+dz*length/2]];
    const points=[];
    for(let t=0;t<=length;t+=1)points.push([ends[0][0]+dx*t,ends[0][1]+dz*t]);
    const loop=offsetLoop(points.map(([x,z],i)=>({x,z,key:String(i),edges:new Map()})).filter((_,i,all)=>i===0||i===all.length-1),()=>turn,()=>false,turn);
    const route={...legsOf(loop.points),kind:"row"};
    if(sampleRoute(route,.4,p=>!clear(p.x,p.z)||rows.some(r=>sampleRoute(r,1,q=>Math.hypot(q.x-p.x,q.z-p.z)<6))))continue;
    rows.push(route);
  }
  return rows.map((route,i)=>({route,distance:random()*route.length,speed:1.6+random()*.5,index:i}));
}

export function waterLoops(site,random,parcels=[]){
  const islands=site.biome?.islands;
  if(!islands)return [];
  const [x0,x1,z0,z1]=site.extent;
  const wet=(x,z)=>islands.every(([cx,cz,rx,rz])=>Math.hypot((x-cx)/(rx+1.6),(z-cz)/(rz+1.6))>1);
  const clear=(x,z)=>x>x0+2&&x<x1-2&&z>z0+2&&z<z1-2&&wet(x,z)
    &&parcels.every(p=>Math.hypot(p.x-x,p.z-z)>4)
    &&site.boxes.every(([bx,bz,w,d])=>Math.hypot(Math.max(0,Math.abs(x-bx)-w/2),Math.max(0,Math.abs(z-bz)-d/2))>2.4);
  const loops=[];
  for(let k=0;k<1500&&loops.length<3;k++){
    const cx=x0+(x1-x0)*random(),cz=z0+(z1-z0)*random(),rx=4+random()*5,rz=2.5+random()*3,turn=random()*Math.PI;
    const points=[];
    for(let j=0;j<48;j++){
      const a=j/48*Math.PI*2,u=rx*Math.cos(a),v=rz*Math.sin(a);
      points.push([cx+u*Math.cos(turn)-v*Math.sin(turn),cz+u*Math.sin(turn)+v*Math.cos(turn)]);
    }
    const route={...legsOf(points),kind:"water"};
    if(sampleRoute(route,.5,p=>!clear(p.x,p.z)||loops.some(l=>sampleRoute(l.route,1,q=>Math.hypot(q.x-p.x,q.z-p.z)<8))))continue;
    loops.push({route,distance:random()*route.length,speed:1.1+random()*.5});
  }
  return loops;
}
