import {elevatedRail,seeded,textSeed} from "./city_layer.js";
import {actorKit,actorMaterial} from "./field_detail.js";
import {DECK_DEPTH_METRES} from "./city_water.js";

export const TRAIN=Object.freeze({model:"chicago_l_car",forward:"+z",cars:4,carM:14.63,halfM:1.32,truckM:5.2,gapM:.6,cruiseM:13,accelM:.9,brakeM:1.1,
  lateralM:.8,headM:40,stopM:6,dwellS:18,stationM:10,count:6,reachM:700,railM:.24,marginM:.3,turnDeg:40,ridersPerCar:70,aboard:.08,alight:Object.freeze([.1,.35]),alightMax:10});
export const BOAT_KINDS=Object.freeze({
  tour:Object.freeze({kind:"tour",model:"chicago_tour_boat",forward:"-z",lengthM:29.75,halfM:4.32,heightM:5.5,cruiseM:2.6}),
  taxi:Object.freeze({kind:"taxi",model:"chicago_water_taxi",forward:"-z",lengthM:21.2,halfM:3.27,heightM:5.5,cruiseM:4.1,dock:/water taxi/i}),
  small:Object.freeze({kind:"tour",model:"city_tour_boat",forward:"+x",lengthM:9,halfM:1.5,heightM:2.6,cruiseM:2.6})});
export const BOAT=Object.freeze({accelM:.2,brakeM:.3,lateralM:.25,headM:25,stopM:10,bankM:2,passM:4,clearM:1.5,shiftM:.5,rounds:16,sideM:60,rise:.15,shoreM:15,pieces:12,pieceM:120,headroomM:.3,levelStepM:5,stepM:5,smoothM:40,trimM:30,edgeM:12,mouthM:60,reachM:700,
  draftM:.5,dwellS:30,dockM:60,marginM:2,turnDeg:110,fleet:Object.freeze({chicago:Object.freeze([["tour",3],["taxi",3]]),other:Object.freeze([["small",4]])})});
const LIMIT_M=2.5,SPAN_M=6,ZONE_STEP_M=1,KEY=1e3,STUCK_S=240,END_S=8,TRIES=40,EPS=1e-9,FILL_STEPS=4;

const keyOf=([x,z])=>Math.round(x*KEY)+":"+Math.round(z*KEY);

function cleanLine(points){
  const out=[];
  for(const p of points)if(!out.length||Math.hypot(p[0]-out.at(-1)[0],p[1]-out.at(-1)[1])>EPS)out.push([p[0],p[1]]);
  return out;
}

function cleanTrack(line,heights){
  const points=[],ys=[];
  line.forEach((p,i)=>{
    if(points.length&&Math.hypot(p[0]-points.at(-1)[0],p[1]-points.at(-1)[1])<=EPS)return;
    points.push([p[0],p[1]]);
    ys.push(heights[i]);
  });
  return {points,ys};
}

function cumulative(points){
  const cum=[0];
  for(let i=1;i<points.length;i++)cum.push(cum[i-1]+Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]));
  return cum;
}

export function laneAt(lane,s,out={}){
  const {points,cum,ys}=lane,last=points.length-1;
  if(s<=0||s>=lane.length){
    const [i,j,from]=s<=0?[0,1,0]:[last-1,last,last],a=points[i],b=points[j],len=cum[j]-cum[i]||1;
    const ux=(b[0]-a[0])/len,uz=(b[1]-a[1])/len,d=s<=0?s:s-lane.length;
    out.x=points[from][0]+ux*d;out.z=points[from][1]+uz*d;out.y=ys[from];out.yaw=Math.atan2(uz,ux);
    return out;
  }
  let lo=1,hi=last;
  while(lo<hi){const mid=(lo+hi)>>1;if(cum[mid]<s)lo=mid+1;else hi=mid;}
  const a=points[lo-1],b=points[lo],t=(s-cum[lo-1])/((cum[lo]-cum[lo-1])||1);
  out.x=a[0]+(b[0]-a[0])*t;out.z=a[1]+(b[1]-a[1])*t;out.y=ys[lo-1]+(ys[lo]-ys[lo-1])*t;out.yaw=Math.atan2(b[1]-a[1],b[0]-a[0]);
  return out;
}

function splitShared(lines){
  const count=new Map();
  for(const l of lines){
    const seen=new Set();
    for(const p of l.points){const k=keyOf(p);if(seen.has(k))continue;seen.add(k);count.set(k,(count.get(k)??0)+1);}
  }
  const pieces=[];
  for(const l of lines){
    let start=0;
    for(let i=1;i<l.points.length;i++){
      if(i<l.points.length-1&&count.get(keyOf(l.points[i]))<2)continue;
      pieces.push({points:l.points.slice(start,i+1),ys:l.ys?.slice(start,i+1)??l.points.slice(start,i+1).map(()=>l.y),source:l.source});
      start=i;
    }
  }
  return pieces;
}

function chainsOf(pieces){
  const ends=new Map();
  pieces.forEach((p,i)=>{
    for(const [end,k] of [[0,keyOf(p.points[0])],[1,keyOf(p.points.at(-1))]]){
      if(!ends.has(k))ends.set(k,[]);
      ends.get(k).push({i,end});
    }
  });
  const used=new Set(),chains=[];
  const walk=(points,ys,sources,key)=>{
    for(;;){
      const list=ends.get(key);
      if(!list||list.length!==2)return key;
      const next=list.find(e=>!used.has(e.i));
      if(!next)return key;
      used.add(next.i);
      const p=pieces[next.i],flip=next.end===1;
      const pts=flip?p.points.slice().reverse():p.points,y=flip?p.ys.slice().reverse():p.ys;
      points.push(...pts.slice(1));ys.push(...y.slice(1));sources.add(p.source);
      key=keyOf(pts.at(-1));
    }
  };
  for(let i=0;i<pieces.length;i++){
    if(used.has(i))continue;
    used.add(i);
    const points=pieces[i].points.slice(),ys=pieces[i].ys.slice(),sources=new Set([pieces[i].source]);
    const to=walk(points,ys,sources,keyOf(points.at(-1)));
    points.reverse();ys.reverse();
    const from=walk(points,ys,sources,keyOf(points.at(-1)));
    points.reverse();ys.reverse();
    chains.push({points,ys,from,to,sources:[...sources]});
  }
  return {chains,degree:key=>ends.get(key)?.length??0};
}

