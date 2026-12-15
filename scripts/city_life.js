export const LIFE_CLASSES=Object.freeze({
  car:new Set(["motorway","motorway_link","trunk","trunk_link","primary","primary_link","secondary","secondary_link","tertiary","tertiary_link","residential","unclassified","living_street"]),
  major:new Set(["trunk","primary","secondary","tertiary"]),
  walk:new Set(["sidewalk","footway","crossing","pedestrian","path","living_street"])
});

export const CYCLE=36;
const GREEN=14,AMBER=3,BUCKET=16,NEAR=64,SIGNAL_REACH_M=14,YIELD_M=18,STOP_M=3,GAP_M=2.5,LANE_SIDE=.25,WALK_SIDE_M=.55;
const CARS=Object.freeze([["hatchback",18,4.2],["taxi",9,4.6],["van",8,5.2],["truck",4,8],["bus",3,12]]);
const CAR_SPEED_M=8,WALK_SPEED_M=1.35,PEOPLE=72;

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
    signals.push({node,x:n.x,z:n.z,axis:reference,width,offset:hashOf("signal",node)%CYCLE,
      groups:new Map(list.map(t=>[t.edge.edge,axisGap(t.bearing,reference)<Math.PI/4?0:1]))});
  }
  return signals;
}

function segmentHit(a,b,c,d){
  const rx=b[0]-a[0],rz=b[1]-a[1],sx=d[0]-c[0],sz=d[1]-c[1],den=rx*sz-rz*sx;
  if(Math.abs(den)<1e-12)return null;
  const t=((c[0]-a[0])*sz-(c[1]-a[1])*sx)/den,u=((c[0]-a[0])*rz-(c[1]-a[1])*rx)/den;
  return t>=0&&t<=1&&u>=0&&u<=1?[a[0]+rx*t,a[1]+rz*t]:null;
}

function buildCrossings(graph,signals,scale){
  const segments=[];
  for(const e of graph.edges)if(e.kind==="road"&&!e.tunnel&&LIFE_CLASSES.car.has(e.class))
    for(let i=1;i<e.points.length;i++)segments.push({edge:e,a:e.points[i-1],b:e.points[i]});
  const roadNear=bucketIndex(segments,g=>[(g.a[0]+g.b[0])/2,(g.a[1]+g.b[1])/2]);
  const near=bucketIndex(signals,s=>[s.x,s.z]),reach=SIGNAL_REACH_M*scale,crossings=new Map();
  for(const e of graph.edges){
    if(e.class!=="crossing"||e.tunnel)continue;
    let hit=null;
    for(let i=1;i<e.points.length&&!hit;i++){
      const a=e.points[i-1],b=e.points[i];
      for(const k of roadNear((a[0]+b[0])/2,(a[1]+b[1])/2,BUCKET)){
        const g=segments[k],p=segmentHit(a,b,g.a,g.b);
        if(p){hit={p,bearing:Math.atan2(g.b[1]-g.a[1],g.b[0]-g.a[0]),edge:g.edge};break;}
      }
    }
    if(!hit)continue;
    const [x,z]=hit.p;
    let signal=null,best=reach;
    for(const k of near(x,z,reach)){
      const s=signals[k],d=Math.hypot(s.x-x,s.z-z);
      if(d<=best){best=d;signal=s;}
    }
    const crossed=signal?(axisGap(hit.bearing,signal.axis)<Math.PI/4?0:1):0;
    const record={x,z,signal,crossed,road:hit.edge.edge};
    for(const n of [e.from,e.to])crossings.set(n,record);
  }
  return crossings;
}

function buildWays(edges,offsetOf,twoWay){
  const ways=[],out=new Map();
  for(const e of edges){
    const dirs=twoWay(e)?[0,1]:[0];
    for(const dir of dirs){
      const base=dir?e.points.slice().reverse():e.points,points=shifted(base,offsetOf(e));
      const way={edge:e,dir,from:dir?e.to:e.from,to:dir?e.from:e.to,points,cum:cumulative(points),index:ways.length};
      way.length=way.cum[way.cum.length-1];
      ways.push(way);
      if(!out.has(way.from))out.set(way.from,[]);
      out.get(way.from).push(way);
    }
  }
  return {ways,out};
}

