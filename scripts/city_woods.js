export const WOOD_SPACING={wood:6.5,scrub:4};
export const WOOD_BUDGET=30000;
export const WOOD_CLEAR={solid:2.5,road:1.5,path:1};
export const WOOD_CROWN=.3;

const WOOD_HEIGHT={wood:[9,20],scrub:[1.8,4]};
const JITTER=.4,BUDGET_MARGIN=.97,CELL_METRES=8,COARSE_METRES=256;

function bandedInside(rings,band){
  const bands=new Map();
  for(const ring of rings)for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [xi,zi]=ring[i],[xj,zj]=ring[j];
    if(zi===zj)continue;
    for(let b=Math.floor(Math.min(zi,zj)/band);b<=Math.floor(Math.max(zi,zj)/band);b++){
      if(!bands.has(b))bands.set(b,[]);
      bands.get(b).push([xi,zi,xj,zj]);
    }
  }
  return (x,z)=>{
    let found=false;
    for(const [xi,zi,xj,zj] of bands.get(Math.floor(z/band))??[])if((zi>z)!==(zj>z)&&x<(xj-xi)*(z-zi)/(zj-zi)+xi)found=!found;
    return found;
  };
}

function gap(x,z,[ax,az],[bx,bz]){
  const dx=bx-ax,dz=bz-az,l=dx*dx+dz*dz,t=l?Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/l)):0;
  return Math.hypot(ax+t*dx-x,az+t*dz-z);
}

function ringArea(ring){
  let sum=0;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++)sum+=ring[j][0]*ring[i][1]-ring[i][0]*ring[j][1];
  return Math.abs(sum)/2;
}

function patchArea(rings){
  const [outer,...holes]=rings;
  return Math.max(0,ringArea(outer)-holes.reduce((sum,h)=>sum+ringArea(h),0));
}

function boundsOf(points,margin=0){
  let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity;
  for(const [x,z] of points){x0=Math.min(x0,x);x1=Math.max(x1,x);z0=Math.min(z0,z);z1=Math.max(z1,z);}
  return [x0-margin,x1+margin,z0-margin,z1+margin];
}

function cellsOf([x0,x1,z0,z1],cell){
  const keys=[];
  for(let i=Math.floor(x0/cell);i<=Math.floor(x1/cell);i++)for(let j=Math.floor(z0/cell);j<=Math.floor(z1/cell);j++)keys.push(i+":"+j);
  return keys;
}

function textHash(text){
  let h=2166136261;
  for(let i=0;i<text.length;i++)h=Math.imul(h^text.charCodeAt(i),16777619);
  return h>>>0;
}

function unit(a,b,c){
  let h=Math.imul(a,374761393)^Math.imul(b,668265263)^Math.imul(c,2246822519);
  h=Math.imul(h^(h>>>15),2246822507);
  h=Math.imul(h^(h>>>13),3266489909);
  return ((h^(h>>>16))>>>0)/4294967296;
}

function pathGrid(paths,boxes,scale){
  const cell=CELL_METRES*scale,coarse=COARSE_METRES*scale,cells=new Map();
  const wooded=new Set(boxes.flatMap(box=>cellsOf(box,cell))),woodedCoarse=new Set(boxes.flatMap(box=>cellsOf(box,coarse)));
  for(const way of paths){
    if(way.t)continue;
    const clear=way.w/2+WOOD_CLEAR.path*scale;
    if(!cellsOf(boundsOf(way.line,clear),coarse).some(key=>woodedCoarse.has(key)))continue;
    for(let k=1;k<way.line.length;k++){
      const segment=[way.line[k-1],way.line[k]];
      for(const key of cellsOf(boundsOf(segment,clear),cell)){
        if(!wooded.has(key))continue;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push({segment,clear});
      }
    }
  }
  return (x,z)=>(cells.get(Math.floor(x/cell)+":"+Math.floor(z/cell))??[]).some(({segment,clear})=>gap(x,z,...segment)<=clear);
}

function stretchFor(patches,scale){
  const wanted=patches.reduce((sum,p)=>sum+patchArea(p.rings)/(WOOD_SPACING[p.k]*scale)**2,0);
  return Math.max(1,Math.sqrt(wanted/(WOOD_BUDGET*BUDGET_MARGIN)));
}

function clip([ax0,ax1,az0,az1],[bx0,bx1,bz0,bz1]){
  return [Math.max(ax0,bx0),Math.min(ax1,bx1),Math.max(az0,bz0),Math.min(az1,bz1)];
}

function plant(patch,spacing,scale,extent,free,out){
  const seed=textHash(patch.id??""),[x0,x1,z0,z1]=clip(boundsOf(patch.rings[0]),extent),[low,high]=WOOD_HEIGHT[patch.k];
  if(x0>x1||z0>z1)return;
  const inside=bandedInside(patch.rings,spacing);
  for(let i=Math.floor(x0/spacing);i<=Math.ceil(x1/spacing);i++){
    for(let j=Math.floor(z0/spacing);j<=Math.ceil(z1/spacing);j++){
      const x=(i+.5+JITTER*(2*unit(i,j,seed)-1))*spacing,z=(j+.5+JITTER*(2*unit(j,i,seed^1)-1))*spacing;
      if(!inside(x,z)||!free(x,z))continue;
      out.push({x,z,h:(low+(high-low)*unit(i,j,seed^2))*scale});
    }
  }
}

const EVERYWHERE=[-Infinity,Infinity,-Infinity,Infinity];

export function plantWoods(area,open){
  const scale=area.scale,extent=area.extent??EVERYWHERE,patches=area.green.filter(g=>g.k in WOOD_SPACING&&g.rings?.[0]?.length>2);
  if(!patches.length)return [];
  const onPath=pathGrid(area.paths??[],patches.map(p=>clip(boundsOf(p.rings[0]),extent)),scale);
  const free=(x,z)=>open(x,z)&&!onPath(x,z);
  const stretch=stretchFor(patches,scale),out=[];
  for(const patch of patches)plant(patch,WOOD_SPACING[patch.k]*scale*stretch,scale,extent,free,out);
  return out;
}