function segmentGrid(items,cell){
  const cells=new Map();
  for(const item of items){
    const [ax,az]=item.a,[bx,bz]=item.b;
    for(let i=Math.floor(Math.min(ax,bx)/cell);i<=Math.floor(Math.max(ax,bx)/cell);i++)
      for(let j=Math.floor(Math.min(az,bz)/cell);j<=Math.floor(Math.max(az,bz)/cell);j++){
        const k=i+":"+j;
        if(!cells.has(k))cells.set(k,[]);
        cells.get(k).push(item);
      }
  }
  return (x,z,r)=>{
    const found=new Set();
    for(let i=Math.floor((x-r)/cell);i<=Math.floor((x+r)/cell);i++)for(let j=Math.floor((z-r)/cell);j<=Math.floor((z+r)/cell);j++)for(const item of cells.get(i+":"+j)??[])found.add(item);
    return found;
  };
}

function closest(a,b,x,z){
  const dx=b[0]-a[0],dz=b[1]-a[1],t=Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[1])*dz)/(dx*dx+dz*dz||1)));
  return [a[0]+dx*t,a[1]+dz*t];
}

function reverseChain(c){
  c.points.reverse();c.ys.reverse();
  [c.from,c.to]=[c.to,c.from];
}

export function partnerVotes(chains,scale){
  const segments=[];
  chains.forEach((c,ci)=>{for(let i=1;i<c.points.length;i++)segments.push({c:ci,a:c.points[i-1],b:c.points[i]});});
  const near=segmentGrid(segments,8*scale),lo=1.5*scale,hi=6*scale,step=5*scale;
  return chains.map((c,ci)=>{
    let vote=0;
    for(let i=1;i<c.points.length;i++){
      const a=c.points[i-1],b=c.points[i],len=Math.hypot(b[0]-a[0],b[1]-a[1]);
      if(len<EPS)continue;
      const dx=(b[0]-a[0])/len,dz=(b[1]-a[1])/len;
      const m=Math.max(1,Math.ceil(len/step));
      for(let k=0;k<m;k++){
        const t=len*(k+.5)/m,x=a[0]+dx*t,z=a[1]+dz*t;
        let best=null;
        for(const seg of near(x,z,hi)){
          if(seg.c===ci)continue;
          const ex=seg.b[0]-seg.a[0],ez=seg.b[1]-seg.a[1],el=Math.hypot(ex,ez);
          if(el<EPS||Math.abs((dx*ex+dz*ez)/el)<.94)continue;
          const [qx,qz]=closest(seg.a,seg.b,x,z),d=Math.hypot(qx-x,qz-z),side=dx*(qz-z)-dz*(qx-x);
          if(d<lo||d>hi||Math.abs(side)<.8*d||best&&best.d<=d)continue;
          best={d,side};
        }
        if(best)vote+=best.side<0?1:-1;
      }
    }
    return vote;
  });
}

function orientByFlow(chains,decided){
  let changed=true;
  while(changed){
    changed=false;
    chains.forEach((c,ci)=>{
      if(decided[ci])return;
      for(const [node,starts] of [[c.from,true],[c.to,false]]){
        let into=0,away=0;
        chains.forEach((o,oi)=>{
          if(oi===ci||!decided[oi])return;
          if(o.to===node)into++;
          if(o.from===node)away++;
        });
        if(into===away)continue;
        if((into>away)!==starts)reverseChain(c);
        decided[ci]=true;changed=true;
        return;
      }
    });
  }
}

function radiusAt(lane,s,span){
  const half=Math.min(span,s,lane.length-s);
  if(half<span*.25)return Infinity;
  const a=laneAt(lane,s-half,{}),b=laneAt(lane,s,{}),c=laneAt(lane,s+half,{});
  const ab=Math.hypot(b.x-a.x,b.z-a.z),bc=Math.hypot(c.x-b.x,c.z-b.z),ac=Math.hypot(c.x-a.x,c.z-a.z);
  const cross=Math.abs((b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x));
  return cross<EPS?Infinity:ab*bc*ac/(2*cross);
}

function makeLane(id,points,ys,from,to,extra={}){
  const cum=cumulative(points);
  return {id,points,ys,cum,length:cum.at(-1),from,to,next:[],prev:[],zones:[],stops:[],...extra};
}

function finishLanes(lanes,{scale,turnDeg}){
  const out=new Map();
  for(const lane of lanes){if(!out.has(lane.from))out.set(lane.from,[]);out.get(lane.from).push(lane);}
  const span=SPAN_M*scale,limitStep=LIMIT_M*scale,cosMax=Math.cos(turnDeg*Math.PI/180);
  for(const lane of lanes){
    const n=Math.max(1,Math.ceil(lane.length/limitStep));
    lane.radius=Float64Array.from({length:n+1},(_,j)=>radiusAt(lane,Math.min(lane.length,j*limitStep),span));
    lane.step=limitStep;
  }
  for(const lane of lanes){
    const a=laneAt(lane,lane.length-Math.min(span,lane.length/2),{}),b=laneAt(lane,lane.length,{});
    for(const next of out.get(lane.to)??[]){
      if(next.pair===lane)continue;
      const c=laneAt(next,Math.min(span,next.length/2),{});
      const ux=b.x-a.x,uz=b.z-a.z,vx=c.x-b.x,vz=c.z-b.z,lu=Math.hypot(ux,uz),lv=Math.hypot(vx,vz);
      if(lu<EPS||lv<EPS)continue;
      const cos=(ux*vx+uz*vz)/(lu*lv);
      if(cos<cosMax)continue;
      const turn=Math.acos(Math.max(-1,Math.min(1,cos)));
      lane.next.push({lane:next,radius:turn<1e-3?Infinity:(lu+lv)/2/(2*Math.sin(turn/2))});
      next.prev.push(lane);
    }
  }
  return lanes;
}

function adjacent(a,b){
  return a.next.some(n=>n.lane===b)||b.next.some(n=>n.lane===a);
}

