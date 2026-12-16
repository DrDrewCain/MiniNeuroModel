export const LIFE_CLASSES=Object.freeze({
  car:new Set(["motorway","motorway_link","trunk","trunk_link","primary","primary_link","secondary","secondary_link","tertiary","tertiary_link","residential","unclassified","living_street"]),
  major:new Set(["trunk","primary","secondary","tertiary"]),
  walk:new Set(["sidewalk","footway","crossing","pedestrian","path","living_street"])
});

export const CYCLE=36;
const EDGE_M=12,AXLE=.3,SPARE_M=.1,CAR_SPARE_M=.2,NEED_SPARE=4,GUEST_TURN_S=.5,DODGE_S=4,DODGE_SPARE_M=.2,DODGE_MAX_M=1.6,SHIFT_M=1,DANGLE_M=4,GUEST_M=.45,WALKER_M=.3,CLEAR_M=.5,TURN_S=4,SPAN_DEPTH=4,CLUSTER_M=30,GREEN=14,AMBER=3,BUCKET=16,NEAR=64,SIGNAL_REACH_M=14,YIELD_M=18,STOP_M=3,GAP_M=2.5,LANE_SIDE=.25,WALK_SIDE_M=.55;
const CARS=Object.freeze([["hatchback",18,4.4,.92],["taxi",9,4.6,1.08],["van",8,5.7,1.16],["truck",4,7.9,1.39],["bus",3,12,1.44]]);
const CAR_SPEED_M=8,WALK_SPEED_M=1.35,PEOPLE=72,PERSON_M=.6,JUNCTION_M=6,STUCK_S=40,RIM=.7,PLAN_M=40,PLAN_MAX=12,CROSS_HALF_M=2,SAMPLE_M=.5;
const RIDER_SHARE=.3,RIDER_TURN=.04,RIDER_QUEUE=6,ROUTE_M=240,AIM_M=100,ACCESS_M=40,RIDER_WAIT_S=240,MAKE_WAY_M=2;
const OUT_STEP_M=.7,OUT_SEARCH_M=8,OUT_GAP_S=3,OWED_S=90,OWED_MAX=12;
const KERB_REACH_M=4,KERB_STEP_M=.1;
const RAIL_HALF_M=2,RAIL_SIN=.3,RAIL_WARN_M=120;

function hashOf(...parts){
  let h=2166136261;
  for(const part of parts)for(const ch of String(part)){h^=ch.charCodeAt(0);h=Math.imul(h,16777619);}
  return h>>>0;
}

function randomFrom(seed){
  let s=hashOf("life",seed)||1;
  return ()=>{
    s^=s<<13;s>>>=0;s^=s>>>17;s^=s<<5;s>>>=0;
    return s/4294967296;
  };
}

function shifted(points,distance){
  if(!distance)return points;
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
    const k=Math.min(2,1/Math.max(1e-6,nx*b[0]+nz*b[1]));
    return [p[0]+nx*distance*k,p[1]+nz*distance*k];
  });
}

function cumulative(points){
  const cum=[0];
  for(let i=1;i<points.length;i++)cum.push(cum[i-1]+Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]));
  return cum;
}

export function alongLine(way,s,out){
  const {points,cum}=way;
  let i=Math.max(1,Math.min(out.hint??1,points.length-1));
  while(i>1&&cum[i-1]>s)i--;
  while(i<points.length-1&&cum[i]<s)i++;
  const s0=cum[i-1],s1=cum[i],t=s1>s0?Math.max(0,Math.min(1,(s-s0)/(s1-s0))):0;
  const [px,pz]=points[i-1],[qx,qz]=points[i];
  out.x=px+(qx-px)*t;out.z=pz+(qz-pz)*t;out.yaw=Math.atan2(qz-pz,qx-px);out.hint=i;
  return out;
}

const bearingFrom=(points,atStart)=>{
  const [a,b]=atStart?[points[0],points[1]]:[points[points.length-1],points[points.length-2]];
  return Math.atan2(b[1]-a[1],b[0]-a[0]);
};
const axisGap=(a,b)=>{const d=Math.abs(((a-b)%Math.PI+Math.PI)%Math.PI);return Math.min(d,Math.PI-d);};

function bucketIndex(items,pointOf){
  const cells=new Map();
  items.forEach((item,k)=>{
    const [x,z]=pointOf(item),key=Math.floor(x/BUCKET)*65536+Math.floor(z/BUCKET);
    if(!cells.has(key))cells.set(key,[]);
    cells.get(key).push(k);
  });
  return (x,z,reach)=>{
    const found=[];
    for(let i=Math.floor((x-reach)/BUCKET);i<=Math.floor((x+reach)/BUCKET);i++)for(let j=Math.floor((z-reach)/BUCKET);j<=Math.floor((z+reach)/BUCKET);j++)
      for(const k of cells.get(i*65536+j)??[])found.push(k);
    return found;
  };
}

export function signalLight(signal,group,time){
  const t=((time+signal.offset)%CYCLE+CYCLE)%CYCLE,start=group?CYCLE/2:0,u=((t-start)%CYCLE+CYCLE)%CYCLE;
  return u<GREEN?"green":u<GREEN+AMBER?"amber":"red";
}

export function walkOpen(signal,crossed,time){
  return signalLight(signal,crossed,time)==="red"&&signalLight(signal,1-crossed,time)==="green";
}

function buildSignals(graph,carEdges,scale){
  const touching=new Map();
  for(const e of carEdges)for(const [node,atStart] of [[e.from,true],[e.to,false]]){
    if(!touching.has(node))touching.set(node,[]);
    touching.get(node).push({edge:e,bearing:bearingFrom(e.points,atStart)});
  }
  const signals=[];
  for(const [node,list] of touching){
    if(list.length<3||!list.some(t=>LIFE_CLASSES.major.has(t.edge.class)))continue;
    const reference=list.find(t=>LIFE_CLASSES.major.has(t.edge.class)).bearing;
    const n=graph.nodes[node],width=Math.max(...list.map(t=>t.edge.width??0));
    signals.push({node,x:n.x,z:n.z,axis:reference,width,list});
  }
  const near=bucketIndex(signals,g=>[g.x,g.z]),reach=CLUSTER_M*scale,parent=signals.map((_,i)=>i);
  const find=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;};
  signals.forEach((g,i)=>{for(const k of near(g.x,g.z,reach))if(Math.hypot(signals[k].x-g.x,signals[k].z-g.z)<=reach)parent[find(k)]=find(i);});
  const lead=new Map();
  signals.forEach((g,i)=>{const root=find(i);if(!lead.has(root)||g.node<lead.get(root).node)lead.set(root,g);});
  return signals.map((g,i)=>{
    const head=lead.get(find(i));
    return {node:g.node,x:g.x,z:g.z,width:g.width,axis:head.axis,offset:hashOf("signal",head.node)%CYCLE,cluster:head.node,
      groups:new Map(g.list.map(t=>[t.edge.edge,axisGap(t.bearing,head.axis)<Math.PI/4?0:1]))};
  });
}

function segmentHit(a,b,c,d){
  const rx=b[0]-a[0],rz=b[1]-a[1],sx=d[0]-c[0],sz=d[1]-c[1],den=rx*sz-rz*sx;
  if(Math.abs(den)<1e-12)return null;
  const t=((c[0]-a[0])*sz-(c[1]-a[1])*sx)/den,u=((c[0]-a[0])*rz-(c[1]-a[1])*rx)/den;
  return t>=0&&t<=1&&u>=0&&u<=1?[a[0]+rx*t,a[1]+rz*t]:null;
}

