export const WATER_DROP={river:6.5,canal:2};
export const DROP_PER_WIDTH=1/6;
export const LEAST_DROP=1;
export const WALK_RISE=1.5;
export const DECK_DEPTH_METRES=.6;

const CHANNEL=new Set(["river","canal"]);
const JOINS=new Set(["water","basin","harbour"]);
const TILT=7e-4,COS=Math.cos(TILT),SIN=Math.sin(TILT),EPS=1e-9,TOUCH=.05,HASH=16;

const tilt=([x,z])=>[x*COS-z*SIN,x*SIN+z*COS];
const untilt=([x,z])=>[x*COS+z*SIN,-x*SIN+z*COS];

function insideRing(x,z,ring){
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [xi,zi]=ring[i],[xj,zj]=ring[j];
    if((zi>z)!==(zj>z)&&x<(xj-xi)*(z-zi)/(zj-zi)+xi)inside=!inside;
  }
  return inside;
}

export function insideRings(rings,x,z){
  return rings.reduce((inside,ring)=>insideRing(x,z,ring)!==inside,false);
}

function boundsOf(rings){
  let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity;
  for(const ring of rings)for(const [x,z] of ring){x0=Math.min(x0,x);x1=Math.max(x1,x);z0=Math.min(z0,z);z1=Math.max(z1,z);}
  return [x0,x1,z0,z1];
}

function overlapping([a0,a1,a2,a3],[b0,b1,b2,b3],pad=0){
  return a0<=b1+pad&&b0<=a1+pad&&a2<=b3+pad&&b2<=a3+pad;
}

function segmentGap(x,z,[ax,az],[bx,bz]){
  const dx=bx-ax,dz=bz-az,length=dx*dx+dz*dz;
  const t=length?Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/length)):0;
  return Math.hypot(x-ax-dx*t,z-az-dz*t);
}

function nearRings(rings,x,z){
  return rings.some(ring=>ring.some((p,i)=>segmentGap(x,z,p,ring[(i+1)%ring.length])<=TOUCH));
}

function touches(a,b){
  const reach=(from,to)=>from.rings.some(ring=>ring.some(([x,z])=>insideRings(to.rings,x,z)||nearRings(to.rings,x,z)));
  return overlapping(a.box,b.box,TOUCH)&&(reach(a,b)||reach(b,a));
}

function crossedBy(lines,polygon){
  return lines.some(w=>w.line.some(([x,z],i)=>{
    if(insideRings(polygon.rings,x,z))return true;
    const next=w.line[i+1];
    return next?insideRings(polygon.rings,(x+next[0])/2,(z+next[1])/2):false;
  }));
}

function seedKind(polygon,lines){
  if(CHANNEL.has(polygon.k))return polygon.k;
  if(polygon.k!=="water")return null;
  const flowing=["river","canal"].find(kind=>crossedBy(lines.filter(w=>w.k===kind&&overlapping(w.box,polygon.box)),polygon));
  return flowing??null;
}

function grow(items,start,joinable){
  const members=[start],queue=[start];
  start.component=true;
  while(queue.length){
    const here=queue.pop();
    for(const other of items){
      if(other.component||!joinable(other,here)||!touches(here,other))continue;
      other.component=true;
      members.push(other);
      if(other.k!=="lock")queue.push(other);
    }
  }
  return members;
}

function ringArea(ring){
  return Math.abs(ring.reduce((sum,[x,z],i)=>{const [u,v]=ring[(i+1)%ring.length];return sum+x*v-u*z;},0)/2);
}

function perimeter(ring){
  return ring.reduce((sum,p,i)=>{const q=ring[(i+1)%ring.length];return sum+Math.hypot(q[0]-p[0],q[1]-p[1]);},0);
}

function widthOf(members){
  const area=members.reduce((sum,m)=>sum+ringArea(m.rings[0]),0),edge=members.reduce((sum,m)=>sum+perimeter(m.rings[0]),0);
  return edge?2*area/edge:0;
}

function leadingKind(members){
  const votes={river:0,canal:0};
  for(const m of members)if(m.seed)votes[m.seed]+=ringArea(m.rings[0]);
  return votes.river>=votes.canal?"river":"canal";
}

