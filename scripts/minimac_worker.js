// @ts-check
import {loadMiniMac} from "./minimac_web.js";
import {createReadout} from "./flight_brain.js";

/** @param {string} name */
async function read(name){
  const response=await fetch("/brain/"+name,{credentials:"same-origin",redirect:"error"});
  if(!response.ok)throw Error("Missing "+name);
  return response.arrayBuffer();
}
let bytes=0;
const ready=loadMiniMac(read,(_,size)=>{
  bytes=size;
  self.postMessage({type:"progress",bytes});
}).then(async net=>{
  const model=await createReadout(net);
  self.postMessage({type:"ready",checkpoint:net.checkpoint,bytes});
  return model;
});
/** @param {unknown} error */
function failed(error){self.postMessage({type:"error",message:error instanceof Error?error.message:"Model unavailable"});}
void ready.catch(failed);
let queue=Promise.resolve();
self.onmessage=({data})=>{
  queue=queue.then(async()=>{
    const model=await ready;
    if(data.type==="feedback"){
      await model.learn(data.vector,data.prediction,data.seconds,data.energy,data.charge);
      self.postMessage({type:"learned",revision:model.revision,shadow:model.shadow()});
      return;
    }
    const start=performance.now(),rows=await model.rank(data.offers);
    self.postMessage({type:"ranking",key:data.key,rows,bytes,ms:Math.round(performance.now()-start)});
  }).catch(failed);
};