function levelOf(e){
  return (e.layer??0)+(e.bridge?1:0);
}

function cornersOf(pose,length,half){
  const h=length/2,cs=Math.cos(pose.yaw),sn=Math.sin(pose.yaw);
  return [[h,half],[h,-half],[-h,-half],[-h,half]].map(([a,b])=>[pose.x+a*cs-b*sn,pose.z+a*sn+b*cs]);
}

function hiddenJunctions(carEdges,scale){
  const segments=[];
  for(const e of carEdges)for(let i=1;i<e.points.length;i++)segments.push({edge:e,a:e.points[i-1],b:e.points[i]});
  const near=bucketIndex(segments,g=>[(g.a[0]+g.b[0])/2,(g.a[1]+g.b[1])/2]),found=[],seen=new Set();
  const level=levelOf;
  for(const g of segments){
    const reach=Math.hypot(g.b[0]-g.a[0],g.b[1]-g.a[1])/2+BUCKET;
    for(const k of near((g.a[0]+g.b[0])/2,(g.a[1]+g.b[1])/2,reach)){
      const h=segments[k],a=g.edge,b=h.edge;
      if(a===b||level(a)!==level(b)||[a.from,a.to].some(n=>n===b.from||n===b.to))continue;
      const key=a.edge<b.edge?a.edge+"|"+b.edge:b.edge+"|"+a.edge;
      if(seen.has(key))continue;
      const p=segmentHit(g.a,g.b,h.a,h.b);
      if(!p)continue;
      seen.add(key);
      found.push({node:"cut:"+key,x:p[0],z:p[1],edges:[a.edge,b.edge]});
    }
  }
  const degree=new Map();
  for(const e of carEdges)for(const n of [e.from,e.to])degree.set(n,(degree.get(n)??0)+1);
  for(const e of carEdges)for(const [node,end] of [[e.from,e.points[0]],[e.to,e.points[e.points.length-1]]]){
    if(degree.get(node)!==1)continue;
    let best=null;
    for(const k of near(end[0],end[1],BUCKET)){
      const g=segments[k],o=g.edge;
      if(o===e||level(o)!==level(e)||o.from===node||o.to===node)continue;
      const dx=g.b[0]-g.a[0],dz=g.b[1]-g.a[1],l2=dx*dx+dz*dz,t=l2?Math.max(0,Math.min(1,((end[0]-g.a[0])*dx+(end[1]-g.a[1])*dz)/l2)):0;
      const x=g.a[0]+dx*t,z=g.a[1]+dz*t,d=Math.hypot(x-end[0],z-end[1]);
      if(d<=(o.width??0)/2+DANGLE_M*scale&&(!best||d<best.d))best={d,x,z,o};
    }
    if(best)found.push({node:"end:"+node,x:best.x,z:best.z,edges:[e.edge,best.o.edge]});
  }
  return found;
}

function layTracks(ways,rails,scale){
  const byStreet=new Map();
  for(const way of ways){
    way.tracks=[];
    if(way.edge.bridge)continue;
    if(!byStreet.has(way.edge.id))byStreet.set(way.edge.id,[]);
    byStreet.get(way.edge.id).push(way);
  }
  for(const rail of rails)for(const way of byStreet.get(rail.street)??[]){
    const s=projectOn(way,rail.x,rail.z),p=alongLine(way,s,{hint:1});
    if(Math.hypot(p.x-rail.x,p.z-rail.z)>(way.edge.width??0)/2+RAIL_HALF_M*scale)continue;
    const sin=Math.abs(Math.cos(p.yaw)*rail.dz-Math.sin(p.yaw)*rail.dx);
    way.tracks.push({s,reach:RAIL_HALF_M*scale/Math.max(sin,RAIL_SIN),rail});
  }
  for(const way of ways)way.tracks.sort((a,b)=>a.s-b.s);
}

function trainCovers(pose,car,rail,lead,scale){
  const dx=rail.x-pose.x,dz=rail.z-pose.z,cs=Math.cos(pose.yaw),sn=Math.sin(pose.yaw);
  const along=dx*cs+dz*sn,side=Math.abs(-dx*sn+dz*cs),band=RAIL_HALF_M*scale;
  if(side>car.half+band)return false;
  if(Math.abs(along)<=car.length/2+band)return true;
  return lead&&along>0&&along<=car.length/2+RAIL_WARN_M*scale;
}

function mergeZones(zones,room){
  const out=[];
  for(const zone of zones){
    const last=out.at(-1);
    if(last&&zone.near-last.far<room){last.far=Math.max(last.far,zone.far);last.parts.push(zone);continue;}
    out.push({near:zone.near,far:zone.far,parts:[zone]});
  }
  return out;
}

function buildCrossings(graph,signals,scale){
  const segments=[];
  for(const e of graph.edges)if(e.kind==="road"&&!e.tunnel&&LIFE_CLASSES.car.has(e.class))
    for(let i=1;i<e.points.length;i++)segments.push({edge:e,a:e.points[i-1],b:e.points[i]});
  const roadNear=bucketIndex(segments,g=>[(g.a[0]+g.b[0])/2,(g.a[1]+g.b[1])/2]);
  const near=bucketIndex(signals,s=>[s.x,s.z]),reach=SIGNAL_REACH_M*scale,crossings=new Map();
  for(const e of graph.edges){
    if(e.class!=="crossing"||e.tunnel)continue;
    const hits=new Map();
    for(let i=1;i<e.points.length;i++){
      const a=e.points[i-1],b=e.points[i];
      for(const k of roadNear((a[0]+b[0])/2,(a[1]+b[1])/2,BUCKET)){
        const g=segments[k],p=segmentHit(a,b,g.a,g.b);
        if(p&&!hits.has(g.edge.edge))hits.set(g.edge.edge,{p,bearing:Math.atan2(g.b[1]-g.a[1],g.b[0]-g.a[0]),edge:g.edge});
      }
    }
    const hit=hits.values().next().value;
    if(!hit)continue;
    const [x,z]=hit.p;
    let signal=null,best=reach;
    for(const k of near(x,z,reach)){
      const s=signals[k],d=Math.hypot(s.x-x,s.z-z);
      if(d<=best){best=d;signal=s;}
    }
    const crossed=signal?(axisGap(hit.bearing,signal.axis)<Math.PI/4?0:1):0;
    const record={x,z,signal,crossed,road:hit.edge.edge,hits:[...hits.values()].map(h=>({road:h.edge.edge,x:h.p[0],z:h.p[1]}))};
    for(const n of [e.from,e.to])crossings.set(n,record);
  }
  return crossings;
}

