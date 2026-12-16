// @ts-check
import {loadMiniMac,width} from "./minimac_web.js";
import {loadWorldPackage} from "./world_package.js";

/** @param {string} name */
async function read(name){
  const response=await fetch("/brain/"+name,{credentials:"same-origin",redirect:"error"});
  if(!response.ok)throw Error("missing "+name);
  return response.arrayBuffer();
}
let bytes=0;
/** @param {number} _ @param {number} size */
const counted=(_,size)=>{bytes=size;self.postMessage({type:"progress",bytes});};
const ready=loadMiniMac(read,counted).then(async net=>{
  const world=await loadWorldPackage(async name=>{const data=await read("world/"+name);bytes+=data.byteLength;return data;},net,width).catch(()=>null);
  self.postMessage({type:"ready",checkpoint:net.checkpoint,bytes,world:world?{features:world.features,outcomes:world.outcomes,latent:world.latent}:null});
  return world;
});
ready.catch(error=>{
  self.postMessage({type:"error",message:error instanceof Error?error.message:"the package was refused",bytes});
});
let queue=Promise.resolve();
self.onmessage=({data})=>{
  if(data?.type!=="predict")return;
  const key=data.key;
  queue=queue.then(async()=>{
    const world=await ready;
    if(!world){self.postMessage({type:"predicted",key,error:"no trained world package"});return;}
    const start=performance.now(),{latents,outcomes,routes}=await world.predict(data.rows);
    self.postMessage({type:"predicted",key,latents,outcomes,routes,ms:performance.now()-start});
  }).catch(error=>{
    self.postMessage({type:"predicted",key,error:error instanceof Error?error.message:"prediction failed"});
  });
};