export function conflictZones(lanes,{scale,reachOf,marginM,mergeM}){
  const step=ZONE_STEP_M*scale,margin=marginM*scale,merge=mergeM*scale,samples=[];
  let widest=0;
  for(const lane of lanes){
    const n=Math.max(1,Math.ceil(lane.length/step));
    for(let j=0;j<=n;j++){
      const s=Math.min(lane.length,j*step),p=laneAt(lane,s,{}),eff=reachOf(lane,s);
      widest=Math.max(widest,eff);
      samples.push({lane,s,x:p.x,z:p.z,eff});
    }
  }
  const cell=Math.max(4*scale,2*widest+margin),grid=new Map();
  for(const p of samples){const k=Math.floor(p.x/cell)+":"+Math.floor(p.z/cell);if(!grid.has(k))grid.set(k,[]);grid.get(k).push(p);}
  const hits=new Map();
  for(const p of samples){
    const ci=Math.floor(p.x/cell),cj=Math.floor(p.z/cell);
    for(let i=ci-1;i<=ci+1;i++)for(let j=cj-1;j<=cj+1;j++)for(const q of grid.get(i+":"+j)??[]){
      if(q.lane===p.lane||q.lane.id<p.lane.id||adjacent(p.lane,q.lane))continue;
      if(Math.hypot(q.x-p.x,q.z-p.z)>=p.eff+q.eff+margin)continue;
      const key=p.lane.id+"|"+q.lane.id;
      if(!hits.has(key))hits.set(key,{a:p.lane,b:q.lane,pairs:[]});
      hits.get(key).pairs.push([p.s,q.s]);
    }
  }
  const conflicts=[];
  for(const {a,b,pairs} of hits.values()){
    pairs.sort((x,y)=>x[0]-y[0]);
    let run=null;
    const close=()=>{if(run)conflicts.push(run);run=null;};
    for(const [sa,sb] of pairs){
      if(run&&sa-run.a1<=1.5*step){run.a1=Math.max(run.a1,sa);run.b0=Math.min(run.b0,sb);run.b1=Math.max(run.b1,sb);continue;}
      close();
      run={a,b,a0:sa,a1:sa,b0:sb,b1:sb};
    }
    close();
  }
  const parent=conflicts.map((_,i)=>i),find=i=>parent[i]===i?i:(parent[i]=find(parent[i]));
  const byLane=new Map(),add=(lane,i,s0,s1)=>{if(!byLane.has(lane))byLane.set(lane,[]);byLane.get(lane).push({i,s0:Math.max(0,s0-step),s1:Math.min(lane.length,s1+step)});};
  conflicts.forEach((c,i)=>{add(c.a,i,c.a0,c.a1);add(c.b,i,c.b0,c.b1);});
  for(const list of byLane.values()){
    list.sort((x,y)=>x.s0-y.s0);
    for(let k=1;k<list.length;k++)if(list[k].s0-list[k-1].s1<merge)parent[find(list[k].i)]=find(list[k-1].i);
  }
  const ids=new Map();
  for(const [lane,list] of byLane){
    const merged=[];
    for(const item of list){
      const zone=find(item.i);
      if(!ids.has(zone))ids.set(zone,ids.size);
      const id=ids.get(zone),last=merged.findLast(m=>m.zone===id);
      if(last&&item.s0<=last.s1+merge){last.s1=Math.max(last.s1,item.s1);continue;}
      merged.push({zone:id,s0:item.s0,s1:item.s1});
    }
    lane.zones=merged.sort((x,y)=>x.s0-y.s0);
  }
  return {count:ids.size,conflicts:conflicts.length};
}

export function railLanes(area){
  const scale=area.scale;
  const lines=elevatedRail(area).filter(r=>r.c==="subway"&&!r.s).map(r=>({...cleanTrack(r.line,r.ys),source:r.id})).filter(l=>l.points.length>1);
  const {chains,degree}=chainsOf(splitShared(lines));
  const votes=partnerVotes(chains,scale),decided=votes.map(v=>v!==0);
  chains.forEach((c,i)=>{if(votes[i]<0)reverseChain(c);});
  orientByFlow(chains,decided);
  const lanes=chains.map((c,i)=>makeLane(i,c.points,c.ys,c.from,c.to,{sources:c.sources,partnered:votes[i]!==0}));
  finishLanes(lanes,{scale,turnDeg:TRAIN.turnDeg});
  for(const lane of lanes)lane.exit=!lane.next.length,lane.entry=degree(lane.from)===1;
  return lanes;
}

function bankReach(wet,x,z,nx,nz,limit,step){
  let d=0;
  while(d<limit&&wet(x+nx*(d+step),z+nz*(d+step)))d+=step;
  return d;
}

function smoothed(values,window){
  const out=[],half=Math.max(0,Math.floor(window/2));
  for(let i=0;i<values.length;i++){
    let sum=0,n=0;
    for(let k=Math.max(0,i-half);k<=Math.min(values.length-1,i+half);k++){sum+=values[k];n++;}
    out.push(sum/n);
  }
  return out;
}

function crossing(a,b,x,z,dx,dz,halfLength,halfWidth){
  const au=(a[0]-x)*dx+(a[1]-z)*dz,av=(a[1]-z)*dx-(a[0]-x)*dz,du=(b[0]-x)*dx+(b[1]-z)*dz-au,dv=(b[1]-z)*dx-(b[0]-x)*dz-av;
  let t0=0,t1=1;
  for(const [p,q] of [[-du,au+halfLength],[du,halfLength-au],[-dv,av+halfWidth],[dv,halfWidth-av]]){
    if(Math.abs(p)<EPS){if(q<0)return null;continue;}
    const t=q/p;
    if(p<0){if(t>t1)return null;t0=Math.max(t0,t);}
    else{if(t<t0)return null;t1=Math.min(t1,t);}
  }
  return av+dv*(t0+t1)/2;
}

export function shoreline(area,wet){
  const scale=area.scale,side=.05*scale,cell=4*scale,cells=new Map();
  for(const w of area.water??[])for(const ring of w.rings??[])for(let i=0;i<ring.length;i++){
    const a=ring[i],b=ring[(i+1)%ring.length],len=Math.hypot(b[0]-a[0],b[1]-a[1]);
    if(len<EPS)continue;
    const mx=(a[0]+b[0])/2,mz=(a[1]+b[1])/2,nx=-(b[1]-a[1])/len*side,nz=(b[0]-a[0])/len*side;
    if(wet(mx+nx,mz+nz)&&wet(mx-nx,mz-nz))continue;
    for(let ci=Math.floor(Math.min(a[0],b[0])/cell);ci<=Math.floor(Math.max(a[0],b[0])/cell);ci++)
      for(let cj=Math.floor(Math.min(a[1],b[1])/cell);cj<=Math.floor(Math.max(a[1],b[1])/cell);cj++){
        const key=ci*65536+cj;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push([a,b]);
      }
  }
  return (x,z,dx,dz,halfLength,halfWidth,all=true)=>{
    if(!wet(x,z))return [0];
    const r=Math.hypot(halfLength,halfWidth),misses=[];
    for(let ci=Math.floor((x-r)/cell);ci<=Math.floor((x+r)/cell);ci++)for(let cj=Math.floor((z-r)/cell);cj<=Math.floor((z+r)/cell);cj++){
      for(const [a,b] of cells.get(ci*65536+cj)??[]){
        const v=crossing(a,b,x,z,dx,dz,halfLength,halfWidth);
        if(v===null)continue;
        misses.push(Math.abs(v)<halfWidth/3?0:Math.sign(v));
        if(!all)return misses;
      }
    }
    return misses;
  };
}

function poseMisses(points,hull,{truck,halfLength,halfWidth,from,to,step}){
  const cum=cumulative(points),lane={points,cum,length:cum.at(-1),ys:points.map(()=>0)},a={},b={},misses=[];
  for(let s=from;s<=to+EPS;s+=step){
    laneAt(lane,s+truck,a);laneAt(lane,s-truck,b);
    const len=Math.hypot(a.x-b.x,a.z-b.z)||1,sides=hull((a.x+b.x)/2,(a.z+b.z)/2,(a.x-b.x)/len,(a.z-b.z)/len,halfLength,halfWidth);
    if(sides.length)misses.push({s,sides});
  }
  return misses;
}

