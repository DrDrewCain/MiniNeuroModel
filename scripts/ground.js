import {drawnSolids,streetGraph,railPillars,insideRings,railYields} from "./city_layer.js";
import {cityLife,signalLight,LIFE_CLASSES} from "./city_life.js";
import {cityMotion,motionLayer,stationRiders,railLanes} from "./city_motion.js";
import {actorKit,actorMaterial,CAR,CLOTHES,LIGHT} from "./field_detail.js";
import {PEOPLE_KINDS,PEOPLE_PARTS,peopleLayer} from "./people.js";

export const GROUND_WALKERS=Object.freeze({
  g1_courier:Object.freeze({model:"g1_courier",A:18,K:55,B:0,hip:.6896,Lt:.3366,Ls:.300,a:.053,heel:-.0666,toe:.1426,stride:.79,pace:.7,walk:Object.freeze([.62,1.084,.25])}),
  unitree_g1:Object.freeze({model:"unitree_g1",A:18,K:55,B:12,hip:.6896,Lt:.3366,Ls:.300,a:.053,heel:-.0666,toe:.1426,stride:.79,pace:.7,walk:Object.freeze([.62,1.084,.19])})
});

export const GROUND_KINDS=Object.freeze({
  rover:Object.freeze({kind:"rover",title:"Delivery rover",noun:"rover",prefix:"R",model:"delivery_rover",lid:"delivery_rover_lid",dock:"delivery_rover_dock",ways:null,
    speed:1.8,payload:10,range:6000,whPerKm:25,load:6,unload:6,reserve:12,eye:.62,half:.4,inset:.6,gait:"wheels",turn:2.6,
    avoid:Object.freeze(["steps","motorway","motorway_link","trunk","trunk_link","busway","raceway","construction","proposed"])}),
  walker:Object.freeze({kind:"walker",title:"Walker courier",noun:"walker courier",prefix:"W",model:"g1_courier",person:GROUND_WALKERS.g1_courier,lid:null,dock:"delivery_rover_dock",ways:LIFE_CLASSES.walk,
    streets:Object.freeze({open:Object.freeze(["living_street","residential","service","unclassified"]),silent:Object.freeze(["tertiary","tertiary_link","secondary","secondary_link"]),mapped:Object.freeze(["primary","primary_link"])}),
    speed:.7,payload:5,range:4000,whPerKm:75,load:5.4,unload:5.4,reserve:12,eye:1.2,half:.28,inset:.6,gait:"legs",turn:2.6,
    parcels:Object.freeze(["delivery_carton_small","delivery_food_bag"]),avoid:Object.freeze(["steps"])})
});

const modelsOf=kind=>[kind.model,kind.lid,kind.dock,...(kind.person?PEOPLE_PARTS.map(part=>kind.model+"_"+part):[])].filter(Boolean);
export const GROUND_MODELS=Object.freeze([...new Set(Object.values(GROUND_KINDS).flatMap(kind=>[...modelsOf(kind),...(kind.parcels??[])]))]);

const PAVED=new Set(["both","left","right"]);
const ABUTMENT_M=15,SAMPLE=.25,CLEAR_AHEAD=.5,HAIRPIN_M=4,HAIRPIN_COS=-.5,RAMP=2,BUCKET=8,SNAP_M=4,ROAD_COST=1.5,MITRE=2,DOCK_SPACING_M=1.8,DOCK_SIDE_M=.9,BAY_LENGTH_M=1;
const CYCLE=36,WALK=14;

function hashOf(...parts){
  let h=2166136261;
  for(const part of parts)for(const ch of String(part)){h^=ch.charCodeAt(0);h=Math.imul(h,16777619);}
  return h>>>0;
}

export function seededRandom(seed){
  let s=hashOf("ground",seed)||1;
  return ()=>{
    s^=s<<13;s>>>=0;s^=s>>>17;s^=s<<5;s>>>=0;
    return s/4294967296;
  };
}

function insideRing(ring,x,z){
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const xi=ring[i][0],zi=ring[i][1],xj=ring[j][0],zj=ring[j][1];
    if((zi>z)!==(zj>z)&&x<(xj-xi)*(z-zi)/(zj-zi)+xi)inside=!inside;
  }
  return inside;
}

function insideShape(rings,x,z){
  let inside=false;
  for(const ring of rings)if(insideRing(ring,x,z))inside=!inside;
  return inside;
}

function shapeIndex(shapes){
  const cells=new Map();
  const add=(key,item)=>{if(!cells.has(key))cells.set(key,[]);cells.get(key).push(item);};
  for(const rings of shapes){
    if(!rings?.length||!rings[0]?.length)continue;
    let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity;
    for(const ring of rings)for(const [x,z] of ring){x0=Math.min(x0,x);x1=Math.max(x1,x);z0=Math.min(z0,z);z1=Math.max(z1,z);}
    const edge=new Set(),item={rings,x0,x1,z0,z1,full:false},full={full:true};
    for(const ring of rings)for(let a=0,b=ring.length-1;a<ring.length;b=a++){
      const [ax,az]=ring[a],[bx,bz]=ring[b];
      for(let i=Math.floor(Math.min(ax,bx)/BUCKET);i<=Math.floor(Math.max(ax,bx)/BUCKET);i++)
        for(let j=Math.floor(Math.min(az,bz)/BUCKET);j<=Math.floor(Math.max(az,bz)/BUCKET);j++)edge.add(i*65536+j);
    }
    for(let i=Math.floor(x0/BUCKET);i<=Math.floor(x1/BUCKET);i++)for(let j=Math.floor(z0/BUCKET);j<=Math.floor(z1/BUCKET);j++){
      const key=i*65536+j;
      if(edge.has(key))add(key,item);
      else if(insideShape(rings,(i+.5)*BUCKET,(j+.5)*BUCKET))add(key,full);
    }
  }
  return (x,z)=>{
    for(const item of cells.get(Math.floor(x/BUCKET)*65536+Math.floor(z/BUCKET))??[]){
      if(item.full)return true;
      if(x<item.x0||x>item.x1||z<item.z0||z>item.z1)continue;
      if(insideShape(item.rings,x,z))return true;
    }
    return false;
  };
}

export const GROUND_CLEARANCE=Object.freeze({kerb:.3,headroom:2.2});

export function groundShapes(area){
  const hidden=area.hidden??new Set(),{outlines,parts}=drawnSolids(area,hidden),s=area.scale??1;
  const onDeck=(p,{rings:[ring]})=>Boolean(p.deck)&&insideRings([p.deck.ring],ring.reduce((t,q)=>t+q[0],0)/ring.length,ring.reduce((t,q)=>t+q[1],0)/ring.length);
  const standing=(area.placed??[]).flatMap(p=>p.solids.filter(o=>o.mh<GROUND_CLEARANCE.headroom*s&&o.h>GROUND_CLEARANCE.kerb*s&&!onDeck(p,o)));
  return {buildings:[...outlines,...parts].map(b=>b.rings).concat(standing.map(o=>o.rings)),water:area.water.map(w=>w.rings),posts:railPillars(area)};
}

function walkable(spec,e){
  if(!spec.ways)return true;
  if(e.foot==="no")return false;
  if(spec.ways.has(e.class))return true;
  const streets=spec.streets;
  if(!streets||e.foot==="separate")return false;
  if(streets.open.includes(e.class))return true;
  if(streets.silent.includes(e.class))return e.foot!=="none";
  if(streets.mapped.includes(e.class))return PAVED.has(e.foot);
  return false;
}

function bridgeBanks(graph,wet,scale){
  const ends=new Set(),reach=ABUTMENT_M*scale;
  for(const e of graph.edges)if(e.bridge&&!e.tunnel){ends.add(e.from);ends.add(e.to);}
  return e=>{
    if(e.bridge||e.tunnel||e.class==="pier"||e.points.length<2)return null;
    const banks=[[e.from,e.points],[e.to,e.points.slice().reverse()]].flatMap(([node,line])=>{
      if(!ends.has(node))return [];
      const run=wetRun(line,wet,reach);
      return run===null?[]:[{x:line[0][0],z:line[0][1],r:run+(e.width??0)/2}];
    });
    return banks.length?(x,z)=>banks.some(b=>Math.hypot(x-b.x,z-b.z)<=b.r):null;
  };
}

function wetRun(line,wet,reach){
  if(!wet(line[0][0],line[0][1]))return null;
  let along=0;
  for(let i=1;i<line.length;i++){
    const [px,pz]=line[i-1],[qx,qz]=line[i],l=Math.hypot(qx-px,qz-pz),steps=Math.max(1,Math.ceil(l/SAMPLE));
    for(let k=1;k<=steps;k++){
      const s=along+l*k/steps;
      if(s>reach)return null;
      if(!wet(px+(qx-px)*k/steps,pz+(qz-pz)*k/steps))return s;
    }
    along+=l;
  }
  return null;
}

function besideBridge(obstacles,bank){
  return bank?{...obstacles,wet:(x,z)=>obstacles.wet(x,z)&&!bank(x,z)}:obstacles;
}

export function groundObstacles({buildings=[],water=[],posts=[]}={}){
  return {solid:shapeIndex(buildings),wet:shapeIndex(water),post:postIndex(posts)};
}

function postIndex(posts){
  const cells=new Map();
  let widest=0;
  for(const p of posts){
    widest=Math.max(widest,p.hx,p.hz);
    const key=Math.floor(p.x/BUCKET)*65536+Math.floor(p.z/BUCKET);
    if(!cells.has(key))cells.set(key,[]);
    cells.get(key).push(p);
  }
  return (x,z,pad)=>{
    const reach=widest+pad;
    for(let i=Math.floor((x-reach)/BUCKET);i<=Math.floor((x+reach)/BUCKET);i++)for(let j=Math.floor((z-reach)/BUCKET);j<=Math.floor((z+reach)/BUCKET);j++){
      for(const p of cells.get(i*65536+j)??[])if(Math.abs(p.x-x)<p.hx+pad&&Math.abs(p.z-z)<p.hz+pad)return true;
    }
    return false;
  };
}

function lineLength(points){
  let total=0;
  for(let i=1;i<points.length;i++)total+=Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]);
  return total;
}