function projectOn(way,x,z){
  let best=Infinity,at=0;
  for(let i=1;i<way.points.length;i++){
    const [px,pz]=way.points[i-1],[qx,qz]=way.points[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz;
    const t=l2?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0,d=Math.hypot(px+dx*t-x,pz+dz*t-z);
    if(d<best){best=d;at=way.cum[i-1]+t*(way.cum[i]-way.cum[i-1]);}
  }
  return at;
}

function mainNetwork(ways,out){
  const order=[],seen=new Set();
  for(const root of ways){
    if(seen.has(root))continue;
    seen.add(root);
    const stack=[[root,0]];
    while(stack.length){
      const top=stack[stack.length-1],next=onward(out,top[0]);
      if(top[1]<next.length){const way=next[top[1]++];if(!seen.has(way)){seen.add(way);stack.push([way,0]);}}
      else{order.push(top[0]);stack.pop();}
    }
  }
  const into=new Map();
  for(const way of ways)for(const next of onward(out,way)){if(!into.has(next))into.set(next,[]);into.get(next).push(way);}
  const group=new Map(),size=new Map();
  for(let i=order.length-1;i>=0;i--){
    const root=order[i];
    if(group.has(root))continue;
    group.set(root,root);
    let count=0;
    const stack=[root];
    while(stack.length){
      const way=stack.pop();count++;
      for(const from of into.get(way)??[])if(!group.has(from)){group.set(from,root);stack.push(from);}
    }
    size.set(root,count);
  }
  return way=>size.get(group.get(way))??0;
}

function entranceOf(station,ways,near,reach,joined){
  const options=[];
  for(const k of near(station.x,station.z,reach*3)){
    const way=ways[k];
    if(way.edge.class==="crossing")continue;
    const s=projectOn(way,station.x,station.z),p=alongLine(way,s,{hint:1}),d=Math.hypot(p.x-station.x,p.z-station.z);
    if(d<=reach)options.push({id:station.id??station.name,name:station.name,way,s,x:p.x,z:p.z,d,size:joined?.(way)??0});
  }
  const largest=Math.max(0,...options.map(o=>o.size));
  return options.filter(o=>o.size*2>=largest).reduce((best,o)=>!best||o.d<best.d?o:best,null);
}

function routeTo(out,start,s,target,reach){
  const atEnd=way=>way===target.way?target.s:way===target.way.back?way.length-target.s:null;
  const here=atEnd(start);
  if(here!==null&&here>=s)return {way:start,s:here,route:[]};
  const cost=new Map([[start,start.length-s]]),prev=new Map(),open=[start];
  while(open.length){
    let k=0;
    for(let i=1;i<open.length;i++)if(cost.get(open[i])<cost.get(open[k]))k=i;
    const way=open.splice(k,1)[0];
    if(way!==start&&atEnd(way)!==null){
      const route=[];
      for(let w=way;w!==start;w=prev.get(w))route.unshift(w);
      return {way,s:atEnd(way),route};
    }
    for(const next of onward(out,way)){
      const d=cost.get(way)+(atEnd(next)??next.length);
      if(d>reach||d>=(cost.get(next)??Infinity))continue;
      cost.set(next,cost.get(way)+next.length);prev.set(next,way);open.push(next);
    }
  }
  return null;
}

function linkWays(list){
  const out=new Map(),into=new Map();
  list.forEach((way,i)=>{
    way.index=i;
    if(!out.has(way.from))out.set(way.from,[]);
    out.get(way.from).push(way);
    into.set(way.to,(into.get(way.to)??0)+1);
  });
  return {ways:list,out,into};
}

function onward(out,way){
  return (out.get(way.to)??[]).filter(w=>w.edge!==way.edge);
}

function withoutDeadEnds(built,exit){
  let current=built;
  for(;;){
    const kept=current.ways.filter(way=>onward(current.out,way).length||exit(way.to));
    if(kept.length===current.ways.length)return current;
    const alive=new Set(kept);
    for(const way of kept)if(way.back&&!alive.has(way.back))way.back=null;
    current=linkWays(kept);
  }
}

function buildWays(edges,offsetOf,twoWay,clear){
  const ways=[],out=new Map(),into=new Map();
  for(const e of edges){
    const dirs=twoWay(e)?[0,1]:[0];
    for(const dir of dirs){
      const base=dir?e.points.slice().reverse():e.points,points=shifted(base,offsetOf(e));
      if(!clear(points,e))continue;
      const way={edge:e,dir,from:dir?e.to:e.from,to:dir?e.from:e.to,points,cum:cumulative(points),index:ways.length,back:null};
      if(dir&&ways.at(-1)?.edge===e){way.back=ways.at(-1);ways.at(-1).back=way;}
      way.length=way.cum[way.cum.length-1];
      ways.push(way);
      if(!out.has(way.from))out.set(way.from,[]);
      out.get(way.from).push(way);
      into.set(way.to,(into.get(way.to)??0)+1);
    }
  }
  return {ways,out,into};
}

export function cityLife(graph,{scale=1,seed=1,cars=CARS,people=PEOPLE,radius=NEAR,clearCar=()=>true,clearWalk=()=>true,open=()=>true,unseen=null,stations=[],builds=[1]}={}){
  const carEdges=graph.edges.filter(e=>e.kind==="road"&&!e.tunnel&&LIFE_CLASSES.car.has(e.class)&&e.points.length>1&&e.length>1e-6);
  const walkEdges=graph.edges.filter(e=>!e.tunnel&&LIFE_CLASSES.walk.has(e.class)&&e.points.length>1&&e.length>1e-6);
  const signals=buildSignals(graph,carEdges,scale);
  const signalAt=new Map(signals.map(s=>[s.node,s]));
  const crossings=buildCrossings(graph,signals,scale);
  const bounds=graph.nodes.reduce((b,n)=>[Math.min(b[0],n.x),Math.max(b[1],n.x),Math.min(b[2],n.z),Math.max(b[3],n.z)],[Infinity,-Infinity,Infinity,-Infinity]);
  const atEdge=node=>{const n=graph.nodes[node],m=EDGE_M*scale;return n.x-bounds[0]<m||bounds[1]-n.x<m||n.z-bounds[2]<m||bounds[3]-n.z<m;};
  const roads=withoutDeadEnds(buildWays(carEdges,e=>e.oneway?0:Math.max(0,(e.width??0)*LANE_SIDE),e=>!e.oneway,clearCar),atEdge);
  const paths=buildWays(walkEdges,()=>0,()=>true,clearWalk);
  const roadNear=bucketIndex(roads.ways,w=>w.points[w.points.length>>1]);
  const pathNear=bucketIndex(paths.ways,w=>w.points[w.points.length>>1]);
  const joined=stations.length?mainNetwork(paths.ways,paths.out):null;
  const access=stations.map(st=>entranceOf(st,paths.ways,pathNear,ACCESS_M*scale,joined)).filter(Boolean).map(a=>({...a,owed:[],out:-Infinity,taker:null}));
  const waysOfEdge=new Map();
  for(const way of roads.ways){way.walks=[];if(!waysOfEdge.has(way.edge.edge))waysOfEdge.set(way.edge.edge,[]);waysOfEdge.get(way.edge.edge).push(way);}
  for(const record of new Set(crossings.values()))for(const h of record.hits)for(const way of waysOfEdge.get(h.road)??[])way.walks.push(projectOn(way,h.x,h.z));
  for(const way of roads.ways)way.walks.sort((a,b)=>a-b);
  const cuts=hiddenJunctions(carEdges,scale);
  for(const way of roads.ways)way.cuts=[];
  for(const cut of cuts)for(const edge of cut.edges)for(const way of waysOfEdge.get(edge)??[])way.cuts.push({node:cut.node,s:projectOn(way,cut.x,cut.z)});
  const rails=(graph.levels??[]).filter(l=>l.c!=="tram"&&l.sin>=RAIL_SIN).map(l=>({x:l.at[0],z:l.at[1],dx:l.dir[0],dz:l.dir[1],street:l.street,closed:false}));
  layTracks([...roads.ways,...paths.ways],rails,scale);
  let trains=null;
  const trainOn=rail=>trains.vehicles.some(v=>v.active&&v.poses.some((p,i)=>trainCovers(p,v.spec.cars[i],rail,i===0,scale)));
  const random=randomFrom(seed);
  const fleet=[];
  for(const [kind,count,length,half] of cars)for(let i=0;i<count;i++)fleet.push({kind,length:length*scale,half:half*scale,paint:Math.floor(random()*8),way:null,prev:null,s:0,plan:[],claims:[],amber:new Map(),odo:0,stopped:false,stuck:0,pose:{x:0,z:0,yaw:0,hint:1}});
  const walkers=Array.from({length:people},(_,i)=>({build:i%builds.length,paint:Math.floor(random()*8),pace:WALK_SPEED_M*scale*builds[i%builds.length]*(.8+random()*.4),side:(random()<.5?-1:1)*WALK_SIDE_M*scale*(.4+random()*.6),way:null,s:0,waiting:false,blocked:0,dodging:0,tried:false,lateral:0,aim:0,stride:0,bound:null,route:[],standing:false,waited:0,kerb:false,heldByCar:0,queueWay:null,stopS:0,stopX:0,stopZ:0,pose:{x:0,z:0,yaw:0,hint:1}}));
  let time=0,focus=[],guests=[],filled=false;
  const onWay=new Map(),holders=new Map(),spans=new Map();
  const nearFocus=(x,z,margin=0)=>focus.some(p=>Math.hypot(p.x-x,p.z-z)<=radius+margin);
  const hiddenAt=(x,z)=>unseen?unseen(x,z):!focus.some(p=>Math.hypot(p.x-x,p.z-z)<RIM*radius);
  const pick=(near,ways,avoid)=>{
    if(!focus.length)return null;
    for(let tries=0;tries<12;tries++){
      const f=focus[Math.floor(random()*focus.length)];
      const list=near(f.x,f.z,radius);
      if(!list.length)continue;
      const way=ways[list[Math.floor(random()*list.length)]],s=random()*way.length;
      const p=alongLine(way,s,{hint:1}),d=Math.hypot(p.x-f.x,p.z-f.z);
      if(d>radius||filled&&(unseen?!unseen(p.x,p.z):d<RIM*radius)||avoid(way,s))continue;
      return {way,s};
    }
    return null;
  };
  const carDegree=new Map();
  for(const e of carEdges)for(const n of [e.from,e.to])carDegree.set(n,(carDegree.get(n)??0)+1);
  const junction=node=>(carDegree.get(node)??0)>=3;
  const crowdOf=()=>[...walkers.filter(w=>w.way).map(w=>w.pose),...guests];
  const box=node=>{const signal=signalAt.get(node);return Math.max(JUNCTION_M*scale,signal?signal.width/2+STOP_M*scale:0);};
  const insideCar=(c,x,z,r)=>{
    const dx=x-c.pose.x,dz=z-c.pose.z,cs=Math.cos(c.pose.yaw),sn=Math.sin(c.pose.yaw);
    return Math.abs(dx*cs+dz*sn)<=c.length/2+r&&Math.abs(-dx*sn+dz*cs)<=c.half+r;
  };
  const carAt=(x,z,r)=>fleet.some(c=>c.way&&Math.abs(c.pose.x-x)<c.length+r&&Math.abs(c.pose.z-z)<c.length+r&&insideCar(c,x,z,r));
  const carOnLine=(points,r)=>{
    const step=SAMPLE_M*scale;
    for(let i=1;i<points.length;i++){
      const [px,pz]=points[i-1],[qx,qz]=points[i],n=Math.max(1,Math.ceil(Math.hypot(qx-px,qz-pz)/step));
      for(let k=0;k<=n;k++)if(carAt(px+(qx-px)*k/n,pz+(qz-pz)*k/n,r))return true;
    }
    return false;
  };
  const crowded=(way,s,length,half)=>{
    const p=alongLine(way,s,{hint:1}),room=GAP_M*scale;
    if(walkers.some(w=>w.way&&bodyGap(p,length,half,w.pose.x,w.pose.z)<(CLEAR_M+WALKER_M)*scale))return true;
    if(fleet.some(c=>c.way&&Math.hypot(c.pose.x-p.x,c.pose.z-p.z)<(c.length+length)/2+room+c.half+half))return true;
    if(guests.some(g=>Math.hypot(g.x-p.x,g.z-p.z)<length/2+room+half))return true;
    if(way.walks.some(c=>Math.abs(c-s)<length/2+CROSS_HALF_M*scale)||way.tracks.some(t=>Math.abs(t.s-s)<length/2+t.reach))return true;
    return junction(way.to)&&way.length-s<length/2+box(way.to)||junction(way.from)&&s<length/2+box(way.from);
  };
  const walkerCrowded=(way,s)=>{
    if(way.edge.class==="crossing")return true;
    const p=alongLine(way,s,{hint:1}),room=(WALKER_M+WALK_SIDE_M+CLEAR_M)*scale;
    return carAt(p.x,p.z,room)||guests.some(g=>Math.hypot(g.x-p.x,g.z-p.z)<room+GUEST_M*scale);
  };
  const crossingSpan=(way,depth=0)=>{
    if(spans.has(way.index))return spans.get(way.index);
    let longest=0;
    if(depth<SPAN_DEPTH)for(const next of paths.out.get(way.to)??[])if(next!==way.back&&next.edge.class==="crossing")longest=Math.max(longest,crossingSpan(next,depth+1));
    spans.set(way.index,way.length+longest);
    return way.length+longest;
  };
  const chooseNext=(out,way)=>{
    const options=onward(out,way);
    return options.length?options[Math.floor(random()*options.length)]:null;
  };
  const leave=car=>{if(car.way)onWay.set(car.way.index,(onWay.get(car.way.index)??[]).filter(c=>c!==car));};
  const release=car=>{
    for(const claim of car.claims)if(holders.get(claim.node)===car)holders.delete(claim.node);
    car.claims.length=0;
  };
  const enter=(car,way,s)=>{
    leave(car);
    car.way=way;car.s=s;car.pose.hint=1;
    if(!onWay.has(way.index))onWay.set(way.index,[]);
    onWay.get(way.index).push(car);
  };
  const extend=car=>{
    const reach=PLAN_M*scale+car.length;
    let span=car.way.length-car.s,last=car.way;
    for(const w of car.plan){span+=w.length;last=w;}
    while(span<reach&&car.plan.length<PLAN_MAX){
      const next=chooseNext(roads.out,last);
      if(!next)break;
      car.plan.push(next);span+=next.length;last=next;
    }
  };
  const pathOf=car=>{
    const path=[{way:car.way,start:-car.s}];
    let start=car.way.length-car.s;
    for(const way of car.plan){path.push({way,start});start+=way.length;}
    return path;
  };
  const place=(agent,ways,near)=>{
    const spot=pick(near,ways,(way,s)=>agent.length?crowded(way,s,agent.length,agent.half):walkerCrowded(way,s));
    if(!spot){agent.way=null;return;}
    if(agent.length){enter(agent,spot.way,spot.s);agent.plan.length=0;agent.odo=0;}
    else{
      agent.way=spot.way;agent.s=spot.s;agent.next=chooseNext(paths.out,spot.way);agent.pose.hint=1;agent.lateral=agent.aim=agent.side;agent.dodging=0;agent.kerb=false;agent.queueWay=null;
      unbind(agent);
      if(access.length&&random()<RIDER_SHARE)headFor(agent);
    }
  };
  const unbind=w=>{w.bound=null;w.route=[];w.standing=false;w.waited=0;};
  const bound=id=>walkers.filter(w=>w.bound?.access.id===id).length;
  const headFor=w=>{
    const at=alongLine(w.way,w.s,{hint:1}),reach=AIM_M*scale;
    const options=access.filter(a=>Math.hypot(a.x-at.x,a.z-at.z)<=reach&&nearFocus(a.x,a.z)&&bound(a.id)<RIDER_QUEUE);
    const first=Math.floor(random()*options.length);
    for(let k=0;k<options.length;k++)if(bindTo(w,options[(first+k)%options.length],true))return;
  };
  const bindTo=(w,target,turn)=>{
    const reach=ROUTE_M*scale;
    let found=routeTo(paths.out,w.way,w.s,target,reach),back=false;
    if(!found&&turn&&w.way.back){found=routeTo(paths.out,w.way.back,w.way.length-w.s,target,reach);back=Boolean(found);}
    if(!found)return false;
    if(back){w.s=w.way.length-w.s;w.way=w.way.back;w.pose.hint=1;w.side=-w.side;w.lateral=-w.lateral;w.aim=-w.aim;}
    w.bound={access:target,way:found.way,s:found.s};w.route=found.route;w.next=found.route[0]??null;
    return true;
  };
  const stopLines=car=>{
    const lines=[],path=pathOf(car);
    let passed=-Infinity;
    for(const {way,start} of path){
      const signal=signalAt.get(way.to);
      if(!signal)continue;
      const node=start+way.length,reach=SIGNAL_REACH_M*scale;
      let line=node-(signal.width/2+STOP_M*scale);
      for(const leg of path){
        for(const s of leg.way.walks){
          const d=leg.start+s-CROSS_HALF_M*scale;
          if(d>passed&&d<node&&node-d<=reach+CROSS_HALF_M*scale&&d-car.length/2>=-1e-9)line=Math.min(line,d);
        }
        if(leg.way===way)break;
      }
      lines.push({signal,group:signal.groups.get(way.edge.edge)??0,node:way.to,front:line-car.length/2});
      passed=node;
    }
    return lines;
  };
  const leaderGap=(car,path)=>{
    let gap=Infinity;
    for(const {way,start} of path)for(const other of onWay.get(way.index)??[]){
      if(other===car)continue;
      const d=start+other.s;
      if(d>0)gap=Math.min(gap,d-(other.length+car.length)/2);
    }
    return gap;
  };
  const blockedAhead=(car,reach,crowd)=>{
    const look=car.length/2+reach,half=car.half+PERSON_M*scale,c=Math.cos(car.pose.yaw),sn=Math.sin(car.pose.yaw);
    let gap=Infinity;
    for(const p of crowd){
      const dx=p.x-car.pose.x,dz=p.z-car.pose.z,along=dx*c+dz*sn,side=Math.abs(-dx*sn+dz*c);
      if(along>0&&along<look+PERSON_M*scale&&side<half)gap=Math.min(gap,Math.max(0,along-car.length/2-PERSON_M*scale));
    }
    return gap;
  };
  const pointOnPath=(path,d)=>{
    const first=path[0];
    if(d<first.start){
      const p=alongLine(first.way,0,{hint:1}),back=first.start-d;
      return {x:p.x-Math.cos(p.yaw)*back,z:p.z-Math.sin(p.yaw)*back};
    }
    for(const {way,start} of path)if(d-start<=way.length+1e-9)return alongLine(way,d-start,{hint:1});
    const last=path[path.length-1],p=alongLine(last.way,last.way.length,{hint:last.way.points.length-1}),over=d-last.start-last.way.length;
    return {x:p.x+Math.cos(p.yaw)*over,z:p.z+Math.sin(p.yaw)*over};
  };
  const carPose=(car,path,d,out)=>{
    const legs=car.prev?[{way:car.prev,start:path[0].start-car.prev.length},...path]:path,axle=car.length*AXLE;
    const front=pointOnPath(legs,d+axle),rear=pointOnPath(legs,d-axle);
    out.x=(front.x+rear.x)/2;out.z=(front.z+rear.z)/2;out.yaw=Math.atan2(front.z-rear.z,front.x-rear.x);
    return out;
  };
  const bodyGap=(pose,length,half,x,z)=>{
    const dx=x-pose.x,dz=z-pose.z,cs=Math.cos(pose.yaw),sn=Math.sin(pose.yaw);
    return Math.hypot(Math.max(0,Math.abs(dx*cs+dz*sn)-length/2),Math.max(0,Math.abs(-dx*sn+dz*cs)-half));
  };
  const futureClear=(car,path,advance,crowd)=>{
    const next=carPose(car,path,advance,{x:0,z:0,yaw:0}),room=CLEAR_M*scale;
    for(const p of crowd){
      if(Math.abs(p.x-next.x)>car.length+room||Math.abs(p.z-next.z)>car.length+room)continue;
      const after=bodyGap(next,car.length,car.half,p.x,p.z);
      if(after<room&&after<bodyGap(car.pose,car.length,car.half,p.x,p.z)-1e-9)return false;
    }
    const deck=levelOf(car.way.edge),reach=car.length+car.half+room;
    for(const other of fleet){
      if(other===car||!other.way||levelOf(other.way.edge)!==deck)continue;
      if(Math.abs(other.pose.x-next.x)>reach+other.length||Math.abs(other.pose.z-next.z)>reach+other.length)continue;
      if(!overlaps(next,car.length,car.half+CAR_SPARE_M*scale,other))continue;
      if(Math.hypot(other.pose.x-next.x,other.pose.z-next.z)<Math.hypot(other.pose.x-car.pose.x,other.pose.z-car.pose.z))return false;
    }
    return true;
  };
  const overlaps=(pose,length,half,other)=>{
    const a=cornersOf(pose,length,half),b=cornersOf(other.pose,other.length,other.half);
    for(const yaw of [pose.yaw,other.pose.yaw]){
      const cs=Math.cos(yaw),sn=Math.sin(yaw);
      for(const [ax,az] of [[cs,sn],[-sn,cs]]){
        const pa=a.map(([x,z])=>x*ax+z*az),pb=b.map(([x,z])=>x*ax+z*az);
        if(Math.max(...pa)<Math.min(...pb)||Math.max(...pb)<Math.min(...pa))return false;
      }
    }
    return true;
  };
  const stretchesOf=(car,path)=>{
    const zones=[],cross=CROSS_HALF_M*scale;
    for(const {way,start} of path){
      for(const s of way.walks)zones.push({near:start+s-cross,far:start+s+cross});
      for(const t of way.tracks)zones.push({near:start+t.s-t.reach,far:start+t.s+t.reach,rail:t.rail});
      for(const c of way.cuts)zones.push({near:start+c.s-JUNCTION_M*scale,far:start+c.s+JUNCTION_M*scale,node:c.node});
      if(junction(way.to)){const d=start+way.length,r=box(way.to);zones.push({near:d-r,far:d+r,node:way.to});}
    }
    return mergeZones(zones.sort((a,b)=>a.near-b.near),car.length+GAP_M*scale);
  };
  const alongPath=(path,p,band)=>{
    for(const {way,start} of path){
      const s=projectOn(way,p.x,p.z),q=alongLine(way,s,{hint:1});
      if(Math.hypot(q.x-p.x,q.z-p.z)<=band)return start+s;
    }
    return null;
  };
  const landing=(car,path,zone,lines,stretches,crowd)=>{
    const front=car.length/2,gap=GAP_M*scale,ahead=[],reach=PLAN_M*scale+car.length,band=car.half+PERSON_M*scale;
    const anchors=[];
    for(const part of stretches.flatMap(z=>z.parts)){
      if(part.node===undefined||part.near<zone.near-1e-9)continue;
      const holder=holders.get(part.node);
      if(holder&&holder!==car)anchors.push(part.near);
    }
    for(const p of crowd){
      if(Math.abs(p.x-car.pose.x)>reach||Math.abs(p.z-car.pose.z)>reach)continue;
      const d=alongPath(path,p,band);
      if(d!==null&&d>front)anchors.push(d-PERSON_M*scale);
    }
    for(const line of lines){
      const limit=line.front+front;
      if(limit>zone.far+1e-9&&signalLight(line.signal,line.group,time+Math.max(0,line.front)/(CAR_SPEED_M*scale))!=="green")anchors.push(limit);
    }
    for(const later of stretches)if(later.near>zone.far+1e-9)anchors.push(later.near);
    for(const part of zone.parts)if(part.rail?.closed)anchors.push(part.near);
    for(const {way,start} of path)for(const other of onWay.get(way.index)??[])if(other!==car&&start+other.s>0)ahead.push({d:start+other.s,car:other});
    for(const a of ahead)if(a.car.stopped)anchors.push(a.d-a.car.length/2-gap);
    let best=Infinity;
    for(const limit of anchors){
      const queued=ahead.reduce((sum,a)=>!a.car.stopped&&a.d-a.car.length/2<limit?sum+a.car.length+gap:sum,0);
      best=Math.min(best,limit-queued);
    }
    return best;
  };
  const keepClear=(car,path,advance,lines,stretches,crowd)=>{
    const front=car.length/2;
    for(const zone of stretches){
      if(zone.near<front-1e-9)continue;
      if(zone.near>=front+advance-1e-9)return advance;
      if(landing(car,path,zone,lines,stretches,crowd)-car.length>=zone.far-1e-9)return advance;
      return Math.max(0,zone.near-front);
    }
    return advance;
  };
  const onCrossing=(car,zone)=>zone.parts.some(part=>part.node===undefined&&part.near<car.length/2-1e-9&&part.far>-car.length/2+1e-9);
  const inside=(car,stretches,limit)=>stretches.some(z=>limit>=z.near-1e-9&&limit<=z.far+1e-9&&onCrossing(car,z));
  const finishing=(car,stretches,line)=>{
    const known=car.amber.get(line.node);
    if(known&&time-known.at<=AMBER)return known.go;
    const go=inside(car,stretches,line.front+car.length/2);
    car.amber.set(line.node,{go,at:time});
    return go;
  };
  const claimAhead=(car,path,advance,stretches)=>{
    const ahead=[],opening=new Map();
    for(const zone of stretches){const first=zone.parts.find(part=>part.node!==undefined);if(first)opening.set(first.node,zone.near);}
    for(const {way,start} of path){
      for(const cut of way.cuts)ahead.push({node:cut.node,d:start+cut.s,r:JUNCTION_M*scale});
      if(junction(way.to))ahead.push({node:way.to,d:start+way.length,r:box(way.to)});
    }
    ahead.sort((a,b)=>a.d-b.d);
    for(let i=0;i<ahead.length;i++){
      const first=ahead[i];
      if(first.d+car.length/2+first.r<0||car.claims.some(c=>c.node===first.node))continue;
      const entry=Math.min(first.d-first.r,opening.get(first.node)??Infinity)-car.length/2;
      if(entry>=advance)return advance;
      const group=ahead.filter(n=>n.d>=first.d&&n.d-first.d<=first.r+n.r+car.length);
      if(group.some(n=>{const h=holders.get(n.node);return h&&h!==car;}))return Math.max(0,entry);
      for(const n of group){
        if(car.claims.some(c=>c.node===n.node))continue;
        holders.set(n.node,car);
        car.claims.push({node:n.node,until:car.odo+n.d+car.length/2+n.r});
      }
    }
    return advance;
  };
  function stepCar(car,dt,crowd){
    const offMap=car.way&&!car.plan.length&&!onward(roads.out,car.way).length&&car.s+car.length/2>=car.way.length-1e-9;
    if(!car.way||offMap||!nearFocus(car.pose.x,car.pose.z,BUCKET)||car.stuck>STUCK_S){
      leave(car);release(car);
      car.way=null;car.stuck=0;car.prev=null;place(car,roads.ways,roadNear);
      if(car.way){extend(car);carPose(car,pathOf(car),0,car.pose);}
      return;
    }
    extend(car);
    const path=pathOf(car),cruise=CAR_SPEED_M*scale,lines=stopLines(car),stretches=stretchesOf(car,path);
    let advance=cruise*dt;
    for(const line of lines){
      if(line.front<-1e-9)continue;
      const light=signalLight(line.signal,line.group,time);
      if(light==="green"||light==="amber"&&finishing(car,stretches,line))continue;
      advance=Math.min(advance,Math.max(0,line.front));
    }
    advance=Math.min(advance,Math.max(0,leaderGap(car,path)-GAP_M*scale));
    advance=Math.min(advance,blockedAhead(car,cruise*dt+GAP_M*scale,crowd));
    advance=keepClear(car,path,advance,lines,stretches,crowd);
    advance=claimAhead(car,path,advance,stretches);
    if(advance>0&&!futureClear(car,path,advance,crowd))advance=0;
    car.stopped=advance<1e-9;
    car.stuck=car.stopped?car.stuck+dt:0;
    car.s+=advance;car.odo+=advance;
    while(car.s>car.way.length&&car.plan.length){
      const extra=car.s-car.way.length;
      car.prev=car.way;
      enter(car,car.plan.shift(),extra);
    }
    if(car.s>car.way.length)car.s=car.way.length;
    for(const claim of car.claims)if(claim.until<=car.odo&&holders.get(claim.node)===car)holders.delete(claim.node);
    car.claims=car.claims.filter(claim=>claim.until>car.odo);
    carPose(car,pathOf(car),0,car.pose);
  }
  function stepWalker(w,dt){
    if(!w.way||!nearFocus(w.pose.x,w.pose.z,BUCKET)){
      place(w,paths.ways,pathNear);
      if(w.way)alongLine(w.way,w.s,w.pose);
      return;
    }
    if(w.standing){
      w.waited+=dt;
      if(w.waited<RIDER_WAIT_S&&!guests.some(g=>Math.hypot(g.x-w.pose.x,g.z-w.pose.z)<MAKE_WAY_M*scale)){w.waiting=true;return;}
      unbind(w);w.next=chooseNext(paths.out,w.way);
    }
    let move=w.pace*dt,free=false;
    if(w.bound&&w.way===w.bound.way)move=Math.min(move,Math.max(0,w.bound.s-w.s));
    const kerbward=w.next&&w.next.edge.class==="crossing"&&w.way.edge.class!=="crossing"&&w.s+move+KERB_REACH_M*scale>w.way.length;
    const queued=w.next&&w.way.edge.class!=="crossing"&&walkers.some(o=>o!==w&&o.kerb&&(o.way===w.way&&o.next===w.next&&o.s>w.s&&o.stopS-w.s<KERB_REACH_M*scale||o.way===w.next&&o.stopS<PERSON_M*scale&&w.s+move+KERB_REACH_M*scale>w.way.length));
    w.kerb=false;
    const open=kerbward&&mayCross(w.way.to,time,crossingSpan(w.next)/w.pace);
    const held=open&&!queued&&carOnLine(w.next.points,(WALKER_M+WALK_SIDE_M)*scale);
    w.heldByCar=held?w.heldByCar+dt:kerbward&&!queued&&!open?w.heldByCar:0;
    if(w.heldByCar>TURN_S){w.heldByCar=0;turnBack(w,null);return;}
    if(queued||kerbward&&(!open||held)){
      const stop=kerbStop(w,dt),full=move;
      if(stop===null){turnBack(w,null);move=0;}
      else{
        move=Math.max(-w.pace*dt,Math.min(move,stop-w.s));
        if(move>0&&(guestAhead(w,move)||carAhead(w,move)))move=0;
        w.kerb=true;w.queueWay=w.way;
      }
      w.waiting=move<full;
    }
    else{
      if(kerbward||w.queueWay===w.way){
        const lead=walkers.reduce((t,o)=>o!==w&&o.way===w.way&&o.next===w.next&&o.s>w.s?Math.min(t,o.s):t,Infinity)-w.s;
        move=Math.min(move,lead>=PERSON_M*scale?lead-PERSON_M*scale:Math.max(0,lead-KERB_STEP_M*scale));
      }
      const guest=guestAhead(w,move);
      if(guest&&w.dodging<=0&&!w.tried){
        const side=dodgeSide(w,guest);
        w.tried=true;
        if(side!==null){w.aim=side;w.dodging=DODGE_S;}
      }
      if(guest&&w.dodging>0){move=0;w.waiting=true;}
      else if(guest||carAhead(w,move)){
        move=0;w.waiting=true;w.blocked+=dt;
        if(w.blocked>(guest?GUEST_TURN_S:TURN_S))turnBack(w,guest);
      }
      else{w.waiting=false;free=true;}
    }
    if(move>0){
      const room=railRoom(w);
      if(room<move){move=Math.max(0,room);w.waiting=true;free=false;}
    }
    const before={way:w.way,s:w.s,next:w.next,x:w.pose.x,z:w.pose.z,hint:w.pose.hint};
    w.s+=move;w.stride+=move;
    while(w.way&&w.s>w.way.length){
      const extra=w.s-w.way.length,next=w.next;
      if(!next){w.s=w.way.length;turnBack(w,null);break;}
      w.way=next;w.s=extra;w.pose.hint=1;
      if(w.bound)w.route.shift();
      w.next=w.bound?w.route[0]??null:chooseNext(paths.out,next);
      if(!w.bound&&access.length&&random()<RIDER_TURN)headFor(w);
    }
    if(w.bound&&w.way===w.bound.way&&w.s>=w.bound.s-1e-9){w.s=w.bound.s;w.standing=true;w.waiting=true;}
    if(w.dodging>0){w.dodging-=dt;if(w.dodging<=0)w.aim=w.side;}
    const shift=SHIFT_M*scale*dt,was=w.lateral;
    w.lateral+=Math.max(-shift,Math.min(shift,w.aim-w.lateral));
    alongLine(w.way,w.s,w.pose);
    const c=Math.cos(w.pose.yaw),s=Math.sin(w.pose.yaw),cx=w.pose.x,cz=w.pose.z;
    if(w.lateral!==was&&closerToGuest(cx-s*was,cz+c*was,cx-s*w.lateral,cz+c*w.lateral))w.lateral=was;
    w.pose.x=cx-s*w.lateral;w.pose.z=cz+c*w.lateral;
    if(move>0&&w.way!==before.way.back&&closerToGuest(before.x,before.z,w.pose.x,w.pose.z)){
      w.way=before.way;w.s=before.s;w.next=before.next;w.stride-=move;w.pose.hint=before.hint;
      alongLine(w.way,w.s,w.pose);
      const c2=Math.cos(w.pose.yaw),s2=Math.sin(w.pose.yaw);
      w.pose.x-=s2*w.lateral;w.pose.z+=c2*w.lateral;
      w.waiting=true;w.blocked+=dt;free=false;
      if(w.blocked>GUEST_TURN_S)turnBack(w,null);
    }
    if(free){w.blocked=0;w.tried=false;}
  }
  function railRoom(w){
    const body=WALKER_M*scale;
    let room=Infinity;
    for(const t of w.way.tracks){
      if(!t.rail.closed||w.s+body>t.s-t.reach+1e-9)continue;
      room=Math.min(room,t.s-t.reach-body-w.s);
    }
    if(w.next)for(const t of w.next.tracks)if(t.rail.closed)room=Math.min(room,w.way.length-w.s+t.s-t.reach-body);
    return room;
  }
  function kerbStop(w,dt){
    const low=Math.max(0,w.s-w.pace*dt),reach=w.way.length-low+PERSON_M*scale;
    const ahead=walkers.filter(o=>o!==w&&o.kerb&&o.way&&Math.hypot(o.stopX-w.pose.x,o.stopZ-w.pose.z)<reach);
    const step=KERB_STEP_M*scale,spot={x:0,z:0,yaw:0,hint:w.way.points.length-1};
    const at=s=>{alongLine(w.way,s,spot);w.stopS=s;w.stopX=spot.x-Math.sin(spot.yaw)*w.lateral;w.stopZ=spot.z+Math.cos(spot.yaw)*w.lateral;return s;};
    const top=ahead.reduce((t,o)=>o.way===w.way&&o.s>w.s?Math.min(t,o.stopS-PERSON_M*scale):o.way===w.next?Math.min(t,w.way.length+o.stopS-PERSON_M*scale):t,w.way.length);
    for(let s=top;s>low;s-=step){
      at(s);
      if(ahead.every(o=>Math.hypot(o.stopX-w.stopX,o.stopZ-w.stopZ)>=PERSON_M*scale))return s;
    }
    return low>0?at(low):null;
  }
  function closerToGuest(x0,z0,x1,z1){
    const limit=(GUEST_M+WALKER_M+DODGE_SPARE_M)*scale,room=WALKER_M*scale;
    if(guests.some(g=>{const after=Math.hypot(g.x-x1,g.z-z1);return after<limit&&after<Math.hypot(g.x-x0,g.z-z0);}))return true;
    return fleet.some(c=>{
      if(!c.way||Math.abs(c.pose.x-x1)>c.length+room||Math.abs(c.pose.z-z1)>c.length+room)return false;
      const after=bodyGap(c.pose,c.length,c.half,x1,z1);
      return after<room&&after<bodyGap(c.pose,c.length,c.half,x0,z0);
    });
  }
  function dodgeSide(w,guest){
    const c=Math.cos(w.pose.yaw),s=Math.sin(w.pose.yaw),cx=w.pose.x+s*w.lateral,cz=w.pose.z-c*w.lateral;
    const lat=-(guest.x-cx)*s+(guest.z-cz)*c,need=(GUEST_M+WALKER_M+DODGE_SPARE_M)*scale;
    const sides=[lat-need,lat+need].sort((a,b)=>Math.abs(a-w.lateral)-Math.abs(b-w.lateral));
    for(const side of sides){
      if(Math.abs(side)>DODGE_MAX_M*scale)continue;
      const fits=[0,1,2].every(k=>{const ahead=k*need;return open(cx-s*side+c*ahead,cz+c*side+s*ahead);});
      if(fits)return side;
    }
    return null;
  }
  function carAhead(w,move){
    const c=Math.cos(w.pose.yaw),s=Math.sin(w.pose.yaw),look=move+WALKER_M*scale;
    return carAt(w.pose.x+c*look,w.pose.z+s*look,WALKER_M*scale);
  }
  function guestAhead(w,move){
    const c=Math.cos(w.pose.yaw),s=Math.sin(w.pose.yaw),look=move+WALKER_M*scale,x=w.pose.x+c*look,z=w.pose.z+s*look;
    return guests.find(g=>Math.hypot(g.x-x,g.z-z)<(GUEST_M+WALKER_M+DODGE_SPARE_M)*scale)??null;
  }
  function turnBack(w,away){
    if(!w.way.back)return;
    w.s=w.way.length-w.s;w.way=w.way.back;w.pose.hint=1;w.blocked=0;w.side=-w.side;w.lateral=-w.lateral;w.aim=-w.aim;
    if(w.bound&&bindTo(w,w.bound.access,false))return;
    unbind(w);
    const options=(paths.out.get(w.way.to)??[]).filter(o=>o!==w.way.back);
    w.next=away&&options.length?options.reduce((a,b)=>{const end=o=>o.points[o.points.length-1];return Math.hypot(end(b)[0]-away.x,end(b)[1]-away.z)>Math.hypot(end(a)[0]-away.x,end(a)[1]-away.z)?b:a;}):chooseNext(paths.out,w.way);
  }
  function outSpot(a,rider){
    const side=rider.side;
    const step=OUT_STEP_M*scale,reach=Math.floor(OUT_SEARCH_M/OUT_STEP_M);
    const fits=(way,s)=>{
      if(!way||s<0||s>way.length)return null;
      const p=alongLine(way,s,{hint:1}),x=p.x-Math.sin(p.yaw)*side,z=p.z+Math.cos(p.yaw)*side;
      if(!open(x,z)||!hiddenAt(x,z)||carAt(x,z,WALKER_M*scale))return null;
      if(walkers.some(o=>o!==rider&&o.way&&Math.hypot(o.pose.x-x,o.pose.z-z)<PERSON_M*scale))return null;
      if(guests.some(g=>Math.hypot(g.x-x,g.z-z)<(GUEST_M+WALKER_M)*scale))return null;
      return {way,s};
    };
    for(let k=0;k<=reach;k++){
      const spot=fits(a.way,a.s+k*step)??fits(a.way.back,a.way.length-a.s+k*step);
      if(spot)return spot;
    }
    return null;
  }
  const spare=v=>!v.bound&&!(v.arrived&&time-v.arrived.time<OWED_S);
  function due(a){
    while(a.owed.length&&time-a.owed[0]>OWED_S)a.owed.shift();
    return a.owed.length>0&&time-a.out>=OUT_GAP_S&&nearFocus(a.x,a.z)&&hiddenAt(a.x,a.z);
  }
  function takerFor(a){
    a.taker=due(a)?walkers.find(v=>spare(v)&&!v.way)??walkers.find(v=>spare(v)&&hiddenAt(v.pose.x,v.pose.z))??null:null;
  }
  function comeOut(a){
    const w=a.taker;
    a.taker=null;
    if(!w||!spare(w)||!due(a)||w.way&&!hiddenAt(w.pose.x,w.pose.z))return;
    const spot=outSpot(a,w);
    if(!spot)return;
    a.owed.shift();a.out=time;
    w.way=spot.way;w.s=spot.s;w.next=chooseNext(paths.out,spot.way);
    w.pose.hint=1;w.lateral=w.aim=w.side;w.dodging=0;w.blocked=0;w.tried=false;w.waiting=false;
    alongLine(w.way,w.s,w.pose);
    w.pose.x-=Math.sin(w.pose.yaw)*w.lateral;w.pose.z+=Math.cos(w.pose.yaw)*w.lateral;
    w.arrived={id:a.id,time};
  }
  function personAt(x,z,r){
    return walkers.some(w=>w.way&&Math.abs(w.pose.x-x)<r+WALKER_M*scale&&Math.abs(w.pose.z-z)<r+WALKER_M*scale&&Math.hypot(w.pose.x-x,w.pose.z-z)<r+WALKER_M*scale);
  }
  function personNearer(x0,z0,x1,z1,r){
    const reach=r+(WALKER_M+SPARE_M)*scale;
    return walkers.some(w=>{
      if(!w.way||Math.abs(w.pose.x-x1)>reach||Math.abs(w.pose.z-z1)>reach)return false;
      const after=Math.hypot(w.pose.x-x1,w.pose.z-z1);
      return after<reach&&after<Math.hypot(w.pose.x-x0,w.pose.z-z0);
    });
  }
  function clearFor(x,z,yaw,reach,r){
    const c=Math.cos(yaw),s=Math.sin(yaw),n=Math.max(1,Math.ceil(reach/(SAMPLE_M*scale)));
    for(let k=0;k<=n;k++)if(carAt(x+c*reach*k/n,z+s*reach*k/n,r))return false;
    return true;
  }
  function carsNear(x,z,reach){
    return fleet.filter(c=>c.way&&Math.hypot(c.pose.x-x,c.pose.z-z)<=reach);
  }
  function crossingWait(node,need=0){
    if(!crossings.get(node)?.signal)return 0;
    const open=GREEN-Math.min(need,GREEN-NEED_SPARE);
    return (CYCLE-open)**2/(2*CYCLE);
  }
  function mayCross(node,at=time,need=0,point=null){
    const crossing=crossings.get(node);
    if(crossing?.signal)return walkOpen(crossing.signal,crossing.crossed,at)&&walkOpen(crossing.signal,crossing.crossed,at+Math.min(need,GREEN-NEED_SPARE));
    const spot=crossing??point;
    if(!spot)return true;
    return !carsNear(spot.x,spot.z,YIELD_M*scale).some(c=>!c.stopped);
  }
  return {
    signals,crossings,rails,cars:fleet,walkers,roads:roads.ways,paths:paths.ways,radius,
    get time(){return time;},
    mayCross,crossingWait,carsNear,clearFor,stopLines,cuts,
    bodyAt:(x,z,r)=>carAt(x,z,r),personAt,personNearer,
    stations:access,
    waitingAt:id=>walkers.filter(w=>w.standing&&w.bound.access.id===id).length,
    board(id,room){
      let n=0;
      for(const w of walkers){
        if(n>=room)break;
        if(!w.standing||w.bound.access.id!==id||!hiddenAt(w.pose.x,w.pose.z))continue;
        w.way=null;unbind(w);n++;
      }
      return n;
    },
    alight(id,count){
      const at=access.find(a=>a.id===id);
      if(!at||!nearFocus(at.x,at.z))return 0;
      const n=Math.max(0,Math.min(count,OWED_MAX-at.owed.length));
      for(let k=0;k<n;k++)at.owed.push(time);
      return n;
    },
    owedAt:id=>access.find(a=>a.id===id)?.owed.length??0,
    focusOn(points){focus=points.filter(p=>Number.isFinite(p?.x)&&Number.isFinite(p?.z)).map(p=>({x:p.x,z:p.z}));},
    share(points){guests=points;},
    followTrains(fleet){trains=fleet;},
    step(dt){
      if(!(dt>0))return;
      time+=dt;
      if(trains)for(const rail of rails)rail.closed=trainOn(rail);
      const crowd=crowdOf();
      for(const car of fleet)stepCar(car,dt,crowd);
      for(const a of access)takerFor(a);
      for(const w of walkers)stepWalker(w,dt);
      for(const a of access)comeOut(a);
      if(focus.length)filled=true;
    },
    signalsNear(points,reach=radius){
      return signals.filter(s=>points.some(p=>Math.hypot(p.x-s.x,p.z-s.z)<=reach));
    }
  };
}
