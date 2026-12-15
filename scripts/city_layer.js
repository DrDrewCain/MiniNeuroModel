export const WORLD_SCALE=.25;
export const GRID_CELL=.5;
export const CITY_CREDIT="© OpenStreetMap contributors, ODbL 1.0";

const TREE_RADIUS=.8,TREE_METRES=[7,12],RAIL_HALF=1.2,TRAIN_METRES=4.5;
const LANE_GAP=1.05,LANES=6,CORRIDOR=.85,HEADROOM=1;
const PAD_CLEAR=1.6,HOME_CLEAR=4,ZONE_CLEAR=1.2,ZONE_HALF=6,SURVEY_REACH=230,ZONE_LIMIT=30,ZONE_FLOOR=12;
const CRATES=["crate_slatted","crate_low","crate_painted"];

export function decodeLine(g){
  const out=[];
  let x=0,z=0;
  for(let k=0;k+1<g.length;k+=2){
    x+=g[k];z+=g[k+1];
    out.push([x/10,z/10]);
  }
  return out;
}

export const decodePolygon=rings=>rings.map(decodeLine);

export function signedArea(ring){
  let sum=0;
  for(let i=0;i<ring.length;i++){
    const [x,z]=ring[i],[u,v]=ring[(i+1)%ring.length];
    sum+=x*v-u*z;
  }
  return sum/2;
}

export function frameAt(lat,lon,scale=WORLD_SCALE){
  const phi=lat*Math.PI/180;
  const ky=111132.954-559.822*Math.cos(2*phi)+1.175*Math.cos(4*phi);
  const kx=111412.84*Math.cos(phi)-93.5*Math.cos(3*phi)+.118*Math.cos(5*phi);
  return Object.freeze({lat,lon,kx,ky,scale,
    fromLatLon:(a,b)=>[(b-lon)*kx*scale,-(a-lat)*ky*scale],
    toLatLon:(x,z)=>[lat-z/(ky*scale),lon+x/(kx*scale)],
    toWorld:([x,z])=>[x*scale,z*scale],
    toMetres:([x,z])=>[x/scale,z/scale]});
}

export function insideRings(rings,x,z){
  let inside=false;
  for(const ring of rings){
    for(let i=0,j=ring.length-1;i<ring.length;j=i++){
      const [xi,zi]=ring[i],[xj,zj]=ring[j];
      if((zi>z)!==(zj>z)&&x<(xj-xi)*(z-zi)/(zj-zi)+xi)inside=!inside;
    }
  }
  return inside;
}

export function seeded(seed){
  let t=seed>>>0;
  return ()=>{
    t=(t+0x6D2B79F5)>>>0;
    let r=Math.imul(t^t>>>15,t|1);
    r^=r+Math.imul(r^r>>>7,r|61);
    return ((r^r>>>14)>>>0)/4294967296;
  };
}

export function textSeed(text){
  let h=2166136261;
  for(const ch of String(text)){h^=ch.codePointAt(0);h=Math.imul(h,16777619);}
  return (h>>>0)>>>1;
}

const worldRing=(g,scale)=>decodeLine(g).map(([x,z])=>[x*scale,z*scale]);

function solidOf({g,h,mh=0,...tags},scale){
  return {...tags,rings:g.map(r=>worldRing(r,scale)),h:h*scale,mh:mh*scale};
}

function lineOf({g,w=0,y=0,...tags},scale){
  return {...tags,line:worldRing(g,scale),w:w*scale,y:y*scale};
}

function patchOf({g,...tags},scale){
  return {...tags,rings:g.map(r=>worldRing(r,scale))};
}

function treeOf([x,z,h],scale,i){
  const metres=h>0?h:TREE_METRES[0]+(TREE_METRES[1]-TREE_METRES[0])*seeded(i*7919+13)();
  return {x:x*scale,z:z*scale,h:metres*scale};
}

function pointOf({p,h,...tags},scale){
  return {...tags,x:p[0]*scale,z:p[1]*scale,h:(h??0)*scale};
}