export function offsetLine(points,distance){
  if(!distance)return points.map(p=>[p[0],p[1]]);
  const normals=[];
  for(let i=1;i<points.length;i++){
    const dx=points[i][0]-points[i-1][0],dz=points[i][1]-points[i-1][1],l=Math.hypot(dx,dz)||1;
    normals.push([-dz/l,dx/l]);
  }
  return points.map((p,i)=>{
    const a=normals[Math.max(0,i-1)],b=normals[Math.min(normals.length-1,i)];
    let nx=a[0]+b[0],nz=a[1]+b[1];
    const l=Math.hypot(nx,nz);
    if(l<1e-9){nx=b[0];nz=b[1];}else{nx/=l;nz/=l;}
    const cos=nx*b[0]+nz*b[1],k=Math.min(MITRE,1/Math.max(1e-6,cos));
    return [p[0]+nx*distance*k,p[1]+nz*distance*k];
  });
}

function laneClear(points,obstacles,clear,allowWet){
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],l=Math.hypot(qx-px,qz-pz);
    const steps=Math.max(1,Math.ceil(l/SAMPLE)),nx=l?-(qz-pz)/l*clear:0,nz=l?(qx-px)/l*clear:0;
    for(let k=i===1?0:1;k<=steps;k++){
      const t=k/steps,x=px+(qx-px)*t,z=pz+(qz-pz)*t;
      if(obstacles.solid(x,z)||obstacles.solid(x+nx,z+nz)||obstacles.solid(x-nx,z-nz))return false;
      if(obstacles.post?.(x,z,clear+SAMPLE/2))return false;
      if(!allowWet&&obstacles.wet(x,z))return false;
    }
  }
  return true;
}

function edgeBucket(edges){
  const cells=new Map();
  edges.forEach((e,k)=>{
    let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity;
    for(const [x,z] of e.points){x0=Math.min(x0,x);x1=Math.max(x1,x);z0=Math.min(z0,z);z1=Math.max(z1,z);}
    for(let i=Math.floor(x0/BUCKET);i<=Math.floor(x1/BUCKET);i++)for(let j=Math.floor(z0/BUCKET);j<=Math.floor(z1/BUCKET);j++){
      const key=i*65536+j;
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(k);
    }
  });
  return (x,z,reach)=>{
    const found=new Set();
    for(let i=Math.floor((x-reach)/BUCKET);i<=Math.floor((x+reach)/BUCKET);i++)for(let j=Math.floor((z-reach)/BUCKET);j<=Math.floor((z+reach)/BUCKET);j++){
      for(const k of cells.get(i*65536+j)??[])found.add(k);
    }
    return found;
  };
}

function project(points,x,z){
  let best={d:Infinity,seg:0,t:0,x:points[0][0],z:points[0][1],s:0},along=0;
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz,l=Math.sqrt(l2);
    const t=l2?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0,cx=px+dx*t,cz=pz+dz*t,d=Math.hypot(x-cx,z-cz);
    if(d<best.d)best={d,seg:i-1,t,x:cx,z:cz,s:along+l*t};
    along+=l;
  }
  return best;
}

function cumulative(points){
  const cum=[0];
  for(let i=1;i<points.length;i++)cum.push(cum[i-1]+Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]));
  return cum;
}

const RAMPS=Object.freeze([[false,false],[true,false],[false,true],[true,true]]);

function rampLine(points,off,atStart,atEnd){
  const total=lineLength(points),ramp=Math.min(RAMP*off,total/2);
  const cuts=[...new Set([...(atStart?[ramp]:[]),...(atEnd?[total-ramp]:[])])].sort((a,b)=>a-b);
  const dense=[];
  let along=0;
  points.forEach((p,i)=>{
    if(i>0){
      const [px,pz]=points[i-1],l=Math.hypot(p[0]-px,p[1]-pz);
      for(const cut of cuts)if(cut>along+1e-9&&cut<along+l-1e-9){const t=(cut-along)/l;dense.push([px+(p[0]-px)*t,pz+(p[1]-pz)*t,cut]);}
      along+=l;
    }
    dense.push([p[0],p[1],along]);
  });
  const shifted=offsetLine(dense.map(p=>[p[0],p[1]]),off);
  const line=dense.map((p,i)=>{
    const f=ramp>0?Math.max(0,Math.min(1,atStart?p[2]/ramp:1,atEnd?(total-p[2])/ramp:1)):0;
    return [p[0]+(shifted[i][0]-p[0])*f,p[1]+(shifted[i][1]-p[1])*f];
  });
  const head=atStart?dense.findIndex(p=>p[2]>=ramp-1e-9):0;
  const tail=atEnd?dense.findLastIndex(p=>p[2]<=total-ramp+1e-9):dense.length-1;
  return {line,head:Math.max(0,head),tail:Math.max(0,tail)};
}

function makeEdge(source,points,from,to,kind,obstacles,spec,scale,valid=null){
  const road=kind==="road"&&source.class!=="pedestrian"&&source.class!=="living_street";
  const off=road?Math.max(0,(source.width??0)/2-spec.inset*scale):0;
  const allowWet=Boolean(source.bridge)||source.class==="pier",clear=spec.half*scale;
  const ramps=[points,points.slice().reverse()].map(line=>off?RAMPS.map(([atStart,atEnd])=>rampLine(line,off,atStart,atEnd)):null);
  const lanes=[points,points.slice().reverse()].map((line,dir)=>ramps[dir]?ramps[dir].map(r=>r.line):RAMPS.map(()=>line));
  const clearWay=dir=>ramps[dir]
    ?laneClear(ramps[dir][0].line,obstacles,clear,allowWet)
      &&laneClear(ramps[dir][1].line.slice(0,ramps[dir][1].head+1),obstacles,clear,allowWet)
      &&laneClear(ramps[dir][2].line.slice(ramps[dir][2].tail),obstacles,clear,allowWet)
    :laneClear(lanes[dir][0],obstacles,clear,allowWet);
  const ok=valid??[clearWay(0),clearWay(1)&&!(road&&source.oneway)];
  return {from,to,points,lanes,laneCum:lanes.map(set=>set.map(cumulative)),length:lineLength(points),valid:ok,kind,road,class:source.class,width:source.width??0,
    bridge:Boolean(source.bridge),layer:source.layer??0,deck:source.deck??0,name:source.name??null,source:source.edge??-1,
    cost:road?ROAD_COST:1};
}

function slicePoints(points,s0,s1){
  const out=[];
  let along=0;
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],l=Math.hypot(qx-px,qz-pz);
    const at=t=>[px+(qx-px)*t,pz+(qz-pz)*t];
    if(!out.length&&along+l>=s0)out.push(at(l?(s0-along)/l:0));
    if(out.length&&along+l>=s1){out.push(at(l?(s1-along)/l:0));break;}
    if(out.length)out.push([qx,qz]);
    along+=l;
  }
  return out.filter((p,i)=>i===0||Math.hypot(p[0]-out[i-1][0],p[1]-out[i-1][1])>1e-9);
}

export function trainCrossings(area){
  const running=new Set(railLanes(area).flatMap(lane=>lane.sources));
  return railYields(area).filter(y=>y.to===0&&running.has(y.rail)).map(y=>({street:y.street,rail:y.rail,x:y.at[0],z:y.at[1]}));
}

function crossesTrains(e,crossings){
  return crossings.some(c=>c.street===e.id&&project(e.points,c.x,c.z).d<=Math.max(e.width??0,1e-6)/2);
}

export function groundNetwork(graph,{obstacles,scale=1,kind="rover",spec=GROUND_KINDS[kind],crossings=[]}={}){
  if(!spec)throw Error("Unknown ground kind "+kind);
  const avoid=new Set(spec.avoid),clear=spec.half*scale,bank=bridgeBanks(graph,obstacles.wet,scale);
  const nodes=graph.nodes.map(n=>({x:n.x,z:n.z,source:n.id}));
  const edges=[];
  for(const e of graph.edges){
    if(e.tunnel||avoid.has(e.class)||e.points.length<2||!walkable(spec,e)||crossesTrains(e,crossings))continue;
    const edge=makeEdge(e,e.points,e.from,e.to,e.kind,besideBridge(obstacles,bank(e)),spec,scale);
    if(edge.valid[0]||edge.valid[1])edges.push(edge);
  }
  const degree=new Uint16Array(nodes.length),incident=new Int32Array(nodes.length).fill(-1);
  edges.forEach((e,k)=>{degree[e.from]++;degree[e.to]++;incident[e.from]=k;incident[e.to]=k;});
  const near=edgeBucket(edges),reach=SNAP_M*scale,cuts=new Map(),links=[];
  for(let n=0;n<nodes.length;n++){
    if(degree[n]!==1)continue;
    const {x,z}=nodes[n],own=edges[incident[n]];
    let best=null;
    for(const k of near(x,z,reach)){
      const e=edges[k];
      if(e.from===n||e.to===n||e.layer!==own.layer||e.deck!==own.deck)continue;
      const p=project(e.points,x,z);
      if(p.d<=reach&&(!best||p.d<best.d))best={...p,edge:k};
    }
    if(!best||best.d<1e-6)continue;
    if(!laneClear([[x,z],[best.x,best.z]],obstacles,clear,false))continue;
    const cut={s:best.s,x:best.x,z:best.z,from:n,node:-1};
    if(!cuts.has(best.edge))cuts.set(best.edge,[]);
    cuts.get(best.edge).push(cut);
    links.push(cut);
  }
  const split=[],ends=1e-6;
  edges.forEach((e,k)=>{
    const list=cuts.get(k);
    if(!list){split.push(e);return;}
    list.sort((a,b)=>a.s-b.s);
    const stops=[];
    for(const c of list){
      if(c.s<=ends){c.node=e.from;continue;}
      if(c.s>=e.length-ends){c.node=e.to;continue;}
      const last=stops[stops.length-1];
      if(last&&c.s-last.s<=ends){c.node=last.node;continue;}
      c.node=nodes.length;
      nodes.push({x:c.x,z:c.z,source:-1});
      stops.push(c);
    }
    let from=e.from,at=0;
    const source={class:e.class,width:e.width,bridge:e.bridge,layer:e.layer,deck:e.deck,name:e.name,edge:e.source};
    for(const stop of [...stops,{s:e.length,node:e.to}]){
      const piece=slicePoints(e.points,at,stop.s);
      if(piece.length>1)split.push(makeEdge(source,piece,from,stop.node,e.kind,obstacles,spec,scale,e.valid.slice()));
      from=stop.node;at=stop.s;
    }
  });
  for(const c of links){
    const a=nodes[c.from],b=nodes[c.node];
    split.push(makeEdge({class:"link",width:0,layer:0,deck:0,edge:-1},[[a.x,a.z],[b.x,b.z]],c.from,c.node,"path",obstacles,spec,scale,[true,true]));
  }
  return finishNetwork(nodes,split,spec,scale,obstacles);
}

