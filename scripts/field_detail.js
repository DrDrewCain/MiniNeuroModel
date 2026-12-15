import {cityTraffic,onStreet,stepTraffic,signalLight,floorTraffic,stepFloor,floorFixtures,fieldRows,waterLoops,
  packagesFor} from "./flight.js";
import {skyUniforms,SKY_COLOURS} from "./sky.js";

const glslColour=rgb=>"vec3("+rgb.map(v=>v.toFixed(3)).join(",")+")";
const cssColour=(rgb,alpha)=>"rgba("+rgb.map(v=>Math.round(255*(v<=.0031308?v*12.92:1.055*v**(1/2.4)-.055))).join(",")+","+alpha+")";

export function lampPosts({district,boxes},spacing=7.5){
  const roads=district.roads,posts=[];
  const clear=(x,z)=>!boxes.some(([bx,bz,w,d])=>Math.abs(bx-x)<w/2+.2&&Math.abs(bz-z)<d/2+.2)&&
    !roads.some(([w,line])=>line.some((a,i)=>i>0&&segmentDistance(x,z,line[i-1],a)<w/2+.15));
  for(const [w,line] of roads){
    if(w<2)continue;
    for(let i=1;i<line.length;i++){
      const [x0,z0]=line[i-1],[x1,z1]=line[i],length=Math.hypot(x1-x0,z1-z0);
      if(length<1)continue;
      const ux=(x1-x0)/length,uz=(z1-z0)/length,reach=w/2+.45;
      for(let t=spacing/2;t<length;t+=spacing)for(const side of [-1,1]){
        const x=x0+ux*t-uz*side*reach,z=z0+uz*t+ux*side*reach;
        if(clear(x,z))posts.push([x,z]);
      }
    }
  }
  return posts;
}

function segmentDistance(x,z,[ax,az],[bx,bz]){
  const dx=bx-ax,dz=bz-az,length=dx*dx+dz*dz;
  const t=length?Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/length)):0;
  return Math.hypot(x-ax-t*dx,z-az-t*dz);
}

function meanTone(canvas){
  const sample=document.createElement("canvas");
  sample.width=sample.height=96;
  const c=sample.getContext("2d");
  c.imageSmoothingQuality="high";
  c.drawImage(canvas,0,0,96,96);
  const data=c.getImageData(0,0,96,96).data,linear=v=>((v/255+.055)/1.055)**2.4,sum=[0,0,0];
  for(let k=0;k<data.length;k+=4)for(let i=0;i<3;i++)sum[i]+=linear(data[k+i]);
  return sum.map(v=>v/(data.length/4));
}

function lampPools(T,site,width,depth){
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=1024;
  const c=canvas.getContext("2d");
  c.fillStyle="#000";c.fillRect(0,0,1024,1024);
  c.scale(1024/width,1024/depth);
  c.translate(width/2,depth/2);
  lampPosts(site).forEach(([x,z],i)=>{
    const tone=i%5===0?SKY_COLOURS.lampWhite:SKY_COLOURS.lampSodium;
    const pool=c.createRadialGradient(x,z,0,x,z,2.3);
    pool.addColorStop(0,cssColour(tone,.95));pool.addColorStop(.35,cssColour(tone,.42));pool.addColorStop(1,cssColour(tone,0));
    c.fillStyle=pool;c.fillRect(x-2.3,z-2.3,4.6,4.6);
  });
  const map=new T.CanvasTexture(canvas);
  map.colorSpace=T.SRGBColorSpace;
  return map;
}

export const CAR=[0xf2b631,0xf1efe6,0xd9412e,0x2a3f6e,0xa7adb2,0x2b2f33,0x3d6b3a,0xe07a2c];
export const CLOTHES=[0x2a3f6e,0xd9412e,0xf1efe6,0x3b4a5c,0x8a5a3c,0xc9a227,0x5a6e3a,0x7b2d26];
export const LIGHT={red:0xff3b2a,amber:0xffa830,green:0x56e04a,off:0x2a1c18};
const TOTE=[0x2a3f6e,0xa7adb2,0xe0b23a,0xd9412e,0x3d6b3a];
export const paints=[...new Set([...CAR,...CLOTHES,...Object.values(LIGHT),...TOTE])];

// Inventory semantics come from authored parts. Never infer an item's contents
// or a parcel ID from a mesh name, a paint colour, or the requested target.
const stock = {
  metal:"metal",paint:"painted metal",galvanised:"galvanised steel",wood:"wood",rubber:"rubber",
  plastic:"plastic",cardboard:"cardboard",fabric:"fabric",glass:"glass",masonry:"masonry",
  concrete:"concrete",foliage:"foliage"
};
const natural = {
  field_stone:["stone"],field_stump:["wood"],field_pine:["wood","foliage"],field_aspen:["wood","foliage"],
  desert_agave:["vegetation"],sandstone_ledge:["sandstone"],hay_bale:["straw","twine"],
  fan_palm:["wood","foliage"],saguaro:["vegetation"],mesa:["sandstone"],earth_hollow:["soil"],
  silk_web:["silk","wood"],orb_weaver:["wildlife"],violet_caps:["fungi"],
  solar_array:["solar glass","metal"],camp_tent:["fabric","frame"]
};
export function materialTags(name,parts){
  if(Object.hasOwn(natural,name))return natural[name].slice();
  const tags=new Set();
  for(const part of parts){
    if(part.name==="clear")tags.add(/wrapped|pallet|crate|rack/.test(name)?"stretch film":"clear panel");
    else if(Object.hasOwn(stock,part.name))tags.add(stock[part.name]);
  }
  return [...tags].sort();
}

export function inventoryFor(site,placements,data){
  return site.boxes.map((box,i)=>{
    const models=[...new Set(placements[i].map(p=>p.name).filter(name=>data.has(name)))];
    const materials=[...new Set(models.flatMap(name=>materialTags(name,data.get(name).parts)))];
    const label=site.tags[i].replaceAll("_"," ");
    return {id:site.kind+"-"+site.seed+"-"+site.size+"-"+(i+1),label,models,materials,
      source:materials.length?"Blender parts":"Unclassified",box};
  });
}

