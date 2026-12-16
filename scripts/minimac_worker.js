// @ts-check
import {loadMiniMac,width} from "./minimac_web.js";
import {loadWorldPackage} from "./world_package.js";

const warmGapMs=50;

/** @param {string} name */
async function read(name){
  const response=await fetch("/brain/"+name,{credentials:"same-origin",redirect:"error"});
  if(!response.ok)throw Error("missing "+name);
  return response.arrayBuffer();
}
/** @param {unknown} error @param {string} fallback */
const reason=(error,fallback)=>error instanceof Error?error.message:fallback;
let trunkBytes=0,worldBytes=0,experts=0,expertTotal=0;
const counts=()=>({bytes:trunkBytes+worldBytes,experts,expertTotal});
/** @param {import("./minimac_web.js").Progress} progress */
function progressed(progress){
  trunkBytes=progress.bytes;experts=progress.experts;expertTotal=progress.total;
  self.postMessage({type:"progress",...counts()});
}
let failed=false;
/** @param {unknown} error */
function fail(error){
  if(failed)return;
  failed=true;
  self.postMessage({type:"error",message:reason(error,"the package was refused"),...counts()});
}
const ready=loadMiniMac(read,progressed).then(async net=>{
  const world=await loadWorldPackage(async name=>{const data=await read("world/"+name);worldBytes+=data.byteLength;return data;},net,width).catch(()=>null);
  self.postMessage({type:"ready",checkpoint:net.checkpoint,...counts(),world:world?{features:world.features,outcomes:world.outcomes,latent:world.latent}:null});
  return {net,world};
});
ready.catch(fail);
let warming=false;
/** @param {{warm:()=>Promise<boolean>}} net */
async function warm(net){
  if(warming)return;
  warming=true;
  try{
    while(!failed&&await net.warm())await new Promise(resolve=>setTimeout(resolve,warmGapMs));
  }catch(error){fail(error);}
}
let queue=Promise.resolve();
self.onmessage=({data})=>{
  if(data?.type==="warm"){ready.then(({net})=>warm(net),()=>{});return;}
  if(data?.type!=="predict")return;
  const key=data.key;
  queue=queue.then(async()=>{
    const {world}=await ready;
    if(!world){self.postMessage({type:"predicted",key,error:"no trained world package"});return;}
    const start=performance.now(),{latents,outcomes,routes}=await world.predict(data.rows);
    self.postMessage({type:"predicted",key,latents,outcomes,routes,ms:performance.now()-start});
  }).catch(error=>{
    self.postMessage({type:"predicted",key,error:reason(error,"prediction failed")});
  });
};
