const SLACK=.06,SPACE=new Set(["obstacle","structure","module"]),EPS=1e-6,QUARTER=[[1,0],[0,1],[-1,0],[0,-1]];
export function fnv(text){let h=2166136261;for(const byte of new TextEncoder().encode(text)){h^=byte;h=Math.imul(h,16777619)>>>0}return h}
function milli(v){return Math.floor(Number(v)*1000+.5)}
export function key(tag,box,seed){return fnv(`${Math.trunc(seed)}|${tag??"*"}|${box.map(milli).join("|")}`)}
function within(v,[lo,hi]){return v>=lo-EPS&&v<=hi+EPS}
function eligible(e,tag,flat){return SPACE.has(e.category)&&(tag==null||e.tag===tag)&&(!flat||e.collision?.flat_sim_safe===true)}
function fit(e,along,across,height){
 if(!Array.isArray(e.box)||e.box.length!==3||!e.scale)return null;
 let [nw,nd,nh]=e.box.map(Number),count=1;
 if(e.repeat&&e.repeat.axis==="w"){const pitch=Number(e.repeat.pitch);count=Math.max(1,Math.floor(along/pitch+.5));nw=pitch}
 const f=[along/(nw*count),across/nd,height/nh];
 if(!(within(f[0],e.scale.w)&&within(f[1],e.scale.d)&&within(f[2],e.scale.h)))return null;
 return {stretch:Math.max(...f.map(v=>Math.abs(Math.log(v)))),count,factors:f}
}
function place(e,box,turn,count,sx,sy,sz){
 const [x,z]=box.map(Number);
 if(count===1||!e.repeat)return [{name:e.name,x,z,turn,scale:[sx,sy,sz]}];
 const pitch=Number(e.repeat.pitch)*sx,length=pitch*count,[cos,sin]=QUARTER[turn%4],out=[];
 for(let i=0;i<count;i++){
  const local=-length/2+(i+.5)*pitch;
  const name=i===0&&typeof e.repeat.start==="string"?e.repeat.start:i===count-1&&typeof e.repeat.end==="string"?e.repeat.end:e.name;
  out.push({name,x:x+local*cos,z:z-local*sin,turn,scale:[sx,sy,sz]})
 }
 return out
}
export function choose(manifest,tag,box,seed,flat=true){
 if(!Array.isArray(manifest?.models)||box.length!==5)throw Error("Expected a manifest with models and a box (x, z, w, d, h)");
 const [,,w,d,h]=box.map(Number),found=[];
 for(const e of manifest.models){
  if(!e||!eligible(e,tag,flat))continue;
  const options=[];let best=Infinity;
  for(const turned of [false,true]){
   const [along,across]=turned?[d,w]:[w,d],r=fit(e,along,across,h);if(!r)continue;
   const [sx,sz,sy]=r.factors;for(const turn of turned?[1,3]:[0,2])options.push({turn,count:r.count,sx,sy,sz});
   best=Math.min(best,r.stretch)
  }
  if(options.length)found.push({best,name:e.name,e,options})
 }
 if(!found.length)return {name:null,family:"plain",variant:"crate",turn:0,scale:[1,1,1],count:1,stretch:0,placements:[]};
 const least=Math.min(...found.map(f=>f.best)),pool=found.filter(f=>f.best<=least+SLACK).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
 const k=key(tag,box,seed),pick=pool[k%pool.length],o=pick.options[(k>>>11)%pick.options.length];
 return {name:pick.e.name,family:pick.e.family??"",variant:pick.e.variant??"",turn:o.turn,scale:[o.sx,o.sy,o.sz],count:o.count,stretch:pick.best,placements:place(pick.e,box,o.turn,o.count,o.sx,o.sy,o.sz)}
}
export default {fnv,key,choose};
