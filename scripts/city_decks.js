export const DECK_M=7,CROSSING_CLEAR_M=5.5,STREET_CLEAR_M=5.5,DECK_GRADE=.04,LAYER_RISE_M=5,BANK_STEP_M=10,FLANK_MAX_M=40;
export const DECK_HALF=1.2,BANK_HALF=.62,BANK_REACH_M=400,MAX_GRADE=.08,YIELD_CLEAR_M=4.5,PORTAL_GRADE=.06;

const EPS=1e-6,HASH=40,ROUNDS=8,RAMPS=24;

export function railProfile(area){
  const scale=area.scale,rail=area.rail.filter(r=>!r.t),cap=FLANK_MAX_M*scale;
  const ways=rail.map(r=>({src:r,raised:r.c==="monorail"||!!r.e&&r.c!=="tram",line:r.line,cum:cumulative(r.line),adds:[],spans:[]}));
  const streets=[...area.roads,...area.paths].filter(w=>!w.t);
  const pins={low:new Map(),exact:new Map(),base:new Map()};
  const counts={streets:0,sameLayer:0,overLayer:0,levels:0,railLevels:0,portals:0,deadEnds:0,lifts:0,yielded:0,unmet:0,spans:0,yielded45:0,yieldedLevel:0,raisedPortals:0};
  const lifts=railCrossings(ways,pins,counts,cap);
  const levels=[],records=streetCrossings(ways,streets,pins,counts,scale,cap,levels);
  densify(ways,BANK_STEP_M*scale,reachOf(ways,pins,BANK_REACH_M*scale));
  for(const w of ways)build(w);
  const portalEnds=groundEnds(ways,area.rail.filter(r=>r.t),pins,counts);
  const graph=graphOf(ways);
  const portals=climbingPortals(graph,pins,portalEnds,counts,scale);
  const yields=yieldStreets(graph,pins,records,counts,scale);
  deckBase(ways,graph,pins,scale);
  const caps=capsOf(graph,pins);
  let heights=solve(graph,pins,scale);
  for(let round=0;round<ROUNDS;round++){
    const raised=liftNeeded(lifts,heights,pins,scale,caps,counts);
    if(!raised)break;
    counts.lifts+=raised;
    heights=solve(graph,pins,scale);
  }
  counts.unmet=[...lowPins(pins)].filter(([k,v])=>heights.get(k)<v-EPS*scale).length;
  return {...finish(ways,heights,counts,scale),yields,portals,levels:levelCrossings([...levels,...records.filter(r=>r.to===0)])};
}

export function deckAt(r,segment,t){
  return r.ys[segment]+(r.ys[segment+1]-r.ys[segment])*t;
}

export function railLayer(r){
  if(r.l>0)return r.l;
  return r.b||r.e?1:r.l??0;
}

function streetLayer(w){
  if(w.l>0)return w.l;
  return w.b?1:w.l??0;
}

function keyOf([x,z]){
  return x.toFixed(4)+","+z.toFixed(4);
}

function cumulative(line){
  const cum=[0];
  for(let i=1;i<line.length;i++)cum.push(cum[i-1]+Math.hypot(line[i][0]-line[i-1][0],line[i][1]-line[i-1][1]));
  return cum;
}

function pointAlong({line,cum},s){
  if(s<=0)return line[0];
  if(s>=cum.at(-1))return line.at(-1);
  let i=1;
  while(cum[i]<s)i++;
  const t=(s-cum[i-1])/Math.max(cum[i]-cum[i-1],EPS),p=line[i-1],q=line[i];
  return [p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t];
}

function addPoint(w,s,tag){
  const length=w.cum.at(-1);
  if(s<=EPS)return {way:w,end:0};
  if(s>=length-EPS)return {way:w,end:-1};
  const add={s,at:pointAlong(w,s),key:"+"+w.src.id+"@"+s.toFixed(5)+tag};
  w.adds.push(add);
  return {way:w,add};
}

function keyAt(handle){
  if(handle.add)return handle.add.key;
  return handle.end===0?handle.way.keys[0]:handle.way.keys.at(-1);
}

