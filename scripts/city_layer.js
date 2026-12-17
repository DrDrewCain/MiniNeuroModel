import {plantWoods,WOOD_CLEAR,WOOD_CROWN} from "./city_woods.js";
import {waterChannels,waterSurface,quaySpot,WALK_RISE} from "./city_water.js";
import {levelWays} from "./city_levels.js";
import {placeLandmarks} from "./city_landmarks.js";
import {railProfile,deckAt} from "./city_decks.js";
import {railBanks as banksFor,bankSurface as surfaceOf,bankFootprints,railSpans as spansOf,openBands,clearAt,BANK_FLAT_M} from "./city_banks.js";

export const WORLD_SCALE=.25;
export const GRID_CELL=.5;
export const CITY_CREDIT="© OpenStreetMap contributors, ODbL 1.0";

const ROW_SPACING_M=8,ROW_CLEAR_M=4,HEDGE_METRES=1.6,HEDGE_HALF_M=.45;
const WATER_MARGIN=1,TREE_SETBACK_M=1.2,SUNK_SAMPLES=20,SUNK_STEP=.25,TREE_RADIUS=.8,TREE_METRES=[7,12],RAIL_HALF=1.2,TRAIN_METRES=4.5;
const PLANT_MIN_M2=350,PLANT_MIN_METRES=10,PLANT_M2_EACH=500,PLANT_MAX=8,PLANT_EDGE_M=1;
const LAMP_SPACING_M=30,LAMP_METRES=7,LAMP_SETBACK_M=1.6,LAMP_CLEAR_M=.6,LAMP_MIN_WIDTH_M=6;
const LANE_GAP=1.05,LANES=6,CORRIDOR=.85,HEADROOM=1;
const CORE_CELL=10,CORE_REACH=8;
const CORE_HOME=[[4,60,true],[4,60,false],[3,80,false],[2.5,100,false]];
const VIEW_ELEVATION=.26,VIEW_DISTANCE=150,VIEW_TURNS=24,VIEW_SAMPLES=24,VIEW_BLOCKED=.12,VIEW_FAN=[-.35,-.17,0,.17,.35],
  VIEW_NEAR=10,VIEW_FAR=300,VIEW_STEP=8,VIEW_TOWER_CAP=120,VIEW_LANDMARK=30,VIEW_FALLBACK=.14;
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

function rowOf({h,...row},scale){
  const line=lineOf(row,scale);
  if(row.k!=="hedge")return {...line,h:h?h*scale:null};
  return {...line,h:(h??HEDGE_METRES)*scale};
}

function rowsAndTrees(rows,mapped,scale){
  const clear=ROW_CLEAR_M*scale,cells=new Map(),trees=[...mapped];
  const key=(x,z)=>Math.floor(x/clear)+":"+Math.floor(z/clear);
  const add=t=>{const k=key(t.x,t.z);if(!cells.has(k))cells.set(k,[]);cells.get(k).push(t);};
  const clashes=(x,z)=>{
    const i=Math.floor(x/clear),j=Math.floor(z/clear);
    for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++)for(const t of cells.get((i+a)+":"+(j+b))??[])if(Math.hypot(t.x-x,t.z-z)<clear)return true;
    return false;
  };
  mapped.forEach(add);
  for(const row of rows.filter(r=>r.k==="trees"))stepsAlong(row.line,ROW_SPACING_M*scale).forEach(([x,z],i)=>{
    if(clashes(x,z))return;
    const metres=TREE_METRES[0]+(TREE_METRES[1]-TREE_METRES[0])*seeded(textSeed(row.id)+i)();
    const tree={x,z,h:row.h??metres*scale,row:row.id};
    add(tree);
    trees.push(tree);
  });
  return {rows,trees};
}

function stepsAlong(line,spacing){
  const out=[];
  let next=spacing/2,walked=0;
  for(let i=1;i<line.length;i++){
    const [ax,az]=line[i-1],[bx,bz]=line[i],length=Math.hypot(bx-ax,bz-az);
    for(;next<=walked+length;next+=spacing){
      const t=(next-walked)/length;
      out.push([ax+(bx-ax)*t,az+(bz-az)*t]);
    }
    walked+=length;
  }
  return out;
}

function pointOf({p,h,...tags},scale){
  return {...tags,x:p[0]*scale,z:p[1]*scale,h:(h??0)*scale};
}

function joinArea(area,extra){
  const joined={...area};
  for(const [key,items] of Object.entries(extra??{}))joined[key]=[...(joined[key]??[]),...items];
  return joined;
}

export function mergePieces(base,pieces){
  const {pieces:_,...layer}=base;
  return {...layer,areas:pieces.reduce((areas,piece)=>areas.map((area,i)=>joinArea(area,piece.areas?.[i])),base.areas)};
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
    surfaces:list("surfaces").map(s=>patchOf(s,scale)),land:list("land").map(f=>patchOf(f,scale)),
    ...rowsAndTrees(list("rows").map(r=>rowOf(r,scale)),list("trees").map((t,i)=>treeOf(t,scale,i)),scale),
    landmarks:list("landmarks").map(l=>pointOf(l,scale)),places:list("places").map(p=>pointOf(p,scale)),
    stations:list("stations").map(s=>pointOf(s,scale))};
}

export function drawnSolids(area,hidden=new Set()){
  const outlines=area.buildings.filter(b=>!b.skip&&!hidden.has(b.id));
  const parts=area.parts.filter(p=>!hidden.has(p.id));
  return {outlines,parts};
}

const profiles=new WeakMap(),opened=new WeakMap(),banked=new WeakMap(),lowered=new WeakMap();
export const DECK_LEAST_M=1.5;

function profileOf(area){
  if(!profiles.has(area.rail))profiles.set(area.rail,railProfile(area));
  return profiles.get(area.rail);
}

export const elevatedRail=area=>profileOf(area).raised;
export function groundRail(area){
  if(!opened.has(area.rail))opened.set(area.rail,openBands(area,profileOf(area).ground));
  return opened.get(area.rail);
}

export const railSteep=area=>profileOf(area).steep;
export const railCounts=area=>profileOf(area).counts;
export const railYields=area=>profileOf(area).yields;
export const railPortals=area=>profileOf(area).portals;
export const railLevels=area=>profileOf(area).levels;
export const railSpans=area=>spansOf(groundRail(area));

function splitAt(r,least){
  const line=[r.line[0]],ys=[r.ys[0]];
  for(let i=1;i<r.line.length;i++){
    const a=r.ys[i-1],b=r.ys[i],p=r.line[i-1],q=r.line[i];
    if((a-least)*(b-least)<0){const t=(least-a)/(b-a);line.push([p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t]);ys.push(least);}
    line.push(q);
    ys.push(b);
  }
  return {...r,line,ys};
}

function lowDecks(area){
  if(lowered.has(area.rail))return lowered.get(area.rail);
  const least=DECK_LEAST_M*area.scale*(1+1e-9);
  const split=elevatedRail(area).map(r=>splitAt(r,DECK_LEAST_M*area.scale)).map(r=>({...r,open:r.ys.slice(1).map((y,i)=>r.c==="monorail"||Math.max(r.ys[i],y)>least)}));
  lowered.set(area.rail,openBands(area,split));
  return lowered.get(area.rail);
}

