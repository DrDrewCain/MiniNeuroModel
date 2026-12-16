import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition} from "../../scripts/flight.js";
import {rng} from "../../scripts/living_world.js";
import {placeIndex} from "../../scripts/places.js";
import {roofPlan,roofSurface} from "../../scripts/field_detail.js";

const asset=path=>JSON.parse(readFileSync(new URL("../../assets/"+path,import.meta.url)));
const manifest=asset("models/manifest.json"),places=placeIndex(asset("places.json"));
const library=new Map();
const modelData=name=>{
  if(!library.has(name))library.set(name,asset("models/"+name+".json"));
  return library.get(name);
};
const housingHalf=.84*.42,mastHalf=.3*.55,rest=.05;

function town(name){
  const {seed,profile}=places(name);
  return expedition("city",seed,"small",rng(seed),manifest,profile);
}

function surfaces(lookup){
  const made=new Map();
  return name=>{
    if(!made.has(name)){
      const data=lookup(name);
      made.set(name,data?roofSurface(data.position,data.index):null);
    }
    return made.get(name);
  };
}

function drawnTop({position,index},x,z){
  let best=-Infinity;
  for(let t=0;t<index.length;t+=3){
    const a=index[t]*3,b=index[t+1]*3,c=index[t+2]*3;
    const ax=position[a],az=position[a+2],bx=position[b],bz=position[b+2],cx=position[c],cz=position[c+2];
    const det=(bz-cz)*(ax-cx)+(cx-bx)*(az-cz);
    if(Math.abs(det)<1e-12)continue;
    const wa=((bz-cz)*(x-cx)+(cx-bx)*(z-cz))/det,wb=((cz-az)*(x-cx)+(ax-cx)*(z-cz))/det,wc=1-wa-wb;
    if(wa<-1e-6||wb<-1e-6||wc<-1e-6)continue;
    best=Math.max(best,wa*position[a+1]+wb*position[b+1]+wc*position[c+1]);
  }
  return best;
}

function drawnFrame(site,i){
  const {k,turn=0,stretch}=site.models[i],scale=stretch??[k,k,k],angle=turn*Math.PI/2;
  return {scale,cos:Math.cos(angle),sin:Math.sin(angle),x:site.boxes[i][0],z:site.boxes[i][1]};
}

function surfaceUnder(site,lookup,i,x,z){
  const {scale:[sx,sy,sz],cos,sin,x:bx,z:bz}=drawnFrame(site,i),dx=x-bx,dz=z-bz;
  return drawnTop(lookup(site.models[i].name),(dx*cos-dz*sin)/sx,(dx*sin+dz*cos)/sz)*sy;
}

function footprintGap(site,lookup,actor,half,yaw=0){
  const cos=Math.cos(yaw),sin=Math.sin(yaw);
  let high=-Infinity,low=Infinity;
  for(let a=0;a<5;a++)for(let b=0;b<5;b++){
    const u=(a/4*2-1)*half,v=(b/4*2-1)*half;
    const y=surfaceUnder(site,lookup,actor.i,actor.x+u*cos+v*sin,actor.z-u*sin+v*cos);
    high=Math.max(high,y);low=Math.min(low,y);
  }
  return {above:actor.y-low,below:high-actor.y};
}

function flatAbove(site,lookup,i,above){
  const {position,index}=lookup(site.models[i].name),[sx,sy,sz]=drawnFrame(site,i).scale,raised=[];
  for(let t=0;t<index.length;t+=3){
    if(Math.max(position[index[t]*3+1],position[index[t+1]*3+1],position[index[t+2]*3+1])*sy>above+rest)raised.push(index[t],index[t+1],index[t+2]);
  }
  if(!raised.length)return -Infinity;
  let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity;
  for(const v of raised){
    x0=Math.min(x0,position[v*3]);x1=Math.max(x1,position[v*3]);
    z0=Math.min(z0,position[v*3+2]);z1=Math.max(z1,position[v*3+2]);
  }
  const step=.025,cols=Math.floor((x1-x0)/step)+1,rows=Math.floor((z1-z0)/step)+1;
  const spanX=Math.ceil(1/sx/step)+1,spanZ=Math.ceil(1/sz/step)+1,part={position,index:raised};
  if(cols<spanX||rows<spanZ)return -Infinity;
  const tops=[];
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++)tops.push(drawnTop(part,x0+c*step,z0+r*step));
  let best=-Infinity;
  for(let r=0;r+spanZ<=rows;r++)for(let c=0;c+spanX<=cols;c++){
    let lo=Infinity,hi=-Infinity;
    for(let a=0;a<spanZ&&hi-lo<=.03/sy+1e-9;a++)for(let b=0;b<spanX;b++){const y=tops[(r+a)*cols+c+b];lo=Math.min(lo,y);hi=Math.max(hi,y);}
    if((hi-lo)*sy<=.03&&hi*sy>above+rest)best=Math.max(best,hi*sy);
  }
  return best;
}

