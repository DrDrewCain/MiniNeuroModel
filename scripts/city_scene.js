import {WORLD_SCALE,gridMax,drawnSolids,insideRings,elevatedRail,groundRail,railBanks,railDecks,signedArea,citySite,textSeed,seeded,cityRequest,cityLookup,unitRing,facadeOf,storefronts,streetGraph,carriedStreets,streetLevelOf,pathRuns,unmappedNotice,railPillars,facadeStyle,mergePieces,CITY_CREDIT} from "./city_layer.js";
import {facadeMaterial,STYLE_COLOURS} from "./city_facade.js";
import {nearTreeGeometry,leafTexture,WOOD_TREE,HEDGE,LEAF_TINT,LEAF_VERTEX,LEAF_COLOUR,LEAF_NORMAL,LEAF_GLOW} from "./city_trees.js";
import {parapetFor,kerbRuns,treePit} from "./city_near.js";
import {materialSlots} from "./city_materials.js";
import {carve,triangles,clipToBox,boxOf,edgeIndex,splitLine,channelCarving,DECK_DEPTH_METRES} from "./city_water.js";
import {RISER_M} from "./city_levels.js";
import {landmarksFor} from "./city_landmarks.js";
import {BANK_HALF} from "./city_decks.js";
import {BANK_SLOPE,BANK_FLAT_M} from "./city_banks.js";
import {geometry as modelGeometry} from "./model_loader.js";
import {skyUniforms} from "./sky.js";
import {tileManager,tileOf,tileKey,TILE} from "./city_tiles.js";

export {cityRequest,unmappedNotice};

const CHUNK=400,CLEAR_CELL=8,CLEAR_REACH=8,CLEAR_PAD=1.5,LAYER_UNITS=8,TREE_SWAP=80;
const FAR_TREE=[7,5],FAR_WOOD=[6,4],HEDGE_OVERLAP=1.12,HEDGE_TOP=1,HEDGE_SPREAD=.5,LEAF_CUT=.42;
export const PAGE_ROWS=800,PAGE_FOV=39,CARD_PIXELS=2,HEDGE_CELL=16;
export const HEDGE_STEP_M=1.5,HEDGE_BOX_M=12,HEDGE_WIDTH_M=.9;
export const HEDGE_SWAP_M=2*HEDGE.card*HEDGE_WIDTH_M*PAGE_ROWS/(2*Math.tan(PAGE_FOV/2*Math.PI/180)*CARD_PIXELS);
const HEDGE_HUE=[.25,.06],HEDGE_SATURATION=[.32,.16],HEDGE_LIGHTNESS=[.2,.07];
export const CLEAR_SLICE=1<<17;
const LAND_SLOPE=1;
const LAYER={land:1,green:2,water:3,surface:4,ballast:5,road:6,path:7,rail:8};
const GREEN={park:0x6f9a55,garden:0x75a05a,grass:0x7fa860,wood:0x4b7340,scrub:0x7e8b57,pitch:0x5f9d4f,
  playground:0xb49a73,golf:0x79ad5f,cemetery:0x6c8e59,farmland:0xa3a35f,orchard:0x7c9a55,vineyard:0x8c9658,wetland:0x6b8768};
const LAND_USE={construction:0xb39b7b,industrial:0xa8a299,railway:0x9b9289,commercial:0xbcb7ad,farmyard:0xaa9d7f,residential:0xb3b6a5};
const LAND_ORDER=Object.keys(LAND_USE);
const LOOSE={gravel:0xc6b89c,dirt:0x9b8467,sand:0xd6c69e,grass:0x86a565};
const SURFACE={plaza:0xcdc6b6,pier:0x9a8466,bridge:0x8d9094};
const PATH={footway:0xc8c3b7,sidewalk:0xc2beb3,crossing:0xe4e1d8,path:0xb7ac93,steps:0xa29d92,cycleway:0x86977e,
  bridleway:0xb3a487,pier:0x8f7656};
const MATERIAL={brick:0x9a5b45,glass:0x627f92,concrete:0xa4a19a,stone:0xc2b292,limestone:0xcbbd9c,sandstone:0xc9a97e,
  steel:0x7c868d,metal:0x80888c,marble:0xd5d1c6,granite:0x877f79,plaster:0xd7cebd,plastered:0xd7cebd,wood:0x8d6b4a,
  cement_block:0xa9a69e};
const ROOF=[0x6f7275,0x7d7c77,0x5f6467,0x8a8780,0x696b6c];
const WATER=0x2f6f86,LAND=0xb9b5aa,ROAD=0x4b5056,BALLAST=0x6e655c,STEEL=0x3b4844,RAILS=0x2a2c2e,LAMP=0x3d4247,PLANT=[0x9aa0a3,0x8b9094,0xb3b6b2,0x7f8a86];

export async function loadCitySite(request,manifest){
  const layer=await fetchLayer(request.city.slug);
  const site=citySite(layer,{area:request.city.area??0,seed:request.seed??textSeed(request.city.slug),label:request.label,manifest,
    attach:{build:(T,root)=>buildCity(T,root,site),clearance:(position,points)=>cityClearance(site,position,points),
      drawMap:(ctx,frame)=>drawCityMap(ctx,site,frame),caption:()=>cityCaption(site),
      focus:points=>scenes.get(site.city)?.focus(points)??0,tiles:()=>scenes.get(site.city)?.stats??null,
      drawnLandmarks:()=>scenes.get(site.city)?.landmarks??Promise.resolve(0),
      at:(x,z)=>lookupOf(site).at(x,z),streets:options=>streetsOf(site,options),place:(text,near,request)=>lookupOf(site).place(text,near,request),
      hint:near=>hintFor(lookupOf(site).examples(near??{x:site.start[0],z:site.start[1]}))}});
  site.population=request.population??null;
  return site;
}

const lookups=new WeakMap(),scenes=new WeakMap(),graphs=new WeakMap();

