import {BANK_HALF} from "./city_decks.js";

export const BANK_SLOPE=1.5,BANK_FLAT_M=.01,WALL_HALF=.04,BAND_MARGIN_M=.02;

const CELL=20,EPS=1e-9;

export function railBanks(area,ground){
  const flat=BANK_FLAT_M*area.scale,blockers=obstacleIndex(area,ground);
  return ground.flatMap(w=>raisedRuns(w,flat)).map(piece=>dressed(piece,blockers,flat));
}

export function openBands(area,ground){
  const flat=BANK_FLAT_M*area.scale,margin=BAND_MARGIN_M*area.scale,blockers=obstacleIndex(area,[]);
  return ground.map(w=>{
    const open=w.line.slice(1).map((q,i)=>!!w.open?.[i]||Math.max(w.ys[i],w.ys[i+1])>flat&&blockers.hits(innerBand(w.line[i],q,margin)));
    return open.some((v,i)=>v&&!w.open?.[i])?{...w,open}:w;
  });
}

export function clearAt(area){
  const blockers=obstacleIndex(area,[]);
  return (x,z,half)=>!blockers.hits([[x-half,z-half],[x+half,z-half],[x+half,z+half],[x-half,z+half]]);
}

export function bankSurface(banks){
  const index=segmentIndex(banks);
  return (x,z)=>{
    let top=0;
    for(const seg of index.near(x,z))top=Math.max(top,surfaceOn(seg,x,z));
    return top;
  };
}

export function bankOverlaps(area,banks){
  const surface=bankSurface(banks),flat=BANK_FLAT_M*area.scale,step=.5*area.scale,hit=(x,z)=>surface(x,z)>flat;
  const counts={buildings:0,streets:0,surfaces:0,water:0},found=[];
  const check=(kind,id,points)=>{if(points.some(([x,z])=>hit(x,z))){counts[kind]++;found.push({kind,id});}};
  for(const b of [...area.buildings.filter(b=>!b.skip),...area.parts])check("buildings",b.id,ringSamples(b.rings[0]??[],step));
  for(const s of area.surfaces.filter(s=>s.k!=="bridge"))check("surfaces",s.id,s.rings.flatMap(r=>ringSamples(r,step)));
  for(const w of area.water)check("water",w.id,w.rings.flatMap(r=>ringSamples(r,step)));
  for(const r of [...area.roads,...area.paths].filter(r=>!r.t))check("streets",r.id,bandSamples(r.line,streetHalf(r,area.scale),step));
  return {counts,found};
}

export function railSpans(ground){
  const spans=[];
  for(const w of ground){
    let run=null;
    for(let i=1;i<w.line.length;i++){
      if(!w.open?.[i-1]){run=null;continue;}
      if(!run){run={id:w.id,c:w.c,line:[w.line[i-1]],ys:[w.ys[i-1]]};spans.push(run);}
      run.line.push(w.line[i]);
      run.ys.push(w.ys[i]);
    }
  }
  return spans;
}

export function bankFootprints(banks){
  return banks.flatMap(b=>b.footprint.map((rings,i)=>({rings,h:Math.max(b.ys[i],b.ys[i+1])})));
}

function streetHalf(r,scale){
  return Math.max(r.w,.6*scale)/2;
}

function raisedRuns(w,flat){
  const runs=[];
  let run=null;
  for(let i=1;i<w.line.length;i++){
    if(w.open?.[i-1]||Math.max(w.ys[i-1],w.ys[i])<=flat){run=null;continue;}
    if(!run){run={id:w.id,line:[w.line[i-1]],ys:[w.ys[i-1]]};runs.push(run);}
    run.line.push(w.line[i]);
    run.ys.push(w.ys[i]);
  }
  return runs;
}

function normalOf(p,q){
  const dx=q[0]-p[0],dz=q[1]-p[1],l=Math.hypot(dx,dz)||1;
  return [dz/l,-dx/l];
}

function offsetQuad(p,q,n,near,farP,farQ){
  return [[p[0]+n[0]*near,p[1]+n[1]*near],[q[0]+n[0]*near,q[1]+n[1]*near],[q[0]+n[0]*farQ,q[1]+n[1]*farQ],[p[0]+n[0]*farP,p[1]+n[1]*farP]];
}

