// @ts-check
import {loadMiniMac} from "./minimac_web.js";

/** @param {string} name */
async function read(name){
  const response=await fetch("/brain/"+name,{credentials:"same-origin",redirect:"error"});
  if(!response.ok)throw Error("missing "+name);
  return response.arrayBuffer();
}
let bytes=0;
loadMiniMac(read,(_,size)=>{
  bytes=size;
  self.postMessage({type:"progress",bytes});
}).then(net=>{
  self.postMessage({type:"ready",checkpoint:net.checkpoint,bytes});
},error=>{
  self.postMessage({type:"error",message:error instanceof Error?error.message:"the package was refused",bytes});
});
