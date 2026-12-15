// Local, kinematic inspection missions in the open-top simulator. Y is altitude.
export const parcels = [
  ["red",0xe13a39,45], ["blue",0x2471ef,114], ["green",0x27bc78,153],
  ["yellow",0xf9bf20,198], ["purple",0x9041de,135], ["orange",0xff7325,90]
];
const clearance = .45;
const maxAltitude = site => site.kind==="city"?36:16;
const floorHeight = .85;
const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
const norm = text => text.toLowerCase().replace(/[_-]+/g," ").replace(/\s+/g," ").trim();
const names = site => site.boxes.map(([x,z,w,d,h],i)=>({x,z,w,d,h,i,name:norm(site.tags[i])}));
const isInside = ({extent:[x0,x1,z0,z1]},x,z) =>
  x>=x0+clearance && x<=x1-clearance && z>=z0+clearance && z<=z1-clearance;

// Only the scene renderer receives the mapping between a parcel ID and a location.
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
  // Sparse yards may have no shelves. Place cases on clear, separated ground
  // waypoints in drone mode without changing the rover's floor layout.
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

// Six-by-six label. The cyan border locates the code, the bottom byte checks the top.
export function labelCells(id) {
  return Array.from({length:36},(_,i)=>{
    const x=i%6,y=Math.floor(i/6);
    if(x===0||x===5||y===0||y===5)return "#00f0ff";
    const k=4*(y-1)+x-1;
    return ((id >> (k%8))&1) !== Number(k>=8) ? "#ffffff" : "#050505";
  });
}

// Read only the down-facing camera's top-down RGBA image. No object IDs, scene
// transforms, requested color or label pass are available to this decoder.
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

export function airspace(site,packages) {
  // Strip identities before routing. Candidate positions are known, contents are not.
  const pads=packages.map(({x,z,top})=>({x,z,y:top+1.12}));
  const boxes=[...site.boxes,...packages.map(({x,z,top})=>[x,z,.54,.5,top])];
  const height=(x,z)=>boxes.reduce((y,[bx,bz,w,d,h])=>
    Math.abs(bx-x)<=w/2+clearance && Math.abs(bz-z)<=d/2+clearance ? Math.max(y,h+.5) : y,floorHeight);
  const safe=(x,y,z)=>[x,y,z].every(Number.isFinite)&&isInside(site,x,z)&&y<=maxAltitude(site)&&y>=height(x,z);
  const home={x:site.start[0],z:site.start[1]};
  home.y=Math.max(2.3,height(home.x,home.z));
  // Some old maps start a rover closer to a boundary than a quadrotor can fly.
  const [x0,x1,z0,z1]=site.extent;
  home.x=Math.max(x0+clearance,Math.min(x1-clearance,home.x));
  home.z=Math.max(z0+clearance,Math.min(z1-clearance,home.z));
  home.y=Math.max(home.y,height(home.x,home.z));
  return {site,pads,height,safe,home,boxes};
}