function finishNetwork(nodes,edges,spec,scale,obstacles){
  const count=nodes.length,start=new Int32Array(count+1),out=[];
  edges.forEach((e,k)=>{
    if(e.valid[0])out.push([e.from,k,0,e.to]);
    if(e.valid[1])out.push([e.to,k,1,e.from]);
  });
  out.sort((a,b)=>a[0]-b[0]);
  const edgeOf=new Int32Array(out.length),dirOf=new Uint8Array(out.length),next=new Int32Array(out.length);
  out.forEach(([n,k,d,m],i)=>{start[n+1]++;edgeOf[i]=k;dirOf[i]=d;next[i]=m;});
  for(let n=0;n<count;n++)start[n+1]+=start[n];
  const parent=new Int32Array(count).map((_,i)=>i);
  const find=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;};
  for(const e of edges)parent[find(e.from)]=find(e.to);
  const component=new Int32Array(count).map((_,i)=>find(i)),sizes=new Map();
  for(const e of edges)for(const n of [e.from,e.to])sizes.set(component[n],(sizes.get(component[n])??0)+1);
  let main=-1,most=0;
  for(const [c,size] of sizes)if(size>most){main=c;most=size;}
  return {nodes,edges,spec,scale,obstacles,start,edgeOf,dirOf,next,component,main,near:edgeBucket(edges)};
}

export function nearestSpot(net,x,z,{reach=40*net.scale,component=null,paths=false}={}){
  let best=null;
  for(const k of net.near(x,z,reach)){
    const e=net.edges[k];
    if(!e.valid[0]&&!e.valid[1])continue;
    if(paths&&e.road)continue;
    if(component!==null&&net.component[e.from]!==component)continue;
    const p=project(e.points,x,z);
    if(p.d<=reach&&(!best||p.d<best.d))best={edge:k,s:p.s,x:p.x,z:p.z,d:p.d};
  }
  return best;
}

class Heap{
  constructor(){this.keys=[];this.items=[];}
  get size(){return this.keys.length;}
  push(key,item){
    const keys=this.keys,items=this.items;
    let i=keys.length;keys.push(key);items.push(item);
    while(i>0){const p=(i-1)>>1;if(keys[p]<=key)break;keys[i]=keys[p];items[i]=items[p];i=p;}
    keys[i]=key;items[i]=item;
  }
  pop(){
    const keys=this.keys,items=this.items,top=items[0],key=keys.pop(),item=items.pop(),n=keys.length;
    if(n){
      let i=0;
      for(;;){
        let c=2*i+1;
        if(c>=n)break;
        if(c+1<n&&keys[c+1]<keys[c])c++;
        if(keys[c]>=key)break;
        keys[i]=keys[c];items[i]=items[c];i=c;
      }
      keys[i]=key;items[i]=item;
    }
    return top;
  }
}

function entries(net,spot){
  const e=net.edges[spot.edge],list=[];
  if(e.valid[0])list.push({node:e.to,cost:(e.length-spot.s)*e.cost,step:{edge:spot.edge,dir:0,a:spot.s,b:e.length}});
  if(e.valid[1])list.push({node:e.from,cost:spot.s*e.cost,step:{edge:spot.edge,dir:1,a:spot.s,b:0}});
  return list;
}

function exits(net,spot){
  const e=net.edges[spot.edge],list=[];
  if(e.valid[0])list.push({node:e.from,cost:spot.s*e.cost,step:{edge:spot.edge,dir:0,a:0,b:spot.s}});
  if(e.valid[1])list.push({node:e.to,cost:(e.length-spot.s)*e.cost,step:{edge:spot.edge,dir:1,a:e.length,b:spot.s}});
  return list;
}

export function groundRoute(net,from,to,weight=null){
  if(!from||!to)return null;
  const a=net.edges[from.edge],w=k=>weight?.get(k)??1;
  let best=null;
  if(from.edge===to.edge){
    const forward=to.s>=from.s;
    if(a.valid[forward?0:1])best={cost:Math.abs(to.s-from.s)*a.cost*w(from.edge),steps:[{edge:from.edge,dir:forward?0:1,a:from.s,b:to.s}]};
  }
  const goal=new Map();
  for(const x of exits(net,to))if(!goal.has(x.node)||goal.get(x.node).cost>x.cost)goal.set(x.node,x);
  if(!goal.size)return best?finishRoute(net,best):null;
  const tx=to.x,tz=to.z,g=new Map(),back=new Map(),heap=new Heap();
  for(const s of entries(net,from)){
    if(!g.has(s.node)||g.get(s.node)>s.cost){g.set(s.node,s.cost);back.set(s.node,{prev:-1,step:s.step});heap.push(s.cost+Math.hypot(net.nodes[s.node].x-tx,net.nodes[s.node].z-tz),s.node);}
  }
  const done=new Set();
  while(heap.size){
    const n=heap.pop();
    if(done.has(n))continue;
    done.add(n);
    const gn=g.get(n);
    if(best&&gn+Math.hypot(net.nodes[n].x-tx,net.nodes[n].z-tz)>=best.cost)break;
    const finish=goal.get(n);
    if(finish&&(!best||gn+finish.cost<best.cost))best={cost:gn+finish.cost,end:n,finish};
    for(let i=net.start[n];i<net.start[n+1];i++){
      const e=net.edges[net.edgeOf[i]],m=net.next[i],cost=gn+e.length*e.cost*w(net.edgeOf[i]);
      if(done.has(m)||(g.has(m)&&g.get(m)<=cost))continue;
      g.set(m,cost);back.set(m,{prev:n,step:{edge:net.edgeOf[i],dir:net.dirOf[i],a:net.dirOf[i]?e.length:0,b:net.dirOf[i]?0:e.length}});
      heap.push(cost+Math.hypot(net.nodes[m].x-tx,net.nodes[m].z-tz),m);
    }
  }
  if(!best)return null;
  if(best.steps)return finishRoute(net,best);
  const steps=[best.finish.step];
  for(let n=best.end;n>=0;){
    const b=back.get(n);
    steps.push(b.step);
    n=b.prev;
  }
  steps.reverse();
  return finishRoute(net,{cost:best.cost,steps});
}

function laneSlice(net,{edge,dir,a,b},variant){
  const e=net.edges[edge],lane=e.lanes[dir][variant],cum=e.laneCum[dir][variant],k=cum[cum.length-1]/(e.length||1);
  const at=s=>{
    let i=1;
    while(i<cum.length-1&&cum[i]<s)i++;
    const s0=cum[i-1],s1=cum[i],t=s1>s0?Math.max(0,Math.min(1,(s-s0)/(s1-s0))):0;
    return {i,p:[lane[i-1][0]+(lane[i][0]-lane[i-1][0])*t,lane[i-1][1]+(lane[i][1]-lane[i-1][1])*t]};
  };
  const first=at((dir?e.length-a:a)*k),last=at((dir?e.length-b:b)*k),out=[first.p];
  for(let i=first.i;i<last.i;i++)out.push(lane[i]);
  out.push(last.p);
  return out;
}

function hairpin(a,b,c,scale){
  const ux=b[0]-a[0],uz=b[1]-a[1],vx=c[0]-b[0],vz=c[1]-b[1],lu=Math.hypot(ux,uz),lv=Math.hypot(vx,vz);
  if(lu<1e-9||lv<1e-9||Math.min(lu,lv)>HAIRPIN_M*scale)return false;
  return (ux*vx+uz*vz)/(lu*lv)<HAIRPIN_COS;
}

function finishRoute(net,{cost,steps}){
  const points=[],holds=[];
  let length=0;
  let before=null,open=null;
  const roadAt=i=>i>=0&&i<steps.length&&net.edges[steps[i].edge].road;
  for(const [i,step] of steps.entries()){
    const e=net.edges[step.edge],variant=(i>0&&!roadAt(i-1)?1:0)|(i<steps.length-1&&!roadAt(i+1)?2:0);
    const part=laneSlice(net,step,variant);
    if(open&&!open.keep(e)){open.hold.span=length-open.hold.s;open=null;}
    if(before&&(e.class==="crossing"&&before.class!=="crossing"||e.road&&!before.road)){
      const hold={s:length,node:step.dir?e.to:e.from,span:0};
      holds.push(hold);
      open={hold,keep:e.class==="crossing"?other=>other.class==="crossing":other=>other.road};
    }
    before=e;
    for(const p of part){
      const last=points[points.length-1];
      if(last&&Math.hypot(p[0]-last[0],p[1]-last[1])<1e-9)continue;
      while(points.length>=2&&hairpin(points.at(-2),points.at(-1),p,net.scale)&&laneClear([points.at(-2),p],net.obstacles,net.spec.half*net.scale,false)){
        const b=points.pop(),a=points.at(-1);
        length-=Math.hypot(b[0]-a[0],b[1]-a[1]);
        for(const h of holds)if(h.s>length)h.s=length;
      }
      const tail=points.at(-1);
      if(tail)length+=Math.hypot(p[0]-tail[0],p[1]-tail[1]);
      points.push(p);
    }
  }
  if(open)open.hold.span=length-open.hold.s;
  return {cost,steps,points,holds,length};
}

export function crossingOpen(net,node,time){
  const t=((time+hashOf("crossing",node)%CYCLE)%CYCLE+CYCLE)%CYCLE;
  return t<WALK;
}

export function wayClear(obstacles,points,{clear=0,wet=false}={}){
  return laneClear(points,obstacles,clear,wet);
}

export function routeSummary(net,route){
  if(!route)return null;
  const spec=net.spec,metres=route.length/net.scale;
  return {length:route.length,seconds:metres/spec.speed+route.holds.length*(CYCLE-WALK)/2,climb:0,energy:100*metres/spec.range};
}

const TARGET_M=48,NEAR_M=120,FAR_M=600,LID_S=1.2,CHARGE_PER_S=.12,STAGGER_S=2.5,STALL_S=90,RETRY_S=15,LEARN_M=3000,LEARN_FLOOR_M=200,DEMO_CHARGE=30;
const SILENT=Object.freeze({arrived(){},pickup(){},delivered(){},failed(){}});
const STEER_S=1,PACES=Object.freeze([1,.5,0]),REUSE_COST=1.6,ALTERNATIVES=2;