function widest(fits,from,to,tolerance){
  if(!fits(from))return null;
  if(fits(to))return to;
  let lo=from,hi=to;
  while(Math.abs(hi-lo)>tolerance){const mid=(lo+hi)/2;if(fits(mid))lo=mid;else hi=mid;}
  return lo;
}

function funnel(rows,band,rise){
  const ok=i=>rows[i].used&&Number.isFinite(band.lo[i])&&Number.isFinite(band.hi[i]);
  const pass=(i,j)=>{
    if(!ok(i)||!ok(j))return;
    const room=rise*Math.abs(rows[i].s-rows[j].s);
    band.hi[i]=Math.min(band.hi[i],band.hi[j]+room);
    band.lo[i]=Math.max(band.lo[i],band.lo[j]-room);
  };
  for(let i=1;i<rows.length;i++)pass(i,i-1);
  for(let i=rows.length-2;i>=0;i--)pass(i,i+1);
}

function laneSides(chain,wet,hull,{scale,half,long=0,skip=[0,0],open=[false,false]}){
  const cum=cumulative(chain.points),length=cum.at(-1),step=BOAT.stepM*scale,probe={points:chain.points,cum,length,ys:chain.points.map(()=>0)};
  const n=Math.max(2,Math.ceil(length/step)),rows=[];
  for(let j=0;j<=n;j++){
    const s=length*j/n,a=laneAt(probe,Math.max(0,s-step),{}),b=laneAt(probe,Math.min(length,s+step),{}),p=laneAt(probe,s,{});
    const len=Math.hypot(b.x-a.x,b.z-a.z)||1,dx=(b.x-a.x)/len,dz=(b.z-a.z)/len,rx=-dz,rz=dx;
    const right=bankReach(wet,p.x,p.z,rx,rz,BOAT.sideM*scale,.25*scale),left=bankReach(wet,p.x,p.z,-rx,-rz,BOAT.sideM*scale,.25*scale);
    rows.push({s,x:p.x,z:p.z,dx,dz,rx,rz,left,right,used:s>=skip[0]-EPS&&s<=length-skip[1]+EPS});
  }
  const bank=half+BOAT.bankM*scale,gap=2*half+BOAT.passM*scale,tolerance=.25*scale,clear=BOAT.clearM*scale,shift=BOAT.shiftM*scale;
  const bandOf=r=>{
    const fits=o=>!hull(r.x+r.rx*o,r.z+r.rz*o,r.dx,r.dz,long/2,bank,false).length;
    const low=bank-r.left,high=r.right-bank,centre=(r.right-r.left)/2;
    if(low>high)return [Infinity,-Infinity];
    let start=Math.min(high,Math.max(low,centre));
    if(!fits(start)){
      let best=null;
      for(let o=low;o<=high+EPS;o+=scale)if(fits(o)&&(best===null||Math.abs(o-centre)<Math.abs(best-centre)))best=o;
      if(best===null)return [Infinity,-Infinity];
      start=best;
    }
    return [widest(fits,start,low,tolerance),widest(fits,start,high,tolerance)];
  };
  const reach=rows.map(bandOf),lo=reach.map(b=>b[0]),hi=reach.map(b=>b[1]);
  const cut=[skip[0],skip[1]],search=BOAT.mouthM*scale;
  rows.forEach((r,i)=>{
    if(lo[i]<=hi[i]+EPS)return;
    if(open[0]&&r.s<=search)cut[0]=Math.max(cut[0],r.s+length/n);
    if(open[1]&&length-r.s<=search)cut[1]=Math.max(cut[1],length-r.s+length/n);
  });
  rows.forEach(r=>{if(r.s<cut[0]-EPS||r.s>length-cut[1]+EPS)r.used=false;});
  const first0=rows.findIndex(r=>r.used),last0=rows.findLastIndex(r=>r.used);
  if(first0<0||last0-first0<1)return [];
  const centre=rows.map(r=>(r.right-r.left)/2),quarter=rows.map(r=>(r.left+r.right)/4),window=Math.round(BOAT.smoothM/BOAT.stepM);
  const want={right:centre.map((c,i)=>c+quarter[i]),left:centre.map((c,i)=>c-quarter[i])},reachOf=long/2+clear+step,span=Math.ceil(reachOf/step);
  const fitRun=(first,last,open)=>{
    rows.forEach((r,i)=>{r.used=i>=first&&i<=last;});
    const bands={right:{lo:lo.slice(),hi:hi.slice(),want:want.right},left:{lo:lo.slice(),hi:hi.slice(),want:want.left}};
    funnel(rows,bands.right,BOAT.rise);funnel(rows,bands.left,BOAT.rise);
    const clampTo=(band,i,o)=>rows[i].used?Math.min(band.hi[i],Math.max(band.lo[i],o)):o;
    const place=()=>{
      const fit=(band,list)=>list.map((o,i)=>clampTo(band,i,o));
      const right=fit(bands.right,smoothed(fit(bands.right,smoothed(bands.right.want,window)),3));
      const left=fit(bands.left,smoothed(fit(bands.left,smoothed(bands.left.want,window)),3));
      rows.forEach((r,i)=>{
        if(!r.used||right[i]-left[i]>=gap)return;
        const a=bands.left.lo[i]+gap/2,b=bands.right.hi[i]-gap/2,mid=a<=b?Math.min(b,Math.max(a,(right[i]+left[i])/2)):(a+b)/2;
        right[i]=clampTo(bands.right,i,mid+gap/2);left[i]=clampTo(bands.left,i,mid-gap/2);
      });
      return {right,left};
    };
    const sliceOf=offsets=>rows.slice(first,last+1).map((r,k)=>[r.x+r.rx*offsets[first+k],r.z+r.rz*offsets[first+k]]);
    const crossed=()=>rows.map((r,i)=>i).filter(i=>rows[i].used&&!(bands.right.lo[i]<=bands.right.hi[i]+EPS&&bands.left.lo[i]<=bands.left.hi[i]+EPS));
    let touched=[];
    for(let round=0;round<=BOAT.rounds;round++){
      const bad=crossed();
      if(bad.length)return {fits:false,bad};
      if(last-first<1)return {fits:false,bad:[]};
      const placed=place(),lines={right:sliceOf(placed.right),left:sliceOf(placed.left)};
      let from=first,to=last;
      touched=[];
      for(const side of ["right","left"]){
        const points=lines[side],at=cumulative(points),band=bands[side],length=at.at(-1),push=new Map();
        if(length<long+EPS)return {fits:false,bad:[]};
        for(const miss of poseMisses(points,hull,{truck:.35*long,halfLength:long/2+clear,halfWidth:half+clear,from:long/2,to:length-long/2,step:scale})){
          if(open[0]&&miss.s<=search){const k=at.findIndex(d=>d>miss.s+reachOf);from=Math.max(from,k<0?last:first+k);touched.push(first);continue;}
          if(open[1]&&length-miss.s<=search){const k=at.findLastIndex(d=>d<miss.s-reachOf);to=Math.min(to,k<0?first:first+k);touched.push(last);continue;}
          at.forEach((d,k)=>{
            if(Math.abs(d-miss.s)>reachOf)return;
            const i=first+k,mark=push.get(i)??{hi:false,lo:false};
            for(const sign of miss.sides){
              if(sign>0||sign===0&&placed[side][i]>centre[i])mark.hi=true;
              else mark.lo=true;
            }
            push.set(i,mark);
          });
        }
        for(const [i,mark] of push){
          touched.push(i);
          const o=placed[side][i],down=mark.hi&&mark.lo?o>(band.lo[i]+band.hi[i])/2:mark.hi;
          if(down)band.hi[i]=Math.min(band.hi[i],o-shift);
          else band.lo[i]=Math.max(band.lo[i],o+shift);
        }
        funnel(rows,band,BOAT.rise);
      }
      if(!touched.length)return {fits:true,right:lines.right,left:lines.left,first,last};
      rows.forEach((r,i)=>{if(i<from||i>to)r.used=false;});
      first=from;last=to;
    }
    return {fits:false,bad:touched};
  };
  const pieces=[],queue=[[first0,last0,open[0],open[1]]],least=BOAT.pieceM*scale;
  for(let tries=0;queue.length&&tries<BOAT.pieces;tries++){
    const [a,b,openA,openB]=queue.pop(),result=fitRun(a,b,[openA,openB]);
    if(result.fits){pieces.push({right:result.right,left:result.left,start:a===first0?"from":null,end:b===last0?"to":null});continue;}
    const blocked=new Set();
    for(const i of result.bad)for(let k=i-span;k<=i+span;k++)blocked.add(k);
    if(!blocked.size)continue;
    let c=null;
    for(let i=a;i<=b+1;i++){
      if(i<=b&&!blocked.has(i)){if(c===null)c=i;continue;}
      if(c!==null&&rows[i-1].s-rows[c].s>=least)queue.push([c,i-1,c===a?openA:true,i-1===b?openB:true]);
      c=null;
    }
  }
  return pieces;
}