function cuboids(...blocks){
  const position=[],index=[];
  for(const [x0,y0,z0,x1,y1,z1] of blocks){
    const base=position.length/3;
    for(const y of [y0,y1])for(const z of [z0,z1])for(const x of [x0,x1])position.push(x,y,z);
    for(const [a,b,c,d] of [[0,1,3,2],[4,6,7,5],[0,4,5,1],[2,3,7,6],[0,2,6,4],[1,5,7,3]])index.push(base+a,base+b,base+c,base+a,base+c,base+d);
  }
  return {position,index};
}

function gable(){
  const {position,index}=cuboids([-2,0,-2,2,3,2]);
  const base=position.length/3;
  position.push(-2,3,-2,2,3,-2,2,5,0,-2,5,0,-2,3,2,2,3,2);
  index.push(base,base+2,base+1,base,base+3,base+2,base+4,base+5,base+2,base+4,base+2,base+3);
  return {position,index};
}

for(const place of ["Sydney","Chicago","Alice Springs"]){
  test(`roof actors on the generated ${place} tile rest on the drawn roof of their own building`,()=>{
    const site=town(place),plan=roofPlan(site,surfaces(modelData),rng(7));
    assert.ok(plan.masts.length+plan.fans.length>0,"no roof actors placed");
    const floating=[],buried=[];
    for(const [kind,actors,half] of [["mast",plan.masts,mastHalf],["fan",plan.fans,housingHalf]]){
      for(const actor of actors){
        const {above,below}=footprintGap(site,modelData,actor,half,kind==="mast"?actor.yaw:0);
        if(!(above<=rest))floating.push(`${kind} on ${site.models[actor.i].name} ${above.toFixed(2)} above`);
        if(!(below<=rest))buried.push(`${kind} on ${site.models[actor.i].name} ${below.toFixed(2)} below`);
      }
    }
    assert.deepEqual({floating:floating.slice(0,6),count:floating.length},{floating:[],count:0});
    assert.deepEqual({buried:buried.slice(0,6),count:buried.length},{buried:[],count:0});
  });
}

test("masts stand on the highest flat tier of their building",()=>{
  const site=town("Sydney"),plan=roofPlan(site,surfaces(modelData),rng(7));
  assert.equal(plan.masts.length,8);
  for(const mast of plan.masts){
    const higher=flatAbove(site,modelData,mast.i,mast.y);
    assert.equal(higher,-Infinity,`${site.models[mast.i].name} mast at ${mast.y.toFixed(2)} below a flat tier at ${higher.toFixed(2)}`);
  }
});

test("Sydney keeps its rooftop plant and steam rises from it",()=>{
  const plan=roofPlan(town("Sydney"),surfaces(modelData),rng(7));
  assert.ok(plan.fans.filter(f=>f.steam).length>=20,"steam sources");
  assert.ok(plan.fans.filter(f=>!f.steam).length>=30,"roof fans");
});

test("a pitched roof gets no roof actors",()=>{
  const models={city_gable:gable()};
  const site={boxes:[[0,0,4,4,5]],models:[{name:"city_gable",k:1,turn:0,stretch:null}],stations:[]};
  const plan=roofPlan(site,surfaces(name=>models[name]),rng(3));
  assert.deepEqual(plan,{masts:[],fans:[]});
});

test("roof actors keep clear of a charger standing on the same roof",()=>{
  const models={city_flat:cuboids([-2,0,-2,2,3.2,2])};
  const site={boxes:[[0,0,4,4,3.2],[-1,0,2,4,.5]],models:[{name:"city_flat",k:1,turn:0,stretch:null},{name:"delivery_kerb_charger",k:1,turn:0,y:3.2}],stations:[1]};
  const lookup=surfaces(name=>models[name]);
  for(let seed=1;seed<=12;seed++){
    const {masts}=roofPlan(site,lookup,rng(seed));
    assert.equal(masts.length,1);
    assert.ok(masts[0].x>=.24,`seed ${seed} mast x ${masts[0].x}`);
  }
});

test("a turned stepped tower carries its mast on the raised block where it is drawn",()=>{
  const models={city_step:cuboids([-2,0,-2,2,3,2],[-1,3,.5,1,6,2])};
  const site={boxes:[[10,20,4,4,6]],models:[{name:"city_step",k:1,turn:2,stretch:null}],stations:[]};
  const lookup=surfaces(name=>models[name]);
  for(let seed=1;seed<=12;seed++){
    const {masts}=roofPlan(site,lookup,rng(seed));
    assert.equal(masts.length,1);
    const [mast]=masts;
    assert.ok(Math.abs(mast.y-6)<.01,`seed ${seed} mast height ${mast.y}`);
    assert.ok(mast.z<=20-.5-mastHalf&&mast.z>=18+mastHalf,`seed ${seed} mast z ${mast.z}`);
    assert.ok(Math.abs(mast.x-10)<=1-mastHalf,`seed ${seed} mast x ${mast.x}`);
  }
});