function openRuns(r){
  const runs=[];
  let run=null;
  for(let i=1;i<r.line.length;i++){
    if(!r.open[i-1]||Math.max(r.ys[i-1],r.ys[i])<=0){run=null;continue;}
    if(!run){run={id:r.id,line:[r.line[i-1]],ys:[r.ys[i-1]]};runs.push(run);}
    run.line.push(r.line[i]);
    run.ys.push(r.ys[i]);
  }
  return runs;
}

export function railDecks(area){
  return [...lowDecks(area).flatMap(openRuns),...railSpans(area)];
}

export function railBanks(area){
  if(!banked.has(area.rail))banked.set(area.rail,banksFor(area,[...groundRail(area),...lowDecks(area)]));
  return banked.get(area.rail);
}

export const bankSurface=area=>surfaceOf(railBanks(area));

const PILLAR_SPACING=15,PILLAR_OFFSET=1,PILLAR_TIGHT=.15,PILLAR_HALF=.09,DECK_DEPTH=.32,PILLAR_LEAST_M=1.5;

export function railPillars(area){
  return [...deckPillars(area),...spanPillars(area)];
}

function deckPillars(area){
  const pillars=[],spacing=PILLAR_SPACING*area.scale;
  let bent=0;
  elevatedRail(area).forEach((r,rail)=>{
    for(let segment=0;segment+1<r.line.length;segment++){
      const [px,pz]=r.line[segment],[qx,qz]=r.line[segment+1],length=Math.hypot(qx-px,qz-pz);
      if(length<1e-6)continue;
      const ux=(qx-px)/length,uz=(qz-pz)/length;
      for(let t=spacing/2;t<length;t+=spacing,bent++){
        const top=deckAt(r,segment,t/length)-DECK_DEPTH;
        if(top<PILLAR_LEAST_M*area.scale)continue;
        for(const side of [-1,1])pillars.push({x:px+ux*t-uz*PILLAR_OFFSET*side,z:pz+uz*t+ux*PILLAR_OFFSET*side,
          hx:PILLAR_HALF,hz:PILLAR_HALF,turn:0,top,kind:"deck",rail,segment,bent});
      }
    }
  });
  return dryBents(pillars,area);
}

function spanPillars(area){
  const pillars=[],spacing=PILLAR_SPACING*area.scale,clear=clearAt(area);
  let bent=0;
  railSpans(area).forEach((r,span)=>{
    for(let segment=0;segment+1<r.line.length;segment++){
      const [px,pz]=r.line[segment],[qx,qz]=r.line[segment+1],length=Math.hypot(qx-px,qz-pz);
      if(length<1e-6)continue;
      const ux=(qx-px)/length,uz=(qz-pz)/length;
      for(let t=Math.min(spacing/2,length/2);t<length;t+=spacing){
        const top=deckAt(r,segment,t/length)-DECK_DEPTH;
        if(top<PILLAR_LEAST_M*area.scale)continue;
        const pairAt=offset=>[-1,1].map(side=>({x:px+ux*t-uz*offset*side,z:pz+uz*t+ux*offset*side,hx:PILLAR_HALF,hz:PILLAR_HALF,turn:0,top,kind:"span",span,segment,bent:-1-bent}));
        const pair=[PILLAR_OFFSET,PILLAR_TIGHT].map(pairAt).find(pair=>pair.every(p=>clear(p.x,p.z,PILLAR_HALF)));
        if(pair){pillars.push(...pair);bent++;}
      }
    }
  });
  return dryBents(pillars,area);
}

function dryBents(pillars,area){
  if(!area.waterAt)return pillars;
  const wet=new Set(pillars.filter(p=>(area.waterAt(p.x,p.z)??0)<0).map(p=>p.bent));
  return pillars.filter(p=>!wet.has(p.bent));
}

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

function raiseBox({x0,z0,cell,cols,rows,data},x,z,half,value){
  const c0=Math.max(0,Math.floor((x-half-x0)/cell)),c1=Math.min(cols-1,Math.floor((x+half-x0)/cell));
  const r0=Math.max(0,Math.floor((z-half-z0)/cell)),r1=Math.min(rows-1,Math.floor((z+half-z0)/cell));
  for(let r=r0;r<=r1;r++)for(let k=r*cols+c0,end=r*cols+c1;k<=end;k++)if(data[k]<value)data[k]=value;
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

export function footprintArea(rings){
  return rings.reduce((sum,ring,i)=>sum+(i?-1:1)*Math.abs(signedArea(ring)),0);
}

function longestEdgeYaw(ring){
  let best=0,yaw=0;
  for(let i=0;i<ring.length;i++){
    const [px,pz]=ring[i],[qx,qz]=ring[(i+1)%ring.length],length=Math.hypot(qx-px,qz-pz);
    if(length>best){best=length;yaw=Math.atan2(qz-pz,qx-px);}
  }
  return yaw;
}

export function unitRing({x,z,yaw,w,d},grow=0){
  const c=Math.cos(yaw),s=Math.sin(yaw),a=w/2+grow,b=d/2+grow;
  return [[-a,-b],[a,-b],[a,b],[-a,b]].map(([u,v])=>[x+u*c-v*s,z+u*s+v*c]);
}

function seatedOn(rings,unit,edge){
  const outer=unitRing(unit,edge);
  const probes=[...outer,...unitRing(unit),[unit.x,unit.z],...outer.map((p,i)=>{const q=outer[(i+1)%4];return [(p[0]+q[0])/2,(p[1]+q[1])/2];})];
  if(!probes.every(([x,z])=>insideRings(rings,x,z)))return false;
  return !rings.some(ring=>ring.some(([x,z])=>insideRings([outer],x,z)));
}

function plantOn(f,scale){
  const metres=footprintArea(f.rings)/(scale*scale);
  if(metres<PLANT_MIN_M2||f.h/scale<PLANT_MIN_METRES||(f.rs&&f.rs!=="flat"))return [];
  const random=seeded(textSeed(f.id)),yaw=longestEdgeYaw(f.rings[0]);
  const xs=f.rings[0].map(p=>p[0]),zs=f.rings[0].map(p=>p[1]);
  const [x0,x1,z0,z1]=[Math.min(...xs),Math.max(...xs),Math.min(...zs),Math.max(...zs)];
  const count=Math.min(PLANT_MAX,Math.max(1,Math.round(metres/PLANT_M2_EACH))),units=[];
  for(let tries=0;tries<count*24&&units.length<count;tries++){
    const unit={x:x0+random()*(x1-x0),z:z0+random()*(z1-z0),yaw,base:f.h,of:f.id,
      w:(2.4+2.2*random())*scale,d:(1.8+1.4*random())*scale,h:(1.6+1.4*random())*scale};
    if(!seatedOn(f.rings,unit,PLANT_EDGE_M*scale))continue;
    if(units.some(u=>Math.hypot(u.x-unit.x,u.z-unit.z)<(Math.max(u.w,u.d)+Math.max(unit.w,unit.d))/2+.2))continue;
    units.push(unit);
  }
  return units;
}

export function roofPlant(area,hidden=new Set()){
  const {outlines,parts}=drawnSolids(area,hidden),[x0,x1,z0,z1]=area.extent;
  const within=u=>unitRing(u).every(([x,z])=>x>x0&&x<x1&&z>z0&&z<z1);
  return [...outlines,...parts].flatMap(f=>plantOn(f,area.scale)).filter(within);
}

function lampSpots(r,spacing,reach){
  const spots=[];
  let carry=spacing/2;
  for(let i=1;i<r.line.length;i++){
    const [px,pz]=r.line[i-1],[qx,qz]=r.line[i],length=Math.hypot(qx-px,qz-pz);
    if(length<1e-6)continue;
    const ux=(qx-px)/length,uz=(qz-pz)/length;
    for(;carry<length;carry+=spacing){
      for(const side of [-1,1])spots.push({x:px+ux*carry-uz*side*reach,z:pz+uz*carry+ux*side*reach,yaw:Math.atan2(uz,ux)+(side>0?Math.PI/2:-Math.PI/2)});
    }
    carry-=length;
  }
  return spots;
}

export function streetLamps(area,{heights,water,roads}){
  const scale=area.scale,spacing=LAMP_SPACING_M*scale,height=LAMP_METRES*scale,lamps=[],taken=new Map();
  const near=(x,z)=>{
    const i=Math.floor(x/spacing),j=Math.floor(z/spacing);
    for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++)for(const l of taken.get((i+a)+":"+(j+b))??[])if(Math.hypot(l.x-x,l.z-z)<spacing*.6)return true;
    return false;
  };
  for(const r of area.roads){
    if(r.t||r.b||r.w<LAMP_MIN_WIDTH_M*scale)continue;
    for(const spot of lampSpots(r,spacing,r.w/2+LAMP_SETBACK_M*scale)){
      const {x,z}=spot,clear=LAMP_CLEAR_M*scale;
      if(!insideRings([area.outline],x,z)||gridMax(heights,x-clear,x+clear,z-clear,z+clear)>0||gridAt(water,x,z)||gridAt(roads,x,z)||near(x,z))continue;
      const lamp={...spot,h:height};
      lamps.push(lamp);
      const key=Math.floor(x/spacing)+":"+Math.floor(z/spacing);
      if(!taken.has(key))taken.set(key,[]);
      taken.get(key).push(lamp);
    }
  }
  return lamps;
}