function signalWait(){
  return (CYCLE-WALK)**2/(2*CYCLE);
}

function tangentAt(points,s){
  let along=0;
  for(let i=1;i<points.length;i++){
    const dx=points[i][0]-points[i-1][0],dz=points[i][1]-points[i-1][1],l=Math.hypot(dx,dz);
    if(along+l>=s||i===points.length-1)return Math.atan2(dz,dx);
    along+=l;
  }
  return 0;
}

function dockSpots(net,home,count){
  const spacing=DOCK_SPACING_M*net.scale,need=spacing*(count+1);
  const found=[];
  for(const reach of [40,160,640])if(!found.length)for(const k of net.near(home[0],home[1],reach*net.scale)){
    const e=net.edges[k];
    if(e.road||e.class==="crossing"||e.class==="link"||!e.valid[0]||!e.valid[1]||e.length<need||net.component[e.from]!==net.main)continue;
    const p=project(e.points,home[0],home[1]);
    found.push({edge:k,d:p.d,s:p.s});
  }
  found.sort((a,b)=>a.d-b.d||a.edge-b.edge);
  for(const best of found){
    const e=net.edges[best.edge],first=Math.max(spacing/2,Math.min(e.length-need+spacing/2,best.s-spacing*(count-1)/2));
    const spots=Array.from({length:count},(_,i)=>{
      const s=first+i*spacing,p=project(e.points,...pointAt(e.points,s));
      return {edge:best.edge,s,x:p.x,z:p.z,d:0,yaw:tangentAt(e.points,s)};
    });
    for(const side of [1,-1]){
      const docks=spots.map(d=>({...d,bay:bayFor(net,d,side)}));
      if(docks.every(d=>d.bay))return docks;
    }
  }
  return [];
}

export function homeDock(net,home,{away=DOCK_SIDE_M,fits=()=>true,reaches=[20,40,80]}={}){
  const scale=net.scale,spacing=DOCK_SPACING_M*scale,found=[];
  for(const reach of reaches)if(!found.length)for(const k of net.near(home[0],home[1],reach*scale)){
    const e=net.edges[k];
    if(e.road||e.class==="crossing"||e.class==="link"||!e.valid[0]||!e.valid[1]||e.length<2*spacing||net.component[e.from]!==net.main)continue;
    const p=project(e.points,home[0],home[1]);
    if(p.d<=reach*scale)found.push({edge:k,d:p.d,s:p.s});
  }
  found.sort((a,b)=>a.d-b.d||a.edge-b.edge);
  for(const best of found){
    const e=net.edges[best.edge];
    for(const shift of [0,1,-1,2,-2,3,-3,4,-4]){
      const s=Math.max(spacing,Math.min(e.length-spacing,best.s+shift*spacing)),p=project(e.points,...pointAt(e.points,s));
      const dock={edge:best.edge,s,x:p.x,z:p.z,d:0,yaw:tangentAt(e.points,s)};
      for(const way of [1,-1]){
        const bay=bayFor(net,dock,way,away);
        if(bay&&fits(bay,dock.yaw))return {...dock,bay};
      }
    }
  }
  return null;
}

function bayFor(net,dock,side,away=DOCK_SIDE_M){
  const scale=net.scale,clear=net.spec.half*scale,c=Math.cos(dock.yaw),s=Math.sin(dock.yaw);
  const x=dock.x-s*side*away*scale,z=dock.z+c*side*away*scale,reach=BAY_LENGTH_M*scale;
  const hop=[[dock.x,dock.z],[x,z]],body=[[x-c*reach,z-s*reach],[x+c*reach,z+s*reach]];
  return laneClear(hop,net.obstacles,clear,false)&&laneClear(body,net.obstacles,clear,false)?{x,z}:null;
}

function withBay(route,bay,leaving){
  const [first,last]=[route.points[0],route.points[route.points.length-1]];
  const hop=Math.hypot(bay.x-(leaving?first:last)[0],bay.z-(leaving?first:last)[1]);
  if(hop<1e-9)return route;
  return leaving
    ?{...route,points:[[bay.x,bay.z],...route.points],holds:route.holds.map(h=>({...h,s:h.s+hop})),length:route.length+hop}
    :{...route,points:[...route.points,[bay.x,bay.z]],length:route.length+hop};
}

function pointAt(points,s){
  let along=0;
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],l=Math.hypot(qx-px,qz-pz);
    if(along+l>=s)return [px+(qx-px)*(l?(s-along)/l:0),pz+(qz-pz)*(l?(s-along)/l:0)];
    along+=l;
  }
  return points[points.length-1].slice();
}

function spotFor(net,point,component){
  if(point?.stop)return point.stop;
  const reach=TARGET_M*net.scale;
  return nearestSpot(net,point.x,point.z,{reach,component,paths:true})??nearestSpot(net,point.x,point.z,{reach,component});
}

function turnToward(yaw,target,limit){
  const d=Math.atan2(Math.sin(target-yaw),Math.cos(target-yaw));
  return yaw+Math.max(-limit,Math.min(limit,d));
}

function ask(chooser,question,count){
  if(!chooser)return null;
  let answer=null;
  try{answer=chooser(question);}catch{answer=null;}
  return Number.isInteger(answer)&&answer>=0&&answer<count?answer:null;
}

