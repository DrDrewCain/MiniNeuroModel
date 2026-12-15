export const TILE=64,NEAR_RADIUS=96,KEEP_MS=2500,BUILD_BUDGET_MS=4,FRAME_MS=12;

export const tileKey=(i,j)=>i+":"+j;

export function tileOf(x,z,size=TILE){
  return [Math.floor(x/size),Math.floor(z/size)];
}

function rectGap(x,z,i,j,size){
  const dx=Math.max(i*size-x,0,x-(i+1)*size),dz=Math.max(j*size-z,0,z-(j+1)*size);
  return Math.hypot(dx,dz);
}

const groundLevel=()=>0;

export function tilesNear(points,{size=TILE,radius=NEAR_RADIUS,extent,top=groundLevel}={}){
  const wanted=new Map();
  const [x0,x1,z0,z1]=extent??[-Infinity,Infinity,-Infinity,Infinity];
  const [i0,j0]=tileOf(x0,z0,size),[i1,j1]=tileOf(x1,z1,size);
  for(const p of points){
    if(!Number.isFinite(p?.x)||!Number.isFinite(p?.z))continue;
    const y=Number.isFinite(p.y)?p.y:0;
    const [a,b]=tileOf(p.x-radius,p.z-radius,size),[c,d]=tileOf(p.x+radius,p.z+radius,size);
    for(let i=Math.max(a,i0);i<=Math.min(c,i1);i++)for(let j=Math.max(b,j0);j<=Math.min(d,j1);j++){
      const gap=Math.hypot(rectGap(p.x,p.z,i,j,size),Math.max(0,y-top(i,j)));
      if(gap>radius)continue;
      const key=tileKey(i,j);
      wanted.set(key,{i,j,gap:Math.min(gap,wanted.get(key)?.gap??Infinity)});
    }
  }
  return wanted;
}

export function tileManager({build,dispose,extent,top,size=TILE,radius=NEAR_RADIUS,keep=KEEP_MS,budget=BUILD_BUDGET_MS,now=()=>performance.now()}){
  const live=new Map(),stats={built:0,disposed:0,slowest:0,frameWork:0,work:0};
  let windowStart=-Infinity,spent=0;
  function sweep(time){
    for(const [key,tile] of live){
      if(time-tile.seen<=keep)continue;
      dispose(tile.content);
      live.delete(key);
      stats.disposed++;
    }
  }
  function grow(wanted,time){
    if(time-windowStart>FRAME_MS){windowStart=time;spent=0;}
    const missing=[...wanted.entries()].filter(([key])=>!live.has(key)).sort((a,b)=>a[1].gap-b[1].gap);
    for(const [key,{i,j}] of missing){
      if(spent>=budget)break;
      const start=now();
      const content=build(i,j);
      const cost=now()-start;
      spent+=cost;
      stats.work+=cost;
      stats.slowest=Math.max(stats.slowest,cost);
      stats.frameWork=Math.max(stats.frameWork,spent);
      stats.built++;
      live.set(key,{content,seen:time});
    }
    return missing.length;
  }
  function focus(points){
    const time=now();
    const wanted=tilesNear(points,{size,radius,extent,top});
    for(const key of wanted.keys()){
      const tile=live.get(key);
      if(tile)tile.seen=time;
    }
    const pending=grow(wanted,time);
    sweep(time);
    return pending;
  }
  function release(){
    for(const tile of live.values())dispose(tile.content);
    stats.disposed+=live.size;
    live.clear();
  }
  return {focus,release,stats,live:()=>[...live.keys()]};
}