function woodsIn(area,{heights,water,roads}){
  const solid=WOOD_CLEAR.solid*area.scale,road=WOOD_CLEAR.road*area.scale;
  const open=(x,z)=>!gridAt(water,x,z)&&!gridMax(heights,x-solid,x+solid,z-solid,z+solid)&&!gridMax(roads,x-road,x+road,z-road,z+road);
  const woods=plantWoods(area,open);
  for(const t of woods)raiseBox(heights,t.x,t.z,WOOD_CROWN*t.h,t.h);
  return woods;
}

export function cityWorld(area,{hidden=new Set(),extra=[],trees=true,rail=true,furniture=true,woods=trees}={}){
  const heights=createGrid(area.extent);
  const {outlines,parts}=drawnSolids(area,hidden);
  for(const f of outlines)fillRings(heights,f.rings,f.h);
  for(const f of parts)fillRings(heights,f.rings,f.h);
  if(rail)for(const f of bankFootprints(railBanks(area)))for(const ring of f.rings)fillRings(heights,[ring],f.h);
  if(rail)for(const r of railSpans(area))for(let i=1;i<r.line.length;i++)fillStroke(heights,[r.line[i-1],r.line[i]],RAIL_HALF,Math.max(r.ys[i-1],r.ys[i]));
  const surface=rail?bankSurface(area):()=>0,flat=BANK_FLAT_M*area.scale;
  const channels=waterChannels(area),standing=quayTrees(area,channels).filter(t=>surface(t.x,t.z)<=flat);
  if(trees)for(const t of standing)fillSquare(heights,t.x,t.z,TREE_RADIUS,t.h);
  if(trees)for(const r of area.rows??[])if(r.k==="hedge")fillStroke(heights,r.line,HEDGE_HALF_M*area.scale,r.h);
  if(rail)for(const r of elevatedRail(area))for(let i=1;i<r.line.length;i++)fillStroke(heights,[r.line[i-1],r.line[i]],RAIL_HALF,Math.max(r.ys[i-1],r.ys[i])+TRAIN_METRES*area.scale);
  for(const s of extra)fillRings(heights,s.rings,s.h);
  const water=createGrid(area.extent,GRID_CELL,Uint8Array);
  for(const w of area.water)fillRings(water,w.rings,1);
  const roads=createGrid(area.extent,GRID_CELL,Uint8Array);
  for(const r of area.roads)if(!r.t)fillStroke(roads,r.line,Math.max(r.w/2,.5),1);
  const planted=trees&&woods?woodsIn({...area,trees:standing},{heights,water,roads}):[];
  const plant=furniture?roofPlant(area,hidden):[];
  const lamps=furniture?streetLamps(area,{heights,water,roads}):[];
  for(const u of plant)fillRings(heights,[unitRing(u)],u.base+u.h);
  for(const l of lamps)fillSquare(heights,l.x,l.z,LAMP_CLEAR_M*area.scale,l.h);
  const sunk=createGrid(area.extent,GRID_CELL,Uint8Array);
  for(const system of channels)for(const i of system.water)fillRings(sunk,area.water[i].rings,1);
  return {heights,water,roads,plant,lamps,woods:planted,trees:standing,channels,sunk,solids:gridBoxes(heights),tallest:tallestIn(heights)};
}