// Intersect the entire horizontal segment with each expanded obstacle. The
// climb and descent stay over the endpoints, even after an interrupted trip.
export function flightPlan(space,pose,to) {
  if(!space.safe(to.x,to.y,to.z)||!space.safe(pose.x,pose.y,pose.z))throw Error("Outside flight bounds or too close to an obstacle");
  let cruise=Math.max(pose.y,to.y);
  for(const [x,z,w,d,h] of space.boxes){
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
  const leg=(end,phase,speed)=>{
    const length=Math.hypot(distance(from,end),end.y-from.y);
    if(length>1e-7)stages.push({from,end,phase,elapsed:0,duration:Math.max(.45,1.5*length/speed,Math.sqrt(length*.75))});
    from=end;
  };
  leg({x:pose.x,y:cruise,z:pose.z},"Climbing",2.8);
  leg({x:to.x,y:cruise,z:to.z},"Flying",5);
  leg(to,"Descending",2.8);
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
      pose.yaw+=Math.max(-2.3*step,Math.min(2.3*step,Math.atan2(Math.sin(delta),Math.cos(delta))));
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

export function command(space,pose,raw) {
  const text=raw.toLowerCase().trim().replace(/[.!?]+$/,"").replace(/^please\s+/,"").replace(/\s+/g," ");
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
  throw Error("I couldn’t match that. Try a place name, “Factory” or “Find the red parcel”.");
}


export const regions = {coast:"Beacon Isles", canyon:"Copper Basin", camp:"Pine Crossing",city:"City blocks",
  valley:"River Valley", spider:"Silkwood", fields:"Farmland · simulation", synevyr:"Lake Synevyr"};

// World requests are local templates. A navigation verb keeps its meaning even
// if a destination (such as the river camp) contains a landscape keyword.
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

// The Loop uses a local scaled map. Other places get a seeded street plan.
// A single layout supplies positions, extents and collision bounds to both renderers.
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
    // Fit the authored facade inside its map envelope. Shared walls and
    // concave footprints can give overlapping axis-aligned envelopes.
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
  for(const [x,z,dx,dz,width] of streets){
    if(Math.hypot(x-hx,z-hz)<4)continue;
    const side=random()<.5?1:-1;
    const turn=Math.abs(dx)>Math.abs(dz)?0:1;
    if(random()<.065)place("vehicle_van",x-dz*side*.72,z+dx*side*.72,turn,.57);
    if(random()<.19){
      const offset=side*(width/2+1.05);
      place(random()<.85?tree:"planter_trough",x-dz*offset,z+dx*offset,turn,.45+random()*.23);
    }
  }
  // Interleave sectors so a six-drone survey spans the whole district on each pass.
  for(let i=0;i<cols*rows;i++){
    const col=(i*(cols===12?5:3))%cols,row=(Math.floor(i/cols)+3*col)%rows;
    const x=-w+col*2*w/cols,z=-d+row*2*d/rows;
    site.zones.push({name:"sector "+String.fromCharCode(65+row)+(col+1),kind:"yard",rect:[x,x+2*w/cols,z,z+2*d/rows]});
  }
  return site;
}

// The six parcel stations anchor the first pass. Survey the surrounding
// terrain in alternating groups that span both sides of the map.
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
  // Lopsided clusters break up repeated rows, and the cell pass leaves no
  // fixed empty margin at the old survey boundary.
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

// Each site shares Blender's metre scale and pads. The survey sees the support
// locations, while parcel identities stay private to the camera renderer.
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

// Prefer an evenly spaced ring. At the edge or under canopy, move each slot
// toward nearby clear ground before accepting a higher station.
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

// A bit per available endpoint. Six aircraft require only 64 subsets.
// Keep a stationary observer paired with its confirmed location.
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
  if(poses.length!==targets.length)throw Error("Incomplete assignment");
  for(const group of [poses,targets]){
    if(group.some((p,i)=>!space.safe(p.x,p.y,p.z)||group.slice(i+1).some(q=>distance(p,q)<1.2)))
      throw Error("Insufficient clearance");
  }
  const legs=poses.map((p,i)=>flightPlan(space,p,targets[i]));
  const base=Math.max(...poses.map(p=>p.y),...targets.map(p=>p.y),...legs.flatMap(l=>l.map(s=>s.end.y)));
  if(base+(poses.length-1)*1.05>maxAltitude(space.site))throw Error("Not enough airspace for this formation");
  const fixed=poses.map((p,i)=>distance(p,targets[i])<1e-8 && p.y===targets[i].y);
  // Reserve the lowest lanes for hovering aircraft. Even when directly
  // overhead, moving craft clear all fixed stations by at least one lane.
  let lane=fixed.filter(Boolean).length;
  const routes=poses.map((p,i)=>{
    const y=fixed[i]?p.y:base+lane++*1.05;
    return [{x:p.x,y:p.y,z:p.z},{x:p.x,y,z:p.z},{x:targets[i].x,y,z:targets[i].z},targets[i]];
  });
  return ["Climbing","Crossing","Descending"].map((phase,k)=>{
    const lengths=routes.map(route=>Math.hypot(distance(route[k],route[k+1]),route[k].y-route[k+1].y));
    const length=Math.max(...lengths);
    const duration=Math.max(.01,1.5*length/(k===1?6:3.2),Math.sqrt(length*.65));
    return {phase,paths:routes.map(route=>[{from:route[k],end:route[k+1],phase,elapsed:0,duration}])};
  });
}

const xyz=p=>[p.x,p.y,p.z].map(v=>Math.round(v*1000)/1000);

