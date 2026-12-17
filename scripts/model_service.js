// @ts-check
import {Unreached,tokenLimit} from "./minimac_web.js";
/** @typedef {import("./minimac_web.js").Reader} Reader */
/** @typedef {import("./minimac_web.js").Progress} Progress */
/** @typedef {{checkpoint:string,warm:()=>Promise<boolean>,encode:(text:string)=>number[],embed:(id:number)=>Float32Array,forward:(sequences:Float32Array[][])=>Promise<{hidden:Float32Array[]}>}} Net */

const textLimit=8;
/** @param {unknown} error @param {string} fallback */
const reason=(error,fallback)=>error instanceof Error?error.message:fallback;
/** @param {unknown} texts @returns {texts is string[]} */
const isTexts=texts=>Array.isArray(texts)&&texts.length>0&&texts.length<=textLimit&&texts.every(text=>typeof text==="string"&&text.length>0&&text.length<=256);

/** @param {{read:Reader,load:(read:Reader,progress:(progress:Progress)=>void)=>Promise<Net>,post:(message:Record<string,unknown>)=>void,warmGapMs?:number}} options */
export function serveModel({read,load,post,warmGapMs=50}){
  let bytes=0,experts=0,expertTotal=0;
  const counts=()=>({bytes,experts,expertTotal});
  /** @param {Progress} progress */
  function progressed(progress){
    bytes=progress.bytes;experts=progress.experts;expertTotal=progress.total;
    post({type:"progress",...counts()});
  }
  let failed=false;
  /** @param {unknown} error */
  function fail(error){
    if(failed)return;
    failed=true;
    post({type:"error",message:reason(error,"the package was refused"),passing:error instanceof Unreached,...counts()});
  }
  const ready=load(read,progressed).then(net=>{
    post({type:"ready",checkpoint:net.checkpoint,...counts()});
    return net;
  });
  ready.catch(fail);
  let warming=false;
  /** @param {Net} net */
  async function warm(net){
    if(warming)return;
    warming=true;
    try{
      while(!failed&&await net.warm())await new Promise(resolve=>setTimeout(resolve,warmGapMs));
    }catch(error){fail(error);}
  }
  /** @param {Net} net @param {unknown} key @param {unknown} texts */
  async function hidden(net,key,texts){
    if(!isTexts(texts)){post({type:"hidden",key,refused:true,error:"give one to "+textLimit+" texts of 1 to 256 characters"});return;}
    try{
      const began=performance.now();
      const ids=texts.map(text=>net.encode(text));
      const tokens=ids.reduce((n,row)=>n+row.length,0);
      if(tokens>tokenLimit){post({type:"hidden",key,refused:true,error:"the texts are "+tokens+" tokens, over the "+tokenLimit+" a call may carry"});return;}
      const sequences=ids.map(row=>row.map(id=>net.embed(id)));
      const encoded=performance.now();
      const {hidden}=await net.forward(sequences);
      post({type:"hidden",key,hidden,tokens:ids.map(row=>row.length),encodeMs:encoded-began,forwardMs:performance.now()-encoded});
    }catch(error){post({type:"hidden",key,error:reason(error,"the forward pass failed")});}
  }
  /** @param {unknown} data */
  return data=>{
    if(typeof data!=="object"||data===null)return;
    if("type" in data&&data.type==="warm")ready.then(warm,()=>{});
    if("type" in data&&data.type==="hidden"){
      const key="key" in data?data.key:undefined,texts="texts" in data?data.texts:undefined;
      ready.then(net=>hidden(net,key,texts),()=>post({type:"hidden",key,error:"the model did not load"}));
    }
  };
}