function groundVehicle(net,{id,dock,charge,delay,crossing,clear,waitAt,source,drain,steer=null,routes=null}){
  const spec=net.spec,scale=net.scale,component=net.component[net.edges[dock.edge].from];
  const live={x:dock.bay.x,y:0,z:dock.bay.z,yaw:dock.yaw};
  let mode="docked",route=null,cum=null,along=0,index=1,wait=0,hold=0,order=null,lid=0,battery=charge,clock=0,since=0;
  let report=SILENT,onward=null,travelled=0,spentFrom=0,still=0,tally=null;
  let active=false,aboard=false,planned=null,safeAt=null,stuckReason=null,retry=0,gaveWay=0,drove=0,blocking=0;
  let pace=1,decideIn=0,waiting=null,chosenStill=0;
  const plan=(from,point,weight=null)=>{
    const to=spotFor(net,point,component);
    return to?{to,route:groundRoute(net,from,to,weight)}:null;
  };
  const energyOf=r=>100*r.length/scale/spec.range;
  const homeFrom=stop=>groundRoute(net,stop,dock);
  const stuck=reason=>{mode="stuck";stuckReason=reason;retry=RETRY_S;};
  const goHome=from=>{
    const back=from&&homeFrom(from);
    if(!back){stuck(id+" has no way home from here");return;}
    start(withBay(back,dock.bay,false));since=delay;still=0;chosenStill=0;stuckReason=null;mode="back";
  };
  const drop=()=>{report=SILENT;onward=null;order=null;active=false;aboard=false;planned=null;tally=null;};
  const opened=()=>({from:travelled,charge:battery,seconds:0,waits:{signal:0,giveWay:0,start:0,handling:0,chosen:0}});
  const closed=leg=>({distance:(travelled-leg.from)/scale,energy:leg.charge-battery,seconds:leg.seconds,waits:{...leg.waits}});
  const waited=(cause,dt)=>{waiting=cause;if(tally)tally.open.waits[cause]+=dt;};
  const measured=outcome=>{
    const legs=[...tally.legs,closed(tally.open)];
    return {id,kind:spec.kind,outcome,distance:travelled/scale,energy:spentFrom-battery,seconds:legs.reduce((t,l)=>t+l.seconds,0),legs,quoted:tally.quoted,chosen:tally.chosen,job:tally.job};
  };
  const leave=()=>{
    const span=mode==="out"&&route?.holds.find(h=>along>h.s+1e-9&&along<h.s+h.span-1e-9);
    if(span){safeAt=span.s+span.span;return;}
    goHome(here());
  };
  const giveUp=(reason,safely)=>{
    const told=report,done=measured("failed");
    drop();
    if(safely)leave();
    else goHome(here());
    told.failed(reason,done);
  };
  const lost=()=>gaveWay/Math.max(drove,LEARN_FLOOR_M*scale);
  const signalSeconds=r=>r.holds.reduce((t,h)=>t+waitAt(h.node,h.span/(spec.speed*scale)),0);
  const seconds=(r,start,handling)=>r.length*(1/(spec.speed*scale)+lost())+start+handling+signalSeconds(r);
  const metresOn=(r,on)=>(r.steps??[]).reduce((t,step)=>on(net.edges[step.edge])?t+Math.abs(step.b-step.a):t,0)/scale;
  const numbersOf=job=>({length:job.legs.reduce((t,l)=>t+l.route.length,0)/scale,seconds:job.seconds,climb:0,energy:job.energy,spare:job.spare,giveWay:1000*scale*lost(),charge:battery,
    legs:job.legs.map(l=>({length:l.route.length/scale,seconds:l.seconds,energy:energyOf(l.route)+drain*l.seconds,
      crossings:l.route.holds.length,signalSeconds:signalSeconds(l.route),roadMetres:metresOn(l.route,e=>e.road),bridgeMetres:metresOn(l.route,e=>e.bridge)}))});
  const jobOf=next=>({id:next?.id??null,kind:next?.kind??null,at:next?.at??null,due:next?.due??null,offer:next?.offer??null,placed:next?.placed??null});
  const fits=next=>(next?.payload??0)<=spec.payload&&(!next?.parcel||vehicle.carries.includes(next.parcel.name));
  const planJob=(next,weight=null)=>{
    const from=here(),first=next?.from??next?.to;
    const lead=from&&first&&plan(from,first,weight);
    if(!lead?.route)return null;
    const rest=next.from?plan(lead.to,next.to,weight):null;
    if(next.from&&!rest?.route)return null;
    const stop=(rest??lead).to,back=homeFrom(stop);
    if(!back)return null;
    const out=mode==="docked"?withBay(lead.route,dock.bay,true):lead.route,home=withBay(back,dock.bay,false);
    const legs=[{route:out,seconds:seconds(out,mode==="docked"?delay:0,rest?spec.load:spec.unload)}];
    if(rest)legs.push({route:rest.route,seconds:seconds(rest.route,delay,spec.unload)});
    const homeSeconds=seconds(home,0,0),homeEnergy=energyOf(home)+drain*homeSeconds;
    const total=legs.reduce((t,l)=>t+l.seconds,0),energy=legs.reduce((t,l)=>t+energyOf(l.route)+drain*l.seconds,0)+homeEnergy;
    return {out,rest:rest?.route??null,pickup:rest?lead.to:null,stop,legs,seconds:total,energy,homeEnergy,spare:battery-energy-spec.reserve};
  };
  const lengthOf=job=>job.legs.reduce((t,l)=>t+l.route.length,0)/scale;
  const crossingsOf=job=>job.legs.reduce((t,l)=>t+l.route.holds.length,0);
  const edgesOf=job=>job.legs.map(l=>(l.route.steps??[]).map(step=>step.edge+":"+step.dir).join(",")).join("|");
  const optionsFor=(next,job)=>{
    const tried=[job],options=[job],weight=new Map();
    for(let k=0;k<ALTERNATIVES;k++){
      for(const t of tried)for(const l of t.legs)for(const step of l.route.steps??[])weight.set(step.edge,REUSE_COST);
      const other=planJob(next,weight);
      if(!other||tried.some(t=>edgesOf(t)===edgesOf(other)))break;
      tried.push(other);
      if(other.spare>=0)options.push(other);
    }
    return options;
  };
  const onCrossing=()=>route.holds.some(h=>along>h.s+1e-9&&along<h.s+h.span-1e-9);
  const needAt=(p,dt)=>{
    const left=cum[cum.length-1]-along+(active?onward?.length??0:0),handling=active?(onward?spec.load:0)+spec.unload:0;
    return energyOf({length:left})+drain*((p?0:STEER_S+dt)+left*(1/(spec.speed*scale*(p||1))+lost())+handling)+(active?planned.homeEnergy:0)+spec.reserve;
  };
  const paceFor=dt=>{
    const options=PACES.filter(p=>(p===0||pathClear(spec.speed*scale*dt*p))&&(p===1||battery>=needAt(p,dt)));
    if(options.length<2)return 1;
    return options[ask(steer,{id,clock,mode,along:along/scale,options},options.length)]??1;
  };
  const short=()=>{
    const left=(mode==="out"?cum[cum.length-1]-along:0)+(onward?.length??0);
    const handling=mode==="out"?(onward?spec.load:0)+spec.unload:mode==="load"?wait+spec.unload:wait;
    return battery<energyOf({length:left})+drain*(left*(1/(spec.speed*scale)+lost())+handling)+planned.homeEnergy+spec.reserve-1e-9;
  };
  const spotOf=s=>({x:s.x,z:s.z,metres:(s.d??0)/scale});
  const here=()=>mode==="docked"?dock:nearestSpot(net,live.x,live.z,{component});
  const start=next=>{
    route=next;along=0;index=1;hold=0;since=0;
    cum=[0];
    for(let i=1;i<route.points.length;i++)cum.push(cum[i-1]+Math.hypot(route.points[i][0]-route.points[i-1][0],route.points[i][1]-route.points[i-1][1]));
  };
  const place=()=>{
    const pts=route.points;
    while(index<pts.length-1&&cum[index]<along)index++;
    const s0=cum[index-1],s1=cum[index],t=s1>s0?Math.min(1,Math.max(0,(along-s0)/(s1-s0))):1;
    live.x=pts[index-1][0]+(pts[index][0]-pts[index-1][0])*t;
    live.z=pts[index-1][1]+(pts[index][1]-pts[index-1][1])*t;
    return Math.atan2(pts[index][1]-pts[index-1][1],pts[index][0]-pts[index-1][0]);
  };
  const pointAt=s=>{
    const pts=route.points;
    let lo=1,hi=cum.length-1;
    while(lo<hi){const mid=(lo+hi)>>1;if(cum[mid]<s)lo=mid+1;else hi=mid;}
    const s0=cum[lo-1],s1=cum[lo],t=s1>s0?Math.min(1,Math.max(0,(s-s0)/(s1-s0))):1;
    return [pts[lo-1][0]+(pts[lo][0]-pts[lo-1][0])*t,pts[lo-1][1]+(pts[lo][1]-pts[lo-1][1])*t];
  };
  const pathClear=move=>{
    const body=spec.half*scale,end=Math.min(cum[cum.length-1],along+move+body+CLEAR_AHEAD*scale),step=SAMPLE/2;
    for(let s=along+body;s<=end+1e-9;s+=step){const [x,z]=pointAt(Math.min(s,end));if(!clear(live.x,live.z,x,z,body))return false;}
    return true;
  };
  const drive=dt=>{
    if(since<delay){since+=dt;waited("start",dt);return false;}
    if(cum[cum.length-1]<=1e-9)return true;
    const now=onCrossing()?1:pace;
    if(now===0){waited("chosen",dt);chosenStill+=dt;return false;}
    let move=spec.speed*scale*dt*now;
    while(hold<route.holds.length&&route.holds[hold].s<along-1e-9)hold++;
    const next=route.holds[hold];
    if(next&&along+move>=next.s-1e-9&&!crossing(next.node,clock,next.span/(spec.speed*scale),{x:live.x,z:live.z})){move=Math.max(0,next.s-along);if(move<1e-9){waited("signal",dt);return false;}}
    if(!pathClear(move)){gaveWay+=dt;blocking+=dt;waited("giveWay",dt);return false;}
    if(move>1e-9){still=0;blocking=0;chosenStill=0;}
    const was=along;
    along=Math.min(cum[cum.length-1],along+move);
    battery=Math.max(0,battery-100*(along-was)/(spec.range*scale));
    travelled+=along-was;
    const fade=Math.exp(-(along-was)/(LEARN_M*scale));
    gaveWay*=fade;drove=drove*fade+along-was;
    const heading=place();
    live.yaw=turnToward(live.yaw,heading,spec.turn*dt);
    return along>=cum[cum.length-1]-1e-9;
  };
  const vehicle={
    id,kind:spec.kind,net,air:false,speed:spec.speed*scale,payload:spec.payload,range:spec.range*scale,model:spec.model,gait:spec.gait,dock,
    whPerKm:spec.whPerKm,reserve:spec.reserve,loadSeconds:spec.load,unloadSeconds:spec.unload,carries:Object.freeze([...(source?.carries??[])]),
    record:()=>({id,kind:spec.kind,air:false,speed:spec.speed,payload:spec.payload,range:spec.range}),
    pose:()=>({x:live.x,y:live.y,z:live.z,yaw:live.yaw}),
    live,
    routeTo(point,start=null){
      const own=!start||Math.hypot(start.x-live.x,start.z-live.z)<1e-9;
      const from=own?here():spotFor(net,start,component);
      const found=from&&plan(from,point);
      if(!found?.route)return null;
      const back=homeFrom(found.to);
      const summary=routeSummary(net,own&&mode==="docked"?withBay(found.route,dock.bay,true):found.route);
      return {...summary,spare:back?battery-summary.energy-energyOf(back)-spec.reserve:-Infinity};
    },
    quote(next){
      if(mode==="out"||mode==="load"||mode==="drop"||mode==="stuck"||!fits(next))return null;
      const job=planJob(next);
      if(!job)return null;
      const routes=[job.out,job.rest].filter(Boolean);
      return {...numbersOf(job),path:routes.flatMap(r=>r.points.map(([x,z])=>({x,y:0,z}))),
        stops:{pickup:job.pickup?spotOf(job.pickup):null,drop:spotOf(job.stop)}};
    },
    assign(next,told=SILENT){
      if(mode==="out"||mode==="load"||mode==="drop"||mode==="stuck")return false;
      if(!fits(next))return false;
      const job=planJob(next);
      if(!job||job.spare<0)return false;
      const options=optionsFor(next,job);
      const offered=options.map(o=>({length:lengthOf(o),crossings:crossingsOf(o),points:[o.out,o.rest].filter(Boolean).flatMap(r=>r.points.map(([x,z])=>({x,y:0,z})))}));
      const chosen=ask(routes,{id,clock,options:offered},options.length)??0,taken=options[chosen];
      order={...next,stop:taken.stop,pickup:taken.pickup};
      report=told;onward=taken.rest;travelled=0;spentFrom=battery;still=0;chosenStill=0;active=true;aboard=!taken.rest;planned=taken;safeAt=null;
      const alternatives=options.slice(1).map(o=>({length:lengthOf(o),crossings:crossingsOf(o),seconds:o.seconds,energy:o.energy,spare:o.spare}));
      tally={quoted:{...numbersOf(job),alternatives},chosen,job:jobOf(next),legs:[],open:opened()};
      start(taken.out);
      if(mode!=="docked")since=delay;
      mode="out";
      return true;
    },
    release(){
      if(!active)return true;
      if(aboard)return false;
      const told=report,done=measured("released");
      drop();
      leave();
      told.released?.(done);
      return true;
    },
    get busy(){return mode!=="docked";},
    get state(){return mode;},
    get stuckReason(){return mode==="stuck"?stuckReason:null;},
    get giveWay(){return 1000*scale*lost();},
    get along(){return along;},
    get route(){return route;},
    get order(){return order;},
    get charge(){return battery;},
    get lid(){return lid;},
    get aboard(){return aboard;},
    get pace(){return pace;},
    get waiting(){return waiting;},
    step(dt,time){
      clock=time;
      waiting=null;
      if(mode!=="out"&&mode!=="back"){pace=1;decideIn=0;}
      if(mode==="docked"){battery=Math.min(100,battery+CHARGE_PER_S*dt);lid=Math.max(0,lid-dt/LID_S);return;}
      battery=Math.max(0,battery-drain*dt);
      if(tally)tally.open.seconds+=dt;
      if(mode==="stuck"){
        lid=Math.max(0,lid-dt/LID_S);
        retry-=dt;
        if(retry<=0)goHome(here());
        return;
      }
      if(active&&short()){giveUp(id+" is too low on charge to finish",true);return;}
      if(mode==="load"||mode==="drop"){
        wait-=dt;
        waited("handling",dt);
        lid=wait>LID_S?Math.min(1,lid+dt/LID_S):Math.max(0,lid-dt/LID_S);
        if(wait>0)return;
        if(mode==="load"){
          tally.legs.push(closed(tally.open));tally.open=opened();
          start(onward);onward=null;mode="out";still=0;chosenStill=0;
          report.pickup();
          return;
        }
        const told=report,done=measured("delivered");
        report=SILENT;active=false;aboard=false;planned=null;tally=null;
        goHome(order.stop);
        told.delivered(done);
        return;
      }
      lid=Math.max(0,lid-dt/LID_S);
      if(steer&&since>=delay&&(decideIn-=dt)<=1e-9&&!onCrossing()){decideIn=STEER_S;pace=paceFor(dt);}
      still+=dt;
      const done=drive(dt);
      if(!active&&safeAt!==null&&(done||along>=safeAt-1e-9)){safeAt=null;goHome(here());return;}
      if(!done){
        if(still>STALL_S){
          gaveWay=Math.max(0,gaveWay-blocking);blocking=0;
          const blocked=id+(chosenStill>=still-1e-9?" stood still by choice for ":" was blocked for ")+Math.round(still)+" s";
          if(active)giveUp(blocked,false);
          else stuck(blocked+" on its way home");
        }
        return;
      }
      if(mode==="out"&&onward){mode="load";wait=spec.load;aboard=true;report.arrived?.("pickup");return;}
      if(mode==="out"){mode="drop";wait=spec.unload;report.arrived?.("drop");return;}
      mode="docked";order=null;live.x=dock.bay.x;live.z=dock.bay.z;
    }
  };
  return vehicle;
}