function cellsOf(p,q){
  const cells=[];
  for(let gx=Math.floor(Math.min(p[0],q[0])/HASH);gx<=Math.floor(Math.max(p[0],q[0])/HASH);gx++)
    for(let gz=Math.floor(Math.min(p[1],q[1])/HASH);gz<=Math.floor(Math.max(p[1],q[1])/HASH);gz++)cells.push((gx+32768)*65536+gz+32768);
  return cells;
}

function segmentIndex(lines){
  const cells=new Map(),segments=[];
  lines.forEach((line,owner)=>{
    for(let i=1;i<line.length;i++){
      const k=segments.length;
      segments.push({owner,i,p:line[i-1],q:line[i]});
      for(const cell of cellsOf(line[i-1],line[i])){if(!cells.has(cell))cells.set(cell,[]);cells.get(cell).push(k);}
    }
  });
  return {cells,segments};
}

function apart(p,q,r,s){
  return Math.max(p[0],q[0])<Math.min(r[0],s[0])-EPS||Math.min(p[0],q[0])>Math.max(r[0],s[0])+EPS||
    Math.max(p[1],q[1])<Math.min(r[1],s[1])-EPS||Math.min(p[1],q[1])>Math.max(r[1],s[1])+EPS;
}

function crossingOf(p,q,r,s,closed){
  if(apart(p,q,r,s))return null;
  const dx=q[0]-p[0],dz=q[1]-p[1],ex=s[0]-r[0],ez=s[1]-r[1],den=dx*ez-dz*ex,lengths=Math.hypot(dx,dz)*Math.hypot(ex,ez);
  if(lengths<EPS||Math.abs(den)<EPS*lengths)return null;
  const t=((r[0]-p[0])*ez-(r[1]-p[1])*ex)/den,u=((r[0]-p[0])*dz-(r[1]-p[1])*dx)/den,inside=v=>closed?v>=-EPS&&v<=1+EPS:v>EPS&&v<1-EPS;
  if(!inside(t)||!inside(u))return null;
  return {t:Math.max(0,Math.min(1,t)),u:Math.max(0,Math.min(1,u)),sin:Math.abs(den)/lengths};
}

function eachCrossing(as,bs,same,visit,closed=false){
  const {cells,segments}=segmentIndex(bs);
  as.forEach((line,owner)=>{
    for(let i=1;i<line.length;i++){
      const mine=cellsOf(line[i-1],line[i]),seen=mine.length>1?new Set():null;
      for(const cell of mine)for(const k of cells.get(cell)??[]){
        const b=segments[k];
        if(same&&b.owner<=owner)continue;
        if(seen){if(seen.has(k))continue;seen.add(k);}
        const hit=crossingOf(line[i-1],line[i],b.p,b.q,closed);
        if(hit)visit(owner,i,b.owner,b.i,hit);
      }
    }
  });
}

function along(w,i,t){
  return w.cum[i-1]+(w.cum[i]-w.cum[i-1])*t;
}

function flank(sin,half,crossHalf){
  const cos=Math.sqrt(Math.max(0,1-sin*sin));
  return (half+crossHalf*cos)/Math.max(sin,EPS);
}

function pinAround(w,s,reach,tag,set){
  const handles=[-reach,0,reach].map(d=>addPoint(w,s+d,tag));
  handles.forEach(set);
  return handles;
}

function railCrossings(ways,pins,counts,cap){
  const lifts=[],level=handle=>pins.exact.set(handle,0);
  eachCrossing(ways.map(w=>w.line),ways.map(w=>w.line),true,(a,i,b,j,hit)=>{
    const A=ways[a],B=ways[b];
    if(!A.raised&&!B.raised){
      if(railLayer(A.src)!==railLayer(B.src))return;
      counts.railLevels++;
      const reach=Math.min(flank(hit.sin,BANK_HALF,BANK_HALF),cap);
      pinAround(A,along(A,i,hit.t),reach,"u",level);
      pinAround(B,along(B,j,hit.u),reach,"u",level);
      return;
    }
    if(A.raised&&B.raised&&railLayer(A.src)===railLayer(B.src))return;
    const aUp=A.raised&&(!B.raised||railLayer(A.src)>railLayer(B.src));
    const [up,upS,low,lowS]=aUp?[A,along(A,i,hit.t),B,along(B,j,hit.u)]:[B,along(B,j,hit.u),A,along(A,i,hit.t)];
    lifts.push({upper:addPoint(up,upS,"x"),lower:low,lowS});
  });
  return lifts;
}

