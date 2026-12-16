// @ts-check
import {loadMiniMac,brainReader,tokenLimit} from "./minimac_web.js";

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
const textLimit=8;
/** @param {unknown} texts @returns {texts is string[]} */
const isTexts=texts=>Array.isArray(texts)&&texts.length>0&&texts.length<=textLimit&&texts.every(text=>typeof text==="string"&&text.length>0&&text.length<=256);
/** @typedef {{encode:(text:string)=>number[],embed:(id:number)=>Float32Array,forward:(sequences:Float32Array[][])=>Promise<{hidden:Float32Array[]}>}} Net */
/** @param {Net} net @param {unknown} key @param {unknown} texts */
async function hidden(net,key,texts){
  if(!isTexts(texts)){self.postMessage({type:"hidden",key,refused:true,error:"give one to "+textLimit+" texts of 1 to 256 characters"});return;}
  try{
    const began=performance.now();
    const ids=texts.map(text=>net.encode(text));
    const tokens=ids.reduce((n,row)=>n+row.length,0);
    if(tokens>tokenLimit){self.postMessage({type:"hidden",key,refused:true,error:"the texts are "+tokens+" tokens, over the "+tokenLimit+" a call may carry"});return;}
    const sequences=ids.map(row=>row.map(id=>net.embed(id)));
    const encoded=performance.now();
    const {hidden}=await net.forward(sequences);
    self.postMessage({type:"hidden",key,hidden,tokens:ids.map(row=>row.length),encodeMs:encoded-began,forwardMs:performance.now()-encoded});
  }catch(error){self.postMessage({type:"hidden",key,error:reason(error,"the forward pass failed")});}
}
self.onmessage=({data})=>{
  if(data?.type==="warm")ready.then(warm,()=>{});
  if(data?.type==="hidden")ready.then(net=>hidden(net,data.key,data.texts),()=>self.postMessage({type:"hidden",key:data.key,error:"the model did not load"}));
};