// Draw the street network once per district. Projected geometry and shadow
// footprints use the same X/Z transform as the Blender instances.
function cityGround(T,root,site,rng){
  const {width,depth,roads,water,parks}=site.district;
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=3072;
  const c=canvas.getContext("2d"),rnd=rng(site.seed^112505);
  c.scale(canvas.width/width,canvas.height/depth);
  c.translate(width/2,depth/2);
  c.fillStyle="#bbb7a8";c.fillRect(-width/2,-depth/2,width,depth);
  for(let x=-width/2;x<width/2;x+=3)for(let z=-depth/2;z<depth/2;z+=3){
    c.fillStyle=["#c1beaf","#c6c1b4","#bdbba9","#cccabb"][Math.floor(rnd()*4)];
    c.fillRect(x,z,2.96,2.96);
  }
  function trace(line){
    c.beginPath();
    for(const [x,z] of line)c.lineTo(x,z);
  }
  for(const park of parks){
    c.fillStyle="#749959";trace(park);c.fill();
    c.lineWidth=.16;c.strokeStyle="#ddd5b9";c.stroke();
  }
  if(water.length){
    trace(water);c.fillStyle="#30898c";c.fill();
    c.lineWidth=1.3;c.strokeStyle="#e6d9bd";c.stroke();
    c.lineWidth=.45;c.strokeStyle="#665f4b";c.stroke();
    c.save();c.clip();
    c.fillStyle="#9ee1df55";
    for(let i=0;i<1800;i++)c.fillRect((rnd()-.5)*width,-depth/2+28*rnd(),rnd()*1.35,.055);
    c.restore();
  }
  c.lineCap="round";c.lineJoin="round";
  for(const [extra,tone] of [[1.65,"#d9d3c6"],[.34,"#9a958b"],[.17,"#ede3ce"],[0,"#424b54"]]){
    for(const [w,line] of roads){
      trace(line);c.strokeStyle=w<2&&!extra?"#838685":tone;c.lineWidth=w+extra;c.stroke();
    }
  }
  c.lineCap="butt";
  for(const [w,line] of roads){
    if(w<2.3)continue;
    trace(line);c.setLineDash([1,.72]);c.lineWidth=.098;c.strokeStyle="#f3ce76";c.stroke();
    c.setLineDash([]);
    for(const side of [-1,1]){
      c.save();
      const [x,z]=line[0],[a,b]=line.at(-1),angle=Math.atan2(b-z,a-x);
      c.translate(-Math.sin(angle)*side*(w/2-.17),Math.cos(angle)*side*(w/2-.17));
      trace(line);c.lineWidth=.065;c.strokeStyle="#fff7deaa";c.stroke();c.restore();
    }
  }
  function crossing(x,z,angle,w){
    c.save();c.translate(x,z);c.rotate(angle);
    c.fillStyle="#fff8e0ce";
    for(let p=-w/2+.24;p<w/2-.2;p+=.39)c.fillRect(-.44,p,.88,.22);
    c.restore();
  }
  if(site.district.mapped){
    for(const [w,line] of roads){
      if(w<3)continue;
      const [x,z]=line[0],[a,b]=line[1];
      if(Math.hypot(x-a,z-b)<6)continue;
      const angle=Math.atan2(b-z,a-x);
      crossing(x+Math.cos(angle)*2.7,z+Math.sin(angle)*2.7,angle,w);
    }
  }else{
    for(const [w,[[x,z],[a,b]]] of roads)if(x===a){
      for(const [v,[[u,y],[p,q]]] of roads)if(y===q){
        c.fillStyle="#424b54";c.fillRect(x-w/2-.22,y-v/2-.22,w+.44,v+.44);
        for(const side of [-1,1]){
          crossing(x+side*(w/2+.8),y,0,v);
          crossing(x,y+side*(v/2+.8),Math.PI/2,w);
        }
      }
    }
  }
  for(const [x,z,w,d,h] of site.boxes){
    const length=Math.min(9,h*.48);
    c.fillStyle="#19253550";
    trace([[x+w/2,z-d/2],[x+w/2+length,z-d/2-length*.78],
      [x-w/2+length,z-d/2-length*.78],[x-w/2,z-d/2],
      [x-w/2,z+d/2],[x+w/2,z+d/2],[x+w/2+length,z+d/2-length*.78],
      [x+w/2+length,z-d/2-length*.78]]);
    c.fill();
    c.save();c.translate(x,z);c.scale(w+.45,d+.45);
    const shade=c.createRadialGradient(0,0,0,0,0,.81);
    shade.addColorStop(0,"#142022b0");shade.addColorStop(.56,"#1420227a");shade.addColorStop(1,"#14202200");
    c.fillStyle=shade;c.fillRect(-1,-1,2,2);c.restore();
  }
  root.userData.groundTone=meanTone(canvas);
  const map=new T.CanvasTexture(canvas);
  map.colorSpace=T.SRGBColorSpace;map.anisotropy=8;
  const pools=lampPools(T,site,width,depth);
  const ground=new T.Mesh(new T.PlaneGeometry(width,depth),new T.MeshStandardMaterial({map,roughness:.95,emissive:0xffffff,emissiveMap:pools}));
  ground.material.userData.nightGlow=true;
  ground.rotation.x=-Math.PI/2;ground.position.y=-.008;
  ground.receiveShadow=true;ground.userData.role="floor";root.add(ground);
  root.userData.releaseField=()=>{
    map.dispose();pools.dispose();ground.geometry.dispose();ground.material.dispose();root.remove(ground);
  };
}

// Bake a repeatable albedo map on the horizontal plane. Detail is sampled in
// local metres so it stays anchored during orbit, zoom and changing sunlight.
export function groundDetail(T,root,terrain,site,rng){
  if(site.district)return cityGround(T,root,site,rng);
  const lake=site.kind==="synevyr",magic=site.kind==="spider",coast=site.kind==="coast";
  const desert=site.kind==="canyon",farm=site.kind==="fields";
  const river=["camp","valley"].includes(site.kind);
  // Compute a single UV frame for the whole authored mesh, including the
  // outer ridges. The final texel must never be smeared across the apron.
  const geometry=terrain.geometry.clone();
  geometry.computeBoundingBox();
  const {min,max}=geometry.boundingBox;
  const spanX=max.x-min.x,spanZ=max.z-min.z;
  const {width,depth,islands}=site.biome;
  const n=2048,c=document.createElement("canvas");
  c.width=c.height=n;
  const ctx=c.getContext("2d",{alpha:false});
  ctx.fillStyle="#e6ebed";ctx.fillRect(0,0,n,n);
  const rnd=rng(site.seed^94012);
  const sx=n/spanX,sz=n/spanZ;
  ctx.setTransform(sx,0,0,sz,-min.x*sx,-min.z*sz);
  function fleck(x,z,r,hue,ratio){
    ctx.fillStyle=hue;
    ctx.beginPath();ctx.ellipse(x,z,r,r*ratio,rnd()*3,0,Math.PI*2);ctx.fill();
  }
  for(let i=0;i<7100;i++){
    const x=min.x+rnd()*spanX,z=min.z+rnd()*spanZ;
    fleck(x,z,.08+rnd()**3*1.36,i%2?"#54402e19":"#fffffa37",.18+rnd()*.55);
  }
  if(desert){
    // Wind ripples follow the same bends as the sandstone track.
    for(let i=0;i<1350;i++){
      const x=(rnd()-.5)*width,z=(rnd()-.5)*depth;
      ctx.save();ctx.translate(x,z);ctx.rotate(.36*Math.sin(z*.38)+.15*Math.cos(x*.7));
      for(let j=0;j<5;j++){
        ctx.beginPath();ctx.moveTo(-.75,j*.145);ctx.quadraticCurveTo(0,j*.145-.18,.48+rnd()*.6,j*.145);
        ctx.strokeStyle=j%2?"#6c432a26":"#fff4c959";ctx.lineWidth=.046;ctx.stroke();
      }
      ctx.restore();
    }
  }
  const blades=[],colors=[];
  function blade(x,z,h,r,angle,color){
    const dx=Math.cos(angle)*r,dz=Math.sin(angle)*r;
    blades.push(x-dx,-.064,z-dz,x+dx,-.064,z+dz,x+.034,h,z+.02);
    colors.push(color.r*.54,color.g*.54,color.b*.54,color.r*.54,color.g*.54,color.b*.54,color.r,color.g,color.b);
  }
  const palette=(desert?["#de953e","#e6bc71","#a67437"]:magic?["#547ccc","#984ecc","#70dfcf"]:
    farm?["#e8b651","#cd9643","#e8d780"]:["#87bb4b","#adc862","#5a9146"]).map(c=>new T.Color(c));
  for(let i=0;i<9800;i++){
    const x=(rnd()-.5)*width,z=(rnd()-.5)*depth;
    const riverX=1.65*Math.sin(-z*.39)+.8*Math.cos(z*.55);
    const wet=(river&&Math.abs(x-riverX)<2.35)||(coast&&!islands.some(([cx,cz,rx,rz])=>Math.hypot((x-cx)/rx,(z-cz)/rz)<.74))||(lake&&Math.max(Math.abs(x),Math.abs(z))<9.4);
    if(wet)continue;
    const bare=(farm||magic)?Math.abs(x)<1.9:desert&&Math.abs(x+1.2*Math.sin(z*.43)-.56*Math.cos(z*.67)+2.45*Math.sin(z*.15))<1.55;
    const hue=palette[i%palette.length];
    for(let j=0;j<5;j++){
      const px=x+(rnd()-.5)*.42,pz=z+(rnd()-.5)*.42;
      fleck(px,pz,.024+rnd()*.062,j%3?"#4e441e42":"#fffdcc72",.52);
      if(!bare&&j<3&&(!desert||i%6===0))blade(px,pz,.046+rnd()*.15,.026,rnd()*6.28,hue);
    }
    if(i%6===0&&!bare&&!desert){
      const petal=new T.Color(magic?"#c388ff":i%2?"#ffcc5f":"#fffce2");
      blade(x,z,.18,.048,2,petal);
    }
  }
  for(const [x,z,w,d,h] of site.boxes){
    ctx.save();ctx.translate(x/site.scale,z/site.scale);
    // Preserve grounding when a prop falls outside the live shadow window.
    ctx.save();ctx.rotate(-.54);
    const reach=.54*h/site.scale;
    ctx.fillStyle="#20112138";ctx.beginPath();
    ctx.ellipse(reach/2,0,(reach+.88*w/site.scale)/2,.42*d/site.scale,0,0,Math.PI*2);ctx.fill();ctx.restore();
    ctx.scale((w+.65)/site.scale,(d+.65)/site.scale);
    const contact=ctx.createRadialGradient(0,0,0,0,0,.71);
    contact.addColorStop(0,"#13211ecd");contact.addColorStop(.56,"#14221a56");contact.addColorStop(1,"#0b203000");
    ctx.fillStyle=contact;ctx.fillRect(-1,-1,2,2);ctx.restore();
  }
  const tex=new T.CanvasTexture(c);
  tex.anisotropy=8;
  const coords=geometry.attributes.position,uv=[];
  for(let i=0;i<coords.count;i++)uv.push((coords.getX(i)-min.x)/spanX,(max.z-coords.getZ(i))/spanZ);
  geometry.setAttribute("uv",new T.Float32BufferAttribute(uv,2));
  const materials=terrain.materials.map(source=>{
    const mat=source.clone();
    mat.map=tex;
    mat.color.setScalar(magic?1.08:1.30);
    return mat;
  });
  const ground=new T.Mesh(geometry,materials);
  ground.scale.set(site.scale,1,site.scale);
  ground.receiveShadow=true;
  ground.userData.role="floor";root.add(ground);
  const grass=new T.BufferGeometry();
  grass.setAttribute("position",new T.Float32BufferAttribute(blades,3));
  grass.setAttribute("color",new T.Float32BufferAttribute(colors,3));
  if(blades.length)grass.computeVertexNormals();
  const grassMat=new T.MeshStandardMaterial({vertexColors:true,side:T.DoubleSide,roughness:1});
  const cover=new T.Mesh(grass,grassMat);
  cover.scale.copy(ground.scale);cover.receiveShadow=true;root.add(cover);
  root.userData.releaseField=()=>{
    tex.dispose();geometry.dispose();materials.forEach(m=>m.dispose());grass.dispose();grassMat.dispose();
    root.remove(cover,ground);
  };
}