export function cityArea(layer,index=0,scale=WORLD_SCALE){
  const area=layer.areas?.[index];
  if(!area)throw Error("No area "+index+" in "+layer.slug);
  const [x0,z0,x1,z1]=area.box.map(v=>v*scale);
  const list=key=>area[key]??[];
  return {slug:layer.slug,name:layer.name,area:area.name,index,credit:layer.credit,scale,
    frame:frameAt(area.center[0],area.center[1],scale),
    extent:[x0,x1,z0,z1],outline:worldRing(area.outline,scale),
    buildings:list("buildings").map(b=>solidOf(b,scale)),parts:list("parts").map(p=>solidOf(p,scale)),
    roads:list("roads").map(r=>lineOf(r,scale)),paths:list("paths").map(r=>lineOf(r,scale)),
    rail:list("rail").map(r=>lineOf(r,scale)),waterways:list("waterways").map(r=>lineOf(r,scale)),
    water:list("water").map(w=>patchOf(w,scale)),green:list("green").map(g=>patchOf(g,scale)),
    surfaces:list("surfaces").map(s=>patchOf(s,scale)),
    trees:list("trees").map((t,i)=>treeOf(t,scale,i)),
    landmarks:list("landmarks").map(l=>pointOf(l,scale)),places:list("places").map(p=>pointOf(p,scale)),
    stations:list("stations").map(s=>pointOf(s,scale))};
}

export function drawnSolids(area,hidden=new Set()){
  const outlines=area.buildings.filter(b=>!b.skip&&!hidden.has(b.id));
  const parts=area.parts.filter(p=>!hidden.has(p.id)&&!hidden.has(p.of));
  return {outlines,parts};
}

export const elevatedRail=area=>area.rail.filter(r=>r.e&&!r.t);

export function createGrid([x0,x1,z0,z1],cell=GRID_CELL,Type=Float32Array){
  const cols=Math.max(1,Math.ceil((x1-x0)/cell-1e-9)),rows=Math.max(1,Math.ceil((z1-z0)/cell-1e-9));
  return {x0,z0,cell,cols,rows,data:new Type(cols*rows)};
}

export function gridAt({x0,z0,cell,cols,rows,data},x,z){
  const c=Math.floor((x-x0)/cell),r=Math.floor((z-z0)/cell);
  if(c<0||r<0||c>=cols||r>=rows)return 0;
  return data[r*cols+c];
}

export function gridMax({x0,z0,cell,cols,rows,data},xa,xb,za,zb){
  const c0=Math.max(0,Math.ceil((xa-x0)/cell)-1),c1=Math.min(cols-1,Math.floor((xb-x0)/cell));
  const r0=Math.max(0,Math.ceil((za-z0)/cell)-1),r1=Math.min(rows-1,Math.floor((zb-z0)/cell));
  let top=0;
  for(let r=r0;r<=r1;r++){
    for(let k=r*cols+c0,end=r*cols+c1;k<=end;k++)if(data[k]>top)top=data[k];
  }
  return top;
}

function scanline(rings,z,spans){
  const xs=[];
  for(const ring of rings){
    for(let i=0;i<ring.length;i++){
      const [px,pz]=ring[i],[qx,qz]=ring[(i+1)%ring.length];
      if((pz>z)!==(qz>z))xs.push(px+(qx-px)*(z-pz)/(qz-pz));
    }
  }
  xs.sort((a,b)=>a-b);
  for(let k=0;k+1<xs.length;k+=2)spans.push([xs[k],xs[k+1]]);
}

function bandSpans(rings,za,zb){
  const spans=[];
  for(const ring of rings){
    for(let i=0;i<ring.length;i++){
      const [px,pz]=ring[i],[qx,qz]=ring[(i+1)%ring.length];
      const lo=Math.max(za,Math.min(pz,qz)),hi=Math.min(zb,Math.max(pz,qz));
      if(lo>hi)continue;
      if(pz===qz){spans.push([Math.min(px,qx),Math.max(px,qx)]);continue;}
      const a=px+(qx-px)*(lo-pz)/(qz-pz),b=px+(qx-px)*(hi-pz)/(qz-pz);
      spans.push([Math.min(a,b),Math.max(a,b)]);
    }
  }
  scanline(rings,za,spans);
  scanline(rings,zb,spans);
  return spans;
}

function raiseRun({x0,cell,cols,data},row,u,v,value){
  const c0=Math.max(0,Math.floor((u-x0)/cell)),c1=Math.min(cols-1,Math.floor((v-x0)/cell));
  for(let k=row*cols+c0,end=row*cols+c1;k<=end;k++)if(data[k]<value)data[k]=value;
}