function streetsOf(site,{levels=false}={}){
  if(!graphs.has(site.city)){
    const levelled=carriedStreets(streetGraph(site.city),site.city);
    graphs.set(site.city,{levelled,street:streetLevelOf(levelled)});
  }
  const found=graphs.get(site.city);
  return levels?found.levelled:found.street;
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

async function fetchFile(slug){
  for(let attempt=0;attempt<2;attempt++){
    const response=await fetch("/city/"+encodeURIComponent(slug)+".json");
    if(response.ok)return response.json();
    if(response.status!==404)break;
    await new Promise(resolve=>setTimeout(resolve,600));
  }
  throw Error("Map layer unavailable for "+slug);
}

async function fetchLayer(slug){
  const base=await fetchFile(slug);
  if(!Array.isArray(base.pieces))return base;
  return mergePieces(base,await Promise.all(base.pieces.map(fetchFile)));
}

export function cityCaption(site){
  const city=site.city;
  return {text:city.name+" · "+city.area+" · Mapped buildings, streets and water",credit:CITY_CREDIT,
    href:city.credit?.licenseUrl??"https://www.openstreetmap.org/copyright"};
}

function sink(){
  return {position:[],normal:[],color:[],uv:[],facade:[],top:[],marking:[]};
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
  if(s.top.length)g.setAttribute("facadeTop",new T.Float32BufferAttribute(s.top,1));
  if(s.marking.length)g.setAttribute("marking",new T.Float32BufferAttribute(s.marking,2));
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

function ribbon(s,line,half,y,color,scale,marking=null){
  if(line.length<2)return;
  const offsets=line.map((_,i)=>mitre(line,i));
  let along=0;
  for(let i=1;i<line.length;i++){
    const p=line[i-1],q=line[i],[ox,oz]=offsets[i-1],[rx,rz]=offsets[i];
    const length=Math.hypot(q[0]-p[0],q[1]-p[1]);
    quad(s,[p[0]+ox*half,p[1]+oz*half],[p[0]-ox*half,p[1]-oz*half],[q[0]-rx*half,q[1]-rz*half],[q[0]+rx*half,q[1]+rz*half],
      y,color,[along/scale,(along+length)/scale]);
    if(marking)for(let k=0;k<6;k++)s.marking.push(...marking);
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

function rampBeam(s,[px,pz],[qx,qz],half,[p0,p1],[q0,q1],color){
  const length=Math.hypot(qx-px,qz-pz);
  if(length<1e-6)return;
  const ux=(qx-px)/length,uz=(qz-pz)/length,nx=-uz*half,nz=ux*half;
  const a=[px+nx,pz+nz,p0,p1],b=[qx+nx,qz+nz,q0,q1],c=[qx-nx,qz-nz,q0,q1],d=[px-nx,pz-nz,p0,p1];
  const side=(p,q,n)=>{
    for(const [x,y,z] of [[p[0],p[2],p[1]],[q[0],q[2],q[1]],[q[0],q[3],q[1]],[p[0],p[2],p[1]],[q[0],q[3],q[1]],[p[0],p[3],p[1]]])vertex(s,x,y,z,n[0],0,n[1],color);
  };
  side(d,c,[-nx/half,-nz/half]);
  side(b,a,[nx/half,nz/half]);
  side(c,b,[ux,uz]);
  side(a,d,[-ux,-uz]);
  for(const p of [a,b,c,a,c,d])vertex(s,p[0],p[3],p[1],0,1,0,color);
  for(const p of [a,c,b,a,d,c])vertex(s,p[0],p[2],p[1],0,-1,0,color);
}

function beam(s,[px,pz],[qx,qz],half,y0,y1,color,lid=true){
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
  if(lid)for(const p of [a,b,c,a,c,d])vertex(s,p[0],y1,p[1],0,1,0,color);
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
  const palette=STYLE_COLOURS[facadeStyle(b,scale)];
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
  for(let v=before*3;v<s.position.length/3;v++){s.facade.push(...facade);s.top.push(f.h/scale);}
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
    solidInto(T,chunks.get(key)[kind],f,area.scale,facadeOf(f,area.scale,shops.has(f.of??f.id),true));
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

const MARKED_ROADS=new Set(["motorway","trunk","primary","secondary","tertiary","motorway_link","trunk_link","primary_link","secondary_link","tertiary_link","unclassified"]);

function roadMarking(r,scale){
  return [MARKED_ROADS.has(r.c)?r.o?1:2:0,Math.max(r.w,.6)/scale];
}

const GROUND_NOISE=`
float cityHash2(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float cityNoise(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);
  return mix(mix(cityHash2(i),cityHash2(i+vec2(1.,0.)),u.x),mix(cityHash2(i+vec2(0.,1.)),cityHash2(i+vec2(1.,1.)),u.x),u.y);}
`;

const GROUND_DETAIL={
  grass:`
    float cityBroad=cityNoise(cityM*.07);
    float cityMid=cityNoise(cityM*.5);
    float cityFine=cityNoise(cityM*3.3);
    diffuseColor.rgb*=.84+.26*cityBroad+.18*(cityMid-.5)*(1.-smoothstep(.5,1.6,cityPx))+.16*(cityFine-.5)*(1.-smoothstep(.05,.25,cityPx));
    diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(1.1,1.04,.8),smoothstep(.6,.92,cityBroad)*.45);
  `,
  paving:`
    vec2 citySlab=cityM/1.5;
    vec2 cityJ=abs(fract(citySlab)-.5);
    float cityAa=cityPx/1.5;
    float cityJoint=smoothstep(.48-cityAa,.48+cityAa*.5,max(cityJ.x,cityJ.y));
    float cityJointFade=1.-smoothstep(.05,.16,cityPx);
    float citySlabTone=cityHash2(floor(citySlab));
    diffuseColor.rgb*=(.93+.12*cityNoise(cityM*.2))*(1.-.2*cityJoint*cityJointFade)*(1.+.07*(citySlabTone-.5)*cityJointFade);
  `,
  walk:`
    vec2 citySlab=cityM/1.5;
    vec2 cityJ=abs(fract(citySlab)-.5);
    float cityAa=cityPx/1.5;
    float cityJoint=smoothstep(.48-cityAa,.48+cityAa*.5,max(cityJ.x,cityJ.y));
    float cityJointFade=1.-smoothstep(.05,.16,cityPx);
    diffuseColor.rgb*=(.93+.12*cityNoise(cityM*.2))*(1.-.2*cityJoint*cityJointFade);
    float cityStripeAa=fwidth(cityGroundUv.x)+.001;
    float cityStripe=smoothstep(.5-cityStripeAa,.5+cityStripeAa,abs(fract(cityGroundUv.x/1.)-.5)*2.);
    diffuseColor.rgb=mix(diffuseColor.rgb,mix(vec3(.3,.31,.33),vec3(.9,.9,.87),cityStripe),step(2.5,cityMarking.x)*(1.-smoothstep(.15,.45,cityPx)));
  `,
  gravel:`
    diffuseColor.rgb*=.88+.24*(cityNoise(cityM*6.)-.5)*(1.-smoothstep(.04,.2,cityPx))+.1*cityNoise(cityM*.3);
  `,
  asphalt:`
    float cityGrain=cityNoise(cityM*5.)*(1.-smoothstep(.04,.2,cityPx));
    diffuseColor.rgb*=.9+.16*cityNoise(cityM*.12)+.1*(cityGrain-.5);
    float cityW=max(cityMarking.y,.1),cityAcross=(cityGroundUv.y-.5)*cityW,cityAw=fwidth(cityAcross)+.001;
    float cityLanes=max(1.,floor(cityW/3.3+.5)),cityDash=step(fract(cityGroundUv.x/12.),.25);
    float cityPaint=0.;
    vec3 cityPaintColour=vec3(.9,.9,.86);
    if(cityMarking.x>.5&&cityMarking.x<1.5){
      float cityLane=cityW/cityLanes;
      float cityGap=abs(fract((cityAcross+cityW*.5)/cityLane+.5)-.5)*cityLane;
      cityPaint=(1.-smoothstep(.06,.06+cityAw,cityGap))*cityDash*step(.4,cityW*.5-abs(cityAcross))*step(1.5,cityLanes);
    }
    if(cityMarking.x>1.5){
      float cityHalfW=cityW*.5,cityPerSide=max(1.,floor(cityLanes*.5)),cityLane=cityHalfW/cityPerSide;
      float cityCentre=(1.-smoothstep(.06,.06+cityAw,abs(abs(cityAcross)-.12)))*step(6.,cityW);
      float cityGap=abs(fract(abs(cityAcross)/cityLane+.5)-.5)*cityLane;
      float citySplit=(1.-smoothstep(.06,.06+cityAw,cityGap))*cityDash*step(.5,abs(cityAcross))*step(.4,cityHalfW-abs(cityAcross))*step(1.5,cityPerSide);
      cityPaintColour=mix(cityPaintColour,vec3(.86,.68,.18),step(.5,cityCentre));
      cityPaint=max(cityCentre,citySplit);
    }
    diffuseColor.rgb=mix(diffuseColor.rgb,cityPaintColour,cityPaint*.85*(1.-smoothstep(.12,.4,cityPx)));
  `
};

const MARKED_DETAIL=new Set(["asphalt","walk"]);
const GROUND_SLOT={asphalt:"asphalt",paving:"paving",walk:"paving",grass:"grass"};

function groundSlot(material,detail){
  const slot=GROUND_SLOT[detail],uniforms={citySlotScale:{value:1}};
  material.userData.useSlots=slots=>{
    const found=slot?slots[slot]:null;
    if(!found)return;
    Object.assign(material,{map:found.colour,normalMap:found.normal??null,roughnessMap:found.orm??null,aoMap:found.orm??null,metalnessMap:found.orm??null});
    uniforms.citySlotScale.value=1/(found.metres*WORLD_SCALE);
    material.needsUpdate=true;
  };
  return uniforms;
}

const GROUND_WET=`
  #include <roughnessmap_fragment>
  float cityPuddle=skyWet*(1.-skySnow)*mix(.55,1.,smoothstep(.45,.7,cityNoise(cityM*.35)));
  diffuseColor.rgb*=1.-.38*cityPuddle;
  roughnessFactor=mix(roughnessFactor,WET_ROUGHNESS,cityPuddle);
`;

const WET_ROUGHNESS=.2;

const SLOT_UVS=["Map","NormalMap","RoughnessMap","MetalnessMap","AoMap"].map(name=>`#ifdef USE_${name.toUpperCase()}\nv${name}Uv=cityGroundPoint.xz*citySlotScale;\n#endif`).join("\n");

function groundDetail(material,detail,scale){
  const road=MARKED_DETAIL.has(detail),slotUniforms=groundSlot(material,detail);
  material.customProgramCacheKey=()=>"city-ground-"+detail+(material.map?"-mapped":"");
  material.onBeforeCompile=program=>{
    Object.assign(program.uniforms,slotUniforms,{skyWet:skyUniforms.skyWet,skySnow:skyUniforms.skySnow});
    const varyings="varying vec3 cityGroundPoint;\nvarying vec2 cityGroundUv;\n"+(road?"varying vec2 cityMarking;\n":"");
    program.vertexShader="uniform float citySlotScale;\n"+(road?"attribute vec2 marking;\n":"")+varyings+program.vertexShader.replace("#include <begin_vertex>",
      "#include <begin_vertex>\ncityGroundPoint=(modelMatrix*vec4(transformed,1.)).xyz;\ncityGroundUv=uv;\n"+(road?"cityMarking=marking;\n":""))
      .replace("#include <fog_vertex>","#include <fog_vertex>\n"+SLOT_UVS);
    program.fragmentShader="#define WET_ROUGHNESS "+WET_ROUGHNESS.toFixed(2)+"\nuniform float skyWet;\nuniform float skySnow;\n"+varyings+GROUND_NOISE+program.fragmentShader.replace("#include <map_fragment>",
      "#include <map_fragment>\n#ifdef USE_MAP\ndiffuseColor.rgb/=max(textureLod(map,vec2(.5),12.).rgb,vec3(.04));\n#endif")
      .replace("#include <color_fragment>",`
      #include <color_fragment>
      vec2 cityM=cityGroundPoint.xz*${(1/scale).toFixed(4)};
      vec2 cityDm=fwidth(cityM);
      float cityPx=max(cityDm.x,cityDm.y);
      ${GROUND_DETAIL[detail]}
    `).replace("#include <roughnessmap_fragment>",GROUND_WET);
  };
  return material;
}

function layerMaterial(T,layer,options={},detail=null){
  const material=new T.MeshStandardMaterial({vertexColors:true,roughness:.92,metalness:0,...options});
  material.polygonOffset=true;
  material.polygonOffsetFactor=layer===LAYER.land?LAND_SLOPE:0;
  material.polygonOffsetUnits=-LAYER_UNITS*layer;
  material.userData.layer=layer;
  return detail?groundDetail(material,detail,WORLD_SCALE):material;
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

function waterMaterial(T,clock){
  const material=layerMaterial(T,LAYER.water,{roughness:.32,metalness:.05});
  material.userData.clock=clock;
  material.customProgramCacheKey=()=>"city-water-v2";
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
      diffuseColor.rgb+=vec3(.30,.42,.44)*smoothstep(1.55,2.,wave+ripple)*.55*smoothstep(1.,12.,distance(cityPoint,cameraPosition));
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

const QUAY=0x8f8a80,SKIRT=.05,REACH_CELLS=8,WET_FOOT=.55;
const QUAY_STONE=`
  #include <color_fragment>
  vec2 cityBlock=vec2(cityQuayUv.x/1.2+.5*floor(cityQuayUv.y/.6),cityQuayUv.y/.6);
  vec2 cityJoint=abs(fract(cityBlock)-.5),cityAa=fwidth(cityBlock);
  float cityLine=max(smoothstep(.5-cityAa.x*1.5,.5,cityJoint.x),smoothstep(.5-cityAa.y*1.5,.5,cityJoint.y));
  float cityFade=1.-smoothstep(.15,.6,max(cityAa.x,cityAa.y));
  diffuseColor.rgb*=(.9+.16*cityHash2(floor(cityBlock)))*(1.-.35*cityLine*cityFade);
  diffuseColor.rgb*=1.+.14*step(-.3,cityQuayUv.y);
`;

function coarseOf({x0,z0,cell,cols,rows,data},factor){
  const wide=Math.ceil(cols/factor),tall=Math.ceil(rows/factor),out=new Uint8Array(wide*tall);
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++)if(data[r*cols+c])out[Math.floor(r/factor)*wide+Math.floor(c/factor)]=1;
  return {x0,z0,cell:cell*factor,cols:wide,rows:tall,data:out};
}

function riverOf(area){
  const systems=area.world.channels,sunk=systems.flatMap(c=>c.water.map(i=>area.water[i].rings));
  const boxes=sunk.map(rings=>boxOf(rings)),grid=coarseOf(area.world.sunk,REACH_CELLS);
  const carved=channelCarving(area);
  const walls=carved.flatMap(c=>c.walls);
  const reaches=([x0,x1,z0,z1])=>gridMax(grid,x0-1,x1+1,z0-1,z1+1)>0;
  const wet=(x,z)=>reaches([x,x,z,z])&&(area.waterAt(x,z)??0)<0;
  const index=edgeIndex(walls),crosses=line=>splitLine(line,index,(x,z)=>wet(x,z)?"wet":"dry").some(run=>run.kind==="wet");
  const wetLine=line=>reaches(boxOf([line]))&&(line.some(([x,z])=>wet(x,z))||crosses(line));
  const wetRings=rings=>rings[0].some(([x,z])=>wet(x,z))||wet(...centreOf(rings[0]));
  return {systems,carved,sunk,boxes,reaches,water:new Set(systems.flatMap(c=>c.water)),index,wet,wetLine,wetRings};
}

function piecesInto(s,pieces,levelOf,color,scale){
  for(const {corners,which} of pieces){
    const [cx,cz]=centreOf(corners),y=levelOf(cx,cz,which);
    for(const [a,b,c] of triangles(corners)){
      const up=(b[0]-a[0])*(c[1]-a[1])-(c[0]-a[0])*(b[1]-a[1])<=0;
      for(const [x,z] of up?[a,b,c]:[a,c,b])vertex(s,x,y,z,0,1,0,color,x/scale,z/scale);
    }
  }
}

function uprightInto(s,from,to,y0,y1,color,scale,toLeft){
  const [a,b]=toLeft?[from,to]:[to,from],length=Math.hypot(b[0]-a[0],b[1]-a[1]);
  if(length<1e-6||y1-y0<1e-6)return;
  const nx=-(b[1]-a[1])/length,nz=(b[0]-a[0])/length,wet=color.clone().multiplyScalar(WET_FOOT);
  for(const [[x,z],y,u] of [[a,y0,0],[b,y0,length],[b,y1,length],[a,y0,0],[b,y1,length],[a,y1,0]])
    vertex(s,x,y,z,nx,0,nz,y===y0?wet:color,u/scale,y/scale);
}

function quayMaterial(T){
  const material=new T.MeshStandardMaterial({vertexColors:true,roughness:.9});
  material.customProgramCacheKey=()=>"city-quay";
  material.onBeforeCompile=program=>{
    program.vertexShader="varying vec2 cityQuayUv;\n"+program.vertexShader.replace("#include <begin_vertex>","#include <begin_vertex>\ncityQuayUv=uv;");
    program.fragmentShader="varying vec2 cityQuayUv;\n"+GROUND_NOISE+program.fragmentShader.replace("#include <color_fragment>",QUAY_STONE);
  };
  return material;
}

function channelInto(T,water,banks,system,{pieces,walls},area,stone){
  piecesInto(water,pieces,()=>system.level,shade(T,WATER,textSeed(system.water.join()),.04),area.scale);
  for(const w of walls)uprightInto(banks,w.from,w.to,system.level-SKIRT,0,stone,area.scale,w.left[0]);
}

function lowerable(T,s,banks,rings,color,area,river,stone,deckAreas){
  const box=boxOf(rings,1),under=deckAreas.filter(ring=>overlaps(boxOf([ring]),box)).map(ring=>[ring]);
  if(!river.reaches(box)&&!under.length){flat(T,s,rings,0,color,area.scale);return;}
  const near=river.sunk.filter((_,k)=>overlaps(river.boxes[k],box)).map(r=>clipToBox(r,box)).filter(r=>r.length);
  const split=near.length||under.length?carve([[rings],near,under],([inside,wet,decked])=>inside?(wet?"walk":decked?null:"street"):null):null;
  if(!under.length&&!split?.pieces.some(p=>p.which==="walk")){flat(T,s,rings,0,color,area.scale);return;}
  piecesInto(s,split.pieces,(x,z,which)=>which==="walk"?area.walkAt(x,z):0,color,area.scale);
  for(const w of split.walls){
    if(w.left[0]===w.right[0]||!w.left[1]||!w.right[1])continue;
    const [mx,mz]=[(w.from[0]+w.to[0])/2,(w.from[1]+w.to[1])/2];
    uprightInto(banks,w.from,w.to,(area.waterAt(mx,mz)??0)-SKIRT,area.walkAt(mx,mz),stone,area.scale,!w.left[0]);
  }
}

function pathInto(s,decks,banks,p,color,area,river,concrete,stone,offDeck){
  const half=Math.max(p.w||.5,.35)/2,marking=[p.c==="crossing"?3:0,half*2/area.scale];
  for(const run of pathRuns(area,p)){
    if(run.grade==="flight"){flightInto(s,banks,run,half,color,stone,area,marking);continue;}
    if(run.grade==="ramp"){slopedRibbon(s,run.points,run.y,half,color,area.scale,marking);sidesInto(banks,run.points,run.y,half,stone,area);continue;}
    if(run.y[0]!==0){ribbon(s,run.points,half,run.y[0],color,area.scale,marking);continue;}
    for(const line of offDeck(run.points,half)){
      ribbon(s,line,half,0,color,area.scale,marking);
      wetDecks(decks,{line,b:p.b},half,concrete,area.scale,river);
    }
  }
}

function lengthsOf(line){
  const out=[0];
  for(let i=1;i<line.length;i++)out.push(out[i-1]+Math.hypot(line[i][0]-line[i-1][0],line[i][1]-line[i-1][1]));
  return out;
}

function pointAt(line,lengths,at){
  const i=Math.max(1,Math.min(line.length-1,lengths.findIndex(v=>v>=at))),[p,q]=[line[i-1],line[i]],span=lengths[i]-lengths[i-1];
  const t=span?Math.max(0,Math.min(1,(at-lengths[i-1])/span)):0;
  return {x:p[0]+(q[0]-p[0])*t,z:p[1]+(q[1]-p[1])*t,dx:(q[0]-p[0])/(span||1),dz:(q[1]-p[1])/(span||1)};
}

function sliceOf(line,lengths,a,b){
  const start=pointAt(line,lengths,a),end=pointAt(line,lengths,b);
  return [[start.x,start.z],...line.filter((_,i)=>lengths[i]>a&&lengths[i]<b),[end.x,end.z]];
}

function flightInto(s,banks,run,half,color,stone,area,marking){
  const lengths=lengthsOf(run.points),total=lengths.at(-1),from=run.y[0],to=run.y.at(-1);
  const risers=Math.max(1,Math.ceil(Math.abs(to-from)/(RISER_M*area.scale)-1e-9)),tread=total/(risers+1);
  const heights=Array.from({length:risers+1},(_,k)=>from+(to-from)*k/risers);
  heights.forEach((y,k)=>{
    const slice=sliceOf(run.points,lengths,k*tread,(k+1)*tread);
    ribbon(s,slice,half,y,color,area.scale,marking);
    sidesInto(banks,slice,slice.map(()=>y),half,stone,area);
    if(k<risers)riserInto(banks,pointAt(run.points,lengths,(k+1)*tread),half,y,heights[k+1],stone,area.scale);
  });
}

function riserInto(s,{x,z,dx,dz},half,above,below,color,scale){
  const l=Math.hypot(dx,dz)||1,ux=dx/l,uz=dz/l,facing=below<above?1:-1;
  const a=[x-uz*half,z+ux*half],b=[x+uz*half,z-ux*half],[p,q]=facing>0?[a,b]:[b,a];
  skirtInto(s,p,q,[Math.min(above,below),Math.min(above,below)],[Math.max(above,below),Math.max(above,below)],color,scale);
}

function sidesInto(s,line,ys,half,color,area){
  const offsets=line.map((_,i)=>mitre(line,i));
  for(let i=1;i<line.length;i++){
    const p=line[i-1],q=line[i],water=area.waterAt((p[0]+q[0])/2,(p[1]+q[1])/2);
    for(const side of [1,-1]){
      const a=[p[0]+offsets[i-1][0]*half*side,p[1]+offsets[i-1][1]*half*side],b=[q[0]+offsets[i][0]*half*side,q[1]+offsets[i][1]*half*side];
      const [from,to]=side>0?[[a,ys[i-1]],[b,ys[i]]]:[[b,ys[i]],[a,ys[i-1]]];
      if(water!==null&&water<0)skirtInto(s,from[0],to[0],[water-SKIRT,water-SKIRT],[from[1],to[1]],color,area.scale);
      else skirtInto(s,to[0],from[0],[to[1],from[1]],[0,0],color,area.scale);
    }
  }
}

function skirtInto(s,a,b,[ba,bb],[ta,tb],color,scale){
  const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
  if(length<1e-6||Math.max(ta-ba,tb-bb)<1e-6)return;
  const nx=-(b[1]-a[1])/length,nz=(b[0]-a[0])/length;
  for(const [[x,z],y,u] of [[a,ba,0],[b,bb,length],[b,tb,length],[a,ba,0],[b,tb,length],[a,ta,0]])vertex(s,x,y,z,nx,0,nz,color,u/scale,y/scale);
}

function slopedRibbon(s,line,ys,half,color,scale,marking){
  let along=0;
  for(let i=1;i<line.length;i++){
    const p=line[i-1],q=line[i],[ox,oz]=segmentNormal(p,q),length=Math.hypot(q[0]-p[0],q[1]-p[1]);
    const a=[p[0]+ox*half,ys[i-1],p[1]+oz*half],b=[p[0]-ox*half,ys[i-1],p[1]-oz*half],c=[q[0]-ox*half,ys[i],q[1]-oz*half],d=[q[0]+ox*half,ys[i],q[1]+oz*half];
    for(const [tri,uv] of [[[a,b,c],[[along,1],[along,0],[along+length,0]]],[[a,c,d],[[along,1],[along+length,0],[along+length,1]]]])slopedTriangle(s,tri,uv,color,scale);
    if(marking)for(let k=0;k<6;k++)s.marking.push(...marking);
    along+=length;
    if(i<line.length-1)cornerWedge(s,line,i,ys[i],half,along,color,scale,marking);
  }
}

function cornerWedge(s,line,i,y,half,along,color,scale,marking){
  const p=line[i],before=segmentNormal(line[i-1],p),after=segmentNormal(p,line[i+1]),[mx,mz]=mitre(line,i);
  const ahead=[p[0]-line[i-1][0],p[1]-line[i-1][1]],turn=(after[0]-before[0])*ahead[0]+(after[1]-before[1])*ahead[1];
  if(Math.abs(turn)<1e-9)return;
  const side=turn>0?1:-1,at=n=>[p[0]+n[0]*half*side,y,p[1]+n[1]*half*side],v=side>0?1:0,centre=[p[0],y,p[1]],outer=at([mx,mz]);
  slopedTriangle(s,[centre,at(before),outer],[[along,.5],[along,v],[along,v]],color,scale);
  slopedTriangle(s,[centre,outer,at(after)],[[along,.5],[along,v],[along,v]],color,scale);
  if(marking)for(let k=0;k<6;k++)s.marking.push(...marking);
}

function slopedTriangle(s,[p,q,r],uv,color,scale){
  const ux=q[0]-p[0],uy=q[1]-p[1],uz=q[2]-p[2],vx=r[0]-p[0],vy=r[1]-p[1],vz=r[2]-p[2];
  let nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx;
  const order=ny>=0?[0,1,2]:[0,2,1],l=Math.hypot(nx,ny,nz)||1,sign=ny>=0?1:-1;
  [nx,ny,nz]=[nx*sign/l,ny*sign/l,nz*sign/l];
  for(const k of order){const [x,y,z]=[p,q,r][k];vertex(s,x,y,z,nx,ny,nz,color,uv[k][0]/scale,uv[k][1]);}
}

function deckInto(s,line,half,color,scale){
  const depth=-DECK_DEPTH_METRES*scale;
  for(let i=1;i<line.length;i++){
    beam(s,line[i-1],line[i],half,depth,0,color,false);
    soffitInto(s,line[i-1],line[i],half,depth,color);
  }
  for(let i=1;i+1<line.length;i++)soffitInto(s,line[i],line[i],half,depth,color);
}

function soffitInto(s,[px,pz],[qx,qz],half,y,color){
  const length=Math.hypot(qx-px,qz-pz);
  if(length<1e-6)return discInto(s,px,pz,half,y,color);
  const nx=-(qz-pz)/length*half,nz=(qx-px)/length*half;
  const a=[px+nx,pz+nz],b=[qx+nx,qz+nz],c=[qx-nx,qz-nz],d=[px-nx,pz-nz];
  for(const p of [a,c,b,a,d,c])vertex(s,p[0],y,p[1],0,-1,0,color);
}

function discInto(s,x,z,radius,y,color){
  const sides=8;
  for(let k=0;k<sides;k++){
    const u=k/sides*Math.PI*2,v=(k+1)/sides*Math.PI*2;
    for(const [px,pz] of [[x,z],[x+Math.cos(u)*radius,z+Math.sin(u)*radius],[x+Math.cos(v)*radius,z+Math.sin(v)*radius]])vertex(s,px,y,pz,0,-1,0,color);
  }
}

function deckRings(area,half=0){
  return area.placed.flatMap(p=>p.deck?[widened(p.deck,half)]:[]);
}

function widened({ring,across:[ux,uz]},half){
  const cx=ring.reduce((t,p)=>t+p[0],0)/ring.length,cz=ring.reduce((t,p)=>t+p[1],0)/ring.length;
  return ring.map(([x,z])=>{const side=Math.sign((x-cx)*ux+(z-cz)*uz)*half;return [x+ux*side,z+uz*side];});
}

function onDeck(area){
  const rings=deckRings(area);
  return (x,z)=>rings.some(ring=>insideRings([ring],x,z));
}

function deckCutter(area){
  if(!deckRings(area).length)return line=>[line];
  const cutters=new Map();
  return (line,half)=>{
    if(!cutters.has(half))cutters.set(half,cutterFor(deckRings(area,half)));
    return cutters.get(half)(line);
  };
}

function cutterFor(rings){
  const index=edgeIndex(rings.flatMap(ring=>ring.map((from,i)=>({from,to:ring[(i+1)%ring.length]}))));
  return line=>splitLine(line,index,(x,z)=>rings.some(ring=>insideRings([ring],x,z))?"deck":"off").filter(run=>run.kind==="off").map(run=>run.line);
}

function wetDecks(decks,way,half,color,scale,river){
  if(!river.wetLine(way.line))return;
  if(way.b)return deckInto(decks,way.line,half,color,scale);
  for(const run of splitLine(way.line,river.index,(x,z)=>river.wet(x,z)?"wet":"dry"))if(run.kind==="wet")deckInto(decks,run.line,half,color,scale);
}

function slabInto(T,s,rings,color,scale){
  const depth=-DECK_DEPTH_METRES*scale,outer=[oriented(rings[0],-1),...rings.slice(1).map(r=>oriented(r,1))];
  for(const ring of outer)walls(s,ring,depth,0,color,scale);
  flat(T,s,outer,depth,color,scale,-1);
}

function footingInto(s,f,area,river,stone){
  if((f.mh??0)>.05||!river.reaches(boxOf(f.rings)))return;
  const levels=f.rings[0].map(([x,z])=>area.waterAt(x,z)??0),low=Math.min(...levels);
  if(low>=0)return;
  walls(s,oriented(f.rings[0],-1),low-SKIRT,0,stone,area.scale);
}

function overlaps([a0,a1,a2,a3],[b0,b1,b2,b3]){
  return a0<=b1&&b0<=a1&&a2<=b3&&b2<=a3;
}

function plainMesh(T,group,name,s,material){
  if(!s.position.length)return null;
  const mesh=new T.Mesh(geometryOf(T,s),material);
  mesh.name=name;
  mesh.receiveShadow=true;
  mesh.userData.role="wall";
  group.add(mesh);
  return mesh;
}

function landInto(T,s,area,river,scale,deckAreas){
  const uses=LAND_ORDER.map(k=>(area.land??[]).filter(f=>f.k===k).map(f=>f.rings));
  if(!river.sunk.length&&!deckAreas.length&&!uses.some(list=>list.length))return flat(T,s,[area.outline],0,new T.Color(LAND),scale);
  const {pieces}=carve([[[area.outline]],river.sunk,deckAreas.map(ring=>[ring]),...uses],([inside,wet,decked,...kinds])=>inside&&!wet&&!decked?LAND_ORDER[kinds.findIndex(Boolean)]??"land":null);
  for(const [which,list] of Map.groupBy(pieces,p=>p.which))piecesInto(s,list,()=>0,new T.Color(LAND_USE[which]??LAND),scale);
}

function groundLayers(T,group,area,materials){
  const scale=area.scale,river=riverOf(area),offDeck=deckCutter(area),deckAreas=deckRings(area);
  const s=Object.fromEntries(Object.keys(LAYER).map(k=>[k,sink()]));
  const banks=sink(),decks=sink(),stone=new T.Color(QUAY),concrete=new T.Color(SURFACE.bridge);
  landInto(T,s.land,area,river,scale,deckAreas);
  for(const g of area.green)lowerable(T,s.green,banks,g.rings,shade(T,GREEN[g.k]??GREEN.grass,textSeed(g.id),.06),area,river,stone,deckAreas);
  for(const [i,f] of area.water.entries())if(!river.water.has(i)&&!area.hidden.has(f.id))flat(T,s.water,f.rings,0,shade(T,WATER,textSeed(f.id),.04),scale);
  river.systems.forEach((system,k)=>channelInto(T,s.water,banks,system,river.carved[k],area,stone));
  for(const f of area.surfaces){
    if(area.hidden.has(f.id))continue;
    const colour=shade(T,SURFACE[f.k]??SURFACE.plaza,textSeed(f.id),.05);
    if(f.k==="bridge"){flat(T,s.surface,f.rings,0,colour,scale);if(river.wetRings(f.rings))slabInto(T,decks,f.rings,concrete,scale);}
    else lowerable(T,s.surface,banks,f.rings,colour,area,river,stone,deckAreas);
  }
  for(const r of area.roads){
    if(r.t)continue;
    for(const line of offDeck(r.line,Math.max(r.w,.6)/2)){
      ribbon(s.road,line,Math.max(r.w,.6)/2,0,shade(T,LOOSE[r.s]??ROAD,textSeed(r.id),.05),scale,r.s?[0,Math.max(r.w,.6)/scale]:roadMarking(r,scale));
      wetDecks(decks,{...r,line},Math.max(r.w,.6)/2,concrete,scale,river);
    }
  }
  for(const p of area.paths)if(!p.t)pathInto(s.path,decks,banks,p,shade(T,LOOSE[p.s]??PATH[p.c]??PATH.footway,textSeed(p.id),.04),area,river,concrete,stone,offDeck);
  for(const r of [...gradeRuns(groundRail(area),BANK_FLAT_M*scale),...gradeRuns(elevatedRail(area),0)]){
    ribbon(s.ballast,r.line,.62,0,shade(T,BALLAST,textSeed(r.id),.05),scale);
    for(const side of [-.36,.36])ribbon(s.rail,offsetLine(r.line,side),.05,0,new T.Color(RAILS),scale);
    wetDecks(decks,r,.62,concrete,scale,river);
  }
  for(const f of area.buildings)if(!area.hidden.has(f.id))footingInto(banks,f,area,river,stone);
  plainMesh(T,group,"City quays",banks,materials.quay);
  plainMesh(T,group,"City bridge decks",decks,materials.quay);
  const names={land:"City ground",green:"City parks",water:"City water",surface:"City plazas and piers",
    ballast:"City rail beds",road:"City streets",path:"City paths",rail:"City rails"};
  const meshes=Object.keys(LAYER).map(k=>groundMesh(T,group,names[k],s[k],materials[k])).filter(Boolean);
  const water=meshes.find(m=>m.material===materials.water);
  if(water)water.onBeforeRender=()=>{materials.water.userData.clock.value=performance.now()/1000%3600;};
  return meanTone([s.land,s.green,s.surface,s.road,s.path]);
}

function gradeRuns(ways,flat){
  const runs=[];
  for(const r of ways){
    let run=null;
    for(let i=1;i<r.line.length;i++){
      if(r.open?.[i-1]||Math.max(r.ys[i-1],r.ys[i])>flat){run=null;continue;}
      if(!run){run={id:r.id,b:r.b,line:[r.line[i-1]]};runs.push(run);}
      run.line.push(r.line[i]);
    }
  }
  return runs;
}

const EARTH=0x6d6a4c,BANK_SKIRT=.05,RAIL_SIDES=[-.36,.36];

function bankLeft(line,i){
  const [mx,mz]=mitre(line,i);
  return [-mx,-mz];
}

function bankQuad(s,a,b,c,d,n,color){
  for(const v of [a,b,c,a,c,d])vertex(s,v[0],v[1],v[2],n[0],n[1],n[2],color);
}

function bankSide(s,b,i,side,kind,colors){
  const p=b.line[i-1],q=b.line[i],hp=b.ys[i-1],hq=b.ys[i],lp=bankLeft(b.line,i-1),lq=bankLeft(b.line,i);
  const at=(o,l,off,y)=>[o[0]+l[0]*off*side,y,o[1]+l[1]*off*side];
  const [nx,nz]=bankLeft([p,q],0),out=[nx*side,0,nz*side];
  const ep=at(p,lp,BANK_HALF,hp),eq=at(q,lq,BANK_HALF,hq);
  if(kind==="wall"){
    bankQuad(s,ep,eq,at(q,lq,BANK_HALF,-BANK_SKIRT),at(p,lp,BANK_HALF,-BANK_SKIRT),out,colors.wall);
    return;
  }
  const tilt=Math.hypot(1,BANK_SLOPE),n=[out[0]/tilt,BANK_SLOPE/tilt,out[2]/tilt];
  bankQuad(s,ep,eq,at(q,lq,BANK_HALF+BANK_SLOPE*(hq+BANK_SKIRT),-BANK_SKIRT),at(p,lp,BANK_HALF+BANK_SLOPE*(hp+BANK_SKIRT),-BANK_SKIRT),n,colors.earth);
}

function bankEnd(s,b,i,forward,colors){
  const o=b.line[i],h=b.ys[i],l=bankLeft(b.line,i),j=forward?Math.min(i+1,b.line.length-1):Math.max(i-1,0);
  const dx=b.line[j][0]-o[0],dz=b.line[j][1]-o[1],len=Math.hypot(dx,dz)||1,n=[-dx/len,0,-dz/len];
  const at=(off,y)=>[o[0]+l[0]*off,y,o[1]+l[1]*off];
  bankQuad(s,at(BANK_HALF,h),at(-BANK_HALF,h),at(-BANK_HALF,-BANK_SKIRT),at(BANK_HALF,-BANK_SKIRT),n,colors.wall);
  const seg=forward?0:b.sides.length-1;
  b.sides[seg].forEach((kind,k)=>{
    if(kind!=="slope")return;
    const side=k===0?1:-1,edge=at(BANK_HALF*side,h),toe=at((BANK_HALF+BANK_SLOPE*(h+BANK_SKIRT))*side,-BANK_SKIRT);
    for(const v of [edge,toe,at(BANK_HALF*side,-BANK_SKIRT)])vertex(s,v[0],v[1],v[2],n[0],n[1],n[2],colors.earth);
  });
}

function bankInto(s,b,flat,colors){
  for(let i=1;i<b.line.length;i++){
    const p=b.line[i-1],q=b.line[i],hp=b.ys[i-1],hq=b.ys[i],lp=bankLeft(b.line,i-1),lq=bankLeft(b.line,i);
    const top=(o,l,off,y)=>[o[0]+l[0]*off,y,o[1]+l[1]*off];
    bankQuad(s,top(p,lp,-BANK_HALF,hp),top(q,lq,-BANK_HALF,hq),top(q,lq,BANK_HALF,hq),top(p,lp,BANK_HALF,hp),[0,1,0],colors.top);
    for(const side of RAIL_SIDES)rampBeam(s,top(p,lp,side,0).filter((_,k)=>k!==1),top(q,lq,side,0).filter((_,k)=>k!==1),.04,[hp,hp+.06],[hq,hq+.06],colors.dark);
    b.sides[i-1].forEach((kind,k)=>bankSide(s,b,i,k===0?1:-1,kind,colors));
  }
  if(b.ys[0]>flat)bankEnd(s,b,0,true,colors);
  if(b.ys.at(-1)>flat)bankEnd(s,b,b.line.length-1,false,colors);
}

function embankments(T,group,area,material){
  const banks=railBanks(area);
  if(!banks.length)return null;
  const s=sink(),colors={top:new T.Color(BALLAST),earth:new T.Color(EARTH),wall:new T.Color(QUAY),dark:new T.Color(RAILS)};
  for(const b of banks)bankInto(s,b,BANK_FLAT_M*area.scale,colors);
  const mesh=new T.Mesh(geometryOf(T,s),material);
  mesh.name="City embankments";
  mesh.receiveShadow=true;
  mesh.userData.role="wall";
  group.add(mesh);
  return mesh;
}

function pillarsInto(s,area,color){
  for(const pair of Map.groupBy(railPillars(area),p=>p.bent).values()){
    for(const p of pair)box(s,p.x-p.hx,p.x+p.hx,0,p.top,p.z-p.hz,p.z+p.hz,color);
    const [a,b]=pair;
    beam(s,[a.x,a.z],[b.x,b.z],.1,a.top-.22,a.top,color);
  }
}
function elevated(T,group,area,material){
  const s=sink(),steel=new T.Color(STEEL),dark=new T.Color(RAILS),half=1.2;
  for(const r of railDecks(area)){
    for(let i=1;i<r.line.length;i++){
      const p=r.line[i-1],q=r.line[i],[nx,nz]=segmentNormal(p,q);
      const [a,b]=[r.ys[i-1],r.ys[i]];
      if(Math.max(a,b)<=0)continue;
      rampBeam(s,p,q,half,[a-.32,a],[b-.32,b],steel);
      for(const side of [-.36,.36])rampBeam(s,[p[0]+nx*side,p[1]+nz*side],[q[0]+nx*side,q[1]+nz*side],.04,[a,a+.06],[b,b+.06],dark);
    }
  }
  pillarsInto(s,area,steel);
  if(!s.position.length)return null;
  const mesh=new T.Mesh(geometryOf(T,s),material);
  mesh.name="City elevated rail";
  mesh.receiveShadow=true;
  mesh.userData.role="wall";
  group.add(mesh);
  return mesh;
}

function lumpy(x,y,z){
  return 1+.11*Math.sin(x*9.1+z*3.7)*Math.cos(y*7.3-x*2.9)+.06*Math.sin(z*13.3+y*5.1);
}

function mergeIndexed(T,parts){
  const position=[],color=[],index=[];
  for(const {geometry,paint} of parts){
    const p=geometry.getAttribute("position"),base=position.length/3;
    for(let i=0;i<p.count;i++){
      const [x,y,z]=[p.getX(i),p.getY(i),p.getZ(i)];
      position.push(x,y,z);
      color.push(...paint(x,y,z));
    }
    const own=geometry.getIndex();
    for(let i=0;i<own.count;i++)index.push(base+own.getX(i));
    geometry.dispose();
  }
  const g=new T.BufferGeometry();
  g.setAttribute("position",new T.Float32BufferAttribute(position,3));
  g.setAttribute("color",new T.Float32BufferAttribute(color,3));
  g.setIndex(index);
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  g.userData.shared=true;
  return g;
}

const shared=geometry=>geometry.userData.shared===true;

function farTreeGeometry(T,[around,up]=FAR_TREE){
  const canopy=new T.SphereGeometry(1,around,up),leaf=new T.Color(LEAF_TINT),p=canopy.getAttribute("position");
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i),k=lumpy(x*2,y*2,z*2);
    p.setXYZ(i,x*.32*k,.64+y*.3*k,z*.32*k);
  }
  return mergeIndexed(T,[{geometry:canopy,paint:(x,y)=>{const light=.62+.45*Math.min(1,Math.max(0,(y-.34)/.6));return [leaf.r*light,leaf.g*light,leaf.b*light];}}]);
}

const quantile=(values,f)=>[...values].sort((a,b)=>a-b)[Math.floor(f*(values.length-1))];

export function cardCloud(shape){
  const p=shape.getAttribute("position"),tone=shape.getAttribute("color"),ys=[],zs=[];
  let sum=0;
  for(let i=0;i<p.count;i++){ys.push(p.getY(i));zs.push(Math.abs(p.getZ(i)));sum+=tone.getX(i);}
  return {top:quantile(ys,HEDGE_TOP),width:2*quantile(zs,HEDGE_SPREAD),tone:sum/p.count};
}

export function leafMean(texture){
  const data=texture.image.data,sum=[0,0,0];
  let count=0;
  for(let i=0;i<data.length;i+=4){
    if(data[i+3]<LEAF_CUT*255)continue;
    for(let c=0;c<3;c++)sum[c]+=data[i+c]/255;
    count++;
  }
  return sum.map(v=>v/count);
}

function farHedgeGeometry(T,shape,leaf){
  const {top,width,tone}=cardCloud(shape),mean=leafMean(leaf),tint=new T.Color(LEAF_TINT);
  const block=new T.BoxGeometry(1,top,width).translate(0,top/2,0),colour=[tint.r*mean[0]*tone,tint.g*mean[1]*tone,tint.b*mean[2]*tone];
  return mergeIndexed(T,[{geometry:block,paint:()=>colour}]);
}

function hedgeTint(T,id){
  const seed=textSeed(id);
  return new T.Color().setHSL(HEDGE_HUE[0]+HEDGE_HUE[1]*unit(seed),HEDGE_SATURATION[0]+HEDGE_SATURATION[1]*unit(seed+1),HEDGE_LIGHTNESS[0]+HEDGE_LIGHTNESS[1]*unit(seed+2)).toArray();
}

function hedgeTiers(T,rows,scale){
  const boxes=[],pieces=[];
  for(const box of hedgeBoxes(rows,scale)){
    const own=hedgePieces(box,scale).map(piece=>({...piece,tint:hedgeTint(T,piece.id)}));
    boxes.push({...box,tint:[0,1,2].map(c=>own.reduce((sum,piece)=>sum+piece.tint[c],0)/own.length)});
    pieces.push(...own);
  }
  return {boxes,pieces};
}

function hedgeBoxes(rows,scale){
  const most=HEDGE_BOX_M*scale,width=HEDGE_WIDTH_M*scale,out=[];
  for(const row of rows.filter(r=>r.k==="hedge"))for(let i=1;i<row.line.length;i++){
    const [ax,az]=row.line[i-1],[bx,bz]=row.line[i],length=Math.hypot(bx-ax,bz-az);
    if(length<1e-9)continue;
    const count=Math.max(1,Math.ceil(length/most-1e-9)),piece=length/count,turn=Math.atan2(-(bz-az),bx-ax);
    for(let k=0;k<count;k++){
      const t=(k+.5)/count,x=ax+(bx-ax)*t,z=az+(bz-az)*t;
      out.push({x,z,turn,length:piece,h:row.h,w:width,id:row.id+":"+i+":"+k,swap:[x,0,z],along:[(bx-ax)/length,(bz-az)/length]});
    }
  }
  return out;
}

function hedgePieces(box,scale){
  const count=Math.max(1,Math.round(box.length/(HEDGE_STEP_M*scale))),piece=box.length/count,[ux,uz]=box.along;
  return Array.from({length:count},(_,k)=>{
    const offset=((k+.5)/count-.5)*box.length;
    return {...box,x:box.x+ux*offset,z:box.z+uz*offset,length:piece*HEDGE_OVERLAP,id:box.id+":"+k};
  });
}

function hedgeCells(T,pieces,shape,material,name,swap){
  return [...Map.groupBy(pieces,h=>Math.floor(h.swap[0]/HEDGE_CELL)+":"+Math.floor(h.swap[2]/HEDGE_CELL)).values()].map(list=>{
    const cx=list.reduce((a,h)=>a+h.swap[0],0)/list.length,cz=list.reduce((a,h)=>a+h.swap[2],0)/list.length;
    const reach=swap+Math.max(...list.map(h=>Math.hypot(h.swap[0]-cx,h.swap[2]-cz)));
    const mesh=hedgeMesh(T,list,shape,material,name),lod=new T.LOD();
    mesh.position.set(-cx,0,-cz);
    lod.position.set(cx,0,cz);
    lod.addLevel(mesh,0);
    lod.addLevel(new T.Object3D(),reach);
    lod.name=name+" cell";
    return lod;
  });
}

function swapShape(T,shape,list){
  const geometry=shape.clone();
  geometry.userData={};
  geometry.setAttribute("citySwap",new T.InstancedBufferAttribute(new Float32Array(list.flatMap(h=>h.swap)),3));
  return geometry;
}

function hedgeMesh(T,list,shape,material,name){
  const mesh=new T.InstancedMesh(swapShape(T,shape,list),material,list.length);
  const matrix=new T.Matrix4(),colour=new T.Color(),turn=new T.Quaternion(),up=new T.Vector3(0,1,0),at=new T.Vector3(),size=new T.Vector3();
  list.forEach((h,i)=>{
    turn.setFromAxisAngle(up,h.turn);
    matrix.compose(at.set(h.x,0,h.z),turn,size.set(h.length,h.h,h.w));
    mesh.setMatrixAt(i,matrix);
    mesh.setColorAt(i,colour.fromArray(h.tint));
  });
  mesh.computeBoundingSphere();
  mesh.name=name;
  mesh.receiveShadow=true;
  mesh.userData.role="wall";
  return mesh;
}

function farHedges(T,group,segments,geometry,material,label){
  for(const [key,list] of Map.groupBy(segments,h=>chunkKey([h.x,h.z])))group.add(hedgeMesh(T,list,geometry,material,label+" "+key));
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

function treeMaterial(T,near,readiness,shared,{swap=TREE_SWAP,grouped=false}={}){
  const material=new T.MeshStandardMaterial(near?{vertexColors:true,roughness:.82,map:shared.leaf,alphaTest:LEAF_CUT,side:T.DoubleSide}:{vertexColors:true,roughness:.95});
  const uniforms={cityTreeSwap:{value:swap},cityTileReady:{value:readiness.texture},cityTileOrigin:{value:readiness.origin},cityTileSize:{value:TILE},
    cityBark:{value:shared.blank},cityBarkOn:{value:0},cityLeafTint:{value:new T.Color(LEAF_TINT)}};
  if(near)material.userData.leafTint=uniforms.cityLeafTint.value;
  const hide=near?"length(cityTreeAt-cameraPosition)>=cityTreeSwap":
    "length(cityTreeAt-cameraPosition)<cityTreeSwap&&texelFetch(cityTileReady,ivec2(floor(cityTreeAt.xz/cityTileSize)-cityTileOrigin),0).r>.5";
  material.customProgramCacheKey=()=>(near?"city-tree-near-v4":"city-tree-far")+(grouped?"-grouped":"");
  material.userData.useSlots=slots=>{uniforms.cityBark.value=slots.bark?.colour??shared.blank;uniforms.cityBarkOn.value=slots.bark?1:0;};
  material.onBeforeCompile=program=>{
    Object.assign(program.uniforms,uniforms);
    if(near){
      program.vertexShader="attribute float leaf;\nvarying float cityLeaf;\n"+program.vertexShader.replace("#include <color_vertex>",LEAF_VERTEX);
      program.fragmentShader="varying float cityLeaf;\nuniform sampler2D cityBark;\nuniform float cityBarkOn;\nuniform vec3 cityLeafTint;\n"+program.fragmentShader
        .replace("#include <color_fragment>",LEAF_COLOUR).replace("#include <normal_fragment_begin>",LEAF_NORMAL).replace("#include <emissivemap_fragment>",LEAF_GLOW);
    }
    program.vertexShader="uniform float cityTreeSwap;\nuniform sampler2D cityTileReady;\nuniform vec2 cityTileOrigin;\nuniform float cityTileSize;\n"+(grouped?"attribute vec3 citySwap;\n":"")+
      program.vertexShader.replace("#include <project_vertex>",`
      #include <project_vertex>
      #ifdef USE_INSTANCING
      vec3 cityTreeAt=${grouped?"(modelMatrix*vec4(citySwap,1.)).xyz":"(modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.)).xyz"};
      if(${hide})gl_Position=vec4(0.,0.,2.,1.);
      #endif
    `);
  };
  return material;
}

const TREE_HUE=[.21,.09],TREE_SATURATION=[.3,.22],TREE_LIGHTNESS=[.26,.1];

function treeMesh(T,list,geometry,material,name){
  const mesh=new T.InstancedMesh(geometry,material,list.length);
  const matrix=new T.Matrix4(),colour=new T.Color(),turn=new T.Quaternion(),up=new T.Vector3(0,1,0),at=new T.Vector3(),size=new T.Vector3();
  list.forEach((t,i)=>{
    const seed=Math.round(t.x*131+t.z*977);
    const spread=.9+.2*unit(seed);
    turn.setFromAxisAngle(up,unit(seed+1)*6.28);
    matrix.compose(at.set(t.x,0,t.z),turn,size.set(t.h*spread,t.h,t.h*spread));
    mesh.setMatrixAt(i,matrix);
    mesh.setColorAt(i,colour.setHSL(TREE_HUE[0]+TREE_HUE[1]*unit(seed+2),TREE_SATURATION[0]+TREE_SATURATION[1]*unit(seed+3),TREE_LIGHTNESS[0]+TREE_LIGHTNESS[1]*unit(seed+4)));
  });
  mesh.computeBoundingSphere();
  mesh.name=name;
  mesh.receiveShadow=true;
  mesh.userData.role="wall";
  return mesh;
}

function farTrees(T,group,trees,geometry,material,label){
  const chunks=Map.groupBy(trees,t=>chunkKey([t.x,t.z]));
  for(const [key,list] of chunks)group.add(treeMesh(T,list,geometry,material,label+" "+key));
}

function prism(T,s,ring,y0,y1,color){
  const outer=oriented(ring,-1);
  walls(s,outer,y0,y1,color,1);
  flat(T,s,[outer],y1,color,1);
}

function lampInto(T,s,{x,z,yaw,h},colour){
  const reach=.55,dx=-Math.cos(yaw),dz=-Math.sin(yaw),hx=x+dx*reach,hz=z+dz*reach;
  box(s,x-.035,x+.035,0,h,z-.035,z+.035,colour);
  beam(s,[x,z],[hx,hz],.025,h-.05,h,colour);
  box(s,hx-.07,hx+.07,h-.1,h-.02,hz-.07,hz+.07,colour);
}

function plantInto(T,s,u){
  const colour=new T.Color(PLANT[textSeed(u.of+":"+u.x.toFixed(2))%PLANT.length]);
  prism(T,s,unitRing(u),u.base,u.base+u.h,colour);
}

function tileContents(site,hedges){
  const area=site.city,{lamps,plant}=area.world,byTile=new Map();
  const slot=key=>{
    if(!byTile.has(key))byTile.set(key,{trees:[],woods:[],hedges:[],lamps:[],plant:[],parapets:[],roads:[],top:0});
    return byTile.get(key);
  };
  const put=(list,x,z,item,top)=>{const tile=slot(tileKey(...tileOf(x,z)));tile[list].push(item);tile.top=Math.max(tile.top,top);};
  for(const t of area.trees)put("trees",t.x,t.z,t,t.h);
  for(const t of area.world.woods)put("woods",t.x,t.z,t,t.h);
  for(const h of hedges)put("hedges",h.swap[0],h.swap[2],h,h.h);
  for(const l of lamps)put("lamps",l.x,l.z,l,l.h);
  for(const u of plant)put("plant",u.x,u.z,u,u.base+u.h);
  const {outlines,parts}=drawnSolids(area,area.hidden);
  for(const f of [...outlines.filter(o=>!o.parts),...parts]){
    const parapet=parapetFor(f,area.scale);
    if(parapet)put("parapets",...centreOf(f.rings[0]),{f,parapet},parapet.top);
  }
  for(const r of area.roads){
    if(r.t||r.line.length<2)continue;
    const xs=r.line.map(p=>p[0]),zs=r.line.map(p=>p[1]),pad=r.w;
    const [i0,j0]=tileOf(Math.min(...xs)-pad,Math.min(...zs)-pad),[i1,j1]=tileOf(Math.max(...xs)+pad,Math.max(...zs)+pad);
    for(let i=i0;i<=i1;i++)for(let j=j0;j<=j1;j++)slot(tileKey(i,j)).roads.push(r);
  }
  return byTile;
}

const KERB=0x9d9b95,SOIL=0x3a2e24,EDGING=0x8a8882;

function kerbsInto(T,s,roads,[i,j],scale,only,decked){
  const colour=new T.Color(KERB),half=.08*scale,height=.14*scale,[x0,z0]=[i*TILE,j*TILE];
  const inTile=(x,z)=>x>=x0&&x<x0+TILE&&z>=z0&&z<z0+TILE&&!decked(x,z);
  for(const run of kerbRuns(roads,scale,inTile,only))for(let k=1;k<run.length;k++)beam(s,run[k-1],run[k],half,0,height,colour);
}

const DETAIL_BATCH={roads:6,trees:80,parapets:24};

function batches(list,size){
  const out=[];
  for(let k=0;k<list.length;k+=size)out.push(list.slice(k,k+size));
  return out;
}

function pitsInto(T,s,trees,paved,scale){
  const soil=new T.Color(SOIL),edge=new T.Color(EDGING),rim=.08*scale,low=.03*scale,high=.05*scale;
  for(const t of trees){
    if(!paved(t.x,t.z))continue;
    const [[x0,z0],,[x1,z1]]=treePit(t,scale);
    quad(s,[x0+rim,z0+rim],[x1-rim,z0+rim],[x1-rim,z1-rim],[x0+rim,z1-rim],low,soil);
    quad(s,[x0,z0],[x1,z0],[x1,z0+rim],[x0,z0+rim],high,edge);
    quad(s,[x0,z1-rim],[x1,z1-rim],[x1,z1],[x0,z1],high,edge);
    quad(s,[x0,z0+rim],[x0+rim,z0+rim],[x0+rim,z1-rim],[x0,z1-rim],high,edge);
    quad(s,[x1-rim,z0+rim],[x1,z0+rim],[x1,z1-rim],[x1-rim,z1-rim],high,edge);
  }
}

function parapetInto(T,s,f,{outer,inner,base,top},scale){
  const out=oriented(outer,-1),flip=out!==outer,inn=flip?[...inner].reverse():inner;
  const colour=buildingColour(T,f,scale),before=s.position.length/3;
  walls(s,out,base,top,colour,scale);
  walls(s,[...inn].reverse(),base,top,colour,scale);
  out.forEach((a,k)=>{const n=(k+1)%out.length;quad(s,a,out[n],inn[n],inn[k],top,colour);});
  const [floor,bay,,mark]=facadeOf(f,scale,false,true);
  for(let v=before;v<s.position.length/3;v++){s.facade.push(floor,bay,0,mark);s.top.push(top/scale);}
}

function tileMesh(T,tile,s,material,name){
  if(!s.position.length)return;
  const mesh=new T.Mesh(geometryOf(T,s),material);
  mesh.name=name;
  mesh.receiveShadow=true;
  mesh.userData.role="wall";
  tile.add(mesh);
}

function nearTile(ctx,i,j){
  const {T,group,contents,materials,shape,woodShape,readiness,paved,scale,later}=ctx,key=tileKey(i,j),items=contents.get(key);
  const tile=new T.Group();
  tile.name="City tile "+key;
  tile.userData.tile=[i,j];
  readiness.mark(i,j,true);
  if(items?.trees.length)tile.add(treeMesh(T,items.trees,shape,materials.treeNear,"City trees near "+key));
  if(items?.woods.length)tile.add(treeMesh(T,items.woods,woodShape,materials.treeNear,"City woods near "+key));
  for(const cell of hedgeCells(T,items?.hedges??[],ctx.hedgeShape,materials.hedgeNear,"City hedges near "+key,HEDGE_SWAP_M*scale))tile.add(cell);
  const fixtures=sink(),lamp=new T.Color(LAMP);
  for(const l of items?.lamps??[])lampInto(T,fixtures,l,lamp);
  for(const u of items?.plant??[])plantInto(T,fixtures,u);
  tileMesh(T,tile,fixtures,materials.steel,"City street and roof fixtures "+key);
  const edges=sink(),walls=sink(),roads=items?.roads??[];
  for(const only of batches(roads,DETAIL_BATCH.roads))later(tile,()=>kerbsInto(T,edges,roads,[i,j],scale,only,ctx.decked));
  for(const trees of batches(items?.trees??[],DETAIL_BATCH.trees))later(tile,()=>pitsInto(T,edges,trees,paved,scale));
  later(tile,()=>tileMesh(T,tile,edges,materials.steel,"City kerbs and tree pits "+key));
  for(const list of batches(items?.parapets??[],DETAIL_BATCH.parapets))later(tile,()=>{for(const {f,parapet} of list)parapetInto(T,walls,f,parapet,scale);});
  later(tile,()=>tileMesh(T,tile,walls,materials.solid,"City parapets "+key));
  group.add(tile);
  return tile;
}

export const DETAIL_BUDGET_MS=2;

function detailQueue(stats){
  const jobs=[];
  Object.assign(stats,{detailWork:0,detailSlowest:0,detailJobs:0,detailTotal:0});
  const later=(tile,run)=>jobs.push({tile,run});
  const runJob=({tile,run})=>{
    if(!tile.parent)return;
    const start=performance.now();
    run();
    const cost=performance.now()-start;
    stats.detailSlowest=Math.max(stats.detailSlowest,cost);
    stats.detailTotal+=cost;
    stats.detailJobs++;
  };
  const drain=()=>{
    const start=performance.now();
    while(jobs.length&&performance.now()-start<DETAIL_BUDGET_MS)runJob(jobs.shift());
    stats.detailWork=Math.max(stats.detailWork,performance.now()-start);
    return jobs.length;
  };
  return {later,drain};
}

function disposeTile(tile,readiness){
  readiness.mark(...tile.userData.tile,false);
  tile.traverse(o=>{
    if(!o.isMesh)return;
    if(!shared(o.geometry))o.geometry.dispose();
    if(o.isInstancedMesh)o.dispose();
  });
  tile.removeFromParent();
}

const sharedTextures=new WeakMap();

function texturesFor(T){
  if(!sharedTextures.has(T)){
    const blank=new T.DataTexture(new Uint8Array([255,255,255,255]),1,1,T.RGBAFormat,T.UnsignedByteType);
    blank.needsUpdate=true;
    sharedTextures.set(T,{blank,leaf:leafTexture(T)});
  }
  return sharedTextures.get(T);
}

function cityMaterials(T,readiness,scale){
  const clock={value:0},textures=texturesFor(T);
  const solid=()=>facadeMaterial(T,clock,scale,textures.blank);
  const under=solid();
  under.polygonOffset=true;
  under.polygonOffsetFactor=0;
  under.polygonOffsetUnits=LAYER_UNITS;
  return {land:layerMaterial(T,LAYER.land,{},"paving"),green:layerMaterial(T,LAYER.green,{roughness:.96},"grass"),
    water:waterMaterial(T,clock),surface:layerMaterial(T,LAYER.surface,{},"paving"),ballast:layerMaterial(T,LAYER.ballast,{},"gravel"),
    road:layerMaterial(T,LAYER.road,{roughness:.88},"asphalt"),path:layerMaterial(T,LAYER.path,{},"walk"),rail:layerMaterial(T,LAYER.rail,{roughness:.5,metalness:.4}),
    solid:solid(),under,steel:new T.MeshStandardMaterial({vertexColors:true,roughness:.62,metalness:.35}),earth:new T.MeshStandardMaterial({vertexColors:true,roughness:.95,metalness:0,side:T.DoubleSide}),quay:quayMaterial(T),
    treeFar:treeMaterial(T,false,readiness,textures),treeNear:treeMaterial(T,true,readiness,textures),
    hedgeFar:treeMaterial(T,false,readiness,textures,{swap:HEDGE_SWAP_M*scale,grouped:true}),hedgeNear:treeMaterial(T,true,readiness,textures,{swap:HEDGE_SWAP_M*scale,grouped:true})};
}

function clearanceGrid(site){
  const {heights,tallest}=site.city.world;
  const step=CLEAR_CELL/heights.cell;
  const cols=Math.ceil(heights.cols/step),rows=Math.ceil(heights.rows/step);
  return {x0:heights.x0,z0:heights.z0,cols,rows,step,heights,data:new Float32Array(cols*rows),done:0,ready:0,tallest,top:tallest+CLEAR_PAD};
}

function clearanceSlice(grid){
  const {heights,step,cols,data}=grid,width=heights.cols,source=heights.data;
  const end=Math.min(heights.rows,grid.done+Math.max(1,Math.floor(CLEAR_SLICE/width)));
  for(let r=grid.done;r<end;r++){
    const row=Math.floor(r/step)*cols,base=r*width;
    for(let k=0;k<cols;k++){
      let top=data[row+k];
      for(let c=Math.ceil(k*step),stop=Math.min(width,Math.ceil((k+1)*step));c<stop;c++)if(source[base+c]>top)top=source[base+c];
      data[row+k]=top;
    }
  }
  grid.done=end;
  grid.ready=end===heights.rows?grid.rows:Math.floor(end/step);
}

const clearances=new WeakMap();

export function cityClearance(site,position,points=[]){
  if(!clearances.has(site.city))clearances.set(site.city,clearanceGrid(site));
  const grid=clearances.get(site.city);
  if(grid.ready<grid.rows)clearanceSlice(grid);
  const {x0,z0,cols,rows,data,top,ready,tallest}=grid;
  const c=Math.floor((position.x-x0)/CLEAR_CELL),r=Math.floor((position.z-z0)/CLEAR_CELL);
  let best=Math.max(0,position.y-CLEAR_PAD);
  for(let j=Math.max(0,r-CLEAR_REACH);j<=Math.min(rows-1,r+CLEAR_REACH);j++){
    for(let i=Math.max(0,c-CLEAR_REACH);i<=Math.min(cols-1,c+CLEAR_REACH);i++){
      const bx=x0+i*CLEAR_CELL,bz=z0+j*CLEAR_CELL,roof=j<ready?data[j*cols+i]:tallest;
      const dx=Math.max(bx-position.x,0,position.x-bx-CLEAR_CELL),dz=Math.max(bz-position.z,0,position.z-bz-CLEAR_CELL);
      best=Math.min(best,Math.hypot(dx,Math.max(0,position.y-roof-CLEAR_PAD),dz));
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
  const materials=cityMaterials(T,readiness,area.scale);
  let released=false;
  materialSlots(T).then(slots=>{
    if(released)return;
    for(const m of Object.values(materials))m.userData.useSlots?.(slots);
  });
  const started=performance.now();
  const tone=groundLayers(T,group,area,materials);
  if(tone)root.userData.groundTone=tone;
  root.userData.waterTone=new T.Color(WATER).toArray();
  const triangles=buildingMeshes(T,group,area,area.hidden,materials,(f,x,z)=>lookupOf(site).card(f,x,z));
  const landmarks=drawLandmarks(T,group,site);
  elevated(T,group,area,materials.steel);
  embankments(T,group,area,materials.earth);
  const farTree=farTreeGeometry(T),farWood=farTreeGeometry(T,FAR_WOOD);
  farTrees(T,group,area.trees,farTree,materials.treeFar,"City trees far");
  farTrees(T,group,area.world.woods,farWood,materials.treeFar,"City woods far");
  const hedges=hedgeTiers(T,area.rows??[],area.scale),hedgeShape=nearTreeGeometry(T,HEDGE),farHedge=farHedgeGeometry(T,hedgeShape,texturesFor(T).leaf);
  farHedges(T,group,hedges.boxes,farHedge,materials.hedgeFar,"City hedges far");
  const near=new T.Group(),contents=tileContents(site,hedges.pieces),shape=nearTreeGeometry(T),woodShape=nearTreeGeometry(T,WOOD_TREE);
  near.name="Mapped city near tiles";
  group.add(near);
  const lookup=lookupOf(site),paved=(x,z)=>lookup.groundAt(x,z)==="paved";
  const ctx={T,group:near,contents,materials,shape,woodShape,hedgeShape,readiness,paved,scale:area.scale,later:null,decked:onDeck(area)};
  const manager=tileManager({extent:area.extent,top:(i,j)=>contents.get(tileKey(i,j))?.top??0,
    build:(i,j)=>nearTile(ctx,i,j),dispose:tile=>disposeTile(tile,readiness)});
  const details=detailQueue(manager.stats);
  ctx.later=details.later;
  scenes.set(site.city,{stats:manager.stats,focus:points=>manager.focus(points)+details.drain(),landmarks:landmarks.ready});
  group.userData.summary={buildingTriangles:triangles,meshes:group.children.length,ms:Math.round(performance.now()-started)};
  return ()=>{
    released=true;
    landmarks.release();
    manager.release();
    scenes.delete(site.city);
    group.traverse(o=>{
      if(!o.isMesh)return;
      if(!shared(o.geometry))o.geometry.dispose();
      if(o.isInstancedMesh)o.dispose();
    });
    for(const m of Object.values(materials))m.dispose();
    for(const geometry of [farTree,farWood,farHedge,shape,woodShape,hedgeShape])geometry.dispose();
    readiness.texture.dispose();
    root.remove(group);
  };
}

const modelFiles=new Map();

function modelData(file){
  if(!modelFiles.has(file))modelFiles.set(file,fetch("/models/"+file).then(r=>{
    if(!r.ok)throw Error("Missing model "+file);
    return r.json();
  }).catch(error=>{modelFiles.delete(file);throw error;}));
  return modelFiles.get(file);
}

function drawLandmarks(T,group,site){
  const placed=site.city.placed,files=[...new Set(placed.flatMap(p=>[p,...p.dress]).flatMap(m=>[m.files.near,m.files.far]).filter(Boolean))];
  let released=false,undo=()=>{};
  const ready=Promise.all(files.map(file=>modelData(file).then(data=>[file,data],()=>[file,null]))).then(found=>{
    if(released)return 0;
    const kit=modelKit(T,new Map(found.filter(([,data])=>data))),holder=new T.Group();
    holder.name="City landmarks";
    const shown=placed.map(p=>landmarkGroup(T,p,kit,site)).filter(Boolean);
    for(const g of shown)holder.add(g);
    group.add(holder);
    undo=()=>{holder.removeFromParent();kit.dispose();};
    return shown.length;
  });
  return {ready,release:()=>{released=true;undo();}};
}

function modelKit(T,data){
  const made=new Map(),instanced=[];
  const get=file=>{
    if(!made.has(file))made.set(file,{geometry:modelGeometry(T,data.get(file)),materials:data.get(file).parts.map(partMaterial(T))});
    return made.get(file);
  };
  return {has:file=>data.has(file),get,instanced,dispose(){
    for(const mesh of instanced)mesh.dispose();
    for(const {geometry,materials} of made.values()){geometry.dispose();for(const m of materials)m.dispose();}
    made.clear();
  }};
}

function partMaterial(T){
  return p=>{
    const m=new T.MeshStandardMaterial({vertexColors:true,roughness:p.roughness,metalness:p.metalness});
    m.userData.family=p.material;
    if(p.emissive){m.emissive.set(p.emissive);m.emissiveIntensity=.9;}
    if(p.opacity<1){m.transparent=true;m.opacity=p.opacity;m.depthWrite=false;}
    return m;
  };
}

function landmarkGroup(T,p,kit,site){
  const pieces=[p,...p.dress];
  if(!pieces.every(m=>kit.has(m.files.near)))return null;
  const g=new T.Group(),area=site.city,building=area.buildings.find(b=>b.id===p.building);
  g.name="Landmark "+p.name;
  g.position.set(p.x,p.y,p.z);
  g.rotation.y=p.yaw;
  g.scale.setScalar(area.scale);
  const pick=building?hit=>lookupOf(site).card(building,hit.point.x,hit.point.z):null;
  g.add(landmarkLevels(T,kit,p,[0,0,0],null,p.far,pick));
  for(const d of p.dress)g.add(landmarkLevels(T,kit,d,d.offset,d.ring,p.far,pick));
  return g;
}

function landmarkLevels(T,kit,item,offset,ring,far,pick){
  const lod=new T.LOD();
  lod.name="Landmark part "+item.model;
  lod.position.set(...offset);
  lod.addLevel(landmarkMesh(T,kit,item.files.near,ring,item.model+" near",pick),0);
  if(item.files.far&&kit.has(item.files.far))lod.addLevel(landmarkMesh(T,kit,item.files.far,ring,item.model+" far",pick),far);
  return lod;
}

function landmarkMesh(T,kit,file,ring,name,pick){
  const {geometry,materials}=kit.get(file);
  const mesh=ring?new T.InstancedMesh(geometry,materials,ring.count):new T.Mesh(geometry,materials);
  mesh.name="Landmark "+name;
  mesh.receiveShadow=true;
  if(pick)mesh.userData.pick=pick;
  if(!ring)return mesh;
  const at=new T.Matrix4();
  for(let k=0;k<ring.count;k++){
    const a=2*Math.PI*k/ring.count;
    mesh.setMatrixAt(k,at.makeTranslation(0,ring.radius*Math.sin(a),ring.radius*Math.cos(a)));
  }
  mesh.instanceMatrix.needsUpdate=true;
  kit.instanced.push(mesh);
  return mesh;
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