export function cityLife(graph,{scale=1,seed=1,cars=CARS,people=PEOPLE,radius=NEAR}={}){
  const carEdges=graph.edges.filter(e=>e.kind==="road"&&!e.tunnel&&LIFE_CLASSES.car.has(e.class)&&e.points.length>1&&e.length>1e-6);
  const walkEdges=graph.edges.filter(e=>!e.tunnel&&LIFE_CLASSES.walk.has(e.class)&&e.points.length>1&&e.length>1e-6);
  const signals=buildSignals(graph,carEdges,scale);
  const signalAt=new Map(signals.map(s=>[s.node,s]));
  const crossings=buildCrossings(graph,signals,scale);
  const roads=buildWays(carEdges,e=>e.oneway?0:Math.max(0,(e.width??0)*LANE_SIDE),e=>!e.oneway);
  const paths=buildWays(walkEdges,()=>0,()=>true);
  const roadNear=bucketIndex(roads.ways,w=>w.points[w.points.length>>1]);
  const pathNear=bucketIndex(paths.ways,w=>w.points[w.points.length>>1]);
  const random=randomFrom(seed);
  const fleet=[];
  for(const [kind,count,length] of cars)for(let i=0;i<count;i++)fleet.push({kind,length:length*scale,paint:Math.floor(random()*8),way:null,s:0,speed:0,next:null,stopped:false,pose:{x:0,z:0,yaw:0,hint:1}});
  const walkers=Array.from({length:people},()=>({paint:Math.floor(random()*8),pace:WALK_SPEED_M*scale*(.8+random()*.4),side:(random()<.5?-1:1)*WALK_SIDE_M*scale*(.4+random()*.6),way:null,s:0,waiting:false,stride:0,pose:{x:0,z:0,yaw:0,hint:1}}));
  let time=0,focus=[];
  const onWay=new Map();
  const nearFocus=(x,z,margin=0)=>focus.some(p=>Math.hypot(p.x-x,p.z-z)<=radius+margin);
  const pick=(near,ways,avoid)=>{
    if(!focus.length)return null;
    for(let tries=0;tries<12;tries++){
      const f=focus[Math.floor(random()*focus.length)];
      const list=near(f.x,f.z,radius);
      if(!list.length)continue;
      const way=ways[list[Math.floor(random()*list.length)]],s=random()*way.length;
      const p=alongLine(way,s,{hint:1});
      if(Math.hypot(p.x-f.x,p.z-f.z)>radius||avoid(way,s))continue;
      return {way,s};
    }
    return null;
  };
  const crowded=(way,s,length)=>(onWay.get(way.index)??[]).some(c=>Math.abs(c.s-s)<c.length/2+length/2+GAP_M*scale);
  const chooseNext=(out,way)=>{
    const options=(out.get(way.to)??[]).filter(w=>w.edge!==way.edge);
    const list=options.length?options:(out.get(way.to)??[]);
    return list.length?list[Math.floor(random()*list.length)]:null;
  };
  const enter=(car,way,s)=>{
    if(car.way)onWay.set(car.way.index,(onWay.get(car.way.index)??[]).filter(c=>c!==car));
    car.way=way;car.s=s;car.next=chooseNext(roads.out,way);car.pose.hint=1;
    if(!onWay.has(way.index))onWay.set(way.index,[]);
    onWay.get(way.index).push(car);
  };
  const place=(agent,ways,near)=>{
    const spot=pick(near,ways,(way,s)=>agent.length?crowded(way,s,agent.length):false);
    if(!spot){agent.way=null;return;}
    if(agent.length)enter(agent,spot.way,spot.s);else{agent.way=spot.way;agent.s=spot.s;agent.next=chooseNext(paths.out,spot.way);agent.pose.hint=1;}
  };
  const stopLine=way=>{
    const signal=signalAt.get(way.to);
    if(!signal)return null;
    const group=signal.groups.get(way.edge.edge)??0;
    return {signal,group,at:Math.max(0,way.length-(signal.width/2+STOP_M*scale))};
  };
  const leaderGap=car=>{
    let gap=Infinity;
    for(const other of onWay.get(car.way.index)??[])if(other!==car&&other.s>car.s)gap=Math.min(gap,other.s-car.s-(other.length+car.length)/2);
    if(car.next)for(const other of onWay.get(car.next.index)??[])gap=Math.min(gap,car.way.length-car.s+other.s-(other.length+car.length)/2);
    return gap;
  };
  function stepCar(car,dt){
    if(!car.way||!nearFocus(car.pose.x,car.pose.z,BUCKET)){
      if(car.way)onWay.set(car.way.index,(onWay.get(car.way.index)??[]).filter(c=>c!==car));
      car.way=null;place(car,roads.ways,roadNear);
      if(car.way)alongLine(car.way,car.s,car.pose);
      return;
    }
    const cruise=CAR_SPEED_M*scale;
    let limit=car.s+cruise*dt;
    const stop=stopLine(car.way);
    if(stop&&car.s<=stop.at+1e-9){
      const light=signalLight(stop.signal,stop.group,time);
      if(light!=="green")limit=Math.min(limit,stop.at);
    }
    limit=Math.min(limit,car.s+Math.max(0,leaderGap(car)-GAP_M*scale));
    const advance=Math.max(0,limit-car.s);
    car.stopped=advance<1e-9;
    car.s+=advance;
    while(car.way&&car.s>car.way.length){
      const extra=car.s-car.way.length;
      if(!car.next){car.s=car.way.length;break;}
      enter(car,car.next,extra);
    }
    alongLine(car.way,car.s,car.pose);
  }
  function stepWalker(w,dt){
    if(!w.way||!nearFocus(w.pose.x,w.pose.z,BUCKET)){
      place(w,paths.ways,pathNear);
      if(w.way)alongLine(w.way,w.s,w.pose);
      return;
    }
    let move=w.pace*dt;
    if(w.s+move>w.way.length&&w.next&&w.next.edge.class==="crossing"&&!mayCross(w.way.to,time)){move=Math.max(0,w.way.length-w.s);w.waiting=true;}
    else w.waiting=false;
    w.s+=move;w.stride+=move;
    while(w.way&&w.s>w.way.length){
      const extra=w.s-w.way.length,next=w.next;
      if(!next){w.s=w.way.length;break;}
      w.way=next;w.s=extra;w.next=chooseNext(paths.out,next);w.pose.hint=1;
    }
    alongLine(w.way,w.s,w.pose);
    const c=Math.cos(w.pose.yaw),s=Math.sin(w.pose.yaw);
    w.pose.x-=s*w.side;w.pose.z+=c*w.side;
  }
  function carsNear(x,z,reach){
    return fleet.filter(c=>c.way&&Math.hypot(c.pose.x-x,c.pose.z-z)<=reach);
  }
  function mayCross(node,at=time){
    const crossing=crossings.get(node);
    if(!crossing)return true;
    if(crossing.signal)return walkOpen(crossing.signal,crossing.crossed,at);
    return !carsNear(crossing.x,crossing.z,YIELD_M*scale).some(c=>!c.stopped);
  }
  return {
    signals,crossings,cars:fleet,walkers,roads:roads.ways,paths:paths.ways,radius,
    get time(){return time;},
    mayCross,carsNear,stopFor:stopLine,
    focusOn(points){focus=points.filter(p=>Number.isFinite(p?.x)&&Number.isFinite(p?.z)).map(p=>({x:p.x,z:p.z}));},
    step(dt){
      if(!(dt>0))return;
      time+=dt;
      for(const car of fleet)stepCar(car,dt);
      for(const w of walkers)stepWalker(w,dt);
    },
    signalsNear(points,reach=radius){
      return signals.filter(s=>points.some(p=>Math.hypot(p.x-s.x,p.z-s.z)<=reach));
    }
  };
}