export function createFleet(space,poses,record,report){
  const count=poses.length;
  const homes=poses.map(({x,y,z})=>({x,y,z}));
  const checks=new Set();
  const coverage=space.site.zones.map(({rect:[x0,x1,z0,z1]})=>{
    const x=(x0+x1)/2,z=(z0+z1)/2,y=Math.max(2.3,space.height(x,z)+.75);
    return {x,y,z};
  }).filter(p=>space.safe(p.x,p.y,p.z));
  let state={kind:"hold"},order=null,pass=0,visits=0,matches=0,focus=0,lock=null,cursor=0;
  const log=(event,details={})=>record({event,pass,...details});
  function hold(message="Holding position"){
    // Retain even a partial crossing so resuming always uses the reserved lanes.
    if(state.kind!=="hold")state={kind:"hold",paused:state};
    log("hold",{positions:poses.map(xyz)});
    report(message);
  }
  function depart(points){
    const stages=fleetPlan(space,poses,points);
    state={kind:"transit",stages,points};
    checks.clear();
    log("assignment",{objective:order.label,targets:points.map(xyz)});
  }
  function dispatch(){
    pass++;
    const angle=pass*.74;
    if(order.type==="fly"){
      if(order.label==="Home")depart(homes);
      else depart(assign(poses,formation(space,order.to,count,angle,pass%2?2.5:3.5),0));
      return;
    }
    // Each search uses only the unlabelled pad map. A reporting drone stays
    // with its parcel until its own camera loses the label.
    const pads=space.pads,points=Array(count).fill(null);
    if(lock)points[lock.index]=lock.point;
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
      if(points.some(q=>q&&distance(p,q)<1.3))return;
      const index=points.indexOf(null);
      if(index>=0)points[index]=p;
    };
    for(const p of candidates)place(p);
    if(points.includes(null)){
      for(const p of formation(space,space.home,count+6,angle,2.2))place(p);
    }
    if(points.includes(null))throw Error("No separated survey positions");
    depart(assign(poses,points,lock?.index));
  }
  function begin(next){
    order=next;pass=visits=matches=focus=cursor=0;lock=null;
    log("command",{command:order.label,agents:count});
    dispatch();
  }
  function start(next){
    if(next.type==="stop"){hold();return;}
    if(next.type==="resume"){
      if(state.kind!=="hold")return;
      if(!state.paused){begin({type:"survey",label:"Survey"});return;}
      state=state.paused;
      log("resumed",{command:order.label});
      return;
    }
    const prior=state.kind==="hold"?state.paused:state;
    const transit=prior?.kind==="transit"?prior:null;
    if(!transit){begin(next);return;}
    state={...transit,queued:next};
    log("queued",{command:next.label});
  }
  function attempt(fn){
    try{fn();}catch(error){hold(error.message);log("rejected",{message:error.message});}
  }
  function watch(){state={kind:"watch",remaining:3};}
  function arrived(points){
    if(order.type==="fly"){
      log("arrived",{command:order.label,xyz:xyz(poses[0])});
      if(order.label==="Home"){state={kind:"hold"};report("Fleet home");return;}
      watch();return;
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
      if(state.remaining<=0)dispatch();
    }else if(state.kind==="transit"){
      const stage=state.stages[0];
      if(!stage.paths.map((path,i)=>advanceFlight(path,poses[i],dt)).every(Boolean))return;
      state.stages.shift();
      if(state.stages.length)return;
      const {points,queued}=state;
      watch();
      if(queued)begin(queued);else arrived(points);
    }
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
  function status(){
    if(state.kind==="hold"||!order)return;
    const phase=state.kind==="transit"?state.stages[0].phase:state.kind==="scan"?"Reading labels":order.type==="fly"?"On station":"Monitoring";
    const summary=lock?"D"+(lock.index+1)+" · ID "+order.id+" confirmed ×"+matches:
      "Pass "+pass+" · "+visits+" checks"+(matches?" · reacquiring":"");
    const activity=order.type==="survey"?"Surveying":
      order.type==="search"?(lock?"Watching ":"Finding ")+order.label:
      (phase==="On station"?"On station · ":"Flying to ")+order.label;
    report(state.queued?"Redirecting to "+state.queued.label:activity,phase+" · "+summary);
  }
  return {
    tick:dt=>attempt(()=>advance(dt)),observe,status,stop:hold,
    send(text){
      let next;
      try{ next=command(space,poses[0],text); }
      catch(error){
        // An unrecognized request must not cancel a valid standing order.
        log("unrecognized",{message:error.message});
        return error.message;
      }
      attempt(()=>start(next));
      return null;
    },
    go:(x,z,label)=>attempt(()=>start(destination(space,x,z,label))),
    reset(text){state={kind:"hold"};log("restart");attempt(()=>begin(command(space,poses[0],text)));},
    follow(i){if(poses[i])focus=i;},
    highlighted:i=>checks.has(i)||lock?.index===i,
    get focus(){return poses[focus];},
    get held(){return state.kind==="hold";},
    get resumable(){return state.kind==="hold"&&Boolean(state.paused);},
    get cameraIndex(){return state.kind==="scan"?state.queue[0].index:focus;},
    get targets(){return state.kind==="transit"?state.points:[];},
    get scanning(){return state.kind==="scan";}
  };
}