export function createGroundFleet(net,{home,count=3,seed=1,docks:given=null,crossing=(node,time)=>crossingOpen(net,node,time),wait=signalWait,clear=()=>true,charge=null,source=null,drain=0,steer=null,routes=null}={}){
  const docks=given??dockSpots(net,home,count),random=seededRandom("fleet:"+seed);
  let clock=0;
  const vehicles=docks.map((dock,i)=>{
    const drawn=70+Math.floor(random()*30);
    return groundVehicle(net,{id:net.spec.prefix+(i+1),dock,charge:charge??drawn,delay:i*STAGGER_S,crossing,clear,waitAt:wait,source,drain,steer,routes});
  });
  return {
    net,home,docks,vehicles,scale:net.scale,
    poses:vehicles.map(v=>v.live),
    get clock(){return clock;},
    step(dt){
      clock+=dt;
      for(const v of vehicles)v.step(dt,clock);
    }
  };
}

export function deliveryTargets(net,places,fleet,{seed=1,count=fleet.vehicles.length}={}){
  const random=seededRandom("targets:"+seed),[hx,hz]=fleet.home,scale=net.scale;
  const pool=places.filter(p=>p.a).map(p=>({name:p.a,x:p.x,z:p.z})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:a.x-b.x||a.z-b.z);
  for(let i=pool.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]];}
  const dock=fleet.docks[0],chosen=[],names=new Set();
  if(!dock)return chosen;
  const component=net.component[net.edges[dock.edge].from];
  for(const p of pool){
    if(chosen.length>=count)break;
    const d=Math.hypot(p.x-hx,p.z-hz);
    if(names.has(p.name)||d<NEAR_M*scale||d>FAR_M*scale)continue;
    const stop=nearestSpot(net,p.x,p.z,{reach:TARGET_M*scale,component,paths:true});
    if(!stop||!groundRoute(net,dock,stop)||!groundRoute(net,stop,dock))continue;
    names.add(p.name);
    chosen.push({...p,stop});
  }
  return chosen;
}

export const CHASE=Object.freeze({flat:1.3,height:.7,lift:.18,margin:.1,step:.05,turn:2.5,swing:3,pull:2,
  tries:Object.freeze([0,.35,-.35,.7,-.7,1.05,-1.05,1.4,-1.4,1.75,-1.75,2.1,-2.1,2.6,-2.6,Math.PI])});
const CHASE_RADIUS=Math.hypot(CHASE.flat,CHASE.height);
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));

function openReach(pose,bearing,blocked){
  const c=Math.cos(bearing),s=Math.sin(bearing);
  let d=0;
  while(d<CHASE.flat&&!blocked(pose.x-c*(d+CHASE.margin),pose.z-s*(d+CHASE.margin)))d+=CHASE.step;
  return Math.min(d,CHASE.flat);
}

export function chaseView(view,pose,blocked,dt=0){
  const ease=rate=>view?1-Math.exp(-rate*dt):1;
  const heading=view?view.heading+wrap(pose.yaw-view.heading)*ease(CHASE.turn):pose.yaw;
  let bearing=heading,open=-1;
  for(const turn of CHASE.tries){
    const reach=openReach(pose,heading+turn,blocked);
    if(reach>open+1e-9){open=reach;bearing=heading+turn;}
    if(reach>=CHASE.flat)break;
  }
  const aim=view?view.aim+wrap(bearing-view.aim)*ease(CHASE.swing):bearing;
  const flat=Math.min(view?view.flat+(CHASE.flat-view.flat)*ease(CHASE.pull):CHASE.flat,openReach(pose,aim,blocked));
  const rise=Math.sqrt(CHASE_RADIUS*CHASE_RADIUS-flat*flat);
  return {heading,aim,flat,
    position:{x:pose.x-Math.cos(aim)*flat,y:pose.y+rise,z:pose.z-Math.sin(aim)*flat},
    target:{x:pose.x,y:pose.y+CHASE.lift,z:pose.z}};
}

const LID_HINGE=[-.44,.70,0],LID_OPEN=100*Math.PI/180,DOCK_SEAT=.201,LABEL_LIFT_M=2.2,HOME_SIDE_M=2.2,LEFT_S=40;

const LABEL_STYLE="position:absolute;left:0;top:0;pointer-events:auto;background:#0a2026e6;color:#edfff9;padding:2px 6px 4px;"+
  "border:1px solid #ffd166;box-shadow:0 2px 6px #0b1a2355;font:600 11px ui-monospace,monospace;"+
  "background-image:linear-gradient(90deg,#ffd166 var(--charge),#ffffff26 var(--charge));background-size:100% 3px;background-repeat:no-repeat;background-position:0 100%";

export function groundLayer(T,{parent,fleet,assets,host,labelHost=null,camera,onFollow=()=>{},hidden=()=>false}){
  const spec=fleet.net.spec,scale=fleet.scale,count=fleet.vehicles.length,release=[];
  const group=new T.Group(),transform=new T.Object3D(),offset=new T.Vector3(),up=new T.Vector3(0,1,0),projected=new T.Vector3();
  group.name="Ground vehicles";
  parent.add(group);
  const batch=(label,model,n)=>{
    const asset=assets.get(model);
    if(!asset||!n)return null;
    const source=asset.geometry,geometry=new T.BufferGeometry();
    for(const [name,attribute] of Object.entries(source.attributes))geometry.setAttribute(name,attribute);
    geometry.setIndex(source.index);
    geometry.boundingBox=source.boundingBox;geometry.boundingSphere=source.boundingSphere;
    const mapped=Boolean(asset.maps)&&Array.isArray(asset.materials)&&asset.materials.length>0;
    if(mapped)for(const g of source.groups)geometry.addGroup(g.start,g.count,g.materialIndex);
    const material=mapped?asset.materials:new T.MeshStandardMaterial({vertexColors:true,roughness:.55,metalness:.12});
    const mesh=new T.InstancedMesh(geometry,material,n);
    mesh.name=label;mesh.frustumCulled=false;mesh.castShadow=true;mesh.receiveShadow=true;
    mesh.userData.model=model;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    group.add(mesh);
    release.push(()=>{
      for(const name of Object.keys(source.attributes))geometry.deleteAttribute(name);
      geometry.setIndex(null);
      geometry.dispose();mesh.dispose();
      if(!mapped)material.dispose();
    });
    return mesh;
  };
  const put=(mesh,i,x,y,z,yaw,roll=0,shown=true)=>{
    transform.position.set(x,y,z);
    transform.rotation.set(0,-yaw,roll,"YXZ");
    transform.scale.setScalar(shown?scale:0);
    transform.updateMatrix();
    mesh.setMatrixAt(i,transform.matrix);
  };
  const kit=spec.person?actorKit(T,assets):null;
  if(kit){kit.group.name=spec.title+"s";group.add(kit.group);}
  const crowd=fleet.vehicles.map(v=>({build:0,paint:0,way:true,stride:0,pose:v.live,x:v.live.x,z:v.live.z}));
  const walking=kit?peopleLayer(T,{kit,assets,walkers:crowd,scale,kinds:[spec.person],clothes:[0xffffff]}):null;
  const bodies=kit?null:batch(spec.title+"s",spec.model,count),lids=spec.lid?batch(spec.title+" lids",spec.lid,count):null;
  const seat=kit?assets.get(spec.model)?.source?.seat?.split(",").map(Number)??null:null;
  const boxOf=asset=>{if(!asset.geometry.boundingBox)asset.geometry.computeBoundingBox();return asset.geometry.boundingBox;};
  const parcels=(seat?spec.parcels??[]:[]).map(name=>({name,mesh:batch(spec.title+" parcels",name,2*count)})).filter(p=>p.mesh)
    .map(p=>({...p,ahead:boxOf(assets.get(spec.model)).max.x-boxOf(assets.get(p.name)).min.x}));
  const left=fleet.vehicles.map(()=>null);
  const proxies=fleet.vehicles.map(v=>{const proxy=new T.Object3D();proxy.name=v.id;return proxy;});
  const docks=batch(spec.title+" docks",spec.dock,fleet.docks.length);
  fleet.docks.forEach((d,i)=>docks&&put(docks,i,d.bay.x-Math.cos(d.yaw)*DOCK_SEAT*scale,0,d.bay.z-Math.sin(d.yaw)*DOCK_SEAT*scale,d.yaw));
  if(docks)docks.instanceMatrix.needsUpdate=true;
  const box=globalThis.document?.createElement("div")??null,buttons=[];
  let focus=null;
  if(box){
    box.style.cssText="position:absolute;inset:0;pointer-events:none;overflow:hidden";
    box.dataset.ground="labels";
    fleet.vehicles.forEach((v,i)=>{
      const button=document.createElement("button");
      button.style.cssText=LABEL_STYLE;
      button.title="Follow "+v.kind+" "+v.id;
      button.onclick=()=>{follow(i);onFollow(i);};
      box.append(button);buttons.push(button);
    });
    if(labelHost)labelHost.after(box);else host.append(box);
  }
  function follow(i){
    focus=i>=0&&i<count?fleet.vehicles[i].live:null;
  }
  const walk=(i,shown)=>{
    const w=crowd[i],p=w.pose;
    w.stride+=Math.hypot(p.x-w.x,p.z-w.z);w.x=p.x;w.z=p.z;w.way=shown;
  };
  const carry=(v,i,dt,shown)=>{
    const p=v.live,c=Math.cos(p.yaw),n=Math.sin(p.yaw),name=v.order?.parcel?.name;
    const kind=parcels.find(k=>k.name===name);
    if(v.state==="drop"&&kind)left[i]={kind,x:p.x+c*kind.ahead*scale,y:p.y,z:p.z+n*kind.ahead*scale,yaw:p.yaw,age:0};
    else if(left[i]&&(!v.order||left[i].age>LEFT_S))left[i]=null;
    else if(left[i])left[i].age+=dt;
    for(const k of parcels){
      const held=k===kind&&v.aboard&&v.state!=="drop",down=left[i]?.kind===k?left[i]:null;
      put(k.mesh,i,p.x+(c*seat[0]-n*seat[2])*scale,p.y+seat[1]*scale,p.z+(n*seat[0]+c*seat[2])*scale,p.yaw,0,held&&shown);
      put(k.mesh,count+i,down?.x??p.x,down?.y??p.y,down?.z??p.z,down?.yaw??p.yaw,0,Boolean(down));
    }
  };
  function draw(dt=0){
    const width=host.clientWidth,height=host.clientHeight,hide=hidden();
    fleet.vehicles.forEach((v,i)=>{
      const p=v.live;
      const shown=proxies[i].visible;
      if(bodies)put(bodies,i,p.x,p.y,p.z,p.yaw,0,shown);
      if(walking)walk(i,shown);
      if(parcels.length)carry(v,i,dt,shown);
      if(lids){
        offset.set(LID_HINGE[0],LID_HINGE[1],LID_HINGE[2]).multiplyScalar(scale).applyAxisAngle(up,-p.yaw);
        put(lids,i,p.x+offset.x,p.y+offset.y,p.z+offset.z,p.yaw,v.lid*LID_OPEN,shown);
      }
      const button=buttons[i];
      if(!button)return;
      projected.set(p.x,p.y+LABEL_LIFT_M*scale,p.z).project(camera);
      const visible=!hide&&Math.abs(projected.z)<=1;
      button.hidden=!visible;
      if(!visible)return;
      const x=Math.round((1+projected.x)*width/2),y=Math.round((1-projected.y)*height/2),percent=Math.round(v.charge);
      button.style.transform="translate("+(x-14)+"px,"+(y-24)+"px)";
      if(button.dataset.charge!==String(percent)){
        button.dataset.charge=String(percent);
        button.textContent=v.id+" "+percent+"%";
        button.style.setProperty("--charge",percent+"%");
      }
      button.setAttribute("aria-pressed",String(focus===p));
      button.style.background=focus===p?"#ffe3a3":"";
      button.style.color=focus===p?"#2b1d00":"";
    });
    if(bodies)bodies.instanceMatrix.needsUpdate=true;
    if(lids)lids.instanceMatrix.needsUpdate=true;
    walking?.draw([camera.position],dt);
    for(const k of parcels)k.mesh.instanceMatrix.needsUpdate=true;
  }
  function eye(cam){
    const p=focus;
    if(!p)return false;
    const c=Math.cos(p.yaw),s=Math.sin(p.yaw),ahead=.5*scale,height=spec.eye*scale;
    cam.position.set(p.x+c*ahead,p.y+height,p.z+s*ahead);
    cam.up.set(0,1,0);
    cam.lookAt(p.x+c*(ahead+4*scale),p.y+height*.8,p.z+s*(ahead+4*scale));
    return true;
  }
  let view=null,viewed=null;
  const blocked=(x,z)=>fleet.net.obstacles.solid(x,z)||fleet.net.obstacles.post(x,z,0);
  function chase(cam,target,dt=0){
    const p=focus;
    if(!p)return false;
    if(viewed!==p){view=null;viewed=p;}
    view=chaseView(view,p,blocked,dt);
    cam.position.set(view.position.x,view.position.y,view.position.z);
    target.set(view.target.x,view.target.y,view.target.z);
    return true;
  }
  draw();
  return {
    group,draw,follow,camera:eye,chase,
    followed(){
      const i=fleet.poses.indexOf(focus);
      if(i<0)return null;
      const v=fleet.vehicles[i];
      return {id:v.id,kind:v.kind,pose:v.live,eye:spec.eye,body:proxies[i]};
    },
    get focus(){return focus;},
    get poses(){return fleet.poses;},
    dispose(){
      parent.remove(group);
      for(const r of release)r();
      kit?.dispose();
      box?.remove();
    }
  };
}