function streetHits(ways,streets,scale){
  const groups=new Map();
  eachCrossing(streets.map(w=>w.line),ways.map(w=>w.line),false,(a,i,b,j,hit)=>{
    const w=ways[b],s=along(w,j,hit.u),[x,z]=pointAlong(w,s),key=a+"|"+(x/scale).toFixed(1)+","+(z/scale).toFixed(1);
    if(!groups.has(key))groups.set(key,new Map());
    const group=groups.get(key);
    if(!group.has(b))group.set(b,{street:streets[a],way:w,s,sin:hit.sin});
  },true);
  return [...groups.values()].map(group=>{
    const hits=[...group.values()],raised=hits.filter(h=>h.way.raised);
    return raised.length?raised:hits;
  });
}

function streetCrossings(ways,streets,pins,counts,scale,cap,levels){
  const clear=STREET_CLEAR_M*scale,level=handle=>pins.exact.set(handle,0),ends=groundEndsAt(ways),records=[];
  for(const hits of streetHits(ways,streets,scale))for(const {street,way:w,s,sin} of hits){
    const half=Math.max(street.w,.6*scale)/2;
    if(!w.raised){
      counts.levels++;
      pinAround(w,s,Math.min(flank(sin,half,BANK_HALF),cap),"u",level);
      levels.push({street,way:w,s,sin});
      continue;
    }
    const over=streetLayer(street)-railLayer(w.src);
    if(over>0){counts.overLayer++;continue;}
    if(over===0){counts.sameLayer++;continue;}
    counts.streets++;
    const reach=Math.min(flank(sin,half,DECK_HALF),cap),record={street,way:w,s,sin,to:STREET_CLEAR_M,overflow:[]};
    record.handles=pinAround(w,s,reach,"a",handle=>pins.low.set(handle,clear));
    counts.spans+=overflow(w,s,reach,ends,pins,clear,record);
    records.push(record);
  }
  return records;
}

function levelCrossings(hits){
  return hits.filter(({street})=>!street.b).map(({street,way,s,sin})=>({street:street.id,rail:way.src.id,c:way.src.c,at:pointAlong(way,s),dir:headingAlong(way,s),sin}));
}

function headingAlong({line,cum},s){
  let i=1;
  while(i<line.length-1&&cum[i]<s)i++;
  const p=line[i-1],q=line[i],length=Math.max(Math.hypot(q[0]-p[0],q[1]-p[1]),EPS);
  return [(q[0]-p[0])/length,(q[1]-p[1])/length];
}

function groundEndsAt(ways){
  const at=new Map();
  for(const w of ways){
    if(w.raised)continue;
    for(const end of [0,w.line.length-1]){
      const k=keyOf(w.line[end]);
      if(!at.has(k))at.set(k,[]);
      at.get(k).push({way:w,start:end===0});
    }
  }
  return at;
}

function overflow(w,s,reach,ends,pins,clear,record){
  let spans=0;
  for(const [end,beyond] of [[0,reach-s],[w.line.length-1,s+reach-w.cum.at(-1)]]){
    if(beyond<=EPS)continue;
    for(const {way,start} of ends.get(keyOf(w.line[end]))??[]){
      const length=way.cum.at(-1),span=Math.min(beyond,length),range=start?[0,span]:[length-span,length];
      way.spans.push(range);
      const handles=[0,span].map(d=>addPoint(way,start?d:length-d,"a"));
      for(const handle of handles)pins.low.set(handle,clear);
      record.overflow.push({way,range,handles});
      spans++;
    }
  }
  return spans;
}

function capsAt(graph,pins,grade){
  return spread(graph,exactPins(pins),(v,length)=>v+grade*length,(a,b)=>a<b).best;
}

