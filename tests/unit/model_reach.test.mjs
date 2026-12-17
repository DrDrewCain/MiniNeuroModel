import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {brainReader,Unreached} from "../../scripts/minimac_web.js";
import {serveModel} from "../../scripts/model_service.js";
import {startModel} from "../../scripts/fleet_inference.js";

const realFetch=globalThis.fetch.bind(globalThis);

async function until(check,ms=5000){
  const start=Date.now();
  while(!check()){
    if(Date.now()-start>ms)throw Error("timed out");
    await new Promise(resolve=>setTimeout(resolve,5));
  }
}

const answer=(status,bytes=null,length=bytes?.length)=>({ok:status>=200&&status<300,status,headers:new Headers(length===undefined?{}:{"Content-Length":String(length)}),body:{cancel:async()=>{}},arrayBuffer:async()=>new Uint8Array(bytes??[]).buffer});

test("the brain reader tells a server that did not answer from a file that is wrong",async()=>{
  await assert.rejects(brainReader(async()=>{throw new TypeError("fetch failed");})("manifest.json",null),error=>error instanceof Unreached&&error.message==="the page could not reach the model's file manifest.json");
  await assert.rejects(brainReader(async()=>answer(503))("layer-3.bin",16),error=>error instanceof Unreached&&error.message==="the server answered 503 for layer-3.bin");
  const cut={...answer(200,null,16),arrayBuffer:async()=>{throw new TypeError("terminated");}};
  await assert.rejects(brainReader(async()=>cut)("layer-3.bin",16),error=>error instanceof Unreached&&error.message==="the download of layer-3.bin broke off");
  await assert.rejects(brainReader(async()=>answer(200,new Array(15).fill(7),16))("layer-3.bin",16),error=>error instanceof Unreached&&/layer-3\.bin ended after 15 of 16 bytes/.test(error.message));
  await assert.rejects(brainReader(async()=>answer(404))("layer-3.bin",16),error=>!(error instanceof Unreached)&&error.message==="missing layer-3.bin");
  await assert.rejects(brainReader(async()=>answer(200,new Array(17).fill(7)))("layer-3.bin",16),error=>!(error instanceof Unreached));
});

const fakeNet=({warm=async()=>false}={})=>({checkpoint:"minimac-13",warm,encode:()=>[1,2],embed:()=>new Float32Array(896),forward:async()=>({hidden:[new Float32Array(896)]})});

test("the model service says whether a failed load or warm-up may pass, and a package that does not match may not",async()=>{
  const cases=[
    {load:async()=>{throw new Unreached("the server answered 502 for vocab.bin");},passing:true},
    {load:async()=>{throw Error("MiniMac-13 manifest mismatch");},passing:false},
    {load:async()=>{throw Error("no room in memory for 1,013 MB of weights");},passing:false},
    {load:async()=>fakeNet({warm:async()=>{throw new Unreached("the page could not reach the model's file expert-3-7.bin");}}),warm:true,passing:true},
    {load:async()=>fakeNet({warm:async()=>{throw Error("MiniMac-13 shard mismatch expert-3-7.bin");}}),warm:true,passing:false}
  ];
  for(const {load,warm,passing} of cases){
    const posted=[];
    const serve=serveModel({read:async()=>new ArrayBuffer(0),load,post:message=>posted.push(message)});
    if(warm){await until(()=>posted.some(m=>m.type==="ready"));serve({type:"warm"});}
    await until(()=>posted.some(m=>m.type==="error"));
    const errors=posted.filter(m=>m.type==="error");
    assert.equal(errors.length,1);
    assert.equal(errors[0].passing,passing,errors[0].message);
  }
});

test("the real worker says a server that is away may pass",async()=>{
  const posted=[];
  Object.assign(globalThis,{self:globalThis,postMessage:message=>posted.push(message),fetch:async()=>{throw new TypeError("fetch failed");}});
  await import("../../scripts/minimac_worker.js?away");
  await until(()=>posted.some(m=>m.type==="error"));
  assert.deepEqual(posted.filter(m=>m.type==="error").map(m=>[m.message,m.passing]),[["the page could not reach the model's file manifest.json",true]]);
});

test("a server that is away for the first try and back for the second gives a ready model, with one worker at a time",async()=>{
  const port=await new Promise(resolve=>{const probe=createServer().listen(0,"127.0.0.1",()=>{const {port}=probe.address();probe.close(()=>resolve(port));});});
  const manifest=Buffer.from("{}");
  const server=createServer((request,response)=>{
    if(request.url!=="/brain/manifest.json"){response.writeHead(404).end();return;}
    response.writeHead(200,{"Content-Length":String(manifest.length)}).end(manifest);
  });
  const get=(url,options)=>realFetch("http://127.0.0.1:"+port+url,{redirect:options.redirect});
  const load=async read=>{await read("manifest.json",null);return fakeNet();};
  const made=[];
  const worker=()=>{
    const w={onmessage:null,onerror:null,terminated:false,postMessage(){},terminate(){w.terminated=true;}};
    serveModel({read:brainReader(get),load,post:message=>{if(!w.terminated)queueMicrotask(()=>w.onmessage?.({data:message}));}});
    made.push(w);
    return w;
  };
  const states=[];
  let model=null;
  const timer=(fn,ms)=>{const handle=setTimeout(fn,ms);handle.unref();return handle;};
  model=startModel({worker,timer,cancel:clearTimeout,pauses:[300,10000],warmAfter:60000,onChange:()=>{const s=model?.status();if(s&&states.at(-1)!==s.state)states.push(s.state);}});
  try{
    await until(()=>model.status().state==="restarting");
    assert.equal(model.status().reason,"the page could not reach the model's file manifest.json");
    assert.equal(made.filter(w=>!w.terminated).length,0);
    await new Promise(resolve=>server.listen(port,"127.0.0.1",resolve));
    await until(()=>model.status().state==="ready");
    assert.deepEqual([made.length,made.filter(w=>!w.terminated).length],[2,1]);
    assert.ok(states.includes("restarting")&&states.at(-1)==="ready",states.join(" "));
  }finally{
    for(const w of made)w.terminate();
    await new Promise(resolve=>server.listening?server.close(resolve):resolve());
  }
});