function quayTrees(area,channels){
  if(!channels.length)return area.trees;
  const surface=waterSurface(area,channels),rings=channels.flatMap(s=>s.water.flatMap(i=>area.water[i].rings));
  const land=(x,z)=>surface(x,z)===null;
  return area.trees.map(t=>{
    if(!((surface(t.x,t.z)??0)<0))return t;
    const at=quaySpot(rings,land,[t.x,t.z],TREE_SETBACK_M*area.scale);
    return at?{...t,x:at[0],z:at[1],from:[t.x,t.z]}:t;
  });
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

export function denseCore(area){
  const {outlines,parts}=drawnSolids(area,new Set()),volume=new Map();
  const cellOf=v=>Math.floor(v/CORE_CELL);
  for(const f of [...outlines,...parts]){
    const [cx,cz]=centroid(f.rings[0]),key=cellOf(cx)+":"+cellOf(cz);
    volume.set(key,(volume.get(key)??0)+footprintArea(f.rings)*(f.h-f.mh));
  }
  const [x0,x1,z0,z1]=area.extent;
  let best={total:-1,at:[0,0]};
  for(let i=cellOf(x0);i<=cellOf(x1);i++)for(let j=cellOf(z0);j<=cellOf(z1);j++){
    const at=[(i+.5)*CORE_CELL,(j+.5)*CORE_CELL];
    if(!insideRings([area.outline],...at))continue;
    let total=0;
    for(let a=-CORE_REACH;a<=CORE_REACH;a++)for(let b=-CORE_REACH;b<=CORE_REACH;b++)if(a*a+b*b<=CORE_REACH*CORE_REACH)total+=volume.get((i+a)+":"+(j+b))??0;
    if(total>best.total)best={total,at};
  }
  return best.at;
}

function homeOf(area,world){
  const core=denseCore(area);
  const near=CORE_HOME.reduce((found,[clear,reach,roads])=>found??openGround(area,world,core,clear,reach,{roads}),null);
  const home=near??openGround(area,world,[0,0],HOME_CLEAR,260)??openGround(area,world,[0,0],HOME_CLEAR,400,{roads:false});
  if(!home)throw Error("No open ground for the fleet in "+area.name);
  return home;
}

function sightBlocked(world,[cx,cz],y,[hx,hz]){
  let blocked=0;
  for(let k=1;k<VIEW_SAMPLES;k++){
    const t=k/VIEW_SAMPLES;
    if(gridAt(world.heights,cx+(hx-cx)*t,cz+(hz-cz)*t)>y*(1-t))blocked++;
  }
  return blocked/VIEW_SAMPLES;
}

function skylineBehind(area,world,[hx,hz],azimuth){
  let total=0;
  for(const turn of VIEW_FAN)for(let d=VIEW_NEAR;d<=VIEW_FAR;d+=VIEW_STEP){
    const a=azimuth+Math.PI+turn;
    total+=Math.min(VIEW_TOWER_CAP,gridAt(world.heights,hx+Math.sin(a)*d,hz+Math.cos(a)*d));
  }
  for(const l of area.landmarks){
    if(!l.wd||l.k==="artwork")continue;
    const dx=l.x-hx,dz=l.z-hz,d=Math.hypot(dx,dz);
    const off=Math.abs(Math.atan2(Math.sin(Math.atan2(dx,dz)-azimuth-Math.PI),Math.cos(Math.atan2(dx,dz)-azimuth-Math.PI)));
    if(d<=VIEW_FAR*1.3&&off<=VIEW_FAN.at(-1)+.1)total+=VIEW_LANDMARK;
  }
  return total;
}

export function openingView(area,world,home){
  const elevation=VIEW_ELEVATION,distance=VIEW_DISTANCE,flat=distance*Math.cos(elevation),y=distance*Math.sin(elevation);
  const [x0,x1,z0,z1]=area.extent;
  let best=null;
  for(let k=0;k<VIEW_TURNS;k++){
    const azimuth=2*Math.PI*k/VIEW_TURNS,cx=home[0]+Math.sin(azimuth)*flat,cz=home[1]+Math.cos(azimuth)*flat;
    if(cx<x0||cx>x1||cz<z0||cz>z1)continue;
    if(gridMax(world.heights,cx-3,cx+3,cz-3,cz+3)>=y-3||sightBlocked(world,[cx,cz],y,home)>VIEW_BLOCKED)continue;
    const score=skylineBehind(area,world,home,azimuth);
    if(!best||score>best.score)best={azimuth,score};
  }
  return {azimuth:best?.azimuth??VIEW_FALLBACK,elevation,distance};
}

function ringSpots(area,world,home,turn,random,roads){
  const spots=[];
  for(let k=0;k<6;k++){
    for(let attempt=0;attempt<12&&spots.length===k;attempt++){
      const a=turn+k*Math.PI/3+(random()-.5)*.7,d=20+attempt*10+random()*12;
      const spot=openGround(area,world,[home[0]+Math.cos(a)*d,home[1]+Math.sin(a)*d],PAD_CLEAR,22,{roads});
      if(spot&&gap(spot,home)>8&&spots.every(s=>gap(s,spot)>6))spots.push(spot);
    }
  }
  return spots;
}

function padSpots(area,world,home,random){
  const turn=random()*Math.PI*2;
  for(const roads of [true,false]){
    const spots=ringSpots(area,world,home,turn,random,roads);
    if(spots.length===6)return spots;
  }
  throw Error("Not enough open ground for six parcel stations in "+area.name);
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

function mappedRequest(city,area,named,population){
  return {kind:"city",size:"mapped",seed:textSeed(city.slug+"/"+area),label:city.name,profile:{},
    population:population?.([city.name,...(city.aliases??[])],city.center[0])??null,
    city:{slug:city.slug,area,name:city.name,areaName:city.areas?.[area]?.name??"",named}};
}

export function cityRequest(cities,raw,named=null,population=null){
  const text=requestText(raw);
  if(!text||!Array.isArray(cities))return null;
  for(const city of cities){
    const area=areaMatch(cities,city,text);
    if(area>=0)return mappedRequest(city,area,true,population);
  }
  if(named?.kind!=="city"||typeof named.label!=="string")return null;
  const name=bare(named.label.split(",")[0]),band=named.profile?.latitude;
  const city=cities.find(c=>cityNames(c).includes(name)&&(!Number.isFinite(band)||Math.abs(c.center[0]-band)<=3));
  return city?mappedRequest(city,0,false,population):null;
}

const NO_WINDOWS=new Set(["roof","column","garage","garages","parking","greenhouse","hut","shed","carport","storage_tank","silo","tank","ruins","bridge","service","kiosk"]);
const GLAZING={glass:.9,metal:.68,steel:.68,concrete:.52,cement_block:.4,brick:.42,masonry:.4,stone:.36,limestone:.36,sandstone:.36,marble:.36,granite:.36,plaster:.44,plastered:.44,wood:.4};
const KIND_FACADE={office:[3.9,1.6,.66],commercial:[3.8,1.8,.6],retail:[4.2,2.4,.55],hotel:[3.2,2,.5],
  apartments:[3,2.4,.46],residential:[3,2.4,.46],house:[2.9,2.8,.34],detached:[2.9,2.8,.34],terrace:[3,2.3,.4],
  school:[3.8,2.4,.5],college:[3.8,2.2,.5],university:[3.8,2.2,.5],hospital:[3.8,2,.52],public:[4,2.4,.45],government:[4,2.4,.42],
  civic:[4,2.4,.45],church:[6,3.2,.28],cathedral:[6,3.2,.28],temple:[6,3.2,.28],train_station:[5,3,.5],industrial:[5,4,.3],warehouse:[5.5,4.5,.24]};
const SHOPFRONT_PLACES=new Set(["shop","restaurant","cafe","fast_food","pharmacy"]);
const FLOOR_RANGE=[2.6,7];

function heightBandFacade(metres){
  if(metres>60)return [3.8,1.7,.62];
  if(metres>20)return [3.4,2,.5];
  return [3.1,2.3,.44];
}

export const FACADE_STYLES=["plaster","brick","stone","concrete","glass","metal"];
const MATERIAL_STYLE={plaster:"plaster",plastered:"plaster",render:"plaster",wood:"plaster",brick:"brick",masonry:"stone",stone:"stone",limestone:"stone",
  sandstone:"stone",marble:"stone",granite:"stone",concrete:"concrete",cement_block:"concrete",glass:"glass",metal:"metal",steel:"metal",aluminium:"metal"};
const KIND_STYLE={church:"stone",cathedral:"stone",temple:"stone",government:"stone",civic:"stone",public:"stone",train_station:"stone",
  house:["brick","brick","plaster"],detached:["brick","plaster"],terrace:["brick","brick","plaster"],residential:["brick","brick","plaster","concrete"],
  apartments:["brick","concrete","plaster","brick"],industrial:["brick","metal","concrete"],warehouse:["brick","metal","concrete"]};
const HEIGHT_STYLE=[[150,["glass","glass","glass","glass","concrete","stone","metal"]],[60,["glass","glass","concrete","concrete","stone","stone","brick","metal"]],
  [20,["concrete","stone","stone","brick","brick","glass","plaster"]],[0,["brick","brick","brick","plaster","plaster","stone","concrete"]]];

const KIND_STYLE_LIMIT=60;

export function facadeStyle(b,scale){
  if(MATERIAL_STYLE[b.m])return MATERIAL_STYLE[b.m];
  const seed=textSeed(b.id+":style");
  const kind=KIND_STYLE[b.k],metres=b.h/scale;
  if(typeof kind==="string")return kind;
  const choices=kind&&metres<=KIND_STYLE_LIMIT?kind:HEIGHT_STYLE.find(([floor])=>metres>floor)[1];
  return choices[seed%choices.length];
}

export function facadeOf(b,scale,storefront,styled=false){
  const mark=(textSeed(b.id)%997)/997+(storefront?1:0)+(styled?2*FACADE_STYLES.indexOf(facadeStyle(b,scale)):0);
  const tall=b.h/scale;
  if(NO_WINDOWS.has(b.k)||tall-(b.mh??0)/scale<2.2)return [3,2,0,mark];
  const [kindFloor,kindBay,kindGlass]=KIND_FACADE[b.k]??heightBandFacade(tall);
  const floor=b.lv>0?Math.min(FLOOR_RANGE[1],Math.max(FLOOR_RANGE[0],Math.round(tall/b.lv*100)/100)):kindFloor;
  const glass=GLAZING[b.m]??kindGlass;
  const bay=b.m==="glass"?1.5:kindBay;
  return [floor,bay,glass,mark];
}

export function storefronts(area){
  const cell=16,buckets=new Map(),found=new Set();
  for(const p of area.places){
    if(!SHOPFRONT_PLACES.has(p.c))continue;
    const key=Math.floor(p.x/cell)+":"+Math.floor(p.z/cell);
    if(!buckets.has(key))buckets.set(key,[]);
    buckets.get(key).push(p);
  }
  for(const b of area.buildings){
    const [x0,x1,z0,z1]=boundsOf(b.rings[0]);
    for(let i=Math.floor(x0/cell);i<=Math.floor(x1/cell)&&!found.has(b.id);i++)for(let j=Math.floor(z0/cell);j<=Math.floor(z1/cell);j++){
      if((buckets.get(i+":"+j)??[]).some(p=>insideRings(b.rings,p.x,p.z))){found.add(b.id);break;}
    }
  }
  return found;
}

const JOIN=.25,JOIN_CELL=4;
const vertexKey=([x,z])=>x+":"+z;

function wayEdges(way,pieces,kind,nodeAt){
  return pieces.map(({points,y,grade,rise,slope})=>({kind,from:nodeAt(points[0]),to:nodeAt(points.at(-1)),points,length:lineLength(points),
    id:way.id,class:way.c,width:way.w,name:way.n??way.ne??null,oneway:way.o===1,bridge:way.b===1,tunnel:way.t===1,layer:way.l??0,deck:way.y??0,
    y,grade,rise,slope}));
}

function lineLength(points){
  let total=0;
  for(let i=1;i<points.length;i++)total+=Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]);
  return total;
}