function recordKeys(record){
  return [...record.handles,...record.overflow.flatMap(o=>o.handles)].map(keyAt);
}

function lower(record,to,pins,scale){
  record.to=to;
  const handles=[...record.handles,...record.overflow.flatMap(o=>o.handles)];
  if(to>0){for(const handle of handles)pins.low.set(handle,to*scale);return;}
  for(const handle of handles){pins.low.delete(handle);pins.exact.set(handle,0);}
  for(const {way,range} of record.overflow)way.spans=way.spans.filter(r=>r!==range);
}

function yieldStreets(graph,pins,records,counts,scale){
  for(let round=0;round<records.length+1;round++){
    const caps=capsAt(graph,pins,MAX_GRADE);
    let changed=false;
    for(const record of records){
      if(record.to===0)continue;
      const room=Math.min(...recordKeys(record).map(k=>caps.get(k)??Infinity))/scale+EPS;
      const to=room>=STREET_CLEAR_M?STREET_CLEAR_M:room>=YIELD_CLEAR_M?YIELD_CLEAR_M:0;
      if(to>=record.to)continue;
      lower(record,to,pins,scale);
      changed=true;
    }
    if(!changed)break;
  }
  const yielded=records.filter(r=>r.to<STREET_CLEAR_M);
  counts.yielded45=yielded.filter(r=>r.to>0).length;
  counts.yieldedLevel=yielded.filter(r=>r.to===0).length;
  return yielded.map(r=>({street:r.street.id,rail:r.way.src.id,to:r.to,at:pointAlong(r.way,r.s)}));
}

function climbingPortals(graph,pins,portalEnds,counts,scale){
  const climbing=portalEnds.filter(({way})=>way.src.c==="subway"&&!way.src.s);
  if(!climbing.length)return [];
  const low=lowPins(pins),fixed=exactPins(pins),need=cones(graph,low,fixed,PORTAL_GRADE).incoming,raised=[];
  const mouths=new Set(climbing.map(({handle})=>keyAt(handle))),others=new Map([...fixed].filter(([k])=>!mouths.has(k)));
  const room=spread(graph,others,(v,length)=>v+MAX_GRADE*length,(a,b)=>a<b).best;
  for(const {way,handle} of climbing){
    const height=Math.min(need.get(keyAt(handle))??0,room.get(keyAt(handle))??Infinity);
    if(height<=EPS*scale)continue;
    pins.exact.set(handle,height);
    raised.push({rail:way.src.id,height:height/scale,at:handle.end===0?way.line[0]:way.line.at(-1)});
  }
  counts.raisedPortals=raised.length;
  return raised;
}

function reachOf(ways,pins,reach){
  const cells=new Set(),size=reach;
  const mark=([x,z])=>{for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++)cells.add((Math.floor(x/size)+dx)+":"+(Math.floor(z/size)+dz));};
  for(const w of ways)if(w.raised)w.line.forEach(mark);
  for(const handle of pins.low.keys())mark(handle.add?handle.add.at:handle.way.line[handle.end===0?0:handle.way.line.length-1]);
  return ([x,z])=>cells.has(Math.floor(x/size)+":"+Math.floor(z/size));
}

function densify(ways,step,near){
  for(const w of ways){
    if(w.raised)continue;
    for(let i=1;i<w.line.length;i++){
      if(!near(w.line[i-1])&&!near(w.line[i]))continue;
      const n=Math.floor((w.cum[i]-w.cum[i-1])/step);
      for(let k=1;k<=n;k++){
        const s=w.cum[i-1]+(w.cum[i]-w.cum[i-1])*k/(n+1);
        w.adds.push({s,at:pointAlong(w,s),key:"+"+w.src.id+"@"+s.toFixed(5)+"d",soft:true});
      }
    }
  }
}

