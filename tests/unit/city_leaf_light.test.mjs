import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../data/robots-10/three.module.min.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {LEAF_PASS} from "../../scripts/city_trees.js";
import {readCity} from "./city_file.mjs";

const layer=readCity("kyiv"),fetched=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>layer});
const site=await loadCitySite({city:{slug:"kyiv",area:0},seed:7,label:"Kyiv"},null).finally(()=>{globalThis.fetch=fetched;});

const resolve=source=>source.replace(/#include <(\w+)>/g,(_,name)=>resolve(T.ShaderChunk[name]??""));
const first=(root,prefix)=>{let found=null;root.traverse(o=>{if(!found&&o.isMesh&&o.name.startsWith(prefix))found=o;});return found;};
const arity=list=>list.split(",").length;

function nearLeafShader(){
  const root=new T.Group(),release=site.city.build(T,root);
  for(let k=0;k<40;k++)site.city.focus([{x:-60,y:3,z:-200}]);
  const near=first(root,"City woods near");
  const program={vertexShader:T.ShaderLib.standard.vertexShader,fragmentShader:T.ShaderLib.standard.fragmentShader,uniforms:{}};
  near.material.onBeforeCompile(program);
  release();
  return resolve(program.fragmentShader);
}

test("back-lit leaves lose the grazing sheen that turned them tan and pass a greener light through instead",()=>{
  const fragment=nearLeafShader();
  const stock=fragment.search(/#define RE_Direct\s+RE_Direct_Physical/),leafy=fragment.indexOf("#define RE_Direct("),call=fragment.indexOf("RE_Direct( directLight");
  assert.ok(stock>=0&&leafy>stock&&call>leafy);
  const [,declared]=T.ShaderChunk.lights_physical_pars_fragment.match(/void RE_Direct_Physical\(([^)]*)\)/);
  const [,macro,body]=fragment.slice(leafy).match(/#define RE_Direct\(([^)]*)\)(.*)/);
  assert.equal(arity(macro),arity(declared));
  assert.match(body,/directSpecular=mix\(reflected\.directSpecular,citySheen,cityLeaf\)/);
  assert.match(body,/saturate\(-dot\(view,light\.direction\)\)/);
  assert.ok(LEAF_PASS[1]>1&&LEAF_PASS[0]<1&&LEAF_PASS[2]<LEAF_PASS[0]);
});