function vertexUses(lines){
  const uses=new Map();
  for(const line of lines)for(const p of line)uses.set(vertexKey(p),(uses.get(vertexKey(p))??0)+1);
  return uses;
}

function segmentCells(lines){
  const cells=new Map(),cellOf=v=>Math.floor(v/JOIN_CELL);
  lines.forEach((line,w)=>{
    for(let k=1;k<line.length;k++){
      const [[px,pz],[qx,qz]]=[line[k-1],line[k]];
      for(let i=cellOf(Math.min(px,qx));i<=cellOf(Math.max(px,qx));i++)for(let j=cellOf(Math.min(pz,qz));j<=cellOf(Math.max(pz,qz));j++){
        const key=i+":"+j;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push([w,k]);
      }
    }
  });
  return cells;
}

function projection(line,k,[x,z]){
  const [px,pz]=line[k-1],[qx,qz]=line[k],dx=qx-px,dz=qz-pz,span=dx*dx+dz*dz;
  const t=span?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/span)):0;
  return {t,gap:Math.hypot(px+t*dx-x,pz+t*dz-z)};
}

function nearestSegment(lines,cells,own,at,point){
  let best=null;
  const i=Math.floor(point[0]/JOIN_CELL),j=Math.floor(point[1]/JOIN_CELL);
  const touching=at?lines[own].length-1:1;
  for(let di=-1;di<=1;di++)for(let dj=-1;dj<=1;dj++)for(const [w,k] of cells.get((i+di)+":"+(j+dj))??[]){
    if(w===own&&k===touching)continue;
    const hit=projection(lines[w],k,point);
    if(hit.gap<JOIN&&(!best||hit.gap<best.gap))best={w,k,...hit};
  }
  return best;
}

function joinPass(lines){
  const uses=vertexUses(lines),cells=segmentCells(lines),inserts=lines.map(()=>[]);
  let joined=0;
  const move=(line,at,to)=>{
    uses.set(vertexKey(line[at]),uses.get(vertexKey(line[at]))-1);
    line[at]=to;
    uses.set(vertexKey(to),(uses.get(vertexKey(to))??0)+1);
  };
  lines.forEach((line,w)=>{
    for(const at of [0,line.length-1]){
      if(uses.get(vertexKey(line[at]))>1)continue;
      const hit=nearestSegment(lines,cells,w,at,line[at]);
      if(!hit)continue;
      joined++;
      const other=lines[hit.w],vertex=[other[hit.k-1],other[hit.k]].find(v=>Math.hypot(v[0]-line[at][0],v[1]-line[at][1])<JOIN);
      if(vertex){move(line,at,vertex);continue;}
      inserts[hit.w].push([hit.k,hit.t,line[at]]);
      uses.set(vertexKey(line[at]),2);
    }
  });
  inserts.forEach((list,w)=>{
    for(const [k,,point] of list.sort((a,b)=>b[0]-a[0]||b[1]-a[1]))lines[w].splice(k,0,point);
  });
  return joined;
}

const JOIN_PASSES=3;

function joinStrays(lines){
  for(let pass=0;pass<JOIN_PASSES&&joinPass(lines);pass++);
  return lines;
}

const CROSS_GAP=.01,LIMITED_ACCESS=new Set(["motorway","motorway_link"]);

function atGrade(a,b){
  if(a.b||a.t||b.b||b.t||LIMITED_ACCESS.has(a.c)||LIMITED_ACCESS.has(b.c))return false;
  return (a.l??0)===(b.l??0)&&(a.y??0)===(b.y??0);
}

