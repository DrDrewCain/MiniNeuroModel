import {drawnSolids,elevatedRail,signedArea,citySite,textSeed,seeded,cityRequest,cityLookup,unitRing,facadeOf,storefronts,streetGraph,unmappedNotice,CITY_CREDIT} from "./city_layer.js";
import {skyUniforms,SKY_COLOURS} from "./sky.js";
import {landmarksFor} from "./city_landmarks.js";
import {tileManager,tileOf,tileKey,TILE} from "./city_tiles.js";

export {cityRequest,unmappedNotice};

const CHUNK=400,CLEAR_CELL=8,CLEAR_REACH=8,CLEAR_PAD=1.5,LAYER_UNITS=8,TREE_SWAP=80;
const LAYER={land:1,green:2,water:3,surface:4,ballast:5,road:6,path:7,rail:8};
const GREEN={park:0x6f9a55,garden:0x75a05a,grass:0x7fa860,wood:0x4b7340,scrub:0x7e8b57,pitch:0x5f9d4f,
  playground:0xb49a73,golf:0x79ad5f,cemetery:0x6c8e59};
const SURFACE={plaza:0xcdc6b6,pier:0x9a8466,bridge:0x8d9094};
const PATH={footway:0xc8c3b7,sidewalk:0xc2beb3,crossing:0xe4e1d8,path:0xb7ac93,steps:0xa29d92,cycleway:0x86977e,
  bridleway:0xb3a487,pier:0x8f7656};
const MATERIAL={brick:0x9a5b45,glass:0x627f92,concrete:0xa4a19a,stone:0xc2b292,limestone:0xcbbd9c,sandstone:0xc9a97e,
  steel:0x7c868d,metal:0x80888c,marble:0xd5d1c6,granite:0x877f79,plaster:0xd7cebd,plastered:0xd7cebd,wood:0x8d6b4a,
  cement_block:0xa9a69e};
const TALL=[0x6d8595,0x8b9ba6,0x4e5d69,0x9db0bb,0x697580,0xa49f94,0x7f8a8f];
const MID=[0x9f6f59,0xb79e7f,0x8b6550,0xc7b598,0x9a8e83,0x7c695d,0xa8a196];
const LOW=[0xa6755d,0xb79f82,0x8e6b57,0xc1b7a5,0x998a79,0xb08a6c];
const ROOF=[0x6f7275,0x7d7c77,0x5f6467,0x8a8780,0x696b6c];
const WATER=0x2f6f86,LAND=0xb9b5aa,ROAD=0x4b5056,BALLAST=0x6e655c,STEEL=0x3b4844,RAILS=0x2a2c2e,LAMP=0x3d4247,PLANT=[0x9aa0a3,0x8b9094,0xb3b6b2,0x7f8a86];

export async function loadCitySite(request,manifest){
  const layer=await fetchLayer(request.city.slug);
  const site=citySite(layer,{area:request.city.area??0,seed:request.seed??textSeed(request.city.slug),label:request.label,manifest,
    attach:{build:(T,root)=>buildCity(T,root,site),clearance:(position,points)=>cityClearance(site,position,points),
      drawMap:(ctx,frame)=>drawCityMap(ctx,site,frame),caption:()=>cityCaption(site),
      focus:points=>scenes.get(site.city)?.focus(points)??0,tiles:()=>scenes.get(site.city)?.stats??null,
      at:(x,z)=>lookupOf(site).at(x,z),streets:()=>streetsOf(site),place:(text,near,request)=>lookupOf(site).place(text,near,request),
      hint:near=>hintFor(lookupOf(site).examples(near??{x:site.start[0],z:site.start[1]}))}});
  return site;
}

const lookups=new WeakMap(),scenes=new WeakMap(),graphs=new WeakMap();

function streetsOf(site){
  if(!graphs.has(site.city))graphs.set(site.city,streetGraph(site.city));
  return graphs.get(site.city);
}

function lookupOf(site){
  if(!lookups.has(site.city))lookups.set(site.city,cityLookup(site.city,{aliases:ledgerAliases(site.city.slug)}));
  return lookups.get(site.city);
}

function ledgerAliases(slug){
  return landmarksFor(slug).flatMap(l=>(l.aliases??[]).map(name=>({name,lat:l.at[0],lon:l.at[1]})));
}

function hintFor(names){
  return names.length?"I couldn’t match that. Try "+names.map(n=>"“"+n+"”").join(", ")+" or “Find the red parcel”.":"I couldn’t match that.";
}

async function fetchLayer(slug){
  for(let attempt=0;attempt<2;attempt++){
    const response=await fetch("/city/"+encodeURIComponent(slug)+".json");
    if(response.ok)return response.json();
    if(response.status!==404)break;
    await new Promise(resolve=>setTimeout(resolve,600));
  }
  throw Error("Map layer unavailable for "+slug);
}

export function cityCaption(site){
  const city=site.city;
  return {text:city.name+" · "+city.area+" · Mapped buildings, streets and water",credit:CITY_CREDIT,
    href:city.credit?.licenseUrl??"https://www.openstreetmap.org/copyright"};
}