function build(w){
  const points=w.line.map((p,i)=>({s:w.cum[i],at:p,key:keyOf(p),original:true}));
  const merged=[...points,...w.adds].sort((a,b)=>a.s-b.s||(b.original?1:0)-(a.original?1:0));
  const out=[];
  for(const p of merged){
    const last=out.at(-1);
    if(!last||Math.abs(last.s-p.s)>=EPS){out.push(p);continue;}
    if(p.original&&!last.original){out[out.length-1]=p;last.key=p.key;continue;}
    p.key=last.key;
    if(last.soft&&!p.soft)last.soft=false;
  }
  w.points=out;
  w.keys=out.map(p=>p.key);
  w.at=out.map(p=>p.at);
  w.soft=out.map(p=>!!p.soft);
}

function groundEnds(ways,tunnels,pins,counts){
  const uses=new Map(),portalEnds=[];
  for(const w of ways)w.keys.forEach((k,i)=>uses.set(k,(uses.get(k)??0)+(i===0||i===w.keys.length-1?1:2)));
  const portals=new Set(tunnels.flatMap(t=>[keyOf(t.line[0]),keyOf(t.line.at(-1))]));
  for(const w of ways){
    if(w.raised)continue;
    for(const end of [0,-1]){
      const k=end===0?w.keys[0]:w.keys.at(-1);
      if(portals.has(k)){const handle={way:w,end};counts.portals++;pins.exact.set(handle,0);portalEnds.push({way:w,handle});continue;}
      if(uses.get(k)===1){counts.deadEnds++;pins.exact.set({way:w,end},0);}
    }
  }
  return portalEnds;
}

function graphOf(ways){
  const graph=new Map(),link=(a,b,length)=>{
    if(!graph.has(a))graph.set(a,[]);
    graph.get(a).push({to:b,length});
  };
  for(const w of ways){
    for(const k of w.keys)if(!graph.has(k))graph.set(k,[]);
    for(let i=1;i<w.at.length;i++){
      const length=Math.hypot(w.at[i][0]-w.at[i-1][0],w.at[i][1]-w.at[i-1][1]);
      link(w.keys[i-1],w.keys[i],length);
      link(w.keys[i],w.keys[i-1],length);
    }
  }
  return graph;
}

function deckBase(ways,graph,pins,scale){
  const raised=ways.filter(w=>w.raised),onGround=new Set(ways.filter(w=>!w.raised).flatMap(w=>w.keys));
  const keys=new Set(raised.flatMap(w=>w.keys)),ends=raised.flatMap(w=>[w.keys[0],w.keys.at(-1)]).filter(k=>onGround.has(k));
  const sub=new Map([...keys].map(k=>[k,graph.get(k).filter(e=>keys.has(e.to))]));
  const distance=spread(sub,new Map(ends.map(k=>[k,0])),(v,length)=>v+length,(a,b)=>a<b).best,caps=capsAt(graph,pins,DECK_GRADE);
  for(const w of raised)for(const k of w.keys){
    const layered=w.src.l>=3?Math.max(DECK_M,LAYER_RISE_M*(w.src.l-1))*scale:0;
    const ramp=Math.min(DECK_M*scale,DECK_GRADE*(distance.get(k)??Infinity));
    pins.base.set(k,Math.min(Math.max(pins.base.get(k)??0,ramp,layered),caps.get(k)??Infinity));
  }
}

function lowPins(pins){
  const low=new Map(pins.base);
  for(const [handle,v] of pins.low){const k=keyAt(handle);low.set(k,Math.max(low.get(k)??0,v));}
  return low;
}

function exactPins(pins){
  const exact=new Map();
  for(const [handle,v] of pins.exact)exact.set(keyAt(handle),v);
  return exact;
}

function solve(graph,pins,scale){
  const low=lowPins(pins),exact=exactPins(pins),fixed=new Map(exact),limit=capsAt(graph,pins,MAX_GRADE);
  let result=cones(graph,low,fixed);
  for(let round=0;round<RAMPS;round++){
    const conflicts=[...fixed].filter(([k,v])=>(result.incoming.get(k)??-Infinity)>v+EPS*scale);
    if(!conflicts.length)break;
    for(const [k,v] of conflicts)ramp(graph,k,v,result,low,fixed);
    result=cones(graph,low,fixed);
  }
  const heights=new Map();
  for(const k of graph.keys())heights.set(k,exact.has(k)?exact.get(k):Math.min(Math.max(0,fixed.get(k)??result.best.get(k)??0),limit.get(k)??Infinity));
  return heights;
}

