export const TREE_CARDS=44;
export const CANOPY={centre:[0,.66,0],radii:[.32,.24,.32],card:.09};
const TRUNK={sides:7,rings:[[0,.032],[.25,.025],[.5,.018],[.62,.012]]};
export const WOOD_TREE={cards:22,card:.13,limbs:false,trunk:{sides:5,rings:[[0,.019],[.55,.009]]}};
export const HEDGE={cards:44,card:.24,limbs:false,trunk:null,canopy:{centre:[0,.5,0],radii:[.62,.5,.6]}};
export const LEAF_TINT=0x4f7d3f;
const LIMBS={count:4,from:.46,to:.7,reach:.2,sides:5,radius:[.012,.006]};
const BARK=[.11,.085,.065];
const ATLAS_LEAVES=620,ATLAS_SEED=20261214;

function random(seed){
  let state=seed>>>0;
  return ()=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return state/4294967296;
  };
}

function stamp(data,size,leaf){
  const {x,y,length,width,angle,tone}=leaf,cos=Math.cos(angle),sin=Math.sin(angle);
  const reach=Math.ceil(length);
  for(let py=Math.max(0,Math.floor(y-reach));py<=Math.min(size-1,Math.ceil(y+reach));py++){
    for(let px=Math.max(0,Math.floor(x-reach));px<=Math.min(size-1,Math.ceil(x+reach));px++){
      const dx=px-x,dy=py-y,u=(dx*cos+dy*sin)/length,v=(-dx*sin+dy*cos)/width;
      if(u*u+v*v>1)continue;
      const at=(py*size+px)*4,vein=Math.abs(v)<.12?.86:1,shade=Math.round(255*tone*vein*(.9+.1*(1-Math.abs(u))));
      data[at]=shade;data[at+1]=shade;data[at+2]=shade;data[at+3]=255;
    }
  }
}

export function leafAtlas(size=256){
  const data=new Uint8Array(size*size*4),next=random(ATLAS_SEED),centre=size/2;
  const count=Math.round(ATLAS_LEAVES*(size/256)**2);
  for(let i=0;i<count;i++){
    const turn=next()*Math.PI*2,reach=Math.sqrt(next())*size*.44;
    stamp(data,size,{x:centre+Math.cos(turn)*reach,y:centre+Math.sin(turn)*reach,length:size*(.045+.025*next()),width:size*(.018+.01*next()),
      angle:next()*Math.PI,tone:.72+.28*next()});
  }
  return {size,data};
}

function pushVertex(parts,[x,y,z],[nx,ny,nz],[u,v],colour,leaf){
  parts.position.push(x,y,z);
  parts.normal.push(nx,ny,nz);
  parts.uv.push(u,v);
  parts.color.push(...colour);
  parts.leaf.push(leaf);
  return parts.position.length/3-1;
}

function tube(parts,from,to,[r0,r1],sides,colour){
  const axis=to.map((v,i)=>v-from[i]),length=Math.hypot(...axis),dir=axis.map(v=>v/length);
  const helper=Math.abs(dir[1])<.9?[0,1,0]:[1,0,0];
  const side=normalise(cross(dir,helper)),other=cross(dir,side);
  const rings=[[from,r0,0],[to,r1,1]].map(([centre,radius,v])=>Array.from({length:sides},(_,k)=>{
    const a=k/sides*Math.PI*2,normal=side.map((s,i)=>s*Math.cos(a)+other[i]*Math.sin(a));
    return pushVertex(parts,centre.map((c,i)=>c+normal[i]*radius),normal,[k/sides,v*length*4],colour,0);
  }));
  for(let k=0;k<sides;k++){
    const a=rings[0][k],b=rings[0][(k+1)%sides],c=rings[1][(k+1)%sides],d=rings[1][k];
    parts.index.push(a,b,c,a,c,d);
  }
}

function trunk(parts,{sides,rings}){
  const levels=rings.map(([y,radius],level)=>Array.from({length:sides},(_,k)=>{
    const a=k/sides*Math.PI*2,normal=[Math.cos(a),0,Math.sin(a)],shade=.85+.15*level/rings.length;
    return pushVertex(parts,[normal[0]*radius,y,normal[2]*radius],normal,[k/sides,y*3],BARK.map(c=>c*shade),0);
  }));
  for(let l=1;l<levels.length;l++)for(let k=0;k<sides;k++){
    const a=levels[l-1][k],b=levels[l-1][(k+1)%sides],c=levels[l][(k+1)%sides],d=levels[l][k];
    parts.index.push(a,c,b,a,d,c);
  }
}