function sink(){
  return {position:[],normal:[],color:[],uv:[],facade:[]};
}

function vertex(s,x,y,z,nx,ny,nz,c,u=0,v=0){
  s.position.push(x,y,z);
  s.normal.push(nx,ny,nz);
  s.color.push(c.r,c.g,c.b);
  s.uv.push(u,v);
}

function geometryOf(T,s){
  const g=new T.BufferGeometry();
  g.setAttribute("position",new T.Float32BufferAttribute(s.position,3));
  g.setAttribute("normal",new T.Float32BufferAttribute(s.normal,3));
  g.setAttribute("color",new T.Float32BufferAttribute(s.color,3));
  g.setAttribute("uv",new T.Float32BufferAttribute(s.uv,2));
  if(s.facade.length)g.setAttribute("facade",new T.Float32BufferAttribute(s.facade,4));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

const oriented=(ring,sign)=>Math.sign(signedArea(ring))===sign?ring:[...ring].reverse();

function flat(T,s,rings,y,color,scale,facing=1){
  const contour=oriented(rings[0],-1).map(([x,z])=>new T.Vector2(x,z));
  const holes=rings.slice(1).map(r=>oriented(r,1).map(([x,z])=>new T.Vector2(x,z)));
  const faces=T.ShapeUtils.triangulateShape(contour,holes);
  const all=[...contour,...holes.flat()];
  for(const [i,j,k] of faces){
    const a=all[i],b=all[j],c=all[k];
    const up=(b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y)<=0;
    for(const p of up===(facing>0)?[a,b,c]:[a,c,b])vertex(s,p.x,y,p.y,0,facing,0,color,p.x/scale,p.y/scale);
  }
}

function walls(s,ring,base,top,color,scale){
  let along=0;
  for(let i=0;i<ring.length;i++){
    const [px,pz]=ring[i],[qx,qz]=ring[(i+1)%ring.length];
    const length=Math.hypot(qx-px,qz-pz);
    if(length<1e-6)continue;
    const nx=-(qz-pz)/length,nz=(qx-px)/length,u0=along/scale,u1=(along+length)/scale,v0=base/scale,v1=top/scale;
    vertex(s,px,base,pz,nx,0,nz,color,u0,v0);vertex(s,qx,base,qz,nx,0,nz,color,u1,v0);vertex(s,qx,top,qz,nx,0,nz,color,u1,v1);
    vertex(s,px,base,pz,nx,0,nz,color,u0,v0);vertex(s,qx,top,qz,nx,0,nz,color,u1,v1);vertex(s,px,top,pz,nx,0,nz,color,u0,v1);
    along+=length;
  }
}

function segmentNormal(a,b){
  const dx=b[0]-a[0],dz=b[1]-a[1],l=Math.hypot(dx,dz)||1;
  return [-dz/l,dx/l];
}

function mitre(line,i){
  if(i===0)return segmentNormal(line[0],line[1]);
  if(i===line.length-1)return segmentNormal(line[i-1],line[i]);
  const [ax,az]=segmentNormal(line[i-1],line[i]),[bx,bz]=segmentNormal(line[i],line[i+1]);
  const mx=ax+bx,mz=az+bz,l=Math.hypot(mx,mz);
  if(l<1e-6)return [ax,az];
  const cos=Math.max(.5,(mx*ax+mz*az)/l);
  return [mx/l/cos,mz/l/cos];
}

function ribbon(s,line,half,y,color,scale){
  if(line.length<2)return;
  const offsets=line.map((_,i)=>mitre(line,i));
  let along=0;
  for(let i=1;i<line.length;i++){
    const p=line[i-1],q=line[i],[ox,oz]=offsets[i-1],[rx,rz]=offsets[i];
    const length=Math.hypot(q[0]-p[0],q[1]-p[1]);
    quad(s,[p[0]+ox*half,p[1]+oz*half],[p[0]-ox*half,p[1]-oz*half],[q[0]-rx*half,q[1]-rz*half],[q[0]+rx*half,q[1]+rz*half],
      y,color,[along/scale,(along+length)/scale]);
    along+=length;
  }
}

function quad(s,a,b,c,d,y,color,[u0,u1]=[0,0]){
  const up=(p,q,r)=>(q[0]-p[0])*(r[1]-p[1])-(r[0]-p[0])*(q[1]-p[1])<=0;
  const tri=(p,q,r,uv)=>{
    const order=up(p,q,r)?[[p,uv[0]],[q,uv[1]],[r,uv[2]]]:[[p,uv[0]],[r,uv[2]],[q,uv[1]]];
    for(const [[x,z],[u,v]] of order)vertex(s,x,y,z,0,1,0,color,u,v);
  };
  tri(a,b,c,[[u0,1],[u0,0],[u1,0]]);
  tri(a,c,d,[[u0,1],[u1,0],[u1,1]]);
}

function box(s,x0,x1,y0,y1,z0,z1,color){
  const faces=[
    [[1,0,0],[[x1,y0,z1],[x1,y0,z0],[x1,y1,z0],[x1,y1,z1]]],
    [[-1,0,0],[[x0,y0,z0],[x0,y0,z1],[x0,y1,z1],[x0,y1,z0]]],
    [[0,1,0],[[x0,y1,z1],[x1,y1,z1],[x1,y1,z0],[x0,y1,z0]]],
    [[0,-1,0],[[x0,y0,z0],[x1,y0,z0],[x1,y0,z1],[x0,y0,z1]]],
    [[0,0,1],[[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]]],
    [[0,0,-1],[[x1,y0,z0],[x0,y0,z0],[x0,y1,z0],[x1,y1,z0]]]
  ];
  for(const [[nx,ny,nz],[a,b,c,d]] of faces){
    for(const p of [a,b,c,a,c,d])vertex(s,p[0],p[1],p[2],nx,ny,nz,color);
  }
}

function beam(s,[px,pz],[qx,qz],half,y0,y1,color){
  const length=Math.hypot(qx-px,qz-pz);
  if(length<1e-6)return;
  const ux=(qx-px)/length,uz=(qz-pz)/length,nx=-uz*half,nz=ux*half;
  const a=[px+nx,pz+nz],b=[qx+nx,qz+nz],c=[qx-nx,qz-nz],d=[px-nx,pz-nz];
  const side=(p,q,n)=>{
    for(const [x,y,z] of [[p[0],y0,p[1]],[q[0],y0,q[1]],[q[0],y1,q[1]],[p[0],y0,p[1]],[q[0],y1,q[1]],[p[0],y1,p[1]]])vertex(s,x,y,z,n[0],0,n[1],color);
  };
  side(d,c,[-nx/half,-nz/half]);
  side(b,a,[nx/half,nz/half]);
  side(c,b,[ux,uz]);
  side(a,d,[-ux,-uz]);
  for(const p of [a,b,c,a,c,d])vertex(s,p[0],y1,p[1],0,1,0,color);
  for(const p of [a,c,b,a,d,c])vertex(s,p[0],y0,p[1],0,-1,0,color);
}

const unit=seed=>seeded(seed)();

function shade(T,hex,seed,spread=.08){
  return new T.Color(hex).multiplyScalar(1-spread+2*spread*unit(seed));
}

function namedColour(T,name){
  if(!name)return null;
  const text=String(name).trim().toLowerCase();
  if(/^#[0-9a-f]{3}([0-9a-f]{3})?$/.test(text))return new T.Color(text);
  const known=T.Color.NAMES[text.replace(/[\s_-]/g,"")];
  return known===undefined?null:new T.Color(known);
}

function buildingColour(T,b,scale){
  const seed=textSeed(b.id);
  const tagged=namedColour(T,b.c);
  if(tagged)return tagged.multiplyScalar(.92+.16*unit(seed));
  if(MATERIAL[b.m])return shade(T,MATERIAL[b.m],seed);
  const metres=b.h/scale,palette=metres>60?TALL:metres>20?MID:LOW;
  return shade(T,palette[seed%palette.length],seed+1);
}

function roofColour(T,b){
  const tagged=namedColour(T,b.rc);
  const seed=textSeed(b.id)+7;
  return tagged??shade(T,ROOF[seed%ROOF.length],seed,.1);
}

function chunkKey([x,z]){
  return Math.floor(x/CHUNK)+":"+Math.floor(z/CHUNK);
}

function centreOf(ring){
  const [sx,sz]=ring.reduce(([a,b],[x,z])=>[a+x,b+z],[0,0]);
  return [sx/ring.length,sz/ring.length];
}

function solidInto(T,s,f,scale,facade){
  const wall=buildingColour(T,f,scale),roof=roofColour(T,f),before=s.position.length/9;
  const rings=[oriented(f.rings[0],-1),...f.rings.slice(1).map(r=>oriented(r,1))];
  for(const ring of rings)walls(s,ring,f.mh,f.h,wall,scale);
  flat(T,s,rings,f.h,roof,scale);
  if(f.mh>.05)flat(T,s,rings,f.mh,wall,scale,-1);
  for(let v=before*3;v<s.position.length/3;v++)s.facade.push(...facade);
  s.owners.push([before,s.position.length/9,f]);
}

function ownerOf(owners,face){
  let lo=0,hi=owners.length-1;
  while(lo<=hi){
    const mid=(lo+hi)>>1,[start,end]=owners[mid];
    if(face<start)hi=mid-1;else if(face>=end)lo=mid+1;else return owners[mid][2];
  }
  return null;
}

function buildingMeshes(T,group,area,hidden,materials,card){
  const {outlines,parts}=drawnSolids(area,hidden);
  const chunks=new Map(),shops=storefronts(area);
  const add=(f,kind)=>{
    const key=chunkKey(centreOf(f.rings[0]));
    if(!chunks.has(key))chunks.set(key,{solid:{...sink(),owners:[]},under:{...sink(),owners:[]}});
    solidInto(T,chunks.get(key)[kind],f,area.scale,facadeOf(f,area.scale,shops.has(f.of??f.id)));
  };
  for(const f of outlines)add(f,f.parts?"under":"solid");
  for(const f of parts)add(f,"solid");
  let triangles=0;
  for(const [key,sinks] of chunks){
    for(const kind of ["solid","under"]){
      const s=sinks[kind];
      if(!s.position.length)continue;
      const mesh=new T.Mesh(geometryOf(T,s),materials[kind]);
      mesh.name="City buildings "+kind+" "+key;
      mesh.receiveShadow=true;
      mesh.userData.role="wall";
      mesh.userData.pick=hit=>{const f=ownerOf(s.owners,hit.faceIndex);return f?card(f,hit.point.x,hit.point.z):null;};
      group.add(mesh);
      triangles+=s.position.length/9;
    }
  }
  return triangles;
}

function layerMaterial(T,layer,options={}){
  const material=new T.MeshStandardMaterial({vertexColors:true,roughness:.92,metalness:0,...options});
  material.polygonOffset=true;
  material.polygonOffsetFactor=0;
  material.polygonOffsetUnits=-LAYER_UNITS*layer;
  material.userData.layer=layer;
  return material;
}

function groundMesh(T,group,name,s,material){
  if(!s.position.length)return null;
  const mesh=new T.Mesh(geometryOf(T,s),material);
  mesh.name=name;
  mesh.receiveShadow=true;
  mesh.userData.role="floor";
  mesh.renderOrder=-10+material.userData.layer;
  group.add(mesh);
  return mesh;
}

const FAR_GLOW=.3;
const glslColour=rgb=>"vec3("+rgb.map(v=>v.toFixed(3)).join(",")+")";

const FACADE_VERTEX=`
  #include <begin_vertex>
  cityFacade=facade;
  cityFacadeUv=uv;
  cityFacadeNormal=normal;
`;

const FACADE_COLOUR=`
  #include <color_fragment>
  float cityWall=1.-step(.5,abs(cityFacadeNormal.y));
  float cityShop=step(1.,cityFacade.w);
  float citySeed=fract(cityFacade.w);
  vec2 cityCell=vec2(cityFacadeUv.x/cityFacade.y,cityFacadeUv.y/cityFacade.x);
  vec2 cityId=floor(cityCell);
  vec2 citySpan=fwidth(cityCell);
  float cityGroundFloor=cityShop*(1.-step(1.,cityCell.y));
  vec2 cityHalf=mix(vec2(.5*cityFacade.z,.2+.2*cityFacade.z),vec2(.46,.4),cityGroundFloor);
  vec2 cityEdge=abs(fract(cityCell)-vec2(.5,mix(.56,.46,cityGroundFloor)))-cityHalf;
  vec2 citySoft=citySpan*.75+.002;
  vec2 cityPane=1.-smoothstep(-citySoft,citySoft,cityEdge);
  vec2 citySharp=1.-smoothstep(vec2(.22),vec2(.5),citySpan);
  vec2 cityOpen=mix(2.*cityHalf,cityPane,citySharp);
  float cityDetail=citySharp.x*citySharp.y;
  float cityWindow=cityWall*step(.01,cityFacade.z)*cityOpen.x*cityOpen.y;
  float cityRoll=cityHash(vec3(cityId,citySeed*97.));
  vec3 cityGlass=mix(vec3(.07,.09,.115),vec3(.2,.25,.3),mix(.45,cityRoll,cityDetail));
  cityGlass=mix(cityGlass,diffuseColor.rgb*.55,step(.85,cityFacade.z)*.5);
  diffuseColor.rgb=mix(diffuseColor.rgb,cityGlass,cityWindow);
`;

const FACADE_LIGHT=`
  #include <emissivemap_fragment>
  float cityOn=smoothstep(0.,.35,skyNight);
  float cityShare=skyNight*(.2+.55*fract(citySeed*7.31));
  float cityFlick=cityHash(vec3(cityId,floor(cityTime/43.+cityRoll*11.)+citySeed*13.));
  float cityLit=max(mix(cityShare*FAR_GLOW,step(cityFlick,cityShare),cityDetail),cityGroundFloor*.9)*cityOn;
  vec3 cityTone=cityRoll<.5?${glslColour(SKY_COLOURS.windowWarm)}:cityRoll<.84?${glslColour(SKY_COLOURS.windowOffice)}:${glslColour(SKY_COLOURS.windowCool)};
  cityTone=mix(${glslColour(SKY_COLOURS.windowOffice)},cityTone,cityDetail);
  totalEmissiveRadiance+=cityTone*cityLit*cityWindow*(.8+.4*cityRoll*cityDetail);
`;

function facadeMaterial(T,clock){
  const material=new T.MeshStandardMaterial({vertexColors:true,roughness:.82,metalness:.04});
  material.customProgramCacheKey=()=>"city-facade";
  material.onBeforeCompile=program=>{
    Object.assign(program.uniforms,{skyNight:skyUniforms.skyNight,cityTime:clock});
    const varyings="varying vec4 cityFacade;\nvarying vec2 cityFacadeUv;\nvarying vec3 cityFacadeNormal;\n";
    program.vertexShader="attribute vec4 facade;\n"+varyings+program.vertexShader.replace("#include <begin_vertex>",FACADE_VERTEX);
    program.fragmentShader="#define FAR_GLOW "+FAR_GLOW.toFixed(2)+"\nuniform float skyNight;\nuniform float cityTime;\n"+varyings+
      "float cityHash(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453);}\n"+
      program.fragmentShader.replace("#include <color_fragment>",FACADE_COLOUR)
        .replace("#include <roughnessmap_fragment>","#include <roughnessmap_fragment>\nroughnessFactor=mix(roughnessFactor,.18,cityWindow);")
        .replace("#include <emissivemap_fragment>",FACADE_LIGHT);
  };
  return material;
}

function waterMaterial(T,clock){
  const material=layerMaterial(T,LAYER.water,{roughness:.32,metalness:.05});
  material.userData.clock=clock;
  material.customProgramCacheKey=()=>"city-water";
  material.onBeforeCompile=program=>{
    program.uniforms.cityTime=clock;
    const shared="uniform float cityTime;\nvarying vec3 cityPoint;\n";
    program.vertexShader=shared+program.vertexShader.replace("#include <begin_vertex>",
      "#include <begin_vertex>\ncityPoint=(modelMatrix*vec4(transformed,1.)).xyz;");
    program.fragmentShader=shared+program.fragmentShader.replace("#include <color_fragment>",`
      #include <color_fragment>
      vec2 p=cityPoint.xz;
      float wave=sin(p.y*6.+cityTime*2.3+1.8*sin(p.x*.71+cityTime*.85));
      float ripple=sin(p.x*3.3+p.y*10.-cityTime*3.+wave*1.55);
      float swell=sin(dot(p,vec2(.21,.37))-cityTime*.6);
      diffuseColor.rgb*=.97+.05*wave+.04*swell;
      diffuseColor.rgb+=vec3(.30,.42,.44)*smoothstep(1.55,2.,wave+ripple)*.55;
    `);
  };
  return material;
}

function offsetLine(line,offset){
  return line.map((p,i)=>{
    const [nx,nz]=segmentNormal(line[Math.max(0,i-1)],line[Math.min(line.length-1,i+1)]);
    return [p[0]+nx*offset,p[1]+nz*offset];
  });
}

export function meanTone(sinks){
  const sum=[0,0,0];
  let total=0;
  for(const s of sinks){
    const p=s.position,c=s.color;
    for(let k=0;k<p.length;k+=9){
      const area=Math.abs((p[k+3]-p[k])*(p[k+8]-p[k+2])-(p[k+6]-p[k])*(p[k+5]-p[k+2]))/2;
      for(let i=0;i<3;i++)sum[i]+=area*(c[k+i]+c[k+3+i]+c[k+6+i])/3;
      total+=area;
    }
  }
  return total?sum.map(v=>v/total):null;
}

function groundLayers(T,group,area,materials){
  const scale=area.scale;
  const s=Object.fromEntries(Object.keys(LAYER).map(k=>[k,sink()]));
  flat(T,s.land,[area.outline],0,new T.Color(LAND),scale);
  for(const g of area.green)flat(T,s.green,g.rings,0,shade(T,GREEN[g.k]??GREEN.grass,textSeed(g.id),.06),scale);
  for(const f of area.water)flat(T,s.water,f.rings,0,shade(T,WATER,textSeed(f.id),.04),scale);
  for(const f of area.surfaces)flat(T,s.surface,f.rings,0,shade(T,SURFACE[f.k]??SURFACE.plaza,textSeed(f.id),.05),scale);
  for(const r of area.roads)if(!r.t)ribbon(s.road,r.line,Math.max(r.w,.6)/2,0,shade(T,ROAD,textSeed(r.id),.05),scale);
  for(const p of area.paths)if(!p.t)ribbon(s.path,p.line,Math.max(p.w||.5,.35)/2,0,shade(T,PATH[p.c]??PATH.footway,textSeed(p.id),.04),scale);
  for(const r of area.rail){
    if(r.t||r.e)continue;
    ribbon(s.ballast,r.line,.62,0,shade(T,BALLAST,textSeed(r.id),.05),scale);
    for(const side of [-.36,.36])ribbon(s.rail,offsetLine(r.line,side),.05,0,new T.Color(RAILS),scale);
  }
  const names={land:"City ground",green:"City parks",water:"City water",surface:"City plazas and piers",
    ballast:"City rail beds",road:"City streets",path:"City paths",rail:"City rails"};
  const meshes=Object.keys(LAYER).map(k=>groundMesh(T,group,names[k],s[k],materials[k])).filter(Boolean);
  const water=meshes.find(m=>m.material===materials.water);
  if(water)water.onBeforeRender=()=>{materials.water.userData.clock.value=performance.now()/1000%3600;};
  return meanTone([s.land,s.green,s.surface,s.road,s.path]);
}

function columns(s,[px,pz],[qx,qz],offset,top,spacing,color){
  const length=Math.hypot(qx-px,qz-pz);
  if(length<1e-6)return;
  const ux=(qx-px)/length,uz=(qz-pz)/length,nx=-uz,nz=ux;
  for(let t=spacing/2;t<length;t+=spacing){
    const cx=px+ux*t,cz=pz+uz*t;
    for(const side of [-1,1]){
      const x=cx+nx*offset*side,z=cz+nz*offset*side;
      box(s,x-.09,x+.09,0,top,z-.09,z+.09,color);
    }
    beam(s,[cx-nx*offset,cz-nz*offset],[cx+nx*offset,cz+nz*offset],.1,top-.22,top,color);
  }
}

function elevated(T,group,area,material){
  const s=sink(),steel=new T.Color(STEEL),dark=new T.Color(RAILS),half=1.2,spacing=15*area.scale;
  for(const r of elevatedRail(area)){
    for(let i=1;i<r.line.length;i++){
      const p=r.line[i-1],q=r.line[i],[nx,nz]=segmentNormal(p,q);
      beam(s,p,q,half,r.y-.32,r.y,steel);
      for(const side of [-.36,.36])beam(s,[p[0]+nx*side,p[1]+nz*side],[q[0]+nx*side,q[1]+nz*side],.04,r.y,r.y+.06,dark);
      columns(s,p,q,half-.2,r.y-.32,spacing,steel);
    }
  }
  if(!s.position.length)return null;
  const mesh=new T.Mesh(geometryOf(T,s),material);
  mesh.name="City elevated rail";
  mesh.receiveShadow=true;
  mesh.userData.role="wall";
  group.add(mesh);
  return mesh;
}

function treeShape(T,detailed){
  const canopy=detailed?new T.IcosahedronGeometry(1,0):new T.OctahedronGeometry(1,0);
  canopy.scale(.32,.4,.32);
  canopy.translate(0,.6,0);
  const parts=[[canopy,new T.Color(0x4f7d3f)]];
  if(detailed){
    const trunk=new T.CylinderGeometry(.04,.055,.4,3,1,true).toNonIndexed();
    trunk.translate(0,.2,0);
    parts.push([trunk,new T.Color(0x3a3530)]);
  }
  const s=sink();
  for(const [geometry,color] of parts){
    const p=geometry.getAttribute("position"),n=geometry.getAttribute("normal");
    for(let i=0;i<p.count;i++)vertex(s,p.getX(i),p.getY(i),p.getZ(i),n.getX(i),n.getY(i),n.getZ(i),color);
    geometry.dispose();
  }
  return s;
}

function tileReadiness(T,[x0,x1,z0,z1]){
  const [i0,j0]=tileOf(x0,z0),[i1,j1]=tileOf(x1,z1),width=i1-i0+1,height=j1-j0+1;
  const data=new Uint8Array(width*height);
  const texture=new T.DataTexture(data,width,height,T.RedFormat,T.UnsignedByteType);
  texture.unpackAlignment=1;
  texture.needsUpdate=true;
  const mark=(i,j,ready)=>{
    if(i<i0||i>i1||j<j0||j>j1)return;
    data[(j-j0)*width+(i-i0)]=ready?255:0;
    texture.needsUpdate=true;
  };
  return {texture,origin:new T.Vector2(i0,j0),mark};
}

function treeMaterial(T,near,readiness){
  const material=new T.MeshStandardMaterial({vertexColors:true,roughness:.95});
  const uniforms={cityTreeSwap:{value:TREE_SWAP},cityTileReady:{value:readiness.texture},cityTileOrigin:{value:readiness.origin},cityTileSize:{value:TILE}};
  const hide=near?"length(cityTreeAt-cameraPosition)>=cityTreeSwap":
    "length(cityTreeAt-cameraPosition)<cityTreeSwap&&texelFetch(cityTileReady,ivec2(floor(cityTreeAt.xz/cityTileSize)-cityTileOrigin),0).r>.5";
  material.customProgramCacheKey=()=>near?"city-tree-near":"city-tree-far";
  material.onBeforeCompile=program=>{
    Object.assign(program.uniforms,uniforms);
    program.vertexShader="uniform float cityTreeSwap;\nuniform sampler2D cityTileReady;\nuniform vec2 cityTileOrigin;\nuniform float cityTileSize;\n"+
      program.vertexShader.replace("#include <project_vertex>",`
      #include <project_vertex>
      #ifdef USE_INSTANCING
      vec3 cityTreeAt=(modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.)).xyz;
      if(${hide})gl_Position=vec4(0.,0.,2.,1.);
      #endif
    `);
  };
  return material;
}

function treeMesh(T,list,shape,material,name){
  const mesh=new T.InstancedMesh(geometryOf(T,shape),material,list.length);
  const matrix=new T.Matrix4(),colour=new T.Color(),turn=new T.Quaternion(),up=new T.Vector3(0,1,0),at=new T.Vector3(),size=new T.Vector3();
  list.forEach((t,i)=>{
    const seed=Math.round(t.x*131+t.z*977);
    const spread=.9+.2*unit(seed);
    turn.setFromAxisAngle(up,unit(seed+1)*6.28);
    matrix.compose(at.set(t.x,0,t.z),turn,size.set(t.h*spread,t.h,t.h*spread));
    mesh.setMatrixAt(i,matrix);
    mesh.setColorAt(i,colour.setHSL(.24+.08*unit(seed+2),.35+.2*unit(seed+3),.5+.12*unit(seed+4)));
  });
  mesh.computeBoundingSphere();
  mesh.name=name;
  mesh.receiveShadow=true;
  mesh.userData.role="wall";
  return mesh;
}

function farTrees(T,group,area,material){
  const chunks=Map.groupBy(area.trees,t=>chunkKey([t.x,t.z])),shape=treeShape(T,false);
  for(const [key,list] of chunks)group.add(treeMesh(T,list,shape,material,"City trees far "+key));
}

function prism(T,s,ring,y0,y1,color){
  const outer=oriented(ring,-1);
  walls(s,outer,y0,y1,color,1);
  flat(T,s,[outer],y1,color,1);
}

function lampInto(T,s,{x,z,yaw,h},colour){
  const square=(cx,cz,half)=>[[cx-half,cz+half],[cx+half,cz+half],[cx+half,cz-half],[cx-half,cz-half]];
  const reach=.55,dx=-Math.cos(yaw),dz=-Math.sin(yaw);
  prism(T,s,square(x,z,.035),0,h,colour);
  beam(s,[x,z],[x+dx*reach,z+dz*reach],.025,h-.05,h,colour);
  prism(T,s,square(x+dx*reach,z+dz*reach,.07),h-.1,h-.02,colour);
}

function plantInto(T,s,u){
  const colour=new T.Color(PLANT[textSeed(u.of+":"+u.x.toFixed(2))%PLANT.length]);
  prism(T,s,unitRing(u),u.base,u.base+u.h,colour);
}

function tileContents(site){
  const area=site.city,{lamps,plant}=area.world,byTile=new Map();
  const slot=(x,z)=>{
    const key=tileKey(...tileOf(x,z));
    if(!byTile.has(key))byTile.set(key,{trees:[],lamps:[],plant:[],top:0});
    return byTile.get(key);
  };
  const put=(list,x,z,item,top)=>{const tile=slot(x,z);tile[list].push(item);tile.top=Math.max(tile.top,top);};
  for(const t of area.trees)put("trees",t.x,t.z,t,t.h);
  for(const l of lamps)put("lamps",l.x,l.z,l,l.h);
  for(const u of plant)put("plant",u.x,u.z,u,u.base+u.h);
  return byTile;
}

function nearTile(T,group,contents,materials,shape,readiness,i,j){
  const items=contents.get(tileKey(i,j));
  const tile=new T.Group();
  tile.name="City tile "+tileKey(i,j);
  tile.userData.tile=[i,j];
  readiness.mark(i,j,true);
  if(items?.trees.length)tile.add(treeMesh(T,items.trees,shape,materials.treeNear,"City trees near "+tileKey(i,j)));
  const s=sink(),lamp=new T.Color(LAMP);
  for(const l of items?.lamps??[])lampInto(T,s,l,lamp);
  for(const u of items?.plant??[])plantInto(T,s,u);
  if(s.position.length){
    const mesh=new T.Mesh(geometryOf(T,s),materials.steel);
    mesh.name="City street and roof fixtures "+tileKey(i,j);
    mesh.receiveShadow=true;
    mesh.userData.role="wall";
    tile.add(mesh);
  }
  group.add(tile);
  return tile;
}

function disposeTile(tile,readiness){
  readiness.mark(...tile.userData.tile,false);
  tile.traverse(o=>{
    if(!o.isMesh)return;
    o.geometry.dispose();
    if(o.isInstancedMesh)o.dispose();
  });
  tile.removeFromParent();
}

function cityMaterials(T,readiness){
  const clock={value:0};
  const solid=()=>facadeMaterial(T,clock);
  const under=solid();
  under.polygonOffset=true;
  under.polygonOffsetFactor=0;
  under.polygonOffsetUnits=LAYER_UNITS;
  return {land:layerMaterial(T,LAYER.land),green:layerMaterial(T,LAYER.green,{roughness:.96}),
    water:waterMaterial(T,clock),surface:layerMaterial(T,LAYER.surface),ballast:layerMaterial(T,LAYER.ballast),
    road:layerMaterial(T,LAYER.road,{roughness:.88}),path:layerMaterial(T,LAYER.path),rail:layerMaterial(T,LAYER.rail,{roughness:.5,metalness:.4}),
    solid:solid(),under,steel:new T.MeshStandardMaterial({vertexColors:true,roughness:.62,metalness:.35}),
    treeFar:treeMaterial(T,false,readiness),treeNear:treeMaterial(T,true,readiness)};
}

function clearanceGrid(site){
  const {heights,tallest}=site.city.world;
  const step=CLEAR_CELL/heights.cell;
  const cols=Math.ceil(heights.cols/step),rows=Math.ceil(heights.rows/step);
  const data=new Float32Array(cols*rows);
  for(let r=0;r<heights.rows;r++){
    const row=Math.floor(r/step)*cols;
    for(let c=0;c<heights.cols;c++){
      const v=heights.data[r*heights.cols+c],k=row+Math.floor(c/step);
      if(v>data[k])data[k]=v;
    }
  }
  return {x0:heights.x0,z0:heights.z0,cols,rows,data,top:tallest+CLEAR_PAD};
}

const clearances=new WeakMap();

export function cityClearance(site,position,points=[]){
  if(!clearances.has(site.city))clearances.set(site.city,clearanceGrid(site));
  const {x0,z0,cols,rows,data,top}=clearances.get(site.city);
  const c=Math.floor((position.x-x0)/CLEAR_CELL),r=Math.floor((position.z-z0)/CLEAR_CELL);
  let best=Math.max(0,position.y-CLEAR_PAD);
  for(let j=Math.max(0,r-CLEAR_REACH);j<=Math.min(rows-1,r+CLEAR_REACH);j++){
    for(let i=Math.max(0,c-CLEAR_REACH);i<=Math.min(cols-1,c+CLEAR_REACH);i++){
      const bx=x0+i*CLEAR_CELL,bz=z0+j*CLEAR_CELL;
      const dx=Math.max(bx-position.x,0,position.x-bx-CLEAR_CELL),dz=Math.max(bz-position.z,0,position.z-bz-CLEAR_CELL);
      best=Math.min(best,Math.hypot(dx,Math.max(0,position.y-data[j*cols+i]-CLEAR_PAD),dz));
    }
  }
  best=Math.min(best,Math.max(CLEAR_REACH*CLEAR_CELL,position.y-top));
  for(const p of points)best=Math.min(best,Math.max(0,Math.hypot(p.x-position.x,p.y-position.y,p.z-position.z)-.8));
  return best;
}

export function buildCity(T,root,site){
  const area=site.city,group=new T.Group();
  group.name="Mapped city";
  root.add(group);
  const readiness=tileReadiness(T,area.extent);
  const materials=cityMaterials(T,readiness);
  const started=performance.now();
  const tone=groundLayers(T,group,area,materials);
  if(tone)root.userData.groundTone=tone;
  root.userData.waterTone=new T.Color(WATER).toArray();
  const triangles=buildingMeshes(T,group,area,new Set(),materials,(f,x,z)=>lookupOf(site).card(f,x,z));
  elevated(T,group,area,materials.steel);
  farTrees(T,group,area,materials.treeFar);
  const near=new T.Group(),contents=tileContents(site),shape=treeShape(T,true);
  near.name="Mapped city near tiles";
  group.add(near);
  const manager=tileManager({extent:area.extent,top:(i,j)=>contents.get(tileKey(i,j))?.top??0,
    build:(i,j)=>nearTile(T,near,contents,materials,shape,readiness,i,j),dispose:tile=>disposeTile(tile,readiness)});
  scenes.set(site.city,manager);
  group.userData.summary={buildingTriangles:triangles,meshes:group.children.length,ms:Math.round(performance.now()-started)};
  return ()=>{
    manager.release();
    scenes.delete(site.city);
    group.traverse(o=>{
      if(!o.isMesh)return;
      o.geometry.dispose();
      if(o.isInstancedMesh)o.dispose();
    });
    for(const m of Object.values(materials))m.dispose();
    readiness.texture.dispose();
    root.remove(group);
  };
}

export function drawCityMap(ctx,site,{s,ox,oz,x0,z0}){
  const area=site.city,px=x=>ox+(x-x0)*s,pz=z=>oz+(z-z0)*s;
  const trace=rings=>{
    ctx.beginPath();
    for(const ring of rings){
      ring.forEach(([x,z],i)=>i?ctx.lineTo(px(x),pz(z)):ctx.moveTo(px(x),pz(z)));
      ctx.closePath();
    }
  };
  const stroke=line=>{
    ctx.beginPath();
    line.forEach(([x,z],i)=>i?ctx.lineTo(px(x),pz(z)):ctx.moveTo(px(x),pz(z)));
    ctx.stroke();
  };
  ctx.fillStyle="#26343d";trace([area.outline]);ctx.fill();
  ctx.fillStyle="#3d6a46";for(const g of area.green){trace(g.rings);ctx.fill("evenodd");}
  ctx.fillStyle="#2c6f93";for(const w of area.water){trace(w.rings);ctx.fill("evenodd");}
  ctx.strokeStyle="#55636b";ctx.lineCap="round";
  for(const r of area.roads){
    if(r.t)continue;
    ctx.lineWidth=Math.max(.6,r.w*s);
    stroke(r.line);
  }
  const {outlines,parts}=drawnSolids(area);
  for(const f of [...outlines,...parts].sort((a,b)=>a.h-b.h)){
    const k=Math.min(1,f.h/(150*area.scale));
    ctx.fillStyle="rgb("+Math.round(150+90*k)+","+Math.round(168+60*k)+","+Math.round(180+50*k)+")";
    trace(f.rings);ctx.fill("evenodd");
  }
  ctx.strokeStyle="#c46a52";ctx.lineWidth=1.4;
  for(const r of elevatedRail(area))stroke(r.line);
}
