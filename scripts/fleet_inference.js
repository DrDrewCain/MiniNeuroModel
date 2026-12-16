// @ts-check
/** @typedef {import("./machine_model.js").ModelStatus} ModelStatus */

/** @param {{worker?:()=>Worker,clock?:()=>number}} [options] */
export function startModel({worker=()=>new Worker("/minimac_worker.js",{type:"module"}),clock=()=>performance.now()}={}){
  const started=clock();
  /** @type {ModelStatus} */
  const status={state:"loading",bytes:0,reason:"",readyMs:null};
  /** @type {Worker|null} */
  let service=null;
  /** @param {string} reason */
  function fail(reason){
    if(status.state==="failed")return;
    status.state="failed";status.reason=reason;
    service?.terminate();service=null;
  }
  try{
    service=worker();
    service.onerror=()=>fail("the model worker stopped");
    service.onmessage=({data})=>{
      if(status.state==="failed")return;
      if(Number.isFinite(data?.bytes))status.bytes=data.bytes;
      if(data?.type==="ready"){status.state="ready";status.readyMs=clock()-started;}
      if(data?.type==="error")fail(typeof data.message==="string"?data.message:"the package was refused");
    };
  }catch{fail("this browser cannot start the model worker");}
  return {status:()=>({...status})};
}