function cones(graph,low,fixed,grade=DECK_GRADE){
  const sources=new Map([...low].filter(([k])=>!fixed.has(k)));
  for(const [k,v] of fixed)sources.set(k,v);
  const incoming=new Map(),from=new Map();
  const blocked=(to,value,key)=>{
    if(value<=0)return true;
    if(!fixed.has(to))return false;
    if(!fixed.has(key)&&value>(incoming.get(to)??-Infinity)){incoming.set(to,value);from.set(to,key);}
    return true;
  };
  const {best,parent}=spread(graph,sources,(v,length)=>v-grade*length,(a,b)=>a>b,blocked);
  return {best,parent,incoming,from};
}

function edgeLength(graph,a,b){
  return graph.get(a).find(e=>e.to===b)?.length??0;
}

function ramp(graph,k,v,{best,parent,from},low,fixed){
  const chain=[k],seen=new Set(chain);
  for(let at=from.get(k);at!==undefined&&!seen.has(at);at=fixed.has(at)?undefined:parent.get(at)){chain.push(at);seen.add(at);}
  const distances=[0];
  for(let i=1;i<chain.length;i++)distances.push(distances[i-1]+edgeLength(graph,chain[i-1],chain[i]));
  let pick=chain.length-1,worst=-Infinity;
  for(let i=1;i<chain.length;i++){
    const value=fixed.get(chain[i])??low.get(chain[i]);
    if(value===undefined)continue;
    const need=(value-v)/Math.max(distances[i],EPS);
    if(need>worst){worst=need;pick=i;}
  }
  const top=fixed.get(chain[pick])??best.get(chain[pick]);
  for(let i=1;i<pick;i++)fixed.set(chain[i],v+(top-v)*distances[i]/distances[pick]);
  if(!fixed.has(chain[pick]))fixed.set(chain[pick],top);
}

function spread(graph,sources,step,better,blocked=()=>false){
  const best=new Map(sources),parent=new Map(),heap=[...sources].map(([k,v])=>[v,k]);
  const order=(a,b)=>better(a[0],b[0]);
  heapify(heap,order);
  while(heap.length){
    const [value,key]=pop(heap,order);
    if(best.get(key)!==value)continue;
    for(const {to,length} of graph.get(key)??[]){
      const next=step(value,length);
      if(blocked(to,next,key))continue;
      if(best.has(to)&&!better(next,best.get(to)))continue;
      best.set(to,next);
      parent.set(to,key);
      push(heap,[next,to],order);
    }
  }
  return {best,parent};
}

function heightOn(w,s,heights){
  const {points}=w;
  let i=1;
  while(i<points.length-1&&points[i].s<s)i++;
  const a=points[i-1],b=points[i],t=Math.max(0,Math.min(1,(s-a.s)/Math.max(b.s-a.s,EPS)));
  return heights.get(a.key)+(heights.get(b.key)-heights.get(a.key))*t;
}

function capsOf(graph,pins){
  return spread(graph,exactPins(pins),(v,length)=>v+DECK_GRADE*length,(a,b)=>a<b).best;
}

function liftNeeded(lifts,heights,pins,scale,caps,counts){
  let raised=0;
  for(const c of lifts){
    const full=heightOn(c.lower,c.lowS,heights)+CROSSING_CLEAR_M*scale,need=Math.min(full,caps.get(keyAt(c.upper))??Infinity);
    if(need<full-EPS*scale&&!c.yielded){c.yielded=true;counts.yielded++;}
    if(heights.get(keyAt(c.upper))>=need-EPS*scale)continue;
    pins.low.set(c.upper,Math.max(pins.low.get(c.upper)??0,need));
    raised++;
  }
  return raised;
}

function openSegments(w,keep){
  const s=w.points.filter((_,i)=>keep[i]).map(p=>p.s);
  return s.slice(1).map((b,i)=>{
    const mid=(s[i]+b)/2;
    return w.spans.some(([from,to])=>mid>=from-EPS&&mid<=to+EPS);
  });
}