export function waterChannels(area){
  const lines=(area.waterways??[]).filter(w=>CHANNEL.has(w.k)).map(w=>({...w,box:boundsOf([w.line])}));
  const items=area.water.map((polygon,index)=>({index,k:polygon.k,rings:polygon.rings,box:boundsOf(polygon.rings),seed:null,component:false}));
  for(const item of items)item.seed=seedKind(item,lines);
  const joinable=(other,here)=>other.seed||other.k==="lock"||(JOINS.has(other.k)&&here.k!=="lock");
  const components=[];
  for(const item of items){
    if(!item.seed||item.component)continue;
    const members=grow(items,item,joinable);
    const kind=leadingKind(members),width=widthOf(members)/area.scale;
    const drop=Math.min(WATER_DROP[kind],Math.max(LEAST_DROP,width*DROP_PER_WIDTH));
    components.push({kind,width,drop,level:-drop*area.scale,water:members.map(m=>m.index).sort((p,q)=>p-q)});
  }
  return components;
}

function edgesOf(polygons,group,offset){
  const edges=[];
  polygons.forEach((rings,polygon)=>{
    for(const ring of rings)for(let i=0;i<ring.length;i++){
      const a=tilt(ring[i]),b=tilt(ring[(i+1)%ring.length]);
      if(Math.abs(a[1]-b[1])<EPS)continue;
      const [lo,hi]=a[1]<b[1]?[a,b]:[b,a];
      edges.push({x0:lo[0],z0:lo[1],x1:hi[0],z1:hi[1],group,polygon:offset+polygon});
    }
  });
  return edges;
}

const xAt=(e,z)=>e.x0+(e.x1-e.x0)*(z-e.z0)/(e.z1-e.z0);

function crossingHeight(a,b){
  const rx=a.x1-a.x0,rz=a.z1-a.z0,sx=b.x1-b.x0,sz=b.z1-b.z0,den=rx*sz-rz*sx;
  if(Math.abs(den)<EPS)return null;
  const qx=b.x0-a.x0,qz=b.z0-a.z0,t=(qx*sz-qz*sx)/den,u=(qx*rz-qz*rx)/den;
  return t>EPS&&t<1-EPS&&u>EPS&&u<1-EPS?a.z0+rz*t:null;
}

function crossingHeights(edges){
  const cells=new Map(),found=[],seen=new Int32Array(edges.length).fill(-1);
  edges.forEach((e,i)=>{
    for(let cx=Math.floor(Math.min(e.x0,e.x1)/HASH);cx<=Math.floor(Math.max(e.x0,e.x1)/HASH);cx++)
      for(let cz=Math.floor(e.z0/HASH);cz<=Math.floor(e.z1/HASH);cz++){
        const key=cx+":"+cz;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(i);
      }
  });
  edges.forEach((e,i)=>{
    for(let cx=Math.floor(Math.min(e.x0,e.x1)/HASH);cx<=Math.floor(Math.max(e.x0,e.x1)/HASH);cx++)
      for(let cz=Math.floor(e.z0/HASH);cz<=Math.floor(e.z1/HASH);cz++){
        for(const j of cells.get(cx+":"+cz)){
          if(j<=i||seen[j]===i)continue;
          seen[j]=i;
          const z=crossingHeight(e,edges[j]);
          if(z!==null)found.push(z);
        }
      }
  });
  return found;
}

function eventsOf(edges){
  const all=[...edges.flatMap(e=>[e.z0,e.z1]),...crossingHeights(edges)].sort((p,q)=>p-q);
  return all.filter((z,i)=>i===0||z-all[i-1]>EPS);
}

function sweepSlabs(edges,groups,visit){
  const events=eventsOf(edges),byStart=[...edges].sort((p,q)=>p.z0-q.z0),counts=new Int32Array(groups.length);
  const parity=new Uint8Array(edges.reduce((n,e)=>Math.max(n,e.polygon+1),0));
  let active=[],next=0;
  for(let k=0;k+1<events.length;k++){
    const za=events[k],zb=events[k+1],zm=(za+zb)/2;
    while(next<byStart.length&&byStart[next].z0<=za+EPS)active.push(byStart[next++]);
    active=active.filter(e=>e.z1>za+EPS);
    for(const e of active)e.at=xAt(e,zm);
    active.sort((p,q)=>p.at-q.at);
    const states=new Int32Array(active.length);
    active.forEach((e,i)=>{
      parity[e.polygon]^=1;
      counts[e.group]+=parity[e.polygon]?1:-1;
      states[i]=counts.reduce((mask,n,g)=>n>0?mask|1<<g:mask,0);
    });
    for(const e of active)parity[e.polygon]=0;
    counts.fill(0);
    visit(za,zb,active,states);
  }
}

function lastCoincident(active,i,za,zb){
  let last=i;
  while(last+1<active.length&&Math.abs(xAt(active[last+1],za)-xAt(active[i],za))<EPS&&Math.abs(xAt(active[last+1],zb)-xAt(active[i],zb))<EPS)last++;
  return last;
}