function crossing(p1,p2,q1,q2){
  const rx=p2[0]-p1[0],rz=p2[1]-p1[1],sx=q2[0]-q1[0],sz=q2[1]-q1[1],d=rx*sz-rz*sx;
  if(!d)return null;
  const ox=q1[0]-p1[0],oz=q1[1]-p1[1],t=(ox*sz-oz*sx)/d,u=(ox*rz-oz*rx)/d;
  const along=Math.hypot(rx,rz),across=Math.hypot(sx,sz);
  if(t*along<-CROSS_GAP||(1-t)*along<-CROSS_GAP||u*across<-CROSS_GAP||(1-u)*across<-CROSS_GAP)return null;
  const endOf=(f,length,a,b)=>f*length<CROSS_GAP?a:(1-f)*length<CROSS_GAP?b:null;
  return {t,u,point:[p1[0]+t*rx,p1[1]+t*rz],mine:endOf(t,along,p1,p2),theirs:endOf(u,across,q1,q2)};
}

function crossingPairs(lines,roads){
  const cells=segmentCells(lines.slice(0,roads)),seen=new Set(),pairs=[];
  for(const list of cells.values())for(let a=0;a<list.length;a++)for(let b=a+1;b<list.length;b++){
    const [first,second]=[list[a],list[b]].sort((x,y)=>x[0]-y[0]||x[1]-y[1]),key=first.join(":")+"|"+second.join(":");
    if(first[0]===second[0]||seen.has(key))continue;
    seen.add(key);
    pairs.push([first,second]);
  }
  return pairs;
}

function crossStreets(lines,ways){
  const roads=ways.filter(([,kind])=>kind==="road").length,inserts=lines.map(()=>new Map());
  const add=(w,k,t,point)=>inserts[w].set(vertexKey(point),[k,t,point]);
  for(const [[w,k],[v,n]] of crossingPairs(lines,roads)){
    if(!atGrade(ways[w][0],ways[v][0]))continue;
    const hit=crossing(lines[w][k-1],lines[w][k],lines[v][n-1],lines[v][n]);
    if(!hit||(hit.mine&&hit.theirs))continue;
    const point=hit.mine??hit.theirs??hit.point;
    if(!hit.mine)add(w,k,hit.t,point);
    if(!hit.theirs)add(v,n,hit.u,point);
  }
  inserts.forEach((found,w)=>{
    for(const [k,,point] of [...found.values()].sort((a,b)=>b[0]-a[0]||b[1]-a[1]))lines[w].splice(k,0,point);
  });
  return lines;
}

const NOTICE_LENGTH=60;
const GENERATED_HINT="Try a city such as Chicago or Tokyo, or a coast, canyon or forest camp.";

export function unmappedNotice(text){
  const name=String(text??"").replace(/\s+/g," ").trim();
  if(!name)return "This is a generated site. "+GENERATED_HINT;
  const shown=name.length>NOTICE_LENGTH?name.slice(0,NOTICE_LENGTH-1)+"…":name;
  return "No map for “"+shown+"”, so this is a generated site. "+GENERATED_HINT;
}

const levelled=new WeakMap();

function streetLevels(area){
  if(levelled.has(area))return levelled.get(area);
  const ways=[...area.roads.map(w=>[w,"road"]),...area.paths.map(w=>[w,"path"])].filter(([w])=>w.line.length>1);
  const lines=crossStreets(joinStrays(ways.map(([w])=>[...w.line])),ways);
  const reaches=line=>{const [x0,x1,z0,z1]=lineBox(line);return gridMax(area.world.sunk,x0-1,x1+1,z0-1,z1+1)>0;};
  const {pieces,flights}=levelWays(area,ways,lines,vertexUses(lines),vertexKey,reaches);
  const found={ways,pieces,flights,byWay:new Map(ways.map(([w],i)=>[w,i]))};
  levelled.set(area,found);
  return found;
}

function lineBox(line){
  const xs=line.map(p=>p[0]),zs=line.map(p=>p[1]);
  return [Math.min(...xs),Math.max(...xs),Math.min(...zs),Math.max(...zs)];
}

export function pathRuns(area,way){
  if(!area.world?.channels?.length)return [{points:way.line,y:way.line.map(()=>0),grade:"level",rise:0,slope:0}];
  const {pieces,byWay}=streetLevels(area),list=pieces[byWay.get(way)]??[];
  return list.reduce((out,piece)=>{
    const last=out.at(-1);
    if(last&&last.grade==="level"&&piece.grade==="level"&&last.y[0]===piece.y[0]){
      last.points.push(...piece.points.slice(1));
      last.y.push(...piece.y.slice(1));
      return out;
    }
    out.push({...piece,points:[...piece.points],y:[...piece.y]});
    return out;
  },[]);
}

export function streetGraph(area){
  const nodes=[],index=new Map(),{ways,pieces,flights}=streetLevels(area);
  const nodeAt=([x,z])=>{
    const key=vertexKey([x,z]);
    if(!index.has(key)){index.set(key,nodes.length);nodes.push({id:nodes.length,x,z,degree:0});}
    return index.get(key);
  };
  const edges=ways.flatMap(([w,kind],i)=>wayEdges(w,pieces[i],kind,nodeAt)).map((e,i)=>({...e,edge:i}));
  for(const e of edges){
    nodes[e.from].degree++;nodes[e.to].degree++;
    nodes[e.from].y=Math.max(nodes[e.from].y??-Infinity,e.y[0]);
    nodes[e.to].y=Math.max(nodes[e.to].y??-Infinity,e.y.at(-1));
  }
  for(const [key,rise] of flights)if(index.has(key))nodes[index.get(key)].flight=rise;
  return {nodes,edges,join:JOIN,levels:area.rail?.length?railLevels(area):[]};
}

export function carriedStreets(graph,city){
  if(!city.world?.channels?.length||!city.waterAt)return graph;
  return keepEdges(graph,e=>!(e.tunnel&&overSunk(e.points,city)));
}

function overSunk(points,city){
  const xs=points.map(p=>p[0]),zs=points.map(p=>p[1]);
  if(!(gridMax(city.world.sunk,Math.min(...xs)-1,Math.max(...xs)+1,Math.min(...zs)-1,Math.max(...zs)+1)>0))return false;
  return points.slice(1).some((q,i)=>sunkAlong(points[i],q,city));
}

function sunkAlong([ax,az],[bx,bz],city){
  const n=SUNK_SAMPLES*Math.max(1,Math.ceil(Math.hypot(bx-ax,bz-az)/(SUNK_STEP*SUNK_SAMPLES)));
  for(let k=0;k<=n;k++)if((city.waterAt(ax+(bx-ax)*k/n,az+(bz-az)*k/n)??0)<0)return true;
  return false;
}

export function streetLevelOf(graph){
  const kept=keepEdges(graph,e=>e.y.every(v=>v===0));
  return {...kept,nodes:kept.nodes.map(n=>({id:n.id,x:n.x,z:n.z,degree:n.degree,y:0}))};
}

