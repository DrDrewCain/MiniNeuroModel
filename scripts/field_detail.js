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
  const map=new T.CanvasTexture(canvas);
  map.colorSpace=T.SRGBColorSpace;map.anisotropy=8;
  const ground=new T.Mesh(new T.PlaneGeometry(width,depth),new T.MeshStandardMaterial({map,roughness:.95}));
  ground.rotation.x=-Math.PI/2;ground.position.y=-.008;
  ground.receiveShadow=true;ground.userData.role="floor";root.add(ground);
  root.userData.releaseField=()=>{
    map.dispose();ground.geometry.dispose();ground.material.dispose();root.remove(ground);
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