export function carve(groups,keep){
  const edges=groups.flatMap((polygons,group)=>edgesOf(polygons,group,groups.slice(0,group).reduce((n,g)=>n+g.length,0)));
  const pieces=[],open=new Map(),walls=[],runs=new Map();
  const flags=Array.from({length:1<<groups.length},(_,mask)=>groups.map((_,g)=>Boolean(mask&1<<g)));
  const kept=flags.map(f=>keep(f)??null);
  sweepSlabs(edges,groups,(za,zb,active,states)=>{
    for(let i=0;i<active.length;){
      const last=lastCoincident(active,i,za,zb),left=i?states[i-1]:0,right=states[last];
      if(left!==right)extendWall(runs,walls,active[i],za,zb,left,right);
      const which=last+1<active.length?kept[right]:null;
      if(which)extendPiece(open,pieces,active[last],active[last+1],za,zb,which);
      i=last+1;
    }
  });
  return {pieces:pieces.map(piece=>({which:piece.which,corners:trapezoid(piece)})).filter(p=>p.corners.length>=3),walls:walls.map(w=>wallOf(w,flags))};
}

function extendWall(runs,walls,edge,za,zb,left,right){
  const run=runs.get(edge),key=left*1024+right;
  if(run&&run.key===key&&Math.abs(run.zb-za)<EPS){run.zb=zb;return;}
  const fresh={edge,za,zb,key,left,right};
  runs.set(edge,fresh);
  walls.push(fresh);
}

function extendPiece(open,pieces,left,right,za,zb,which){
  const piece=open.get(left)?.get(right);
  if(piece&&piece.which===which&&Math.abs(piece.zb-za)<EPS){piece.zb=zb;return;}
  const fresh={left,right,za,zb,which};
  pieces.push(fresh);
  if(!open.has(left))open.set(left,new Map());
  open.get(left).set(right,fresh);
}

function trapezoid({left,right,za,zb}){
  const corners=[[xAt(left,za),za],[xAt(right,za),za],[xAt(right,zb),zb],[xAt(left,zb),zb]];
  const kept=corners.filter((p,i)=>{const q=corners[(i+1)%4];return Math.hypot(p[0]-q[0],p[1]-q[1])>EPS;});
  return kept.map(untilt);
}

function wallOf({edge,za,zb,left,right},flags){
  return {from:untilt([xAt(edge,za),za]),to:untilt([xAt(edge,zb),zb]),left:flags[left],right:flags[right]};
}

export function triangles(corners){
  const out=[];
  for(let i=1;i+1<corners.length;i++)out.push([corners[0],corners[i],corners[i+1]]);
  return out;
}

function clipRing(ring,inside,cut){
  const out=[];
  ring.forEach((p,i)=>{
    const q=ring[(i+1)%ring.length],pin=inside(p),qin=inside(q);
    if(pin)out.push(p);
    if(pin!==qin)out.push(cut(p,q));
  });
  return out;
}

export function clipToBox(rings,[x0,x1,z0,z1]){
  const sides=[
    [p=>p[0]>=x0,(p,q)=>[x0,p[1]+(q[1]-p[1])*(x0-p[0])/(q[0]-p[0])]],
    [p=>p[0]<=x1,(p,q)=>[x1,p[1]+(q[1]-p[1])*(x1-p[0])/(q[0]-p[0])]],
    [p=>p[1]>=z0,(p,q)=>[p[0]+(q[0]-p[0])*(z0-p[1])/(q[1]-p[1]),z0]],
    [p=>p[1]<=z1,(p,q)=>[p[0]+(q[0]-p[0])*(z1-p[1])/(q[1]-p[1]),z1]]];
  return rings.map(ring=>sides.reduce((r,[inside,cut])=>r.length?clipRing(r,inside,cut):r,ring)).filter(r=>r.length>=3);
}

export function boxOf(rings,pad=0){
  const [x0,x1,z0,z1]=boundsOf(rings);
  return [x0-pad,x1+pad,z0-pad,z1+pad];
}

export function waterSurface(area,systems,cell=32){
  const levels=new Map(systems.flatMap(s=>s.water.map(i=>[i,s.level])));
  const cells=new Map();
  area.water.forEach((polygon,index)=>{
    const [x0,x1,z0,z1]=boundsOf(polygon.rings);
    for(let i=Math.floor(x0/cell);i<=Math.floor(x1/cell);i++)for(let j=Math.floor(z0/cell);j<=Math.floor(z1/cell);j++){
      const key=i+":"+j;
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(index);
    }
  });
  return (x,z)=>{
    let found=null;
    for(const index of cells.get(Math.floor(x/cell)+":"+Math.floor(z/cell))??[]){
      if(!insideRings(area.water[index].rings,x,z))continue;
      const level=levels.get(index)??0;
      found=found===null?level:Math.min(found,level);
    }
    return found;
  };
}