function keepEdges(graph,keep){
  const nodes=[],renumber=new Map();
  const nodeOf=i=>{
    if(!renumber.has(i)){renumber.set(i,nodes.length);nodes.push({...graph.nodes[i],id:nodes.length,degree:0});}
    return renumber.get(i);
  };
  const edges=graph.edges.filter(keep).map((e,i)=>({...e,from:nodeOf(e.from),to:nodeOf(e.to),edge:i}));
  for(const e of edges){nodes[e.from].degree++;nodes[e.to].degree++;}
  return {...graph,nodes,edges};
}

export function citySite(layer,{area:index=0,seed=textSeed(layer.slug),label,manifest,attach={}}={}){
  const area=cityArea(layer,index);
  const {placed,hidden}=placeLandmarks(area,manifest);
  const world=cityWorld(area,{hidden,extra:placed.flatMap(p=>p.solids)});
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
  const surface=waterSurface(area,world.channels),near=WATER_MARGIN;
  const waterAt=(x,z)=>gridMax(world.water,x-near,x+near,z-near,z+near)>0?surface(x,z):null;
  const walkAt=(x,z)=>Math.min(0,(waterAt(x,z)??0)+WALK_RISE*area.scale);
  const view=openingView(area,world,home);
  Object.defineProperty(site,"city",{value:Object.freeze({...area,trees:world.trees,world,roofAt,waterAt,walkAt,solids:world.solids,view,placed,hidden,...attach}),enumerable:false});
  return site;
}

const LOOKUP_CELL=16;
const FLEET_WORDS=/^(?:(?:go |fly |return )?home|return)$|^(?:stop|resume|hold|halt|survey|patrol|find|search|monitor|land|take off|up|down|left|right|climb|descend)\b/;
const DENSE_SCRIPT=/[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const WEAK_KINDS=new Set(["address","shop","restaurant","cafe","fast_food","pharmacy","office","hotel"]);
const GO_WORDS=/^(?:please )?(?:(?:fly|go|head|move|send (?:the )?(?:fleet|drones?))(?: over)? to|take (?:me|us) to|show me|visit|inspect|check out|check|look at|fly over|over|to) /;
const KIND_LABEL=k=>k&&k!=="yes"?k.replaceAll("_"," "):"building";

function centroidOf(ring){
  const [sx,sz]=ring.reduce(([a,b],[x,z])=>[a+x,b+z],[0,0]);
  return [sx/ring.length,sz/ring.length];
}

function bucketed(){
  const cells=new Map();
  const add=(item,x0,x1,z0,z1)=>{
    for(let i=Math.floor(x0/LOOKUP_CELL);i<=Math.floor(x1/LOOKUP_CELL);i++)for(let j=Math.floor(z0/LOOKUP_CELL);j<=Math.floor(z1/LOOKUP_CELL);j++){
      const key=i+":"+j;
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(item);
    }
  };
  const near=(x,z)=>cells.get(Math.floor(x/LOOKUP_CELL)+":"+Math.floor(z/LOOKUP_CELL))??[];
  return {add,near};
}

function boundsOf(points){
  const xs=points.map(p=>p[0]),zs=points.map(p=>p[1]);
  return [Math.min(...xs),Math.max(...xs),Math.min(...zs),Math.max(...zs)];
}

function segmentGap(x,z,[ax,az],[bx,bz]){
  const dx=bx-ax,dz=bz-az,l=dx*dx+dz*dz;
  const t=l?Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/l)):0;
  return Math.hypot(ax+t*dx-x,az+t*dz-z);
}

const nameOf=f=>f.ne??f.n??null;

function spotsIndex(area,aliases){
  const spots=[],named=(kind,f,x,z,rank)=>{for(const n of new Set([f.n,f.ne].filter(Boolean)))spots.push({kind,name:n,key:bare(n),x,z,rank,known:Boolean(f.wd)});};
  for(const l of area.landmarks)named("landmark",l,l.x,l.z,0);
  for(const b of area.buildings)named("building",b,...centroidOf(b.rings[0]),1);
  for(const p of area.places)if(p.c!=="address")named(p.c,p,p.x,p.z,2);
  for(const g of area.green)named("park",g,...centroidOf(g.rings[0]),3);
  for(const s of area.surfaces)named(s.k,s,...centroidOf(s.rings[0]),3);
  for(const w of area.water)named("water",w,...centroidOf(w.rings[0]),4);
  for(const r of area.roads)named("street",r,...r.line[r.line.length>>1],5);
  for(const p of area.places)if(p.c==="address"&&p.a)spots.push({kind:"address",name:p.n??p.a,key:bare(p.n??p.a),x:p.x,z:p.z,rank:6});
  for(const {name,lat,lon} of aliases){
    const [x,z]=area.frame.fromLatLon(lat,lon);
    spots.push({kind:"landmark",name,key:bare(name),x,z,rank:0,known:true});
  }
  return spots;
}

const HEIGHT_SOURCE={tag:"tagged height",levels:"height from levels",parts:"height of its tallest part",outline:"height of its outline",estimate:"estimated height"};
const VAGUE_WORD_USES=3,OPEN_KINDS=new Set(["landmark","water","park","plaza","street"]);

function wordCounts(spots){
  const counts=new Map();
  for(const key of new Set(spots.map(s=>s.key)))for(const word of new Set(key.split(" ")))counts.set(word,(counts.get(word)??0)+1);
  return counts;
}

export function placeQuery(text){
  const raw=plain(text);
  if(!raw||FLEET_WORDS.test(raw))return "";
  return raw.replace(GO_WORDS,"").replace(/^(?:the|a|an) /,"").trim();
}

const STREET_SCORE=2.5;
const STREET_WORDS=/ (street|avenue|drive|road|boulevard|parkway|lane|way|court|place|row|wacker|st|ave|blvd|rd)$/;

function matchScore(s,query,words,streetLike){
  if(s.key===query)return 3;
  if(streetLike&&s.kind==="street"&&words.every(w=>s.key.split(" ").includes(w)))return STREET_SCORE;
  if(query.length>=4&&s.key.startsWith(query+" "))return 2;
  if(query.length>=5&&words.every(w=>s.key.split(" ").includes(w)))return 1;
  return 0;
}