function connector(a,b,steps){
  const pa=a.points.at(-1),pa0=a.points.at(-2),pb=b.points[0],pb1=b.points[1];
  const ux=pa[0]-pa0[0],uz=pa[1]-pa0[1],vx=pb1[0]-pb[0],vz=pb1[1]-pb[1];
  const det=ux*(-vz)-uz*(-vx);
  let cx=(pa[0]+pb[0])/2,cz=(pa[1]+pb[1])/2;
  if(Math.abs(det)>EPS){
    const t=((pb[0]-pa[0])*(-vz)-(pb[1]-pa[1])*(-vx))/det,reach=Math.hypot(pb[0]-pa[0],pb[1]-pa[1]);
    if(t>0&&t<2*reach)cx=pa[0]+ux*t,cz=pa[1]+uz*t;
  }
  const out=[];
  for(let i=0;i<=steps;i++){
    const t=i/steps,u=1-t;
    out.push([u*u*pa[0]+2*u*t*cx+t*t*pb[0],u*u*pa[1]+2*u*t*cz+t*t*pb[1]]);
  }
  return cleanLine(out);
}

export function riverLanes(area,{wet,half,long=0}){
  const scale=area.scale,lines=area.waterways.filter(w=>w.k==="river").map(w=>({points:cleanLine(w.line),y:0,source:w.id})).filter(l=>l.points.length>1);
  const {chains,degree}=chainsOf(splitShared(lines)),lanes=[],trim=BOAT.trimM*scale,edge=BOAT.edgeM*scale,hull=shoreline(area,wet);
  const cutAt=node=>degree(node)>2?trim:degree(node)===1?edge:0;
  for(const chain of chains){
    const pieces=laneSides(chain,wet,hull,{scale,half,long,skip:[cutAt(chain.from),cutAt(chain.to)],open:[degree(chain.from)===1,degree(chain.to)===1]});
    pieces.forEach((piece,k)=>{
      const cut=chain.sources.join(",")+"|"+k,head=piece.start?chain.from:cut+"a",tail=piece.end?chain.to:cut+"b";
      const dead=node=>node!==chain.from&&node!==chain.to||degree(node)===1,named=(node,prefix)=>degree(node)>2?prefix+node:node;
      const pair=[];
      for(const [points,from,to] of [[cleanLine(piece.right),head,tail],[cleanLine(piece.left).reverse(),tail,head]]){
        const lane=makeLane(lanes.length,points,points.map(()=>0),named(from,"in:"),named(to,"out:"),{sources:chain.sources,node:{from,to},exit:dead(to),entry:dead(from)});
        lanes.push(lane);pair.push(lane);
      }
      pair[0].pair=pair[1];pair[1].pair=pair[0];
    });
  }
  const joins=[];
  for(const a of lanes){
    if(!a.to.startsWith("out:"))continue;
    const node=a.node.to;
    for(const b of lanes){
      if(b===a.pair||b.node.from!==node||!b.from.startsWith("in:"))continue;
      const points=connector(a,b,Math.max(4,Math.ceil(Math.hypot(b.points[0][0]-a.points.at(-1)[0],b.points[0][1]-a.points.at(-1)[1])/(2*scale))));
      if(points.length<2)continue;
      const clear=BOAT.clearM*scale,through=[...a.points.slice(0,-1),...points,...b.points.slice(1)],at=cumulative(through);
      if(poseMisses(through,hull,{truck:.35*long,halfLength:long/2+clear,halfWidth:half+clear,from:Math.max(long/2,a.length-long),to:Math.min(at.at(-1)-long/2,at.at(-1)-b.length+long),step:scale}).length)continue;
      joins.push(makeLane(lanes.length+joins.length,points,points.map(()=>0),a.to+">"+b.id,b.from+">"+b.id,{sources:[],node:{from:node,to:node},exit:false,entry:false,link:[a,b]}));
    }
  }
  for(const j of joins){
    const [a,b]=j.link;
    j.from=a.to+"#"+j.id;j.to=b.from+"#"+j.id;
    lanes.push(j);
  }
  finishLanes(lanes,{scale,turnDeg:BOAT.turnDeg});
  for(const j of joins){
    const [a,b]=j.link;
    a.next.push({lane:j,radius:Infinity});j.prev.push(a);
    j.next.push({lane:b,radius:Infinity});b.prev.push(j);
  }
  return lanes;
}

