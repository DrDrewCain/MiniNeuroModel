import {choose,fnv} from "./model_select.js";
export {createLibrary} from "./model_loader.js";
export const MARKER=[200,94,135],MARGIN=24,GAIN=2.4,EMISSIVE=.9,TOLERANCE=.002,MAX_STRETCH=1.15;
const THEMES={warehouse:["crate","pallet","tote_stack"],cargo:["crate","pallet","tote_stack"],maze:["locker","tote_stack","cabinet"],gates:["locker","crate","tote_stack"],aisles:["tote_stack","crate","locker"]};
const LINEAR=c=>{const v=c/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4};
export function shapeTags([, ,w,d,h]){
 const long=Math.max(w,d)/Math.min(w,d);
 if(long>=2.2)return h>=1.8?["rack","wall","cabinet"]:["cabinet","desk","bench","barrier"];
 if(Math.min(w,d)<.7)return ["cabinet","locker"];
 return null
}
export function tagsFor(box,index,layout,scenario,siteTag=null){
 const base=siteTag?[siteTag]:shapeTags(box)??THEMES[scenario]??THEMES.cargo,k=fnv(`${layout}|${index}|tag`)%base.length;
 return [...base.slice(k),...base.slice(0,k)]
}
export function seedFor(layout,index){return fnv(`${layout}|${index}`)&0x7fffffff}
export function pick(manifest,box,index,{layout="",scenario="",tag=null}={}){
 const [,,w,d,h]=box.map(Number),seed=seedFor(layout,index);
 for(const t of [...tagsFor(box,index,layout,scenario,tag),null]){
  const c=choose(manifest,t,[0,0,w,d,h],seed);
  if(c.name&&Math.exp(c.stretch)<=MAX_STRETCH+1e-9)return {...c,tag:t,seed};
 }
 return {name:null,family:"plain",variant:"crate",turn:0,scale:[1,1,1],count:0,stretch:0,placements:[],tag:null,seed}
}
export function plan(manifest,boxes,{layout="",scenario="",tags=null}={}){
 return boxes.map((box,i)=>pick(manifest,box,i,{layout,scenario,tag:tags?.[i]??null}))
}
export function names(choices){return [...new Set(choices.flatMap(c=>c.placements.map(p=>p.name)))]}
export function extent(bounds,p){
 const [[x0,y0,z0],[x1,y1,z1]]=bounds,[sx,sy,sz]=p.scale,t=((p.turn%4)+4)%4,ax=[sx*x0,sx*x1],az=[sz*z0,sz*z1];
 const flip=([a,b])=>[-b,-a],[X,Z]=[[ax,az],[az,flip(ax)],[flip(ax),flip(az)],[flip(az),ax]][t];
 return {x:[p.x+X[0],p.x+X[1]],y:[sy*y0,sy*y1],z:[p.z+Z[0],p.z+Z[1]]}
}
export function inside(box,placements,boundsOf,tolerance=TOLERANCE){
 const [x,z,w,d,h]=box.map(Number);
 return placements.length>0&&placements.every(p=>{
  const b=boundsOf(p.name);if(!b)return false;
  const e=extent(b,{...p,x:p.x+x,z:p.z+z});
  return e.x[0]>=x-w/2-tolerance&&e.x[1]<=x+w/2+tolerance&&e.z[0]>=z-d/2-tolerance&&e.z[1]<=z+d/2+tolerance&&e.y[0]>=-tolerance&&e.y[1]<=h+tolerance
 })
}
export function radius(data){
 let r=0;const p=data.position;
 for(let i=0;i<p.length;i+=3)r=Math.max(r,Math.hypot(p[i],p[i+2]));
 return r
}
export function markerLike(r,g,b,glow=[0,0,0],margin=MARGIN,gain=GAIN){
 const [er,eg,eb]=glow.map(v=>LINEAR(v)*EMISSIVE),lr=LINEAR(r),lg=LINEAR(g),lb=LINEAR(b);
 const low=(want,lit,add)=>{const need=LINEAR(Math.max(0,want-margin))-add;return need<=0?0:lit>0?need/lit:Infinity};
 const high=LINEAR(Math.min(255,MARKER[1]+margin))-eg,cap=high<0?-1:lg>0?high/lg:Infinity;
 return Math.max(low(MARKER[0],lr,er),low(MARKER[2],lb,eb))<=Math.min(cap,gain)
}
function rgb(hex){const v=parseInt(String(hex).replace("#",""),16);return Number.isFinite(v)?[v>>16&255,v>>8&255,v&255]:[255,0,255]}
export function markerSafe(data){
 const c=data.color,seen=new Set();
 for(let i=0;i<c.length;i+=3){
  const key=c[i]<<16|c[i+1]<<8|c[i+2];
  if(seen.has(key))continue;seen.add(key);
  if(markerLike(c[i],c[i+1],c[i+2]))return false
 }
 for(const part of data.parts){
  if(!part.emissive)continue;
  const glow=rgb(part.emissive),keys=new Set();
  if(markerLike(0,0,0,glow))return false;
  for(let j=part.start;j<part.start+part.count;j++){const v=data.index[j]*3;keys.add(c[v]<<16|c[v+1]<<8|c[v+2])}
  for(const key of keys)if(markerLike(key>>16&255,key>>8&255,key&255,glow))return false
 }
 return true
}