const WINDOW_LIGHT=`
      float skyBig = step(1.5,skyWindow);
      vec2 skyCell = skyBig*floor(vec2(skyLocal.y/.74,(skyLocal.x+skyLocal.z)/.62));
      float skyRoll = fract(sin(dot(vec4(fract(skyWindow)*97.13,skyCell,skyOrigin.x*.0731+skyOrigin.y*.1173),vec4(12.9898,78.233,37.719,4.581)))*43758.5453);
      float skyHouse = fract(sin(dot(skyOrigin,vec2(3.17,7.41)))*43758.5453);
      float skyFlick = fract(sin(skyRoll*311.7+floor(fieldTime/43.+skyRoll*11.)*17.13)*43758.5453);
      float skyLit = step(skyFlick,skyNight*(.2+.55*skyHouse))*smoothstep(0.,.35,skyNight);
      vec3 skyTone = skyRoll<.5?${glslColour(SKY_COLOURS.windowWarm)}:skyRoll<.84?${glslColour(SKY_COLOURS.windowOffice)}:${glslColour(SKY_COLOURS.windowCool)};
      totalEmissiveRadiance += skyTone*skyLit*(.8+.5*skyFlick);
`;

function movingLight(material,clock,water=false,grass=false,windows=false){
  const glow=Boolean(material.userData.nightGlow);
  material.customProgramCacheKey=()=>"field-light-"+water+"-"+grass+"-"+windows+"-"+glow;
  material.onBeforeCompile=program=>{
    program.uniforms.fieldTime=clock;
    Object.assign(program.uniforms,skyUniforms);
    const shared="uniform float fieldTime; uniform float skyCloud; uniform float skyNight; uniform float skyWet; uniform float skySnow; uniform vec2 skyWind; uniform vec2 skyDrift; varying vec3 fieldPoint;\n"+
      (windows?"varying float skyWindow; varying vec3 skyLocal; varying vec2 skyOrigin;\n":"");
    program.vertexShader=shared+(windows?"attribute float windowId;\n":"")+program.vertexShader.replace("#include <begin_vertex>",`
      #include <begin_vertex>
      ${windows?`skyWindow = windowId;
      skyLocal = position;
      #ifdef USE_INSTANCING
        skyOrigin = (modelMatrix*instanceMatrix[3]).xz;
      #else
        skyOrigin = modelMatrix[3].xz;
      #endif`:""}
      vec4 localPoint = vec4(transformed,1.);
      #ifdef USE_INSTANCING
        localPoint = instanceMatrix * localPoint;
      #endif
      fieldPoint = (modelMatrix*localPoint).xyz;
      ${grass?`float windSpeed = length(skyWind);
      vec2 windWay = windSpeed > .001 ? skyWind/windSpeed : vec2(.87,.49);
      float wind = sin(dot(fieldPoint.xz,windWay)-fieldTime*(2.2+windSpeed));
      transformed.xz += windWay*max(0.,position.y)*min(.9,.2+.26*windSpeed)*(wind+.33*sin(position.z*2.-fieldTime*5.));`:""}
    `);
    program.fragmentShader=shared+program.fragmentShader.replace("#include <color_fragment>",`
      #include <color_fragment>
      vec2 p = fieldPoint.xz;
      vec2 q = (p - 3.*skyDrift)*.20;
      float cover = sin(q.x+.75*cos(q.y*1.4))+.55*cos(q.y-.6*sin(2.*q.x))+.27*sin(dot(q,vec2(1.4,2.6)));
      float cloudEdge = mix(1.9,-1.7,skyCloud);
      diffuseColor.rgb *= 1.02-.3*smoothstep(cloudEdge-.35,cloudEdge+.35,cover)*(1.-skyNight)*(1.-smoothstep(.8,1.,skyCloud));
      ${water?`if (vColor.b>vColor.r*1.35 && vColor.g>vColor.r*1.3) {
        float wave = sin(p.y*6.+fieldTime*2.3+1.8*sin(p.x*.71+fieldTime*.85));
        float ripple = sin(p.x*3.3+p.y*10.-fieldTime*3.+wave*1.55);
        diffuseColor.rgb *= .99+.085*wave;
        diffuseColor.rgb += vec3(.44,.61,.64)*smoothstep(1.45,2.,wave+ripple);
      }`:""}
    `).replace("#include <normal_fragment_maps>",`
      #include <normal_fragment_maps>
      float skyUp = smoothstep(.55,.92,dot(normal,normalize((viewMatrix*vec4(0.,1.,0.,0.)).xyz)));
      float skyPuddle = skyWet*skyUp*(1.-skySnow);
      diffuseColor.rgb *= 1.-.38*skyPuddle;
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.86,.89,.93),skySnow*skyUp);
      #ifdef STANDARD
        roughnessFactor = mix(roughnessFactor,.22,skyPuddle);
      #endif
    `).replace("#include <emissivemap_fragment>",`
      #include <emissivemap_fragment>
      ${glow?"totalEmissiveRadiance *= .85*smoothstep(.05,.6,skyNight);":""}
      ${windows?WINDOW_LIGHT:""}
    `);
  };
}

function windowIds(T,geometry,groups){
  const position=geometry.getAttribute("position"),index=geometry.getIndex(),ids=new Float32Array(position.count);
  const parent=Int32Array.from({length:position.count},(_,i)=>i);
  const root=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;};
  const glassVertices=new Set();
  for(const {start,count} of groups)for(let k=start;k<start+count;k+=3){
    const a=root(index.getX(k));
    for(const j of [0,1,2]){
      const v=index.getX(k+j);glassVertices.add(v);
      const b=root(v);if(b!==a)parent[b]=a;
    }
  }
  const extent=new Map();
  for(const v of glassVertices){
    const r=root(v),e=extent.get(r)??[Infinity,-Infinity,Infinity,-Infinity];
    const y=position.getY(v),u=position.getX(v)+position.getZ(v);
    extent.set(r,[Math.min(e[0],y),Math.max(e[1],y),Math.min(e[2],u),Math.max(e[3],u)]);
  }
  for(const v of glassVertices){
    const r=root(v),[y0,y1,u0,u1]=extent.get(r);
    ids[v]=(Math.imul(r+1,2654435761)>>>0)/4294967296+(y1-y0>1.6||u1-u0>2.6?2:0);
  }
  geometry.setAttribute("windowId",new T.BufferAttribute(ids,1));
}

function glassGroups(mesh){
  return mesh.geometry.groups.filter(g=>mesh.material[g.materialIndex]?.userData.family==="glass");
}

export const LAMP_BAND=Object.freeze({rise:Object.freeze([.42,.52]),fall:Object.freeze([.88,.98]),side:Object.freeze([.3,.45]),facing:Object.freeze([.6,.85])});
export const LAMP=Object.freeze({none:0,head:1,tail:2});

export function lampOf(r,g,b){
  if(r>.9&&g>.6&&b<.8*g)return LAMP.head;
  if(r>.3&&g<.2*r&&b<.2*r)return LAMP.tail;
  return LAMP.none;
}

export function lampKinds(geometry,materials){
  const color=geometry.getAttribute("color"),index=geometry.getIndex(),kinds=new Float32Array(color?.count??0);
  if(!color||!index)return kinds;
  for(const group of geometry.groups){
    if(materials?.[group.materialIndex]?.userData.family!=="glass")continue;
    for(let k=group.start;k<group.start+group.count;k++){const v=index.getX(k);kinds[v]=lampOf(color.getX(v),color.getY(v),color.getZ(v));}
  }
  return kinds;
}

const smooth=([a,b],x)=>{const t=Math.min(1,Math.max(0,(x-a)/(b-a)));return t*t*(3-2*t);};

export function lampGlow(kind,y,z,facing){
  const band=smooth(LAMP_BAND.rise,y)*(1-smooth(LAMP_BAND.fall,y))*smooth(LAMP_BAND.side,Math.abs(z));
  return {head:kind===LAMP.head?band*smooth(LAMP_BAND.facing,facing):0,tail:kind===LAMP.tail?band*smooth(LAMP_BAND.facing,-facing):0};
}

export const LIGHT_KIND=Object.freeze({...LAMP,marker:3,window:4});

export function lightKinds(geometry,materials){
  const color=geometry.getAttribute("color"),index=geometry.getIndex(),kinds=new Float32Array(color?.count??0);
  if(!color||!index)return kinds;
  for(const group of geometry.groups){
    const family=materials?.[group.materialIndex]?.userData.family;
    if(family!=="glass"&&family!=="emissive")continue;
    for(let k=group.start;k<group.start+group.count;k++){
      const v=index.getX(k),r=color.getX(v),g=color.getY(v),b=color.getZ(v),lamp=lampOf(r,g,b);
      kinds[v]=lamp!==LAMP.none?lamp:family==="glass"&&Math.max(r,g,b)<.5?LIGHT_KIND.window:LIGHT_KIND.marker;
    }
  }
  return kinds;
}

export function lightGlow(kind,along,[lead,last],ends){
  const front=along>=0?1:0,leading=ends?lead*front:1,trailing=ends?last*(1-front):1;
  return {window:kind===LIGHT_KIND.window?1:0,head:kind===LIGHT_KIND.head?leading:0,tail:kind===LIGHT_KIND.tail?trailing:0,marker:kind===LIGHT_KIND.marker?leading:0};
}

const glslKind=kind=>"(1.-step(.5,abs(lightKind-"+kind.toFixed(1)+")))";
const movingLights=({forward,ends})=>`
      #include <emissivemap_fragment>
      float skyLampsOn = max(smoothstep(.1,.6,skyNight),clamp((skyFog-.05)*4.,0.,.8));
      float lightFront = step(0.,dot(lightLocal,vec3(${forward.map(v=>v.toFixed(1)).join(",")})));
      float lightLead = ${ends?"lightEnds.x*lightFront":"1."},lightLast = ${ends?"lightEnds.y*(1.-lightFront)":"1."};
      totalEmissiveRadiance += (${glslColour(SKY_COLOURS.windowOffice)}*.55*${glslKind(LIGHT_KIND.window)} + ${glslColour(SKY_COLOURS.headlight)}*1.7*${glslKind(LIGHT_KIND.head)}*lightLead + ${glslColour(SKY_COLOURS.taillight)}*1.4*${glslKind(LIGHT_KIND.tail)}*lightLast + vColor.rgb*1.6*${glslKind(LIGHT_KIND.marker)}*lightLead)*skyLampsOn;
`;

const glslPair=([a,b])=>a.toFixed(3)+","+b.toFixed(3);
const VEHICLE_LAMPS=`
      #include <emissivemap_fragment>
      float skyBand = smoothstep(${glslPair(LAMP_BAND.rise)},skyLocal.y)*(1.-smoothstep(${glslPair(LAMP_BAND.fall)},skyLocal.y))*smoothstep(${glslPair(LAMP_BAND.side)},abs(skyLocal.z));
      float skyLampsOn = max(smoothstep(.1,.6,skyNight),clamp((skyFog-.05)*4.,0.,.8));
      float skyHead = 1.-step(.5,abs(skyLamp-${LAMP.head.toFixed(1)})),skyTail = 1.-step(.5,abs(skyLamp-${LAMP.tail.toFixed(1)}));
      totalEmissiveRadiance += (${glslColour(SKY_COLOURS.headlight)}*1.7*smoothstep(${glslPair(LAMP_BAND.facing)},skyFacing)*skyHead + ${glslColour(SKY_COLOURS.taillight)}*1.4*smoothstep(${glslPair(LAMP_BAND.facing)},-skyFacing)*skyTail)*skyBand*skyLampsOn;
`;

export function actorMaterial(T,{basic=false,opacity=1,walk=null,lamps=false,lights=null}={}){
  const material=basic?new T.MeshBasicMaterial({vertexColors:true})
    :new T.MeshStandardMaterial({vertexColors:true,roughness:.58,metalness:.08});
  if(opacity<1){material.transparent=true;material.opacity=opacity;material.depthWrite=false;}
  const lit=lights?{forward:[...lights.forward],ends:Boolean(lights.ends)}:null;
  material.userData.lampKinds=lamps?lampKinds:lit?lightKinds:null;
  material.userData.lights=lit;
  material.customProgramCacheKey=()=>"actor-"+basic+"-"+opacity+"-"+(walk?walk.join(","):"")+"-"+lamps+"-"+(lit?lit.forward.join(",")+"-"+lit.ends:"");
  material.onBeforeCompile=program=>{
    if(lit){
      Object.assign(program.uniforms,{skyNight:skyUniforms.skyNight,skyFog:skyUniforms.skyFog});
      const shared="uniform float skyNight; uniform float skyFog; varying vec3 lightLocal; varying float lightKind; varying vec2 lightEnds;\n";
      program.vertexShader="attribute float lamp;\n"+(lit.ends?"attribute vec2 ends;\n":"")+shared+program.vertexShader.replace("#include <begin_vertex>","#include <begin_vertex>\nlightLocal = position; lightKind = lamp; lightEnds = "+(lit.ends?"ends":"vec2(1.)")+";");
      program.fragmentShader=shared+program.fragmentShader.replace("#include <emissivemap_fragment>",movingLights(lit));
    }
    if(lamps){
      Object.assign(program.uniforms,{skyNight:skyUniforms.skyNight,skyFog:skyUniforms.skyFog});
      const shared="uniform float skyNight; uniform float skyFog; varying vec3 skyLocal; varying float skyFacing; varying float skyLamp;\n";
      program.vertexShader="attribute float lamp;\n"+shared+program.vertexShader.replace("#include <begin_vertex>","#include <begin_vertex>\nskyLocal = position; skyFacing = normal.x; skyLamp = lamp;");
      program.fragmentShader=shared+program.fragmentShader.replace("#include <emissivemap_fragment>",VEHICLE_LAMPS);
    }
    program.vertexShader=program.vertexShader.replace("#include <color_vertex>",`
      #include <color_vertex>
      #if defined( USE_INSTANCING_COLOR ) && defined( USE_COLOR )
        vColor.rgb = color.rgb*mix(vec3(1.),instanceColor.rgb,step(.8,min(color.r,min(color.g,color.b))));
      #endif
    `);
    if(!walk)return;
    const [hip,shoulder,arm]=walk.map(v=>v.toFixed(3));
    program.vertexShader="attribute float stride;\n"+program.vertexShader.replace("#include <begin_vertex>",`
      #include <begin_vertex>
      float swing = sin(stride);
      float side = position.z > 0. ? 1. : -1.;
      float limb = step(${arm}, abs(position.z));
      float leg = (1.-limb)*max(0., ${hip} - position.y);
      float reach = limb*max(0., ${shoulder} - position.y);
      transformed.x += side*swing*(leg*.55 - reach*.5);
    `);
  };
  return material;
}

export function actorKit(T,assets){
  const group=new T.Group(),updates=[],release=[],meshes=[],missing=[];
  const transform=new T.Object3D(),color=new T.Color();
  group.name="Moving actors";
  function batch(label,model,count,material,{hidden=false,stride=false,far=false}={}){
    const asset=assets.get(model);
    if(!asset||!count){
      if(count&&!asset)missing.push(model);
      material.dispose();
      return null;
    }
    const tier=far&&asset.far?asset.far:asset,source=tier.geometry;
    const geometry=new T.BufferGeometry();
    for(const [name,attribute] of Object.entries(source.attributes))geometry.setAttribute(name,attribute);
    if(material.userData.lampKinds)geometry.setAttribute("lamp",new T.BufferAttribute(material.userData.lampKinds(source,tier.materials),1));
    geometry.setIndex(source.index);
    geometry.boundingBox=source.boundingBox;
    geometry.boundingSphere=source.boundingSphere;
    const phase=stride?new T.InstancedBufferAttribute(new Float32Array(count),1):null;
    if(phase){phase.setUsage(T.DynamicDrawUsage);geometry.setAttribute("stride",phase);}
    const mesh=new T.InstancedMesh(geometry,material,count);
    mesh.name=label;mesh.frustumCulled=false;
    mesh.userData.model=model;mesh.userData.tier=source===asset.geometry?"room":"far";mesh.userData.hideInCamera=hidden;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    group.add(mesh);meshes.push(mesh);
    release.push(()=>{
      for(const name of Object.keys(source.attributes))geometry.deleteAttribute(name);
      geometry.setIndex(null);
      geometry.dispose();mesh.dispose();material.dispose();
    });
    return mesh;
  }
  function paint(mesh,colors){
    if(!mesh)return;
    colors.forEach((hex,i)=>mesh.setColorAt(i,color.setHex(hex)));
    mesh.instanceColor.needsUpdate=true;
  }
  function place(mesh,i,x,y,z,yaw,scale,pitch=0,roll=0){
    transform.position.set(x,y,z);
    transform.rotation.set(pitch,yaw,roll,"YXZ");
    transform.scale.setScalar(scale);
    transform.updateMatrix();
    mesh.setMatrixAt(i,transform.matrix);
  }
  function pose(mesh,i,x,y,z,c,s,scale){
    const m=mesh.instanceMatrix.array,o=i*16;
    m[o]=c*scale;m[o+1]=0;m[o+2]=-s*scale;m[o+3]=0;
    m[o+4]=0;m[o+5]=scale;m[o+6]=0;m[o+7]=0;
    m[o+8]=s*scale;m[o+9]=0;m[o+10]=c*scale;m[o+11]=0;
    m[o+12]=x;m[o+13]=y;m[o+14]=z;m[o+15]=1;
  }
  function summary(){
    return {actors:meshes.map(m=>({name:m.name,model:m.userData.model,tier:m.userData.tier,count:m.count})),missing:[...missing]};
  }
  function dispose(){
    group.removeFromParent();
    for(const fn of release)fn();
  }
  return {group,updates,release,batch,paint,place,pose,summary,dispose,color};
}

function heading(route,distance,span){
  const a=onStreet(route,distance-span),b=onStreet(route,distance+span);
  return -Math.atan2(b.z-a.z,b.x-a.x);
}

function substeps(dt,step){
  if(!(dt>0))return;
  const n=Math.min(6,Math.max(1,Math.ceil(dt/.1)));
  for(let k=0;k<n;k++)step(dt/n);
}

const VEHICLES={hatchback:"city_hatchback",taxi:"city_taxi",van:"city_van",truck:"city_truck",bus:"city_bus"};
const CITY_SCALE=.26;

function streetLife(T,kit,site,random,parcels,clock){
  const traffic=cityTraffic(site,random,parcels);
  const groups=new Map();
  traffic.cars.forEach(car=>{
    if(!groups.has(car.kind))groups.set(car.kind,[]);
    groups.get(car.kind).push(car);
  });
  const fleets=[...groups].map(([kind,cars])=>{
    const mesh=kit.batch("Street "+kind,VEHICLES[kind],cars.length,actorMaterial(T,{lamps:true}),{far:true});
    kit.paint(mesh,cars.map(car=>CAR[car.paint%CAR.length]));
    return {mesh,cars};
  }).filter(f=>f.mesh);
  const walkers=traffic.walkers;
  const people=kit.batch("Pedestrians","city_pedestrian",walkers.length,actorMaterial(T,{walk:[.9,1.43,.19]}),{stride:true,far:true});
  kit.paint(people,walkers.map(w=>CLOTHES[w.paint%CLOTHES.length]));
  const poles=[];
  for(const signal of traffic.signals){
    const reach=signal.width/2+.32;
    for(const phase of [0,1]){
      const a=signal.axis+(phase?Math.PI/2:0)+Math.PI/4;
      const x=signal.x+Math.cos(a)*reach*Math.SQRT2,z=signal.z+Math.sin(a)*reach*Math.SQRT2;
      if(site.boxes.some(([bx,bz,w,d])=>Math.abs(bx-x)<w/2+.12&&Math.abs(bz-z)<d/2+.12))continue;
      poles.push({signal,phase,x,z,yaw:-(signal.axis+(phase?Math.PI/2:0))+Math.PI});
    }
  }
  const pole=kit.batch("Traffic signals","city_signal",poles.length,actorMaterial(T));
  const heads=kit.batch("Signal lights","city_lamp",poles.length,actorMaterial(T,{basic:true}));
  poles.forEach((p,i)=>{
    if(pole)kit.place(pole,i,p.x,0,p.z,p.yaw,CITY_SCALE);
    if(heads){
      const c=Math.cos(p.yaw),s=Math.sin(p.yaw),off=.4*CITY_SCALE;
      kit.place(heads,i,p.x+c*off,2.9*CITY_SCALE,p.z-s*off,p.yaw,CITY_SCALE*1.25);
    }
  });
  const posts=lampPosts(site);
  const lamps=kit.batch("Street lamps","city_lamp",posts.length,actorMaterial(T,{basic:true}));
  posts.forEach(([x,z],i)=>{
    if(!lamps)return;
    kit.place(lamps,i,x,3.4*CITY_SCALE,z,0,CITY_SCALE*1.5);
    lamps.setColorAt(i,kit.color.setRGB(...(i%5===0?SKY_COLOURS.lampWhite:SKY_COLOURS.lampSodium)));
  });
  if(lamps){lamps.instanceColor.needsUpdate=true;lamps.instanceMatrix.needsUpdate=true;}
  const p={x:0,z:0,dx:1,dz:0,hidden:false};
  kit.updates.push((time,dt)=>{
    if(lamps)lamps.visible=skyUniforms.skyNight.value>.12;
    substeps(dt,step=>stepTraffic(traffic,time,step));
    for(const {mesh,cars} of fleets){
      for(let i=0;i<cars.length;i++){
        onStreet(traffic.routes[cars[i].route],cars[i].distance,p);
        kit.pose(mesh,i,p.x,0,p.z,p.dx,-p.dz,p.hidden?0:CITY_SCALE);
      }
      mesh.instanceMatrix.needsUpdate=true;
    }
    if(people){
      const stride=people.geometry.getAttribute("stride");
      for(let i=0;i<walkers.length;i++){
        onStreet(traffic.routes[walkers[i].route],walkers[i].distance,p);
        kit.pose(people,i,p.x,0,p.z,p.dx,-p.dz,CITY_SCALE);
        stride.array[i]=walkers[i].distance/(1.4*CITY_SCALE)*Math.PI;
      }
      stride.needsUpdate=true;
      people.instanceMatrix.needsUpdate=true;
    }
    if(heads){
      poles.forEach((p,i)=>heads.setColorAt(i,kit.color.setHex(LIGHT[signalLight(p.signal,p.phase,clock.value)])));
      heads.instanceColor.needsUpdate=true;
    }
  });
  return traffic;
}

const ROOF={cell:.03,flat:.03,mast:.55,mastFoot:.24,mastTop:3.1,beacon:.3,beaconOff:0x5a2a24,fan:.42,fanFoot:.36,fanTop:.8};

export function roofSurface(position,index,cell=ROOF.cell){
  let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity;
  for(let v=0;v<position.length;v+=3){
    x0=Math.min(x0,position[v]);x1=Math.max(x1,position[v]);
    z0=Math.min(z0,position[v+2]);z1=Math.max(z1,position[v+2]);
  }
  const cols=Math.max(1,Math.ceil((x1-x0)/cell)),rows=Math.max(1,Math.ceil((z1-z0)/cell));
  const top=new Float32Array(cols*rows).fill(-Infinity),floor=new Float32Array(cols*rows).fill(-Infinity);
  const put=(x,z,y)=>{
    const k=Math.min(rows-1,Math.floor((z-z0)/cell))*cols+Math.min(cols-1,Math.floor((x-x0)/cell));
    if(y>top[k])top[k]=y;
  };
  const edge=(a,b)=>{
    const steps=Math.ceil(Math.hypot(position[b]-position[a],position[b+2]-position[a+2])*2/cell);
    for(let s=0;s<=steps;s++){
      const t=steps?s/steps:0;
      put(position[a]+(position[b]-position[a])*t,position[a+2]+(position[b+2]-position[a+2])*t,position[a+1]+(position[b+1]-position[a+1])*t);
    }
  };
  for(let t=0;t<index.length;t+=3){
    const a=index[t]*3,b=index[t+1]*3,c=index[t+2]*3;
    edge(a,b);edge(b,c);edge(c,a);
    const ax=position[a],ay=position[a+1],az=position[a+2];
    const ux=position[b]-ax,uy=position[b+1]-ay,uz=position[b+2]-az,vx=position[c]-ax,vy=position[c+1]-ay,vz=position[c+2]-az;
    const area=ux*vz-vx*uz;
    if(Math.abs(area)<1e-9)continue;
    const c0=Math.max(0,Math.floor((Math.min(ax,ax+ux,ax+vx)-x0)/cell)),c1=Math.min(cols-1,Math.floor((Math.max(ax,ax+ux,ax+vx)-x0)/cell));
    const r0=Math.max(0,Math.floor((Math.min(az,az+uz,az+vz)-z0)/cell)),r1=Math.min(rows-1,Math.floor((Math.max(az,az+uz,az+vz)-z0)/cell));
    for(let r=r0;r<=r1;r++)for(let col=c0;col<=c1;col++){
      const px=x0+(col+.5)*cell-ax,pz=z0+(r+.5)*cell-az;
      const l1=(px*vz-vx*pz)/area,l2=(ux*pz-px*uz)/area;
      if(l1<-1e-6||l2<-1e-6||l1+l2>1+1e-6)continue;
      const y=ay+l1*uy+l2*vy,k=r*cols+col;
      if(y>top[k])top[k]=y;
      if(y>floor[k])floor[k]=y;
    }
  }
  return {x0,z0,cols,rows,cell,top,floor,windows:new Map()};
}

export function roofPlan(site,surfaceOf,random){
  const stations=new Set(site.stations??[]);
  const roofs=site.boxes.map((box,i)=>({box,i,name:site.models?.[i]?.name??""}))
    .filter(({i,name,box})=>!stations.has(i)&&name.startsWith("city_")&&box[4]>3&&Math.min(box[2],box[3])>2.2)
    .sort((a,b)=>b.box[4]-a.box[4]||a.i-b.i);
  const masts=[],fans=[];
  let rank=0,plant=0,vents=0;
  for(const {box,i,name} of roofs){
    if(masts.length===8&&plant===24&&vents===30)break;
    const surface=surfaceOf(name);
    if(!surface)continue;
    const model=site.models[i];
    const blocked=site.boxes.filter((b,j)=>j!==i&&Math.abs(b[0]-box[0])<(b[2]+box[2])/2&&Math.abs(b[1]-box[1])<(b[3]+box[3])/2);
    if(masts.length<8){
      for(const spot of roofSpots(surface,model,box,ROOF.mastFoot,1,random,blocked))masts.push({i,...spot,yaw:random()*6.28});
      continue;
    }
    const role=rank++%3;
    if(role===0&&plant<24){
      const spots=roofSpots(surface,model,box,ROOF.fanFoot,1,random,blocked);
      plant+=spots.length;
      for(const spot of spots)fans.push({i,...spot,spin:5+random()*3,steam:true});
    }
    if(role===1&&vents<30){
      const spots=roofSpots(surface,model,box,ROOF.fanFoot,box[2]*box[3]>16?2:1,random,blocked);
      vents+=Math.min(1,spots.length);
      for(const spot of spots)fans.push({i,...spot,spin:5+random()*3,steam:false});
    }
  }
  return {masts,fans};
}

function roofSpots(surface,model,box,half,count,random,blocked=[]){
  const {x0,z0,cols,rows,cell,windows}=surface,[sx,sy,sz]=model.stretch??[model.k,model.k,model.k];
  const nx=Math.ceil(half/sx/cell+.5),nz=Math.ceil(half/sz/cell+.5),flat=ROOF.flat/sy,n=cols*rows,key=nx+","+nz;
  if(!windows.has(key))windows.set(key,roofWindows(surface,nx,nz));
  const {high,low}=windows.get(key);
  let peak=-Infinity;
  for(let k=0;k<n;k++)if(high[k]-low[k]<=flat&&high[k]>peak)peak=high[k];
  const angle=(model.turn??0)*Math.PI/2,cos=Math.cos(angle),sin=Math.sin(angle),tier=[];
  for(let k=0;k<n;k++){
    if(!(high[k]-low[k]<=flat&&high[k]>=peak-flat))continue;
    const lx=(x0+(k%cols+.5)*cell)*sx,lz=(z0+(Math.floor(k/cols)+.5)*cell)*sz;
    tier.push({x:box[0]+lx*cos+lz*sin,y:high[k]*sy,z:box[1]-lx*sin+lz*cos});
  }
  const chosen=[];
  while(chosen.length<count){
    const open=tier.filter(spot=>chosen.every(p=>Math.max(Math.abs(spot.x-p.x),Math.abs(spot.z-p.z))>=2*half)&&
      blocked.every(([bx,bz,bw,bd])=>Math.abs(spot.x-bx)>=bw/2+half||Math.abs(spot.z-bz)>=bd/2+half));
    if(!open.length)break;
    chosen.push(open[Math.floor(random()*open.length)]);
  }
  return chosen;
}

function roofWindows({cols,rows,top,floor},nx,nz){
  const n=cols*rows,rowHigh=new Float32Array(n).fill(Infinity),rowLow=new Float32Array(n).fill(-Infinity);
  const high=new Float32Array(n).fill(Infinity),low=new Float32Array(n).fill(-Infinity);
  slide(top,rowHigh,cols,rows,1,cols,nx,false);
  slide(floor,rowLow,cols,rows,1,cols,nx,true);
  slide(rowHigh,high,rows,cols,cols,1,nz,false);
  slide(rowLow,low,rows,cols,cols,1,nz,true);
  return {high,low};
}

function slide(source,target,length,lines,step,stride,radius,lowest){
  const queue=new Int32Array(length);
  for(let line=0;line<lines;line++){
    const base=line*stride;
    let head=0,tail=0;
    for(let j=0;j<length;j++){
      const value=source[base+j*step];
      while(tail>head&&(lowest?source[base+queue[tail-1]*step]>=value:source[base+queue[tail-1]*step]<=value))tail--;
      queue[tail++]=j;
      if(j<2*radius)continue;
      while(queue[head]<j-2*radius)head++;
      target[base+(j-radius)*step]=source[base+queue[head]*step];
    }
  }
}

function rooftops(T,kit,site,random,assets){
  const surfaces=new Map(),surfaceOf=name=>{
    if(!surfaces.has(name)){
      const geometry=assets.get(name)?.geometry;
      surfaces.set(name,geometry?roofSurface(geometry.getAttribute("position").array,geometry.getIndex().array):null);
    }
    return surfaces.get(name);
  };
  const {masts,fans}=roofPlan(site,surfaceOf,random);
  surfaces.clear();
  const mast=kit.batch("Roof masts","city_mast",masts.length,actorMaterial(T));
  const beacon=kit.batch("Obstruction beacons","city_lamp",masts.length,actorMaterial(T,{basic:true}));
  masts.forEach((m,k)=>{
    if(mast)kit.place(mast,k,m.x,m.y,m.z,m.yaw,ROOF.mast);
    if(beacon)kit.place(beacon,k,m.x,m.y+ROOF.mastTop*ROOF.mast,m.z,0,ROOF.beacon);
  });
  const wind=random()*Math.PI*2,gx=Math.cos(wind),gz=Math.sin(wind),puffs=[];
  fans.filter(f=>f.steam).forEach(f=>{
    const life=6+random()*3,size=.7+random()*.5;
    for(let k=0;k<5;k++)puffs.push({x:f.x,z:f.z,h:f.y+ROOF.fanTop*ROOF.fan,life,size,offset:k/5+random()*.04});
  });
  const steam=kit.batch("Roof plant steam","city_steam",puffs.length,actorMaterial(T,{opacity:.62}),{hidden:true});
  const housing=kit.batch("Roof fans","city_fan",fans.length,actorMaterial(T));
  const rotor=kit.batch("Roof fan rotors","city_fan_rotor",fans.length,actorMaterial(T));
  fans.forEach((f,i)=>{if(housing)kit.place(housing,i,f.x,f.y,f.z,0,ROOF.fan);});
  if(housing)housing.instanceMatrix.needsUpdate=true;
  kit.updates.push(time=>{
    if(beacon){
      const on=(time*.667)%1<.24;
      masts.forEach((_,k)=>beacon.setColorAt(k,kit.color.setHex(on?LIGHT.red:ROOF.beaconOff)));
      beacon.instanceColor.needsUpdate=true;
    }
    if(steam){
      puffs.forEach((p,i)=>{
        const u=(time/p.life+p.offset)%1,grow=Math.min(1,u*5)*(1-Math.max(0,u-.7)/.3);
        kit.place(steam,i,p.x+gx*u*2.4,p.h+u*2.2,p.z+gz*u*2.4,u*2,p.size*(.6+1.9*u)*grow);
      });
      steam.instanceMatrix.needsUpdate=true;
    }
    if(rotor){
      fans.forEach((f,i)=>kit.place(rotor,i,f.x,f.y+ROOF.fanTop*ROOF.fan,f.z,time*f.spin,ROOF.fan));
      rotor.instanceMatrix.needsUpdate=true;
    }
  });
}

function swifts(T,kit,site,random,clock,city){
  const flocks=Array.from({length:city?5:3},(_,i)=>({
    x:site.extent[1]*(i%3-1)*.50,z:site.extent[3]*(random()-.5)*.72,
    phase:random()*6.28,speed:(i%2?-1:1)*(.19+random()*.07)/(city?1.8:site.scale)
  }));
  const birds=flocks.flatMap(flock=>Array.from({length:5},(_,i)=>({
    flock,lag:i*.116+random()*.024,lane:(i%2?-1:1)*i*.48,scale:.60+random()*.29
  })));
  const plumage=new T.MeshStandardMaterial({vertexColors:true,roughness:.92});
  plumage.onBeforeCompile=program=>{
    program.uniforms.fieldTime=clock;
    program.vertexShader="uniform float fieldTime;\n"+program.vertexShader.replace("#include <begin_vertex>",`
      #include <begin_vertex>
      float phase=float(gl_InstanceID)*2.3;
      float flap=smoothstep(-.42,.36,sin(phase+fieldTime*1.68));
      transformed.y+=abs(position.z)*(.18+.53*flap*sin(phase+fieldTime*16.));
    `);
  };
  const mesh=kit.batch("Swifts","field_swift",birds.length,plumage,{hidden:true});
  if(!mesh)return;
  kit.updates.push(t=>{
    birds.forEach(({flock,lag,lane,scale},i)=>{
      const {x,z,phase,speed}=flock,a=phase+speed*t-Math.sign(speed)*lag;
      const radius=(city?40:18*site.scale)+lane;
      const dx=-radius*speed*Math.sin(a),dz=.72*radius*speed*Math.cos(a);
      kit.place(mesh,i,x+radius*Math.cos(a),(city?39:19)+Math.sin(a*2+i*.4)+i*.07,z+.72*radius*Math.sin(a),
        -Math.atan2(dz,dx),scale*(city?1.48:1),-speed*1.1,.04*Math.cos(2*a));
    });
    mesh.instanceMatrix.needsUpdate=true;
  });
}

function airborne(T,kit,site,random){
  const dust=site.kind==="canyon";
  const texture=document.createElement("canvas");
  texture.width=texture.height=64;
  const ctx=texture.getContext("2d"),glow=ctx.createRadialGradient(32,32,0,32,32,32);
  glow.addColorStop(0,"white");glow.addColorStop(.28,"#ffffff86");glow.addColorStop(1,"#ffffff00");
  ctx.fillStyle=glow;ctx.fillRect(0,0,64,64);
  const map=new T.CanvasTexture(texture),plane=new T.PlaneGeometry();
  const motes=Array.from({length:dust?120:180},(_,i)=>({x:random(),z:random(),phase:random()*6.28,group:Math.floor(i/12)}));
  const air=new T.InstancedMesh(plane,new T.MeshBasicMaterial({
    map,color:dust?0xffcd87:0x7affde,transparent:true,opacity:dust?.15:.92,
    blending:dust?T.NormalBlending:T.AdditiveBlending,depthWrite:false,side:T.DoubleSide
  }),motes.length);
  air.name=dust?"Windblown sand":"Fireflies";air.frustumCulled=false;air.userData.hideInCamera=true;
  air.instanceMatrix.setUsage(T.DynamicDrawUsage);
  kit.group.add(air);
  kit.release.push(()=>{air.dispose();air.material.dispose();map.dispose();plane.dispose();});
  const transform=new T.Object3D(),width=site.extent[1]*2,depth=site.extent[3]*2;
  kit.updates.push(t=>{
    motes.forEach(({x,z,phase,group},i)=>{
      if(dust){
        const u=(group*.618+t*(.023+.003*(group%4)))%1;
        const fade=Math.min(1,u*10,(1-u)*10);
        transform.position.set((u-.5)*width+(x-.5)*8,.5+z+.36*Math.cos(t*2+phase),
          (group*.096-.44)*depth+(z-.5)*3+Math.sin(phase+t*1.4));
        transform.scale.set((6+4*x)*fade,(2+2*z)*fade,1);
      }else{
        transform.position.set((x-.5)*width+Math.sin(t+phase),.9+.71*Math.sin(phase+t*1.9),(z-.5)*depth+Math.cos(t*.83+phase));
        transform.scale.setScalar(.37+.33*Math.sin(phase+t*2.5));
      }
      transform.rotation.set(-1.12,0,.13);
      transform.updateMatrix();air.setMatrixAt(i,transform.matrix);
    });
    air.instanceMatrix.needsUpdate=true;
  });
}

function farmWork(T,kit,site,random,parcels){
  const tractors=fieldRows(site,random,parcels);
  const mesh=kit.batch("Tractors","field_tractor",tractors.length,actorMaterial(T));
  if(!mesh)return;
  kit.updates.push((time,dt)=>{
    tractors.forEach((t,i)=>{
      t.distance+=t.speed*dt;
      const p=onStreet(t.route,t.distance);
      kit.place(mesh,i,p.x,0,p.z,heading(t.route,t.distance,.8),1,0,.012*Math.sin(time*7+i));
    });
    mesh.instanceMatrix.needsUpdate=true;
  });
}

function harbour(T,kit,site,random,parcels){
  const boats=waterLoops(site,random,parcels);
  const mesh=kit.batch("Tour boats","city_tour_boat",boats.length,actorMaterial(T));
  if(!mesh)return;
  kit.updates.push((time,dt)=>{
    boats.forEach((b,i)=>{
      b.distance+=b.speed*dt;
      const p=onStreet(b.route,b.distance);
      kit.place(mesh,i,p.x,-.12+.05*Math.sin(time*1.7+i),p.z,heading(b.route,b.distance,1.2),.62,.02*Math.sin(time*1.3+i),.03*Math.sin(time*1.1));
    });
    mesh.instanceMatrix.needsUpdate=true;
  });
}

function sway(T,root,clock,updates){
  const canopy=new Set(["field_aspen","field_pine","fan_palm","desert_agave","saguaro","silk_web","violet_caps"]);
  const clones=new Map(),water=["valley","coast","camp","synevyr"].includes(root.userData.kind);
  for(const mesh of root.children){
    if(!mesh.isMesh)continue;
    if(!mesh.isInstancedMesh){
      const floor=mesh.userData.role==="floor";
      for(const mat of [].concat(mesh.material))movingLight(mat,clock,floor&&water,!floor);
      continue;
    }
    if(Array.isArray(mesh.material)){
      const glass=glassGroups(mesh);
      if(glass.length&&!mesh.geometry.getAttribute("windowId"))windowIds(T,mesh.geometry,glass);
      mesh.material=mesh.material.map(mat=>{
        if(!clones.has(mat)){
          const clone=mat.clone();
          movingLight(clone,clock,false,false,mat.userData.family==="glass");
          clones.set(mat,clone);
        }
        return clones.get(mat);
      });
    }
    const boat=mesh.name==="harbour_boat",web=mesh.name==="silk_web"||mesh.name==="violet_caps";
    if(!boat&&!canopy.has(mesh.name))continue;
    const pose=mesh.instanceMatrix.array,rest=pose.slice();
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    updates.push(t=>{
      const [windX,windZ]=skyUniforms.skyWind.value,strength=Math.min(1.8,.55+.35*Math.hypot(windX,windZ));
      for(let i=0;i<rest.length;i+=16){
        const phase=rest[i+12]*.43+rest[i+14]*.25;
        if(boat){
          pose[i+13]=rest[i+13]+.054*Math.sin(phase+t*2.6);
          pose[i+6]=rest[i+5]*.054*Math.sin(phase+t*1.97);
        }else{
          const gust=Math.sin(phase-t*(web?1.3:1.95))+.43*Math.sin(phase*2.2-t*3.2);
          pose[i+4]=rest[i+5]*(web?.05:.032)*gust*strength;
          pose[i+6]=rest[i+5]*(web?.03:.017)*gust*strength;
        }
      }
      mesh.instanceMatrix.needsUpdate=true;
    });
  }
  return clones;
}

function motion(kit,clock,extra=()=>{}){
  function tick(dt){
    clock.value+=dt;
    for(const update of kit.updates)update(clock.value,dt);
  }
  return {tick,summary:kit.summary,dispose:()=>{kit.dispose();extra();}};
}

export function fieldMotion(T,root,site,assets,random,parcelRandom){
  const clock={value:0},kit=actorKit(T,assets);
  const parcels=packagesFor(site,parcelRandom);
  root.userData.kind=site.kind;
  const clones=sway(T,root,clock,kit.updates);
  const city=Boolean(site.district);
  if(city){
    streetLife(T,kit,site,random,parcels,clock);
    rooftops(T,kit,site,random,assets);
  }
  swifts(T,kit,site,random,clock,city);
  if(site.kind==="canyon"||site.kind==="spider")airborne(T,kit,site,random);
  if(site.kind==="fields")farmWork(T,kit,site,random,parcels);
  if(site.kind==="coast")harbour(T,kit,site,random,parcels);
  root.add(kit.group);
  const result=motion(kit,clock,()=>{for(const clone of clones.values())clone.dispose();});
  result.tick(0);
  return result;
}

const FLOOR={forklift:"floor_forklift",tugger:"floor_tugger",cart:"floor_cart",agv:"floor_agv",worker:"floor_worker",
  scrubber:"floor_scrubber",trolley:"floor_trolley"};

const FLOOR_CALLS=7;

export function floorMotion(T,root,site,assets,random,parcelRandom){
  const clock={value:0},kit=actorKit(T,assets);
  const parcels=packagesFor(site,parcelRandom);
  const traffic=floorTraffic(site,random,parcels);
  const groups=new Map();
  traffic.movers.forEach(mover=>{
    if(!groups.has(mover.kind))groups.set(mover.kind,[]);
    groups.get(mover.kind).push(mover);
  });
  const crews=[...groups].map(([kind,movers])=>{
    const walk=kind==="worker";
    const mesh=kit.batch("Floor "+kind,FLOOR[kind],movers.length,actorMaterial(T,walk?{walk:[.926,1.47,.2]}:{}),{stride:walk});
    if(walk)kit.paint(mesh,movers.map((_,i)=>CLOTHES[(i*3)%CLOTHES.length]));
    return {kind,mesh,movers};
  }).filter(c=>c.mesh);
  const fixtures=floorFixtures(site,traffic.routes,parcels,random);
  let calls=crews.length;
  const fit=list=>{
    if(!list.length||calls+2>FLOOR_CALLS)return [];
    calls+=2;
    return list;
  };
  const conveyors=fit(fixtures.conveyors),wrappers=fit(fixtures.wrappers),lights=fit(fixtures.lights),fans=fit(fixtures.fans);
  const belt=kit.batch("Conveyor loops","floor_conveyor",conveyors.reduce((n,c)=>n+c.segments.length,0),actorMaterial(T));
  const totes=conveyors.flatMap(c=>c.totes.map(t=>({...t,loop:c})));
  const bins=kit.batch("Conveyor totes","floor_tote",totes.length,actorMaterial(T));
  kit.paint(bins,totes.map(t=>TOTE[t.paint%TOTE.length]));
  if(belt){
    conveyors.flatMap(c=>c.segments).forEach((g,i)=>kit.place(belt,i,g.x,0,g.z,g.yaw,1));
    belt.instanceMatrix.needsUpdate=true;
  }
  const wrap=kit.batch("Stretch wrappers","floor_wrapper",wrappers.length,actorMaterial(T));
  const load=kit.batch("Wrapping loads","floor_wrapper_load",wrappers.length,actorMaterial(T));
  wrappers.forEach((w,i)=>{if(wrap)kit.place(wrap,i,w.x,0,w.z,w.yaw,1);});
  if(wrap)wrap.instanceMatrix.needsUpdate=true;
  const cage=kit.batch("Floor fans","floor_fan",fans.length,actorMaterial(T));
  const blades=kit.batch("Floor fan blades","floor_fan_blades",fans.length,actorMaterial(T));
  const stack=kit.batch("Stack lights","floor_stacklight",lights.length,actorMaterial(T));
  const lamps=kit.batch("Stack lamps","city_lamp",lights.length,actorMaterial(T,{basic:true}));
  lights.forEach((l,i)=>{if(stack)kit.place(stack,i,l.x,l.y,l.z,0,1);});
  if(stack)stack.instanceMatrix.needsUpdate=true;
  root.add(kit.group);
  const pose={x:0,z:0,dx:1,dz:0,hidden:false};
  kit.updates.push((time,dt)=>{
    substeps(dt,step=>stepFloor(traffic,time,step));
    for(const {kind,mesh,movers} of crews){
      const stride=mesh.geometry.getAttribute("stride");
      movers.forEach((m,i)=>{
        const route=traffic.routes[m.route],p=onStreet(route,m.distance);
        kit.place(mesh,i,p.x,0,p.z,heading(route,m.distance,kind==="worker"?.15:.45),1);
        if(stride)stride.array[i]=m.distance/1.3*Math.PI;
      });
      if(stride)stride.needsUpdate=true;
      mesh.instanceMatrix.needsUpdate=true;
    }
    if(bins){
      totes.forEach((t,i)=>{
        t.distance+=t.loop.speed*dt;
        onStreet(t.loop.route,t.distance,pose);
        kit.pose(bins,i,pose.x,.78,pose.z,pose.dx,-pose.dz,1);
      });
      bins.instanceMatrix.needsUpdate=true;
    }
    fans.forEach((f,i)=>{
      const yaw=f.yaw+.5*Math.sin(time*.35+i*1.7);
      if(cage)kit.place(cage,i,f.x,0,f.z,yaw,1);
      if(blades)kit.place(blades,i,f.x,1.05,f.z,yaw,1,0,time*9+i);
    });
    if(load){
      wrappers.forEach((w,i)=>kit.place(load,i,w.x,.02,w.z,w.yaw+time*w.speed,1));
      load.instanceMatrix.needsUpdate=true;
    }
    if(cage)cage.instanceMatrix.needsUpdate=true;
    if(blades)blades.instanceMatrix.needsUpdate=true;
    if(lamps){
      lights.forEach((l,i)=>{
        const u=((time+l.offset)%l.cycle)/l.cycle,amber=u>.82;
        kit.place(lamps,i,l.x,l.y+(amber?.35:.265),l.z,0,.32);
        lamps.setColorAt(i,kit.color.setHex(amber?LIGHT.amber:LIGHT.green));
      });
      lamps.instanceMatrix.needsUpdate=true;
      lamps.instanceColor.needsUpdate=true;
    }
  });
  const result=motion(kit,clock);
  result.tick(0);
  return result;
}