function finish(ways,heights,counts,scale){
  const out=ways.map(w=>{
    const ys=w.keys.map(k=>heights.get(k)??0),keep=simplified(w,ys,scale,w.raised?w.points.map(p=>!!p.original):w.soft.map(soft=>!soft));
    const way={...w.src,line:w.at.filter((_,i)=>keep[i]),ys:ys.filter((_,i)=>keep[i])};
    return w.raised?{...way,y:Math.max(...way.ys)}:{...way,open:openSegments(w,keep)};
  });
  return {raised:out.filter((_,i)=>ways[i].raised),ground:out.filter((_,i)=>!ways[i].raised),steep:steepStretches(out,scale),counts};
}

function simplified(w,ys,scale,fixed){
  const keep=w.at.map((_,i)=>fixed[i]||i===0||i===w.at.length-1);
  let last=0;
  for(let i=1;i<w.at.length-1;i++){
    if(!keep[i]&&!flatBetween(w,ys,last,i+1,scale))keep[i]=true;
    if(keep[i])last=i;
  }
  return keep;
}

function flatBetween(w,ys,a,b,scale){
  const {points}=w,span=Math.max(points[b].s-points[a].s,EPS);
  for(let i=a+1;i<b;i++){
    const t=(points[i].s-points[a].s)/span;
    if(Math.abs(ys[a]+(ys[b]-ys[a])*t-ys[i])>1e-6*scale)return false;
  }
  return true;
}

function steepRuns(ways){
  const runs=[];
  for(const w of ways)for(let i=1;i<w.line.length;i++){
    const length=Math.hypot(w.line[i][0]-w.line[i-1][0],w.line[i][1]-w.line[i-1][1]);
    if(length<EPS)continue;
    const grade=Math.abs(w.ys[i]-w.ys[i-1])/length;
    if(grade>DECK_GRADE+1e-9)runs.push({id:w.id,train:!!w.e&&w.c==="subway"&&!w.s,from:w.line[i-1],to:w.line[i],grade,length});
  }
  return runs;
}

function steepStretches(ways,scale){
  const runs=steepRuns(ways),parent=runs.map((_,i)=>i),ends=new Map();
  const root=i=>parent[i]===i?i:(parent[i]=root(parent[i]));
  runs.forEach((r,i)=>{
    for(const k of [keyOf(r.from),keyOf(r.to)]){
      if(ends.has(k))parent[root(i)]=root(ends.get(k));
      else ends.set(k,i);
    }
  });
  const groups=Map.groupBy(runs.map((r,i)=>({r,g:root(i)})),({g})=>g);
  return [...groups.values()].map(list=>{
    const parts=list.map(({r})=>r),worst=parts.reduce((a,b)=>b.grade>a.grade?b:a);
    return {ids:[...new Set(parts.map(r=>r.id))],grade:worst.grade,length:parts.reduce((t,r)=>t+r.length,0)/scale,
      at:[(worst.from[0]+worst.to[0])/2,(worst.from[1]+worst.to[1])/2],train:parts.some(r=>r.train)};
  });
}

function heapify(heap,order){
  for(let i=Math.floor(heap.length/2)-1;i>=0;i--)down(heap,i,order);
}

function push(heap,item,order){
  heap.push(item);
  let i=heap.length-1;
  while(i>0){
    const parent=(i-1)>>1;
    if(!order(heap[i],heap[parent]))break;
    [heap[i],heap[parent]]=[heap[parent],heap[i]];
    i=parent;
  }
}

function pop(heap,order){
  const top=heap[0],last=heap.pop();
  if(heap.length){heap[0]=last;down(heap,0,order);}
  return top;
}

function down(heap,i,order){
  for(;;){
    const l=2*i+1,r=l+1;
    let m=i;
    if(l<heap.length&&order(heap[l],heap[m]))m=l;
    if(r<heap.length&&order(heap[r],heap[m]))m=r;
    if(m===i)return;
    [heap[i],heap[m]]=[heap[m],heap[i]];
    i=m;
  }
}
