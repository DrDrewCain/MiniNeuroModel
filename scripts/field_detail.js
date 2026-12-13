// Inventory semantics come from authored parts. Never infer an item's contents
// or a parcel ID from a mesh name, a paint colour, or the requested target.
const stock = {
  metal:"metal",paint:"painted metal",galvanised:"galvanised steel",wood:"wood",rubber:"rubber",
  plastic:"plastic",cardboard:"cardboard",fabric:"fabric",glass:"glass",masonry:"masonry",
  concrete:"concrete",foliage:"foliage"
};
const natural = {
  field_stone:["stone"],field_stump:["wood"],field_pine:["wood","foliage"],field_aspen:["wood","foliage"],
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

// Bake a repeatable albedo map on the horizontal plane. Detail is sampled in
// local metres so it stays anchored during orbit, zoom and changing sunlight.
export function groundDetail(T,root,terrain,site,rng){
  const lake=site.kind==="synevyr",magic=site.kind==="spider",coast=site.kind==="coast";
  const desert=site.kind==="canyon",farm=site.kind==="fields";
  const river=["camp","valley"].includes(site.kind);
  const n=2048,c=document.createElement("canvas");
  c.width=c.height=n;
  const ctx=c.getContext("2d");
  ctx.fillStyle="#e6ebed";ctx.fillRect(0,0,n,n);
  const rnd=rng(site.seed^94012);
  const sx=n/36,sz=n/28;
  ctx.setTransform(sx,0,0,sz,n/2,n/2);
  function fleck(x,z,r,hue,ratio){
    ctx.fillStyle=hue;
    ctx.beginPath();ctx.ellipse(x,z,r,r*ratio,rnd()*3,0,Math.PI*2);ctx.fill();
  }
  for(let i=0;i<1250;i++){
    const x=rnd()*36-18,z=rnd()*28-14;
    fleck(x,z,.045+rnd()*.46,i%2?"#5b674011":"#fffffa20",.26+rnd()*.52);
  }
  const blades=[],colors=[];
  function blade(x,z,h,r,angle,color){
    const dx=Math.cos(angle)*r,dz=Math.sin(angle)*r;
    blades.push(x-dx,-.064,z-dz,x+dx,-.064,z+dz,x+.034,h,z+.02);
    colors.push(color.r*.54,color.g*.54,color.b*.54,color.r*.54,color.g*.54,color.b*.54,color.r,color.g,color.b);
  }
  const palette=(desert?["#de953e","#e6bc71","#a67437"]:magic?["#547ccc","#984ecc","#70dfcf"]:
    farm?["#e8b651","#cd9643","#e8d780"]:["#87bb4b","#adc862","#5a9146"]).map(c=>new T.Color(c));
  for(let i=0;i<(site.kind==="city"?0:3300);i++){
    const x=36*rnd()-18,z=28*rnd()-14;
    const riverX=1.65*Math.sin(-z*.39)+.8*Math.cos(z*.55);
    const wet=(river&&Math.abs(x-riverX)<2.35)||(coast&&(x<-5.8||x>5.2))||(lake&&Math.max(Math.abs(x),Math.abs(z))<9.4);
    if(wet)continue;
    const bare=(farm||desert)&&Math.abs(x)<1.9;
    const hue=palette[i%palette.length];
    for(let j=0;j<8;j++){
      const px=x+(rnd()-.5)*.42,pz=z+(rnd()-.5)*.42;
      fleck(px,pz,.012+rnd()*.04,j%3?"#4e441e42":"#fffdcc72",.52);
      if(!bare&&j<4&&(!desert||i%6===0))blade(px,pz,.046+rnd()*.15,.026,rnd()*6.28,hue);
    }
    if(i%6===0&&!bare&&!desert){
      const petal=new T.Color(magic?"#c388ff":i%2?"#ffcc5f":"#fffce2");
      blade(x,z,.18,.048,2,petal);
    }
  }
  for(const [x,z,w,d] of site.boxes){
    ctx.save();ctx.translate(x/site.scale,z/site.scale);
    ctx.scale((w+.65)/site.scale,(d+.65)/site.scale);
    const contact=ctx.createRadialGradient(0,0,0,0,0,.71);
    contact.addColorStop(0,"#13211ecd");contact.addColorStop(.56,"#14221a56");contact.addColorStop(1,"#0b203000");
    ctx.fillStyle=contact;ctx.fillRect(-1,-1,2,2);ctx.restore();
  }
  const tex=new T.CanvasTexture(c);
  tex.anisotropy=8;
  const geometry=terrain.geometry.clone();
  const coords=geometry.attributes.position,uv=[];
  for(let i=0;i<coords.count;i++)uv.push(coords.getX(i)/36+.5,.5-coords.getZ(i)/28);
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