export function fillRings(grid,rings,value){
  let zmin=Infinity,zmax=-Infinity;
  for(const ring of rings)for(const [,z] of ring){zmin=Math.min(zmin,z);zmax=Math.max(zmax,z);}
  const {z0,cell,rows}=grid;
  const r0=Math.max(0,Math.floor((zmin-z0)/cell)),r1=Math.min(rows-1,Math.floor((zmax-z0)/cell));
  for(let r=r0;r<=r1;r++){
    for(const [u,v] of bandSpans(rings,z0+r*cell,z0+(r+1)*cell))raiseRun(grid,r,u,v,value);
  }
}

export function fillSquare(grid,x,z,half,value){
  fillRings(grid,[[[x-half,z+half],[x+half,z+half],[x+half,z-half],[x-half,z-half]]],value);
}

export function fillStroke(grid,line,half,value){
  for(let i=1;i<line.length;i++){
    const [px,pz]=line[i-1],[qx,qz]=line[i],length=Math.hypot(qx-px,qz-pz);
    if(length<1e-9)continue;
    const nx=-(qz-pz)/length*half,nz=(qx-px)/length*half;
    fillRings(grid,[[[px+nx,pz+nz],[qx+nx,qz+nz],[qx-nx,qz-nz],[px-nx,pz-nz]]],value);
  }
  for(const [x,z] of line)fillSquare(grid,x,z,half,value);
}

export function gridBoxes({x0,z0,cell,cols,rows,data}){
  const done=[];
  let open=new Map();
  for(let r=0;r<=rows;r++){
    const next=new Map();
    for(let c=0;r<rows&&c<cols;){
      const h=data[r*cols+c];
      if(!h){c++;continue;}
      let e=c;
      while(e+1<cols&&data[r*cols+e+1]===h)e++;
      const key=c+":"+e+":"+h;
      next.set(key,open.get(key)??{c0:c,c1:e,r0:r,h});
      c=e+1;
    }
    for(const [key,run] of open)if(!next.has(key))done.push({...run,r1:r-1});
    open=next;
  }
  return done.map(({c0,c1,r0,r1,h})=>[x0+(c0+c1+1)*cell/2,z0+(r0+r1+1)*cell/2,(c1-c0+1)*cell,(r1-r0+1)*cell,h]);
}

function tallestIn({data}){
  let top=0;
  for(const v of data)if(v>top)top=v;
  return top;
}

export function cityWorld(area,{hidden=new Set(),extra=[],trees=true,rail=true}={}){
  const heights=createGrid(area.extent);
  const {outlines,parts}=drawnSolids(area,hidden);
  for(const f of outlines)fillRings(heights,f.rings,f.h);
  for(const f of parts)fillRings(heights,f.rings,f.h);
  if(trees)for(const t of area.trees)fillSquare(heights,t.x,t.z,TREE_RADIUS,t.h);
  if(rail)for(const r of elevatedRail(area))fillStroke(heights,r.line,RAIL_HALF,r.y+TRAIN_METRES*area.scale);
  for(const s of extra)fillRings(heights,s.rings,s.h);
  const water=createGrid(area.extent,GRID_CELL,Uint8Array);
  for(const w of area.water)fillRings(water,w.rings,1);
  const roads=createGrid(area.extent,GRID_CELL,Uint8Array);
  for(const r of area.roads)if(!r.t)fillStroke(roads,r.line,Math.max(r.w/2,.5),1);
  return {heights,water,roads,solids:gridBoxes(heights),tallest:tallestIn(heights)};
}

export const ceilingFor=tallest=>Math.ceil(tallest+CORRIDOR+(LANES-1)*LANE_GAP+HEADROOM);

function isOpen(area,world,x,z,r,roads){
  const [x0,x1,z0,z1]=area.extent;
  if(x-r<x0+1||x+r>x1-1||z-r<z0+1||z+r>z1-1)return false;
  if(gridMax(world.heights,x-r,x+r,z-r,z+r)>0||gridMax(world.water,x-r,x+r,z-r,z+r)>0)return false;
  if(roads&&gridMax(world.roads,x-r,x+r,z-r,z+r)>0)return false;
  return insideRings([area.outline],x,z);
}

function circle(x,z,d){
  if(!d)return [[x,z]];
  const n=Math.max(8,Math.round(2*Math.PI*d)),out=[];
  for(let i=0;i<n;i++){
    const a=2*Math.PI*i/n;
    out.push([x+d*Math.cos(a),z+d*Math.sin(a)]);
  }
  return out;
}