export function cityLookup(area,{aliases=[]}={}){
  const index=bucketed(),byId=Map.groupBy(area.buildings,b=>b.id),landmarkOf=new Map(),partsOf=Map.groupBy(area.parts.filter(p=>p.of),p=>p.of);
  for(const l of area.landmarks)if(l.b&&!landmarkOf.has(l.b))landmarkOf.set(l.b,l);
  const put=(kind,f,points)=>index.add({kind,f},...boundsOf(points));
  for(const b of area.buildings)put("building",b,b.rings[0]);
  for(const p of area.parts)put("part",p,p.rings[0]);
  for(const w of area.water)put("water",w,w.rings[0]);
  for(const g of area.green)put("park",g,g.rings[0]);
  for(const s of area.surfaces)put(s.k,s,s.rings[0]);
  for(const r of area.roads)if(!r.t)for(let i=1;i<r.line.length;i++){
    const [x0,x1,z0,z1]=boundsOf([r.line[i-1],r.line[i]]),pad=r.w/2+.5;
    index.add({kind:"street",f:r,i},x0-pad,x1+pad,z0-pad,z1+pad);
  }
  for(const p of area.places)if(p.a||p.c==="address")index.add({kind:"address",f:p},p.x,p.x,p.z,p.z);
  const spots=spotsIndex(area,aliases),wordUse=wordCounts(spots);

  function addressIn(f){
    const [x0,x1,z0,z1]=boundsOf(f.rings[0]);
    for(let i=Math.floor(x0/LOOKUP_CELL);i<=Math.floor(x1/LOOKUP_CELL);i++)for(let j=Math.floor(z0/LOOKUP_CELL);j<=Math.floor(z1/LOOKUP_CELL);j++){
      for(const e of index.near(i*LOOKUP_CELL,j*LOOKUP_CELL))if(e.kind==="address"&&insideRings(f.rings,e.f.x,e.f.z))return e.f.a??e.f.n;
    }
    return null;
  }

  function outlineFor(f,x,z){
    if(!f.of)return f;
    return byId.get(f.of)?.find(b=>insideRings(b.rings,x,z))??byId.get(f.of)?.[0]??f;
  }

  function card(f,x,z){
    const outline=outlineFor(f,x,z),scale=area.scale;
    const [cx,cz]=centroidOf(outline.rings[0]);
    const {height,tip,levels}=heightOf(outline);
    const name=nameOf(outline)??nameOf(f)??nameOf(landmarkOf.get(outline.id)??{})??addressIn(outline)??KIND_LABEL(outline.k);
    const tags=[KIND_LABEL(outline.k),Math.round(height.h/scale)+" m "+(HEIGHT_SOURCE[height.hs]??"height"),
      tip.h>height.h+1e-6?Math.round(tip.h/scale)+" m to the top":null,levels?levels+" levels":null,
      outline.m?outline.m.replaceAll("_"," "):null,outline.rs?outline.rs+" roof":null,outline.c?outline.c+" walls":null].filter(Boolean);
    return {kind:"building",id:outline.id,name,label:name,models:[],source:"OpenStreetMap",materials:tags,box:[cx,cz,0,0,tip.h],x:cx,z:cz};
  }

  function heightOf(outline){
    const parts=partsOf.get(outline.id)??[];
    const tip=parts.reduce((best,p)=>p.h>best.h?p:best,outline);
    const height=outline.hs==="tag"||tip===outline?outline:tip;
    const levels=Math.max(outline.lv??0,...parts.map(p=>p.lv??0));
    return {height,tip,levels};
  }

  function at(x,z){
    const here=index.near(x,z);
    const solids=here.filter(e=>(e.kind==="building"||e.kind==="part")&&insideRings(e.f.rings,x,z)).sort((a,b)=>b.f.h-a.f.h);
    if(solids.length)return card(solids[0].f,x,z);
    const inside=kind=>here.find(e=>e.kind===kind&&insideRings(e.f.rings,x,z));
    const water=inside("water");
    if(water)return {kind:"water",name:nameOf(water.f)??"water",x,z,id:water.f.id};
    const street=here.filter(e=>e.kind==="street").map(e=>({e,gap:segmentGap(x,z,e.f.line[e.i-1],e.f.line[e.i])}))
      .filter(({e,gap})=>gap<=e.f.w/2+.25).sort((a,b)=>a.gap-b.gap)[0];
    if(street)return {kind:"street",name:nameOf(street.e.f)??KIND_LABEL(street.e.f.c)+" road",x,z,id:street.e.f.id};
    const surface=here.find(e=>["plaza","pier","bridge"].includes(e.kind)&&insideRings(e.f.rings,x,z));
    if(surface)return {kind:surface.kind,name:nameOf(surface.f)??surface.kind,x,z,id:surface.f.id};
    const park=inside("park");
    if(park)return {kind:"park",name:nameOf(park.f)??KIND_LABEL(park.f.k),x,z,id:park.f.id};
    return {kind:"ground",name:area.area,x,z,id:null};
  }

  function claim(spot,request){
    if(!spot||!request)return spot;
    if(request.city?.named)return null;
    if(request.city?.slug===area.slug)return spot;
    const keyword=!request.city&&typeof request.label!=="string";
    return spot.specific&&(spot.words>1||!keyword)?spot:null;
  }

  function place(text,near=null,request=null){
    return claim(bestSpot(text,near),request);
  }

  function bestSpot(text,near){
    const query=placeQuery(text);
    if([...query].length<(DENSE_SCRIPT.test(query)?2:3))return null;
    const words=query.split(" "),streetLike=STREET_WORDS.test(" "+query);
    const score=s=>matchScore(s,query,words,streetLike);
    let best=null,bestScore=0;
    const gap=s=>near?Math.hypot(s.x-near.x,s.z-near.z):0;
    for(const s of spots){
      const v=score(s);
      if(!v||v<bestScore)continue;
      if(v>bestScore||s.rank<best.rank||(s.rank===best.rank&&gap(s)<gap(best))){best=s;bestScore=v;}
    }
    if(!best)return null;
    const exact=bestScore===3,strong=!WEAK_KINDS.has(best.kind);
    if(!exact&&!strong)return null;
    if(!exact&&words.length===1&&(!OPEN_KINDS.has(best.kind)||(wordUse.get(query)??0)>VAGUE_WORD_USES))return null;
    const specific=strong&&(exact||bestScore===STREET_SCORE);
    return {name:best.name,kind:best.kind,x:best.x,z:best.z,exact,strong,specific,words:words.length};
  }

  function examples(near={x:0,z:0},count=3){
    const gap=s=>Math.hypot(s.x-near.x,s.z-near.z);
    const tower=spots.filter(s=>s.kind==="building"&&byId.get(area.buildings.find(b=>nameOf(b)===s.name)?.id)).sort((a,b)=>gap(a)-gap(b));
    const tallest=area.buildings.filter(b=>nameOf(b)).sort((a,b)=>b.h-a.h)[0];
    const sight=spots.filter(s=>s.kind==="landmark"&&s.known&&s.name.split(" ").length<=3).sort((a,b)=>gap(a)-gap(b))[0];
    const park=spots.filter(s=>s.kind==="park").sort((a,b)=>gap(a)-gap(b))[0];
    return [...new Set([tallest&&nameOf(tallest),sight?.name,park?.name,tower[0]?.name].filter(Boolean))].slice(0,count);
  }

  function groundAt(x,z){
    const here=index.near(x,z),under=kind=>here.some(e=>e.kind===kind&&insideRings(e.f.rings,x,z));
    if(under("building")||under("part"))return "building";
    if(under("water"))return "water";
    if(here.some(e=>e.kind==="street"&&segmentGap(x,z,e.f.line[e.i-1],e.f.line[e.i])<=e.f.w/2+.25))return "paved";
    if(here.some(e=>["plaza","pier","bridge"].includes(e.kind)&&insideRings(e.f.rings,x,z)))return "paved";
    return under("park")?"park":"paved";
  }

  return {at,groundAt,place,card,examples};
}