function slopeQuad(p,q,hp,hq,side){
  const [nx,nz]=normalOf(p,q),n=[nx*side,nz*side];
  return offsetQuad(p,q,n,BANK_HALF,BANK_HALF+BANK_SLOPE*hp,BANK_HALF+BANK_SLOPE*hq);
}

function innerBand(p,q,margin){
  const dx=q[0]-p[0],dz=q[1]-p[1],l=Math.hypot(dx,dz)||1,cut=Math.min(margin,l/3),a=[p[0]+dx/l*cut,p[1]+dz/l*cut],b=[q[0]-dx/l*cut,q[1]-dz/l*cut];
  const n=normalOf(p,q);
  return offsetQuad(a,b,n,BANK_HALF-margin,-(BANK_HALF-margin),-(BANK_HALF-margin));
}

function bandQuad(p,q){
  const n=normalOf(p,q);
  return offsetQuad(p,q,n,BANK_HALF,-BANK_HALF,-BANK_HALF);
}

function dressed(piece,blockers,flat){
  const sides=[],footprint=[];
  for(let i=1;i<piece.line.length;i++){
    const p=piece.line[i-1],q=piece.line[i],hp=piece.ys[i-1],hq=piece.ys[i];
    const pair=[1,-1].map(side=>blockers.hits(slopeQuad(p,q,hp,hq,side),p,q,piece.id)?"wall":"slope");
    sides.push(pair);
    const rings=[bandQuad(p,q)];
    pair.forEach((kind,k)=>{if(kind==="slope"&&Math.max(hp,hq)>flat)rings.push(slopeQuad(p,q,hp,hq,k===0?1:-1));});
    footprint.push(rings);
  }
  return {...piece,sides,footprint};
}

function obstacleIndex(area,ground){
  const cells=new Map(),items=[];
  const add=(kind,id,ring,ends=null)=>{
    const box=boxOf(ring),k=items.length;
    items.push({kind,id,ring,box,ends});
    forCells(box,cell=>{if(!cells.has(cell))cells.set(cell,[]);cells.get(cell).push(k);});
  };
  for(const b of [...area.buildings.filter(b=>!b.skip),...area.parts])for(const ring of b.rings.slice(0,1))add("building",b.id,ring);
  for(const w of area.water)for(const ring of w.rings.slice(0,1))add("water",w.id,ring);
  for(const s of area.surfaces.filter(s=>s.k!=="bridge"))for(const ring of s.rings.slice(0,1))add("surface",s.id,ring);
  for(const r of [...area.roads,...area.paths].filter(r=>!r.t))bands(r.line,streetHalf(r,area.scale),(ring,p,q)=>add("street",r.id,ring,[p,q]));
  for(const r of ground)bands(r.line,BANK_HALF,(ring,p,q)=>add("track",r.id,ring,[p,q]));
  return {hits:(quad,p,q,id)=>{
    const box=boxOf(quad),seen=new Set();
    let hit=false;
    forCells(box,cell=>{
      if(hit)return;
      for(const k of cells.get(cell)??[]){
        if(seen.has(k))continue;
        seen.add(k);
        const item=items[k];
        if(item.kind==="track"&&(item.id===id||touches(item.ends,p,q)))continue;
        if(!boxesMeet(box,item.box))continue;
        if(polygonsMeet(quad,item.ring)){hit=true;return;}
      }
    });
    return hit;
  }};
}

function touches(ends,p,q){
  return ends.some(e=>same(e,p)||same(e,q));
}

function same(a,b){
  return Math.abs(a[0]-b[0])<1e-6&&Math.abs(a[1]-b[1])<1e-6;
}

function bands(line,half,each){
  for(let i=1;i<line.length;i++){
    const p=line[i-1],q=line[i];
    if(Math.hypot(q[0]-p[0],q[1]-p[1])<EPS)continue;
    const [nx,nz]=normalOf(p,q);
    each([[p[0]+nx*half,p[1]+nz*half],[q[0]+nx*half,q[1]+nz*half],[q[0]-nx*half,q[1]-nz*half],[p[0]-nx*half,p[1]-nz*half]],p,q);
  }
}

