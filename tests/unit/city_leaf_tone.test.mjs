import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {treeParts,leafAtlas,WOOD_TREE} from "../../scripts/city_trees.js";
import {readCity} from "./city_file.mjs";

const layer=readCity("kyiv");
const fetched=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>layer});
const site=await loadCitySite({city:{slug:"kyiv",area:0},seed:7,label:"Kyiv"},null).finally(()=>{globalThis.fetch=fetched;});

const first=(root,prefix)=>{let found=null;root.traverse(o=>{if(!found&&o.isMesh&&o.name.startsWith(prefix))found=o;});return found;};
const mean=values=>values.reduce((s,v)=>s+v,0)/values.length;

function cardTone(parts){
  return mean(parts.color.filter((_,i)=>parts.leaf[Math.floor(i/3)]===1));
}

function atlasTone(){
  const {data}=leafAtlas(256),tones=[];
  for(let k=0;k<data.length;k+=4)if(data[k+3]>107)tones.push(data[k]/255);
  return mean(tones);
}

test("near leaves and far canopies share one leaf tone, so woods and street trees show no seam where they swap",()=>{
  const root=new T.Group(),release=site.city.build(T,root);
  for(let k=0;k<40;k++)site.city.focus([{x:-60,y:3,z:-200}]);
  const far=first(root,"City woods far"),close=first(root,"City woods near");
  assert.ok(far&&close);
  const colours=far.geometry.getAttribute("color").array,farTone=[0,1,2].map(c=>mean(Array.from(colours).filter((_,i)=>i%3===c)));
  const leafTint=close.material.userData.leafTint??null;
  assert.ok(leafTint,"near leaves carry a leaf tint");
  for(const parts of [treeParts(),treeParts(WOOD_TREE)]){
    const shade=cardTone(parts)*atlasTone();
    const nearTone=[leafTint.r,leafTint.g,leafTint.b].map(v=>v*shade);
    nearTone.forEach((v,c)=>assert.ok(Math.abs(v/farTone[c]-1)<.2,"channel "+c+": near "+v.toFixed(3)+" far "+farTone[c].toFixed(3)));
  }
  release();
});