export function cityGround(T,{site,parent,assets,host,labelHost=null,camera,onFollow=()=>{},hidden,watch=()=>null,count=3,walkerCount=2,kinds=[[GROUND_KINDS.rover,count],[GROUND_KINDS.walker,walkerCount]],motion=false,unseen:hiddenAt=null,focus:focusPoints=null}){
  const area=site.city,graph=area.streets?.()??streetGraph(area);
  const shapes=groundShapes(area);
  const boxes=site.boxes.map(([x,z,w,d])=>[[[x-w/2,z-d/2],[x+w/2,z-d/2],[x+w/2,z+d/2],[x-w/2,z+d/2]]]);
  const obstacles=groundObstacles({...shapes,buildings:shapes.buildings.concat(boxes)});
  const homes=pickupDocks(graph,{scale:area.scale,start:site.start,pickups:(site.points??[]).filter(p=>p.role==="pickup")});
  const stops=(site.points??[]).filter(p=>p.role==="pickup"||p.role==="drop"),crossings=trainCrossings(area);
  let life=null;
  const made=kinds.filter(([spec,n])=>n>0&&modelsOf(spec).every(name=>assets.has(name))).map(([spec,n])=>{
    const net=groundNetwork(graph,{obstacles,scale:area.scale,spec,crossings});
    const docks=homes(net,n).filter(dock=>!stops.length||servesOrders(net,dock,stops));
    const fleet=docks.length?streetFleet(net,()=>life,{home:site.start,count:docks.length,seed:site.seed,source:assets.get(spec.model)?.source,docks}):null;
    return {spec,net,fleet,targets:fleet?deliveryTargets(net,area.places,fleet,{seed:site.seed,count:n*8}):[]};
  }).filter(k=>k.fleet&&(stops.length||k.targets.length));
  const spot=new T.Vector3();
  const unseenAt=hiddenAt??((x,y,z)=>{spot.set(x,y,z).project(camera);return !(spot.z<1&&Math.abs(spot.x)<STREET.frame&&Math.abs(spot.y)<STREET.frame);});
  const unseen=(x,z)=>unseenAt(x,STREET.eyeline*area.scale,z);
  const moving=motion?cityMotion(area,{seed:site.seed,wet:obstacles.wet,unseen:unseenAt}):null;
  life=streetLife(graph,obstacles,{scale:area.scale,seed:site.seed,keep:made.flatMap(k=>dockApron(k.fleet)),unseen,stations:moving?.trains?.stations??[],builds:PEOPLE_KINDS.map(p=>p.pace)});
  const riders=moving?.trains?stationRiders(moving.trains,life,{seed:site.seed}):null;
  const demos=made.map(k=>roverDispatch(k.fleet,k.targets));
  let watched=watch();
  const layers=[];
  const followFrom=k=>i=>{layers.forEach((l,j)=>j!==k&&l.follow(-1));onFollow(i);};
  made.forEach((k,j)=>layers.push(groundLayer(T,{parent,fleet:k.fleet,assets,host,labelHost,camera,onFollow:followFrom(j),hidden})));
  const followed=()=>layers.find(l=>l.focus)??null;
  const street=streetLayer(T,{parent,life,assets,solid:obstacles.solid,scale:area.scale});
  const movingLayer=moving?motionLayer(T,{parent,fleets:moving.fleets,assets,scale:area.scale}):null;
  const near=[],look={x:0,z:0},facing=new T.Vector3();
  const machines=made.flatMap(k=>k.fleet.vehicles),poses=made.flatMap(k=>k.fleet.poses);
  const locate=target=>{
    let i=typeof target==="string"?machines.findIndex(v=>v.id===target):target;
    if(!Number.isInteger(i)||i<0||i>=machines.length)return null;
    let layer=0;
    while(i>=made[layer].fleet.vehicles.length){i-=made[layer].fleet.vehicles.length;layer++;}
    return {layer,index:i};
  };
  const of=kind=>made.find(k=>k.spec.kind===kind)??null;
  const rovers=of("rover");
  return {fleet:rovers?.fleet??null,net:rovers?.net??null,targets:rovers?.targets??[],kinds:made,machines,of,life,street,motion:moving,motionLayer:movingLayer,riders,
    join:side=>demos.flatMap(demo=>demo.join(side)),
    has:id=>typeof id==="string"&&machines.some(v=>v.id===id),
    follow(target){
      const at=locate(target);
      layers.forEach((l,j)=>l.follow(at&&j===at.layer?at.index:-1));
      return Boolean(at);
    },
    tally:entries=>made.map(k=>[k.spec,entries.filter(e=>e.kind===k.spec.kind).length]).filter(([,n])=>n>0)
      .map(([spec,n])=>n+" "+spec.noun+(n===1?"":"s")).join(" · "),
    camera:cam=>followed()?.camera(cam)??false,
    chase:(cam,target,dt)=>followed()?.chase(cam,target,dt)??false,
    followed:()=>followed()?.followed()??null,
    get focus(){return followed()?.focus??null;},
    get poses(){return poses;},
    tick(dt){
      const other=watch();
      if(other!==watched){watched=other;layers.forEach(l=>l.follow(-1));}
      near.length=0;
      near.push(camera.position,groundAhead(camera,facing,look));
      const drone=watch(),focus=followed()?.focus;
      if(focus)near.push(focus);
      else if(drone)near.push(drone);
      const centres=focusPoints?focusPoints():near;
      life.focusOn(centres);
      life.share(poses);
      if(dt>0){
        life.step(dt);
        for(const k of made)k.fleet.step(dt);
        for(const demo of demos)demo.step();
      }
      for(const layer of layers)layer.draw(dt);
      street.draw(near,dt);
      if(!moving)return;
      moving.focusOn(centres);
      if(dt>0){moving.step(dt);riders?.step();}
      movingLayer.draw();
    },
    dispose(){
      for(const layer of layers)layer.dispose();
      street.dispose();
      movingLayer?.dispose();
    }
  };
}

function servesOrders(net,dock,stops){
  const component=net.component[net.edges[dock.edge].from];
  const spots=role=>stops.filter(p=>p.role===role).map(p=>spotFor(net,p,component)).filter(Boolean);
  const from=spots("pickup").filter(spot=>groundRoute(net,dock,spot)),to=spots("drop").filter(spot=>groundRoute(net,spot,dock));
  return from.some(a=>to.some(b=>groundRoute(net,a,b)));
}