function segmentCrossing([ax,az],[bx,bz],[cx,cz],[dx,dz]){
  const rx=bx-ax,rz=bz-az,sx=dx-cx,sz=dz-cz,den=rx*sz-rz*sx;
  if(Math.abs(den)<EPS)return null;
  const t=((cx-ax)*sz-(cz-az)*sx)/den,u=((cx-ax)*rz-(cz-az)*rx)/den;
  return t>EPS&&t<1-EPS&&u>=-EPS&&u<=1+EPS?t:null;
}

const carvings=new WeakMap();

export function channelCarving(area){
  if(!carvings.has(area))carvings.set(area,area.world.channels.map(system=>carve([system.water.map(i=>area.water[i].rings)],([wet])=>wet?"water":null)));
  return carvings.get(area);
}

export function nearWall(index,[x,z],reach){
  const {segments,cells,cell}=index;
  for(let i=Math.floor((x-reach)/cell);i<=Math.floor((x+reach)/cell);i++)
    for(let j=Math.floor((z-reach)/cell);j<=Math.floor((z+reach)/cell);j++)
      for(const k of cells.get(i+":"+j)??[])if(segmentGap(x,z,segments[k].from,segments[k].to)<=reach)return true;
  return false;
}

export function edgeIndex(segments,cell=HASH){
  const cells=new Map();
  segments.forEach((w,k)=>{
    const [x0,x1]=[Math.min(w.from[0],w.to[0]),Math.max(w.from[0],w.to[0])],[z0,z1]=[Math.min(w.from[1],w.to[1]),Math.max(w.from[1],w.to[1])];
    for(let i=Math.floor(x0/cell);i<=Math.floor(x1/cell);i++)for(let j=Math.floor(z0/cell);j<=Math.floor(z1/cell);j++){
      const key=i+":"+j;
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(k);
    }
  });
  return {segments,cells,cell};
}

function cutsAlong(index,p,q){
  const {segments,cells,cell}=index,found=new Set(),ts=[];
  for(let i=Math.floor(Math.min(p[0],q[0])/cell);i<=Math.floor(Math.max(p[0],q[0])/cell);i++)
    for(let j=Math.floor(Math.min(p[1],q[1])/cell);j<=Math.floor(Math.max(p[1],q[1])/cell);j++)
      for(const k of cells.get(i+":"+j)??[]){
        if(found.has(k))continue;
        found.add(k);
        const t=segmentCrossing(p,q,segments[k].from,segments[k].to);
        if(t!==null)ts.push(t);
      }
  return ts.sort((a,b)=>a-b).filter((t,i,all)=>i===0||t-all[i-1]>EPS);
}

export function splitLine(line,index,classify){
  const runs=[];
  const add=(point,kind)=>{
    const last=runs.at(-1);
    if(last&&last.kind===kind){last.line.push(point);return;}
    runs.push({kind,line:last?[last.line.at(-1),point]:[point]});
  };
  for(let i=1;i<line.length;i++){
    const p=line[i-1],q=line[i],cuts=[0,...cutsAlong(index,p,q),1];
    if(i===1)runs.push({kind:null,line:[p]});
    for(let k=1;k<cuts.length;k++){
      const a=cuts[k-1],b=cuts[k],at=t=>[p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t],middle=at((a+b)/2);
      const kind=classify(middle[0],middle[1]);
      if(runs.length===1&&runs[0].kind===null)runs[0].kind=kind;
      add(at(b),kind);
    }
  }
  return runs.filter(r=>r.line.length>=2);
}

export function quaySpot(rings,landAt,[x,z],setback){
  const spots=rings.flatMap(ring=>ring.map((a,i)=>nearestOn(a,ring[(i+1)%ring.length],x,z))).filter(Boolean).sort((p,q)=>p.d-q.d);
  for(const spot of spots){
    for(const [ux,uz] of outwardOf(spot,x,z)){
      const at=[spot.x+ux*setback,spot.z+uz*setback];
      if(landAt(at[0],at[1]))return at;
    }
  }
  return null;
}

function nearestOn([ax,az],[bx,bz],x,z){
  const dx=bx-ax,dz=bz-az,l=dx*dx+dz*dz;
  if(l<1e-12)return null;
  const t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/l)),qx=ax+dx*t,qz=az+dz*t,n=Math.sqrt(l);
  return {x:qx,z:qz,d:Math.hypot(qx-x,qz-z),nx:-dz/n,nz:dx/n};
}

function outwardOf({x,z,d,nx,nz},px,pz){
  if(d>1e-9)return [[(x-px)/d,(z-pz)/d]];
  return [[nx,nz],[-nx,-nz]];
}