function overhang(lengthM,truckM,radiusM){
  if(!Number.isFinite(radiusM))return 0;
  return Math.max(truckM*truckM,(lengthM/2)**2-truckM*truckM)/(2*Math.max(radiusM,lengthM/2));
}

function trainSpec(scale){
  const t=TRAIN,cars=[];
  for(let i=0;i<t.cars;i++)cars.push({offset:(t.carM/2+i*(t.carM+t.gapM))*scale,length:t.carM*scale,half:t.halfM*scale,truck:t.truckM*scale});
  return {kind:"train",model:t.model,forward:t.forward,cars,length:(t.cars*t.carM+(t.cars-1)*t.gapM)*scale,
    cruise:t.cruiseM*scale,accel:t.accelM*scale,brake:t.brakeM*scale,lateral:t.lateralM*scale,head:t.headM*scale,stop:t.stopM*scale,dwell:t.dwellS,
    lift:t.railM*scale,stops:"station"};
}

function boatSpec(kind,scale){
  const k=BOAT_KINDS[kind],b=BOAT;
  return {kind:k.kind,model:k.model,forward:k.forward,cars:[{offset:k.lengthM/2*scale,length:k.lengthM*scale,half:k.halfM*scale,truck:.35*k.lengthM*scale}],
    length:k.lengthM*scale,cruise:k.cruiseM*scale,accel:b.accelM*scale,brake:b.brakeM*scale,lateral:b.lateralM*scale,head:b.headM*scale,stop:b.stopM*scale,
    dwell:b.dwellS,lift:-b.draftM*scale,dock:k.dock??null,stops:"dock",heightM:k.heightM,lanes:null};
}

function onShore(wet,x,z,reach){
  if(wet(x,z))return true;
  for(let k=0;k<16;k++){const r=reach*(k<8?.5:1),t=k*Math.PI/4;if(wet(x+r*Math.cos(t),z+r*Math.sin(t)))return true;}
  return false;
}

function addStops(lanes,stations,{scale,reachM,kind,wet=null}){
  for(const st of stations){
    if(kind==="dock"&&!onShore(wet,st.x,st.z,BOAT.shoreM*scale))continue;
    for(const lane of lanes){
      if(lane.link)continue;
      let best=null;
      for(let i=1;i<lane.points.length;i++){
        const a=lane.points[i-1],b=lane.points[i],[qx,qz]=closest(a,b,st.x,st.z),d=Math.hypot(qx-st.x,qz-st.z);
        if(d>reachM*scale||best&&best.d<=d)continue;
        if(kind==="dock"&&(b[0]-a[0])*(st.z-qz)-(b[1]-a[1])*(st.x-qx)<0)continue;
        best={s:lane.cum[i-1]+Math.hypot(qx-a[0],qz-a[1]),d};
      }
      if(best)lane.stops.push({s:best.s,name:st.n??"",id:st.id??st.n??"",x:st.x,z:st.z,kind,d:best.d});
    }
  }
  for(const lane of lanes){
    const kept=[];
    for(const stop of lane.stops.sort((a,b)=>a.s-b.s)){
      const near=kept.find(k=>k.name===stop.name&&Math.abs(k.s-stop.s)<40*scale);
      if(near){if(stop.d<near.d)Object.assign(near,stop);continue;}
      kept.push(stop);
    }
    lane.stops=kept;
  }
}