function boxOf(ring){
  let x0=Infinity,z0=Infinity,x1=-Infinity,z1=-Infinity;
  for(const [x,z] of ring){x0=Math.min(x0,x);z0=Math.min(z0,z);x1=Math.max(x1,x);z1=Math.max(z1,z);}
  return [x0,z0,x1,z1];
}

function boxesMeet(a,b){
  return a[0]<=b[2]&&b[0]<=a[2]&&a[1]<=b[3]&&b[1]<=a[3];
}

function forCells([x0,z0,x1,z1],each){
  for(let gx=Math.floor(x0/CELL);gx<=Math.floor(x1/CELL);gx++)for(let gz=Math.floor(z0/CELL);gz<=Math.floor(z1/CELL);gz++)each(gx+":"+gz);
}

function inside(ring,[x,z]){
  let odd=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [xi,zi]=ring[i],[xj,zj]=ring[j];
    if((zi>z)!==(zj>z)&&x<(xj-xi)*(z-zi)/(zj-zi)+xi)odd=!odd;
  }
  return odd;
}

function segmentsCross(p,q,r,s){
  const d=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const d1=d(r,s,p),d2=d(r,s,q),d3=d(p,q,r),d4=d(p,q,s);
  return ((d1>0)!==(d2>0))&&((d3>0)!==(d4>0))&&d1!==0&&d2!==0&&d3!==0&&d4!==0;
}

function polygonsMeet(a,b){
  if(a.some(p=>inside(b,p))||b.some(p=>inside(a,p)))return true;
  for(let i=0;i<a.length;i++)for(let j=0;j<b.length;j++)
    if(segmentsCross(a[i],a[(i+1)%a.length],b[j],b[(j+1)%b.length]))return true;
  return false;
}

function segmentIndex(banks){
  const cells=new Map();
  for(const b of banks)for(let i=1;i<b.line.length;i++){
    const p=b.line[i-1],q=b.line[i],hp=b.ys[i-1],hq=b.ys[i],reach=BANK_HALF+BANK_SLOPE*Math.max(hp,hq);
    const seg={p,q,hp,hq,sides:b.sides[i-1]};
    forCells([Math.min(p[0],q[0])-reach,Math.min(p[1],q[1])-reach,Math.max(p[0],q[0])+reach,Math.max(p[1],q[1])+reach],cell=>{
      if(!cells.has(cell))cells.set(cell,[]);
      cells.get(cell).push(seg);
    });
  }
  return {near:(x,z)=>cells.get(Math.floor(x/CELL)+":"+Math.floor(z/CELL))??[]};
}

function surfaceOn({p,q,hp,hq,sides},x,z){
  const dx=q[0]-p[0],dz=q[1]-p[1],l2=dx*dx+dz*dz;
  if(l2<EPS)return 0;
  const t=((x-p[0])*dx+(z-p[1])*dz)/l2;
  if(t<0||t>1)return 0;
  const l=Math.sqrt(l2),across=((x-p[0])*dz-(z-p[1])*dx)/l,h=hp+(hq-hp)*t,off=Math.abs(across);
  if(off<=BANK_HALF)return h;
  if(sides[across>0?0:1]!=="slope")return 0;
  return Math.max(0,h-(off-BANK_HALF)/BANK_SLOPE);
}

function ringSamples(ring,step){
  const out=[];
  for(let i=0;i<ring.length;i++){
    const p=ring[i],q=ring[(i+1)%ring.length],n=Math.max(1,Math.ceil(Math.hypot(q[0]-p[0],q[1]-p[1])/step));
    for(let k=0;k<n;k++)out.push([p[0]+(q[0]-p[0])*k/n,p[1]+(q[1]-p[1])*k/n]);
  }
  return out;
}

function bandSamples(line,half,step){
  const out=[];
  for(let i=1;i<line.length;i++){
    const p=line[i-1],q=line[i],l=Math.hypot(q[0]-p[0],q[1]-p[1]);
    if(l<EPS)continue;
    const [nx,nz]=normalOf(p,q),n=Math.max(1,Math.ceil(l/step));
    for(let k=0;k<=n;k++){
      const x=p[0]+(q[0]-p[0])*k/n,z=p[1]+(q[1]-p[1])*k/n;
      for(const d of [-half,0,half])out.push([x+nx*d,z+nz*d]);
    }
  }
  return out;
}
