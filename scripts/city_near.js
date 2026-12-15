const MITRE_LIMIT=2.5,KERB_STEP=2;
const KERB_CLASSES=new Set(["primary","secondary","tertiary","residential","unclassified","living_street","trunk","primary_link","secondary_link","tertiary_link"]);
const PARAPET_MIN_HEIGHT=3,PARAPET_MIN_AREA=30;
const FLAT_ROOFS=new Set([undefined,"flat"]);

export function ringArea(ring){
  let sum=0;
  for(let i=0;i<ring.length;i++){
    const [ax,az]=ring[i],[bx,bz]=ring[(i+1)%ring.length];
    sum+=ax*bz-bx*az;
  }
  return sum/2;
}

function inwardNormal([ax,az],[bx,bz],sign){
  const length=Math.hypot(bx-ax,bz-az)||1;
  return [sign*(bz-az)/length,-sign*(bx-ax)/length];
}

export function insetRing(ring,distance){
  const sign=Math.sign(ringArea(ring))||1,count=ring.length;
  return ring.map((p,i)=>{
    const [px,pz]=inwardNormal(ring[(i-1+count)%count],p,-sign),[qx,qz]=inwardNormal(p,ring[(i+1)%count],-sign);
    const [mx,mz]=[px+qx,pz+qz],length=Math.hypot(mx,mz);
    if(length<1e-9)return [p[0]+px*distance,p[1]+pz*distance];
    const reach=Math.min(MITRE_LIMIT,1/Math.max(1e-6,(mx*px+mz*pz)/length));
    return [p[0]+mx/length*distance*reach,p[1]+mz/length*distance*reach];
  });
}

export function parapetFor(solid,scale){
  if(!FLAT_ROOFS.has(solid.rs)||(solid.h-(solid.mh??0))/scale<PARAPET_MIN_HEIGHT)return null;
  const ring=solid.rings[0];
  if(Math.abs(ringArea(ring))/(scale*scale)<PARAPET_MIN_AREA)return null;
  const thickness=.25*scale,height=(solid.h/scale>40?1.2:.9)*scale;
  return {outer:ring,inner:insetRing(ring,thickness),base:solid.h,top:solid.h+height};
}

function segmentGap(x,z,[ax,az],[bx,bz]){
  const dx=bx-ax,dz=bz-az,span=dx*dx+dz*dz;
  const t=span?Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/span)):0;
  return Math.hypot(ax+t*dx-x,az+t*dz-z);
}

function boxOf(road,margin){
  const xs=road.line.map(p=>p[0]),zs=road.line.map(p=>p[1]),pad=road.w/2+margin;
  return [Math.min(...xs)-pad,Math.max(...xs)+pad,Math.min(...zs)-pad,Math.max(...zs)+pad];
}

function onOtherRoad(boxed,own,x,z,margin){
  return boxed.some(([r,[x0,x1,z0,z1]])=>r!==own&&x>=x0&&x<=x1&&z>=z0&&z<=z1&&r.line.some((p,i)=>i>0&&segmentGap(x,z,r.line[i-1],p)<r.w/2+margin));
}

const STRAIGHT=1e-9;

function corners(run){
  return run.filter((p,i)=>{
    if(i===0||i===run.length-1)return true;
    const [ax,az]=run[i-1],[bx,bz]=run[i+1];
    return Math.abs((p[0]-ax)*(bz-az)-(p[1]-az)*(bx-ax))>STRAIGHT*Math.hypot(bx-ax,bz-az);
  });
}

function sideLine(line,offset){
  return line.map((p,i)=>{
    const a=line[Math.max(0,i-1)],b=line[Math.min(line.length-1,i+1)];
    const length=Math.hypot(b[0]-a[0],b[1]-a[1])||1;
    return [p[0]-(b[1]-a[1])/length*offset,p[1]+(b[0]-a[0])/length*offset];
  });
}

function samples(line,step){
  const points=[];
  for(let i=1;i<line.length;i++){
    const [ax,az]=line[i-1],[bx,bz]=line[i],count=Math.max(1,Math.ceil(Math.hypot(bx-ax,bz-az)/step));
    for(let k=i===1?0:1;k<=count;k++)points.push([ax+(bx-ax)*k/count,az+(bz-az)*k/count]);
  }
  return points;
}

const kerbable=r=>!r.t&&!r.b&&KERB_CLASSES.has(r.c)&&r.line.length>1;

export function kerbRuns(roads,scale,inside=()=>true,only=roads){
  const kerbed=roads.filter(kerbable),runs=[],margin=.3*scale;
  const boxed=kerbed.map(r=>[r,boxOf(r,margin)]);
  for(const road of only.filter(kerbable)){
    for(const side of [-1,1]){
      let run=[];
      for(const [x,z] of samples(sideLine(road.line,side*road.w/2),KERB_STEP*scale)){
        if(inside(x,z)&&!onOtherRoad(boxed,road,x,z,margin)){run.push([x,z]);continue;}
        if(run.length>1)runs.push(corners(run));
        run=[];
      }
      if(run.length>1)runs.push(corners(run));
    }
  }
  return runs;
}

export function treePit(tree,scale){
  const half=.75*scale;
  return [[tree.x-half,tree.z-half],[tree.x+half,tree.z-half],[tree.x+half,tree.z+half],[tree.x-half,tree.z+half]];
}
