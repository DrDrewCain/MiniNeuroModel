export const FORMAT="minimac-model",LIBRARY="minimac-model-library",VERSION=3,TIERS=["room","far","hero"];
const LINEAR=Array.from({length:256},(_,i)=>{const c=i/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4});
export function check(data,detail){
 if(!data||data.format!==FORMAT||data.version!==VERSION)throw Error("Unsupported model format");
 if(detail&&data.detail!==detail)throw Error(`Expected the ${detail} tier of ${data.name}`);
 const n=data.position.length/3;
 if(!Number.isInteger(n)||data.normal.length!==n*3||data.color.length!==n*3||data.index.length%3)throw Error("Malformed model "+data.name);
 if(data.uv!==undefined&&(!Array.isArray(data.uv)||data.uv.length!==n*2))throw Error("Malformed UVs in "+data.name);
 let end=0;for(const p of data.parts){if(p.start!==end)throw Error("Parts of "+data.name+" are not contiguous");end+=p.count}
 if(end!==data.index.length)throw Error("Parts of "+data.name+" do not cover its index");
 return n
}
export function geometry(T,data){
 const n=check(data),g=new T.BufferGeometry();
 g.setAttribute("position",new T.Float32BufferAttribute(data.position,3));
 g.setAttribute("normal",new T.BufferAttribute(new Int8Array(data.normal),3,true));
 g.setAttribute("color",new T.BufferAttribute(Float32Array.from(data.color,v=>LINEAR[v]),3));
 if(data.uv)g.setAttribute("uv",new T.Float32BufferAttribute(data.uv,2));
 g.setIndex(n>65535?new T.Uint32BufferAttribute(data.index,1):new T.Uint16BufferAttribute(data.index,1));
 data.parts.forEach((p,i)=>g.addGroup(p.start,p.count,i));
 g.computeBoundingBox();g.computeBoundingSphere();
 return g
}
export function path(entry,detail){return detail==="room"?entry.file:entry[detail].file}
export const MAP_KINDS=["colour","normal","orm"];
export function mapFiles(p,maps){return maps&&!p.emissive?MAP_KINDS.map(k=>typeof maps[k]==="string"?maps[k]:""):["","",""]}
export function applyMaps(m,[colour,normal,orm]){
 if(colour)m.map=colour;
 if(normal)m.normalMap=normal;
 if(orm){m.aoMap=m.roughnessMap=m.metalnessMap=orm;m.roughness=1;m.metalness=1}
 m.needsUpdate=true;
 return m
}
export const BITMAP={imageOrientation:"flipY",premultiplyAlpha:"none",colorSpaceConversion:"none"};
export async function bitmapTexture(T,url,fetcher=globalThis.fetch.bind(globalThis)){
 const r=await fetcher(url,{cache:"no-store"});
 if(!r.ok)throw Error(`Missing ${url}`);
 const made=new T.Texture(await createImageBitmap(await r.blob(),BITMAP));
 made.flipY=false;made.needsUpdate=true;
 return made
}
export function textureSource(T,{base="/models/",load=null,fetcher=globalThis.fetch.bind(globalThis)}={}){
 const cache=new Map();
 const fetchOne=load??(url=>bitmapTexture(T,url,fetcher));
 return {
  texture(file,kind){
   if(!cache.has(file))cache.set(file,Promise.resolve(fetchOne(base+file)).then(t=>{if(kind==="colour")t.colorSpace=T.SRGBColorSpace;return t}));
   return cache.get(file)
  },
  dispose(){cache.forEach(made=>made.then(t=>{t.dispose();t.image?.close?.()},()=>null));cache.clear()}
 }
}
export async function dress(materials,parts,maps,source){
 const wanted=parts.map(p=>mapFiles(p,maps));
 if(!wanted.some(files=>files.some(Boolean)))return false;
 const loaded=await Promise.all(wanted.map(files=>Promise.all(files.map((file,i)=>file?source.texture(file,MAP_KINDS[i]):null))));
 loaded.forEach((textures,i)=>applyMaps(materials[i],textures));
 return true
}
export function dressed(name,materials,parts,maps,source){
 return dress(materials,parts,maps,source).catch(error=>{console.warn(`Maps for ${name} were not loaded: ${error?.message??error}`);return false})
}
export function createLibrary(T,{base="/models/",fetcher=globalThis.fetch.bind(globalThis),texture=null}={}){
 const data=new Map(),geometries=new Map(),materials=new Map(),pending=new Map(),source=textureSource(T,{base,load:texture,fetcher});
 let manifest=null;
 const id=(name,detail)=>detail+":"+name;
 function material(p,wire=false,maps=null){
  const key=[p.material,p.roughness,p.metalness,p.emissive||"",p.opacity,wire,...mapFiles(p,maps)].join("|");
  if(!materials.has(key)){
   const m=new T.MeshStandardMaterial({vertexColors:true,roughness:p.roughness,metalness:p.metalness,wireframe:wire});
   m.userData.family=p.material;
   if(p.emissive){m.emissive.set(p.emissive);m.emissiveIntensity=.9}
   if(p.opacity<1){m.transparent=true;m.opacity=p.opacity;m.depthWrite=false}
   materials.set(key,m)
  }
  return materials.get(key)
 }
 function surfaces(mesh,raw){
  mesh.userData.maps=dressed(raw.name,mesh.material,raw.parts,raw.textures,source);
  mesh.castShadow=mesh.receiveShadow=true;mesh.userData.model=raw.name;mesh.userData.detail=raw.detail;return mesh
 }
 async function json(url){const r=await fetcher(url,{cache:"no-store"});if(!r.ok)throw Error(`Missing ${url}`);return r.json()}
 const api={
  get manifest(){return manifest},
  entry:name=>manifest?.models.find(e=>e.name===name)??null,
  async open(){
   const m=await json(base+"manifest.json");
   if(m.format!==LIBRARY||m.version!==VERSION)throw Error("Unsupported model library");
   manifest=m;return m
  },
  add(raw){const detail=raw.detail;check(raw,detail);const k=id(raw.name,detail);if(!data.has(k)){data.set(k,raw);geometries.set(k,geometry(T,raw))}return raw},
  async load(names,detail="room"){
   if(!manifest)await api.open();
   const wanted=(names??manifest.models.map(e=>e.name)).filter(n=>api.entry(n));
   await Promise.all(wanted.map(async name=>{
    const k=id(name,detail);if(data.has(k))return;
    if(!pending.has(k))pending.set(k,json(base+path(api.entry(name),detail)).then(raw=>{
      if(raw.name!==name||raw.detail!==detail)throw Error("Unexpected model or tier");
      api.add(raw)
    }).finally(()=>pending.delete(k)));
    await pending.get(k)
   }));
   return wanted
  },
  has:(name,detail="room")=>data.has(id(name,detail)),
  data:(name,detail="room")=>data.get(id(name,detail)),
  geometry:(name,detail="room")=>geometries.get(id(name,detail)),
  create(name,detail="room",{wire=false}={}){
   const k=id(name,detail),raw=data.get(k);if(!raw)return null;
   return surfaces(new T.Mesh(geometries.get(k),raw.parts.map(p=>material(p,wire,raw.textures))),raw)
  },
  instanced(name,count,detail="room"){
   const k=id(name,detail),raw=data.get(k);if(!raw)return null;
   return surfaces(new T.InstancedMesh(geometries.get(k),raw.parts.map(p=>material(p,false,raw.textures)),count),raw)
  },
  matrix(entry,placement,y=0){
   const [nw,nd,nh]=entry.box,s=placement.scale??[1,1,1];
   const q=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),placement.turn*Math.PI/2);
   return new T.Matrix4().compose(new T.Vector3(placement.x,y,placement.z),q,new T.Vector3(s[0],s[1],s[2]))
  },
  place(mesh,entry,placement){mesh.matrixAutoUpdate=true;mesh.position.set(placement.x,0,placement.z);mesh.rotation.set(0,placement.turn*Math.PI/2,0);const s=placement.scale??[1,1,1];mesh.scale.set(s[0],s[1],s[2]);return mesh},
  release(name,detail){const k=id(name,detail);geometries.get(k)?.dispose();geometries.delete(k);data.delete(k)},
  dispose(){geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());source.dispose();data.clear();geometries.clear();materials.clear();pending.clear()}
 };
 return api
}
export function markerPixel(r,g,b){return r>200&&g<94&&b>135}
export function markerBox(pixels,width,height){
 const found=[];
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;if(markerPixel(pixels[i],pixels[i+1],pixels[i+2]))found.push([x,y])}
 if(found.length<5)return {count:found.length,box:null,fill:0};
 const xs=found.map(p=>p[0]),ys=found.map(p=>p[1]),bw=Math.max(...xs)-Math.min(...xs)+1,bh=Math.max(...ys)-Math.min(...ys)+1,fill=found.length/(bw*bh);
 return {count:found.length,box:bw>1&&bh>1&&fill>=.35?[Math.min(...xs),Math.min(...ys),Math.max(...xs)+1,Math.max(...ys)+1]:null,fill}
}
export default {FORMAT,LIBRARY,VERSION,TIERS,check,geometry,path,createLibrary,markerPixel,markerBox};