export function guidedFleet(lanes,{specs,random,reach,unseen=()=>true,height=null}){
  const total=lanes.reduce((a,l)=>a+l.length,0),holders=new Map(),occupancy=new Map();
  const vehicles=specs.map((spec,id)=>({id,spec,active:false,path:[],front:0,v:0,claims:new Map(),dwell:0,still:0,ended:0,served:0,respawns:0,standing:null,
    poses:spec.cars.map(()=>({x:0,y:0,z:0,yaw:0,pitch:0,ahead:[0,0],behind:[0,0]}))}));
  let focus=[],time=0,filled=0;
  const scratch={},scratch2={};
  const look=v=>v.spec.cruise*v.spec.cruise/(2*v.spec.brake)+v.spec.length+v.spec.head+v.spec.stop+v.spec.cruise;
  const endOf=v=>{const e=v.path.at(-1);return e.at+e.lane.length;};
  function pointOn(v,d,out){
    const path=v.path;
    if(d<path[0].at)return laneAt(path[0].lane,d-path[0].at,out);
    for(let k=path.length-1;k>=0;k--)if(d>=path[k].at-EPS)return laneAt(path[k].lane,d-path[k].at,out);
    return laneAt(path[0].lane,d-path[0].at,out);
  }
  function plan(v){
    let last=v.path.at(-1);
    while(!v.ended&&last.at+last.lane.length-v.front<look(v)){
      const options=v.spec.lanes?last.lane.next.filter(n=>v.spec.lanes.has(n.lane)):last.lane.next;
      if(!options.length){v.ended=1;break;}
      const pick=options[Math.floor(random()*options.length)];
      last={lane:pick.lane,at:last.at+last.lane.length,radius:pick.radius,done:new Set()};
      v.path.push(last);
    }
    while(v.path.length>1&&v.path[0].at+v.path[0].lane.length<v.front-v.spec.length-v.spec.cars[0].truck)v.path.shift();
  }
  function pose(v){
    const lift=v.spec.lift;
    v.spec.cars.forEach((car,i)=>{
      const c=v.front-car.offset,a=pointOn(v,c+car.truck,scratch),ax=a.x,az=a.z,ay=a.y,b=pointOn(v,c-car.truck,scratch2);
      const p=v.poses[i],run=Math.hypot(ax-b.x,az-b.z);
      p.ahead[0]=ax;p.ahead[1]=az;p.behind[0]=b.x;p.behind[1]=b.z;
      p.x=(ax+b.x)/2;p.z=(az+b.z)/2;
      p.y=(height?height(p.x,p.z):(ay+b.y)/2)+lift;
      p.yaw=Math.atan2(az-b.z,ax-b.x);p.pitch=height?0:Math.atan2(ay-b.y,run||1);
    });
  }
  function occupy(v){
    for(const e of v.path){
      const s0=Math.max(0,v.front-v.spec.length-e.at),s1=Math.min(e.lane.length,v.front-e.at);
      if(s1<s0-EPS)continue;
      if(!occupancy.has(e.lane))occupancy.set(e.lane,[]);
      occupancy.get(e.lane).push({v,s0,s1});
    }
  }
  function release(v,all=false){
    for(const [zone,until] of v.claims){
      if(!all&&v.front-v.spec.length<=until+EPS)continue;
      if(holders.get(zone)===v)holders.delete(zone);
      v.claims.delete(zone);
    }
  }
  const nearFocus=(x,z,r)=>!focus.length||focus.some(p=>Math.hypot(p.x-x,p.z-z)<=r);
  function clearSpot(v,lane,s){
    const room=v.spec.head+v.spec.length+v.spec.cruise*v.spec.cruise/(2*v.spec.brake);
    for(const zone of lane.zones)if(zone.s1>=s-v.spec.length-v.spec.stop&&zone.s0<=s+room)return false;
    for(const o of occupancy.get(lane)??[])if(o.s1>=s-v.spec.length-room&&o.s0<=s+room)return false;
    for(const other of vehicles){
      if(other===v||!other.active)continue;
      for(const p of other.poses)for(let d=0;d<=v.spec.length;d+=v.spec.length/4){
        const q=laneAt(lane,s-d,scratch);
        if(Math.hypot(q.x-p.x,q.z-p.z)<room)return false;
      }
    }
    return true;
  }
  function spawn(v){
    for(let tries=0;tries<TRIES;tries++){
      let pick=random()*total,lane=lanes[0];
      for(const l of lanes){if(pick<=l.length){lane=l;break;}pick-=l.length;}
      if(lane.length<v.spec.length+EPS||v.spec.lanes&&!v.spec.lanes.has(lane))continue;
      const s=v.spec.length+random()*(lane.length-v.spec.length),mid=laneAt(lane,s-v.spec.length/2,{});
      if(!nearFocus(mid.x,mid.z,reach*.9))continue;
      if(filled>=FILL_STEPS&&!unseen(mid.x,mid.y+v.spec.lift,mid.z))continue;
      if(!clearSpot(v,lane,s))continue;
      release(v,true);
      Object.assign(v,{active:true,path:[{lane,at:0,radius:Infinity,done:new Set()}],front:s,v:0,dwell:0,still:0,ended:0,standing:null});
      v.respawns++;
      plan(v);pose(v);occupy(v);
      return true;
    }
    release(v,true);
    v.active=false;
    return false;
  }
  function unseenNow(v){
    return v.poses.every(p=>unseen(p.x,p.y,p.z));
  }
  function constraints(v,dt){
    const spec=v.spec,b=spec.brake,front=v.front,tail=front-spec.length,horizon=front+look(v);
    let target=spec.cruise,room=Infinity,dwelling=false;
    v.standing=null;
    const limitAt=r=>Number.isFinite(r)?Math.sqrt(spec.lateral*r):Infinity;
    const ahead=(x,limit)=>x<=front?limit:Math.sqrt(limit*limit+2*b*(x-front));
    for(const e of v.path){
      if(e.at>horizon)break;
      const lane=e.lane,j0=Math.max(0,Math.floor((tail-e.at)/lane.step)),j1=Math.min(lane.radius.length-1,Math.ceil((horizon-e.at)/lane.step));
      for(let j=j0;j<=j1;j++){
        const x=e.at+j*lane.step;
        if(x<tail-EPS)continue;
        target=Math.min(target,ahead(x,limitAt(lane.radius[j])));
      }
      if(e.at>tail&&Number.isFinite(e.radius))target=Math.min(target,ahead(e.at,limitAt(e.radius)));
      for(const o of occupancy.get(lane)??[]){
        if(o.v===v||e.at+o.s1<tail+EPS)continue;
        room=Math.min(room,Math.max(0,e.at+o.s0-front-spec.head));
      }
      for(const z of lane.zones){
        const x0=e.at+z.s0,x1=e.at+z.s1;
        if(x1<tail-EPS||x0>horizon)continue;
        if(v.claims.has(z.zone)){v.claims.set(z.zone,Math.max(v.claims.get(z.zone),x1));continue;}
        const reachClaim=v.v*v.v/(2*b)+spec.stop+v.v*dt*2+spec.cars[0].truck;
        const holder=holders.get(z.zone);
        if(x0-front<=reachClaim&&(!holder||holder===v)){holders.set(z.zone,v);v.claims.set(z.zone,x1);continue;}
        if(holder&&holder!==v)room=Math.min(room,Math.max(0,x0-spec.stop-front));
      }
      if(spec.stops)for(const stop of lane.stops){
        if(stop.kind!==spec.stops||e.done.has(stop)||spec.dock&&!spec.dock.test(stop.name)||(!spec.dock&&spec.stops==="dock"))continue;
        const x=e.at+stop.s+spec.length/2;
        if(x<front-EPS){if(x<front-spec.length)e.done.add(stop);continue;}
        if(x-front<1e-6&&v.v<1e-6){
          dwelling=true;v.dwell+=dt;v.standing=stop;
          if(v.dwell>=spec.dwell){e.done.add(stop);v.dwell=0;v.served++;dwelling=false;v.standing=null;continue;}
        }
        room=Math.min(room,Math.max(0,x-front));
      }
    }
    if(v.ended)room=Math.min(room,Math.max(0,endOf(v)-front));
    target=Math.min(target,Math.sqrt(2*b*room));
    return {target,room,dwelling};
  }
  function stepVehicle(v,dt){
    plan(v);
    const {target,room,dwelling}=constraints(v,dt);
    const want=Math.max(0,Math.min(v.v+v.spec.accel*dt,target));
    const move=Math.min(want*dt,room);
    v.v=move/dt;
    v.front+=move;
    release(v);
    plan(v);pose(v);
    if(move>EPS*dt){v.still=0;return;}
    if(dwelling)return;
    if(v.ended&&endOf(v)-v.front<1e-6){v.still+=dt;if(v.still>=END_S&&unseenNow(v))spawn(v);return;}
    v.still+=dt;
    if(v.still>STUCK_S&&unseenNow(v))spawn(v);
  }
  return {
    lanes,vehicles,holders,
    get time(){return time;},
    focusOn(points){focus=points.map(p=>({x:p.x,z:p.z}));},
    step(dt){
      time+=dt;
      occupancy.clear();
      for(const v of vehicles)if(v.active)occupy(v);
      for(const v of vehicles){
        if(!v.active){spawn(v);continue;}
        const far=v.poses.every(p=>!nearFocus(p.x,p.z,reach));
        if(far&&unseenNow(v)){spawn(v);continue;}
        stepVehicle(v,dt);
      }
      filled++;
    }
  };
}