function limbs(parts){
  const {count,from,to,reach,sides,radius}=LIMBS;
  for(let k=0;k<count;k++){
    const a=(k+.3)/count*Math.PI*2;
    tube(parts,[0,from,0],[Math.cos(a)*reach,to,Math.sin(a)*reach],radius,sides,BARK);
  }
}

const cross=([ax,ay,az],[bx,by,bz])=>[ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx];
const normalise=v=>{const length=Math.hypot(...v)||1;return v.map(c=>c/length);};

function cards(parts,count,card,{centre,radii}=CANOPY){
  const next=random(7919);
  for(let k=0;k<count;k++){
    const direction=normalise([next()*2-1,next()*1.6-.6,next()*2-1]),depth=.45+.55*Math.sqrt(next());
    const middle=centre.map((c,i)=>c+direction[i]*radii[i]*depth);
    const facing=normalise([next()*2-1,next()*2-1,next()*2-1]);
    const helper=Math.abs(facing[1])<.9?[0,1,0]:[1,0,0];
    const across=normalise(cross(facing,helper)),up=cross(facing,across);
    const lift=(middle[1]-centre[1])/radii[1],tone=Math.min(1.1,.45+.5*depth**1.5+.12*lift+.08*next());
    const flip=next()<.5;
    const corners=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>{
      const point=middle.map((m,i)=>m+(across[i]*a+up[i]*b)*card);
      const normal=normalise(point.map((p,i)=>(p-centre[i])/(radii[i]*radii[i])));
      const uv=[(a+1)/2,(b+1)/2];
      return pushVertex(parts,point,normal,flip?[uv[1],uv[0]]:uv,[tone,tone,tone],1);
    });
    parts.index.push(corners[0],corners[1],corners[2],corners[0],corners[2],corners[3]);
  }
}

export function treeParts({cards:count=TREE_CARDS,card=CANOPY.card,limbs:branched=true,trunk:stem=TRUNK,canopy=CANOPY}={}){
  const parts={position:[],normal:[],uv:[],color:[],leaf:[],index:[]};
  if(stem)trunk(parts,stem);
  if(branched)limbs(parts);
  cards(parts,count,card,canopy);
  return parts;
}

export function leafTexture(T){
  const {size,data}=leafAtlas(256);
  const texture=new T.DataTexture(data,size,size,T.RGBAFormat,T.UnsignedByteType);
  texture.generateMipmaps=true;
  texture.minFilter=T.LinearMipmapLinearFilter;
  texture.magFilter=T.LinearFilter;
  texture.needsUpdate=true;
  return texture;
}

export function nearTreeGeometry(T,options){
  const parts=treeParts(options),g=new T.BufferGeometry();
  g.setAttribute("position",new T.Float32BufferAttribute(parts.position,3));
  g.setAttribute("normal",new T.Float32BufferAttribute(parts.normal,3));
  g.setAttribute("uv",new T.Float32BufferAttribute(parts.uv,2));
  g.setAttribute("color",new T.Float32BufferAttribute(parts.color,3));
  g.setAttribute("leaf",new T.Float32BufferAttribute(parts.leaf,1));
  g.setIndex(parts.index);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  g.userData.shared=true;
  return g;
}

export const LEAF_VERTEX=`
  #include <color_vertex>
  cityLeaf=leaf;
  #ifdef USE_INSTANCING_COLOR
  vColor.rgb=mix(color.rgb,vColor.rgb,leaf);
  #endif
`;

export const LEAF_COLOUR=`
  #include <color_fragment>
  if(cityLeaf>.5)diffuseColor.rgb*=cityLeafTint;
  if(cityLeaf<.5){
    diffuseColor=vec4(diffuse*vColor.rgb,opacity);
    if(cityBarkOn>.5)diffuseColor.rgb*=texture(cityBark,vMapUv).rgb/max(textureLod(cityBark,vec2(.5),12.).rgb,vec3(.05));
  }
`;

export const LEAF_NORMAL=`
  #include <normal_fragment_begin>
  if(cityLeaf>.5)normal=normalize(vNormal);
`;

export const LEAF_PASS=[.75,1.25,.45];

export const LEAF_GLOW=`
  #include <emissivemap_fragment>
  totalEmissiveRadiance+=diffuseColor.rgb*.1*cityLeaf;
  #undef RE_Direct
  #define RE_Direct(light,at,towards,view,coat,surface,reflected) {vec3 citySheen=reflected.directSpecular;RE_Direct_Physical(light,at,towards,view,coat,surface,reflected);reflected.directSpecular=mix(reflected.directSpecular,citySheen,cityLeaf);reflected.directDiffuse+=cityLeaf*saturate(dot(towards,light.direction))*saturate(-dot(view,light.direction))*light.color*surface.diffuseColor*(vec3(${LEAF_PASS.join(",")})-1.)*RECIPROCAL_PI;}
`;
