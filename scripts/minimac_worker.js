// @ts-check
import {loadMiniMac,brainReader} from "./minimac_web.js";

const warmGapMs=50;
const read=brainReader((url,options)=>fetch(url,options));
/** @param {unknown} error @param {string} fallback */
const reason=(error,fallback)=>error instanceof Error?error.message:fallback;
let bytes=0,experts=0,expertTotal=0;
const counts=()=>({bytes,experts,expertTotal});
/** @param {import("./minimac_web.js").Progress} progress */
function progressed(progress){
  bytes=progress.bytes;experts=progress.experts;expertTotal=progress.total;
  self.postMessage({type:"progress",...counts()});
}
let failed=false;
/** @param {unknown} error */
function fail(error){
  if(failed)return;
  failed=true;
  self.postMessage({type:"error",message:reason(error,"the package was refused"),...counts()});
}
const ready=loadMiniMac(read,progressed).then(net=>{
  self.postMessage({type:"ready",checkpoint:net.checkpoint,...counts()});
  return net;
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
self.onmessage=({data})=>{
  if(data?.type==="warm")ready.then(warm,()=>{});
};