export function cityTrains(area,{seed=1,count=TRAIN.count,unseen,lanes=railLanes(area)}={}){
  const scale=area.scale,spec=trainSpec(scale);
  addStops(lanes,area.stations.filter(s=>s.k==="subway"),{scale,reachM:TRAIN.stationM,kind:"station"});
  const longest=spec.length+spec.cruise*spec.cruise/(2*spec.brake)+2*spec.stop+20*scale;
  const zones=conflictZones(lanes,{scale,marginM:TRAIN.marginM,mergeM:longest/scale,
    reachOf:(lane,s)=>spec.cars[0].half+overhang(TRAIN.carM,TRAIN.truckM,lane.radius[Math.min(lane.radius.length-1,Math.round(s/lane.step))]/scale)*scale});
  const fleet=guidedFleet(lanes,{specs:Array.from({length:lanes.length?count:0},()=>spec),random:seeded(textSeed("trains:"+seed)),reach:TRAIN.reachM*scale,unseen});
  const stations=[...new Map(lanes.flatMap(l=>l.stops).map(s=>[s.id,{id:s.id,name:s.name,x:s.x,z:s.z}])).values()];
  return Object.assign(fleet,{spec,zones,stations});
}

function clearanceOf(area,lane){
  const step=BOAT.levelStepM*area.scale,p={};
  let least=Infinity;
  for(let d=0;d<=lane.length+EPS;d+=step){
    laneAt(lane,Math.min(d,lane.length),p);
    const level=area.waterAt?.(p.x,p.z)??0;
    if(level<0)least=Math.min(least,-level/area.scale-DECK_DEPTH_METRES);
  }
  return least;
}

export function cityBoats(area,{seed=1,wet,surface=(x,z)=>area.waterAt?.(x,z)??0,unseen,kinds=null}={}){
  const scale=area.scale,chicago=/^chicago/.test(area.slug??"");
  const fleetKinds=(kinds??(chicago?BOAT.fleet.chicago:BOAT.fleet.other)).flatMap(([kind,n])=>Array.from({length:n},()=>kind));
  const all=fleetKinds.map(kind=>boatSpec(kind,scale));
  if(!all.length)return null;
  const half=Math.max(...all.map(s=>s.cars[0].half)),long=Math.max(...all.map(s=>s.length));
  const lanes=riverLanes(area,{wet,half,long});
  if(!lanes.length)return null;
  const clearances=lanes.map(lane=>clearanceOf(area,lane)),passable=new Map();
  for(const spec of all){
    if(!passable.has(spec.model))passable.set(spec.model,new Set(lanes.filter((_,i)=>clearances[i]>=spec.heightM+BOAT.headroomM)));
    spec.lanes=passable.get(spec.model);
  }
  const specs=all.filter(spec=>spec.lanes.size);
  if(!specs.length)return null;
  addStops(lanes,area.stations,{scale,reachM:BOAT.dockM,kind:"dock",wet});
  const longest=Math.max(...specs.map(s=>s.length+s.cruise*s.cruise/(2*s.brake)+2*s.stop))+20*scale;
  const zones=conflictZones(lanes,{scale,marginM:BOAT.marginM,mergeM:longest/scale,
    reachOf:(lane,s)=>half+Math.max(...specs.map(sp=>overhang(sp.length/scale,sp.cars[0].truck/scale,lane.radius[Math.min(lane.radius.length-1,Math.round(s/lane.step))]/scale)))*scale});
  const fleet=guidedFleet(lanes,{specs,random:seeded(textSeed("boats:"+seed)),reach:BOAT.reachM*scale,unseen,height:(x,z)=>surface(x,z)});
  return Object.assign(fleet,{zones});
}

const AXES=Object.freeze({"+x":0,"+z":Math.PI/2,"-z":-Math.PI/2});
export const FORWARD=Object.freeze({"+x":Object.freeze([1,0,0]),"+z":Object.freeze([0,0,1]),"-z":Object.freeze([0,0,-1])});

export function motionLayer(T,{parent,fleets,assets,scale}){
  const kit=actorKit(T,assets);
  kit.group.name="City motion";
  parent.add(kit.group);
  const batches=[];
  for(const fleet of fleets.filter(Boolean)){
    const models=new Map();
    fleet.vehicles.forEach(v=>v.spec.cars.forEach((_,i)=>{const m=v.spec.model;if(!models.has(m))models.set(m,[]);models.get(m).push([v,i]);}));
    for(const [model,slots] of models){
      const spec=slots[0][0].spec,train=spec.kind==="train";
      const mesh=kit.batch("Moving "+model,model,slots.length,actorMaterial(T,{lights:{forward:FORWARD[spec.forward],ends:train}}));
      if(!mesh)continue;
      const ends=new Float32Array(slots.flatMap(([v,i])=>train?[i===0?1:0,i===v.spec.cars.length-1?1:0]:[1,1]));
      mesh.geometry.setAttribute("ends",new T.InstancedBufferAttribute(ends,2));
      batches.push({mesh,slots});
    }
  }
  function draw(){
    for(const {mesh,slots} of batches){
      slots.forEach(([v,i],k)=>{
        if(!v.active){kit.place(mesh,k,0,0,0,0,0);return;}
        const p=v.poses[i],axis=AXES[v.spec.forward],yaw=axis-p.yaw;
        const pitch=v.spec.forward==="+z"?-p.pitch:v.spec.forward==="-z"?p.pitch:0,roll=v.spec.forward==="+x"?p.pitch:0;
        kit.place(mesh,k,p.x,p.y,p.z,yaw,scale,pitch,roll);
      });
      mesh.instanceMatrix.needsUpdate=true;
    }
  }
  return {group:kit.group,draw,dispose:()=>kit.dispose(),summary:()=>kit.summary()};
}

export function stationRiders(trains,life,{seed=1,perCar=TRAIN.ridersPerCar}={}){
  const random=seeded(textSeed("riders:"+seed)),state=new Map();
  life.followTrains?.(trains);
  const capacity=v=>perCar*v.spec.cars.length;
  const stateOf=v=>{
    const known=state.get(v);
    if(known&&known.spawns===v.respawns)return known;
    const fresh={riders:Math.floor(random()*capacity(v)*TRAIN.aboard),standing:null,spawns:v.respawns};
    state.set(v,fresh);
    return fresh;
  };
  return {
    ridersOf:v=>state.get(v)?.riders??0,
    step(){
      for(const v of trains.vehicles){
        const s=stateOf(v),now=v.active?v.standing?.id??null:null;
        if(s.standing&&s.standing!==now){
          const [low,high]=TRAIN.alight,want=Math.min(TRAIN.alightMax,Math.round(s.riders*(low+random()*(high-low))));
          s.riders-=life.alight(s.standing,want);
        }
        if(now)s.riders+=life.board(now,capacity(v)-s.riders);
        s.standing=now;
      }
    }
  };
}

export function cityMotion(area,{seed=1,wet=null,surface,unseen}={}){
  const trains=area.rail?.length?cityTrains(area,{seed,unseen}):null;
  const boats=wet&&area.waterways?.length?cityBoats(area,{seed,wet,surface,unseen}):null;
  const fleets=[trains,boats].filter(Boolean);
  return {
    trains,boats,fleets,
    focusOn(points){for(const f of fleets)f.focusOn(points);},
    step(dt){for(const f of fleets)f.step(dt);}
  };
}