export function openGround(area,world,[x,z],r,reach=120,{roads=true}={}){
  for(let d=0;d<=reach;d++){
    const hit=circle(x,z,d).find(([px,pz])=>isOpen(area,world,px,pz,r,roads));
    if(hit)return hit;
  }
  return null;
}

const gap=([ax,az],[bx,bz])=>Math.hypot(ax-bx,az-bz);

function homeOf(area,world){
  const home=openGround(area,world,[0,0],HOME_CLEAR,260)??openGround(area,world,[0,0],HOME_CLEAR,400,{roads:false});
  if(!home)throw Error("No open ground for the fleet in "+area.name);
  return home;
}

function padSpots(area,world,home,random){
  const spots=[],turn=random()*Math.PI*2;
  for(let k=0;k<6;k++){
    for(let attempt=0;attempt<10&&spots.length===k;attempt++){
      const a=turn+k*Math.PI/3+(random()-.5)*.7,d=38+attempt*16+random()*18;
      const spot=openGround(area,world,[home[0]+Math.cos(a)*d,home[1]+Math.sin(a)*d],PAD_CLEAR,22,{roads:attempt<6});
      if(spot&&gap(spot,home)>8&&spots.every(s=>gap(s,spot)>6))spots.push(spot);
    }
  }
  if(spots.length<6)throw Error("Not enough open ground for six parcel stations in "+area.name);
  return spots;
}

function centroid(ring){
  const [sx,sz]=ring.reduce(([a,b],[x,z])=>[a+x,b+z],[0,0]);
  return [sx/ring.length,sz/ring.length];
}

function namedSpots(area){
  const seen=new Set(),spots=[];
  const add=(name,x,z)=>{
    const key=String(name??"").trim().toLowerCase();
    if(!key||seen.has(key))return;
    seen.add(key);
    spots.push({name:String(name).trim(),at:[x,z]});
  };
  for(const p of area.places)if(p.c==="park"||p.c==="square")add(p.n,p.x,p.z);
  for(const s of area.surfaces)if(s.k==="plaza"&&s.n)add(s.n,...centroid(s.rings[0]));
  for(const g of area.green)if(g.k==="park"&&g.n)add(g.n,...centroid(g.rings[0]));
  return spots;
}

function latticeSpots(home){
  const spots=[],letters="ABCDEFGHIJ";
  for(let i=0;i<10;i++)for(let j=0;j<10;j++){
    spots.push({name:"sector "+letters[i]+(j+1),at:[home[0]+(j-4.5)*46,home[1]+(i-4.5)*46]});
  }
  return spots;
}

function zoneSpots(area,world,home,taken){
  const zones=[];
  const accept=({name,at})=>{
    if(zones.length>=ZONE_LIMIT||gap(at,home)>SURVEY_REACH)return;
    const spot=openGround(area,world,at,ZONE_CLEAR,18);
    if(!spot||gap(spot,home)>SURVEY_REACH||[...taken,...zones.map(z=>z.at)].some(p=>gap(p,spot)<10))return;
    zones.push({name,at:spot});
  };
  const byDistance=list=>list.sort((a,b)=>gap(a.at,home)-gap(b.at,home));
  for(const spot of byDistance(namedSpots(area)))accept(spot);
  if(zones.length<ZONE_FLOOR)for(const spot of byDistance(latticeSpots(home)))accept(spot);
  return byDistance(zones).map(({name,at:[x,z]})=>({name,kind:"yard",rect:[x-ZONE_HALF,x+ZONE_HALF,z-ZONE_HALF,z+ZONE_HALF]}));
}

export function waterShare(area,world,side,samples=200){
  const [x0,x1,z0,z1]=area.extent,inset=world.water.cell*1.5;
  const point={north:t=>[x0+(x1-x0)*t,z0+inset],south:t=>[x0+(x1-x0)*t,z1-inset],
    west:t=>[x0+inset,z0+(z1-z0)*t],east:t=>[x1-inset,z0+(z1-z0)*t]}[side];
  let wet=0;
  for(let i=0;i<samples;i++){
    const [x,z]=point((i+.5)/samples);
    if(gridAt(world.water,x,z))wet++;
  }
  return wet/samples;
}