function dockRoom(graph,scale){
  const ways=graph.edges.filter(e=>!e.tunnel&&e.points.length>1&&(LIFE_CLASSES.walk.has(e.class)||e.kind==="road"&&LIFE_CLASSES.car.has(e.class)));
  const near=edgeBucket(ways),walk=STREET.walkHalf*scale,widest=Math.max(0,...ways.map(e=>e.width??0))/2;
  return (x,z,r)=>{
    for(const k of near(x,z,r+Math.max(walk,widest))){
      const e=ways[k],gap=project(e.points,x,z).d;
      const keep=Math.max(LIFE_CLASSES.walk.has(e.class)?walk:0,e.kind==="road"&&LIFE_CLASSES.car.has(e.class)?(e.width??0)/2:0);
      if(gap<r+keep)return false;
    }
    return true;
  };
}

export function pickupDocks(graph,{scale,start,pickups}){
  const room=dockRoom(graph,scale),taken=[],apron=STREET.apron*scale,seat=DOCK_SEAT*scale;
  let next=0;
  const fits=(bay,yaw)=>{
    const circles=[[bay.x,bay.z],[bay.x-Math.cos(yaw)*seat,bay.z-Math.sin(yaw)*seat]];
    return circles.every(([x,z])=>room(x,z,apron)&&!taken.some(t=>Math.hypot(t[0]-x,t[1]-z)<3*apron));
  };
  const one=(net,home,reaches)=>homeDock(net,home,{away:HOME_SIDE_M,fits,reaches});
  return (net,count)=>{
    const docks=[];
    for(let i=0;i<count;i++){
      const pickup=pickups.length?pickups[next++%pickups.length]:null;
      const dock=(pickup&&one(net,[pickup.x,pickup.z]))??one(net,start,[40,160,640])??dockSpots(net,start,count)[i];
      if(!dock)continue;
      taken.push([dock.bay.x,dock.bay.z],[dock.bay.x-Math.cos(dock.yaw)*seat,dock.bay.z-Math.sin(dock.yaw)*seat]);
      docks.push(dock);
    }
    return docks;
  };
}

export function roverDispatch(fleet,targets){
  const joined=new Set();
  let next=0;
  return {
    joined,
    step(){
      for(const v of fleet.vehicles){
        if(joined.has(v.id)||v.busy||v.charge<DEMO_CHARGE||!targets.length)continue;
        for(let tries=0;tries<targets.length;tries++){
          const t=targets[next++%targets.length];
          const parcel=v.carries.length?{name:v.carries[next%v.carries.length]}:null;
          if(v.assign({id:null,kind:"deliver",from:null,to:{name:t.name,x:t.x,z:t.z},parcel,at:null,due:null}))break;
        }
      }
    },
    join(side){
      return fleet.vehicles.map(v=>{
        const enrolled=side.join(v)??{accepted:true};
        if(enrolled.accepted!==false)joined.add(v.id);
        return {id:v.id,kind:v.kind,accepted:enrolled.accepted!==false};
      });
    }
  };
}

export function dockApron(fleet){
  const r=STREET.apron*fleet.scale,seat=DOCK_SEAT*fleet.scale;
  return fleet.docks.flatMap(d=>[{x:d.bay.x,z:d.bay.z,r},{x:d.bay.x-Math.cos(d.yaw)*seat,z:d.bay.z-Math.sin(d.yaw)*seat,r}]);
}

export function streetLife(graph,obstacles,{scale,seed,keep=[],radius=STREET.radius*scale,unseen=null,stations=[],builds=[1]}){
  const carHalf=STREET.carHalf*scale,walkHalf=STREET.walkHalf*scale;
  const allowWet=e=>Boolean(e.bridge)||e.class==="pier";
  const kept=(x,z)=>keep.some(k=>Math.hypot(k.x-x,k.z-z)<k.r);
  const dryOf=view=>({...view,solid:(x,z)=>view.solid(x,z)||view.wet(x,z)});
  const dry=dryOf(obstacles),bank=bridgeBanks(graph,obstacles.wet,scale),banked=new WeakMap();
  const ground=e=>{
    if(allowWet(e))return obstacles;
    if(!banked.has(e)){const near=bank(e);banked.set(e,near?dryOf(besideBridge(obstacles,near)):dry);}
    return banked.get(e);
  };
  const walkGround=e=>({...ground(e),solid:(x,z)=>ground(e).solid(x,z)||kept(x,z)});
  const walked=new WeakMap();
  return cityLife(graph,{scale,seed,radius,unseen,stations,builds,
    open:(x,z)=>!dry.solid(x,z)&&!kept(x,z)&&!obstacles.post(x,z,STREET.walkHalf*scale/2),
    clearCar:(points,e)=>wayClear(ground(e),points,{clear:carHalf,wet:allowWet(e)}),
    clearWalk:(points,e)=>{
      if(!walked.has(e))walked.set(e,wayClear(walkGround(e),points,{clear:walkHalf,wet:allowWet(e)}));
      return walked.get(e);
    }});
}

export function streetFleet(net,lifeOf,{home,count,seed,source=null,docks=null,steer=null,routes=null}){
  return createGroundFleet(net,{home,count,seed,source,docks,steer,routes,
    crossing:(node,time,need,point)=>lifeOf().mayCross(node,time,need,point),
    wait:(node,need)=>lifeOf().crossingWait(node,need),
    clear:(x0,z0,x,z,r)=>!lifeOf().bodyAt(x,z,r)&&!lifeOf().personNearer(x0,z0,x,z,r)});
}

export function groundAhead(camera,dir,out){
  camera.getWorldDirection(dir);
  const p=camera.position;
  if(dir.y>-STREET.tilt){out.x=p.x+dir.x*STREET.ahead;out.z=p.z+dir.z*STREET.ahead;return out;}
  const t=Math.min(STREET.reach,p.y/-dir.y);
  out.x=p.x+dir.x*t;out.z=p.z+dir.z*t;
  return out;
}

const STREET=Object.freeze({radius:160,eyeline:1,frame:1.15,apron:1.4,carHalf:1.45,walkHalf:.6,tilt:.05,ahead:24,reach:240,poles:64,refresh:.5,reachM:1.2,headUp:2.9,headOut:.4,head:1.25,stride:1.4,
  cars:Object.freeze({hatchback:"city_hatchback",taxi:"city_taxi",van:"city_van",truck:"city_truck",bus:"city_bus"})});

export function streetLayer(T,{parent,life,assets,solid,scale}){
  const kit=actorKit(T,assets),size=scale;
  parent.add(kit.group);
  kit.group.name="Street life";
  const kinds=[...new Set(life.cars.map(c=>c.kind))];
  const fleets=kinds.map(kind=>{
    const cars=life.cars.filter(c=>c.kind===kind);
    const mesh=kit.batch("Mapped street "+kind,STREET.cars[kind],cars.length,actorMaterial(T,{lamps:true}));
    kit.paint(mesh,cars.map(c=>CAR[c.paint%CAR.length]));
    return {mesh,cars};
  }).filter(f=>f.mesh);
  const crowd=PEOPLE_KINDS.some(p=>assets.get(p.model))?peopleLayer(T,{kit,assets,walkers:life.walkers,scale}):null;
  const people=crowd?null:kit.batch("Mapped pedestrians","city_pedestrian",life.walkers.length,actorMaterial(T,{walk:[.9,1.43,.19]}),{stride:true});
  kit.paint(people,life.walkers.map(w=>CLOTHES[w.paint%CLOTHES.length]));
  const poles=kit.batch("Mapped traffic signals","city_signal",STREET.poles,actorMaterial(T));
  const heads=kit.batch("Mapped signal lights","city_lamp",STREET.poles,actorMaterial(T,{basic:true}));
  let shown=[],since=Infinity;
  const polesNear=points=>{
    const list=[];
    for(const signal of life.signalsNear(points)){
      const reach=(signal.width/2+STREET.reachM*scale)*Math.SQRT2;
      for(const group of [0,1]){
        const axis=signal.axis+(group?Math.PI/2:0),a=axis+Math.PI/4;
        const x=signal.x+Math.cos(a)*reach,z=signal.z+Math.sin(a)*reach;
        if(solid(x,z))continue;
        list.push({signal,group,x,z,yaw:Math.PI-axis});
        if(list.length>=STREET.poles)return list;
      }
    }
    return list;
  };
  function draw(points,dt){
    since+=dt;
    if(since>=STREET.refresh){
      since=0;shown=polesNear(points);
      if(poles){poles.count=shown.length;shown.forEach((p,i)=>kit.place(poles,i,p.x,0,p.z,p.yaw,size));poles.instanceMatrix.needsUpdate=true;}
      if(heads){
        heads.count=shown.length;
        shown.forEach((p,i)=>{
          const c=Math.cos(p.yaw),s=Math.sin(p.yaw),out=STREET.headOut*size;
          kit.place(heads,i,p.x+c*out,STREET.headUp*size,p.z-s*out,p.yaw,size*STREET.head);
        });
        heads.instanceMatrix.needsUpdate=true;
      }
    }
    if(heads&&shown.length){
      shown.forEach((p,i)=>heads.setColorAt(i,kit.color.setHex(LIGHT[signalLight(p.signal,p.group,life.time)])));
      heads.instanceColor.needsUpdate=true;
    }
    for(const {mesh,cars} of fleets){
      cars.forEach((c,i)=>kit.pose(mesh,i,c.pose.x,0,c.pose.z,Math.cos(c.pose.yaw),-Math.sin(c.pose.yaw),c.way?size:0));
      mesh.instanceMatrix.needsUpdate=true;
    }
    if(people){
      const stride=people.geometry.getAttribute("stride");
      life.walkers.forEach((w,i)=>{
        kit.pose(people,i,w.pose.x,0,w.pose.z,Math.cos(w.pose.yaw),-Math.sin(w.pose.yaw),w.way?size:0);
        stride.array[i]=w.stride/(STREET.stride*scale)*Math.PI;
      });
      stride.needsUpdate=true;
      people.instanceMatrix.needsUpdate=true;
    }
    crowd?.draw(points,dt);
  }
  return {group:kit.group,draw,dispose:()=>kit.dispose(),summary:()=>kit.summary()};
}