export function surroundOf(area,world){
  const share=Object.fromEntries(["north","east","south","west"].map(side=>[side,waterShare(area,world,side)]));
  const kind=Object.fromEntries(Object.entries(share).map(([side,v])=>[side,v>=.5?"water":"city"]));
  return {kind,share};
}

function crateBoxes(spots,manifest,random){
  const sizes=new Map((manifest?.models??[]).map(m=>[m.name,m.box]));
  return spots.map(([x,z])=>{
    const name=CRATES[Math.floor(random()*CRATES.length)];
    const [w,d,h]=sizes.get(name)??[1.06,1.06,.94];
    return {box:[x,z,w,d,h],model:{name,k:1,turn:0}};
  });
}

const COMMAND=/^(stop|resume|hold|go home|home|survey|patrol|inspect|find|search|monitor|move|return|check|look for)\b/;
const LEAD=/^(?:please )?(?:(?:i want|i would like|i d like)(?: to see| to go to)?|take me to|generate|build|show me|load|render|create|make|visit|fly to|go to|switch to|change (?:the )?(?:world|scene|environment) to) /;
const plain=text=>String(text??"").toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").replace(/[^\p{L}\p{N}]+/gu," ").trim();
const bare=text=>plain(text).replace(/^the /,"");

function requestText(raw){
  const text=plain(raw);
  if(!text||COMMAND.test(text))return "";
  return text.replace(LEAD,"").replace(/^(?:a |an |the )?(?:map of |model of |city of |scene of |world of )?/,"")
    .replace(/ (?:map|world|biome|environment|scene)$/,"").trim();
}

const cityNames=city=>[city.name,...(city.aliases??[]),city.slug.replaceAll("-"," ")].map(bare).filter(Boolean);

function areaMatch(cities,city,text){
  const names=cityNames(city),areas=city.areas??[];
  if(names.includes(text))return 0;
  for(let i=0;i<areas.length;i++){
    const area=bare(areas[i].name);
    if(names.some(name=>text===name+" "+area||text===area+" "+name))return i;
    const unique=areas.length>1&&cities.filter(c=>(c.areas??[]).some(a=>bare(a.name)===area)).length===1;
    if(unique&&text===area)return i;
  }
  return -1;
}

function mappedRequest(city,area){
  return {kind:"city",size:"mapped",seed:textSeed(city.slug+"/"+area),label:city.name,profile:{},
    city:{slug:city.slug,area,name:city.name,areaName:city.areas?.[area]?.name??""}};
}

export function cityRequest(cities,raw,named=null){
  const text=requestText(raw);
  if(!text||!Array.isArray(cities))return null;
  for(const city of cities){
    const area=areaMatch(cities,city,text);
    if(area>=0)return mappedRequest(city,area);
  }
  if(named?.kind!=="city"||typeof named.label!=="string")return null;
  const name=bare(named.label.split(",")[0]),band=named.profile?.latitude;
  const city=cities.find(c=>cityNames(c).includes(name)&&(!Number.isFinite(band)||Math.abs(c.center[0]-band)<=3));
  return city?mappedRequest(city,0):null;
}

export function citySite(layer,{area:index=0,seed=textSeed(layer.slug),label,manifest,attach={}}={}){
  const area=cityArea(layer,index);
  const world=cityWorld(area);
  const random=seeded(seed);
  const home=homeOf(area,world);
  const pads=padSpots(area,world,home,random);
  const crates=crateBoxes(pads,manifest,random);
  const surround=surroundOf(area,world);
  const [x0,x1,z0,z1]=area.extent;
  const site={kind:"city",seed,size:"mapped",scale:1,shell:"field",terrain:"street_grid",
    extent:area.extent,start:[home[0],home[1],-Math.PI/2],
    boxes:crates.map(c=>c.box),tags:crates.map(()=>"supply crate"),models:crates.map(c=>c.model),
    stations:crates.map((_,i)=>i),zones:zoneSpots(area,world,home,[home,...pads]),goals:[home],
    place:label??area.name,ceiling:ceilingFor(world.tallest),surround:surround.kind,surroundWater:surround.share,
    district:{mapped:true,roads:[],parks:[],water:[],width:x1-x0,depth:z1-z0}};
  const roofAt=(x,z,margin)=>gridMax(world.heights,x-margin,x+margin,z-margin,z+margin);
  Object.defineProperty(site,"city",{value:Object.freeze({...area,world,roofAt,solids:world.solids,...attach}),enumerable:false});
  return site;
}
