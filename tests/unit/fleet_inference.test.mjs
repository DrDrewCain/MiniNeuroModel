import test from "node:test";
import assert from "node:assert/strict";
import {startModel} from "../../scripts/fleet_inference.js";
import {modelCard} from "../../scripts/machine_model.js";

function harness({pauses=[0,10000,20000],passDeadline=30000}={}){
  const made=[],timers=[];
  let hidden=false;
  const worker=()=>{
    const w={sent:[],onmessage:null,onerror:null,terminated:false,postMessage(message){w.sent.push(message);},terminate(){w.terminated=true;},say(data){w.onmessage?.({data});}};
    made.push(w);
    return w;
  };
  const model=startModel({worker,timer:(fn,ms)=>{timers.push({fn,ms,live:true});return timers.length-1;},cancel:i=>{if(timers[i])timers[i].live=false;},pauses,passDeadline,hidden:()=>hidden});
  const alive=()=>made.filter(w=>!w.terminated).length;
  const fire=ms=>{const t=timers.findLast(t=>t.live&&t.ms===ms);assert.ok(t,"a timer of "+ms+" ms");t.live=false;t.fn();};
  const ready=w=>w.say({type:"ready",bytes:1_013_600_000,experts:0,expertTotal:101});
  return {model,made,timers,alive,fire,ready,set hidden(v){hidden=v;}};
}

const vector=()=>Float32Array.from({length:896},(_,i)=>i/896);

test("a worker that dies starts again by itself, at once and then after growing pauses, with never two workers alive",()=>{
  const h=harness();
  assert.equal(h.made.length,1);
  h.made[0].onerror();
  assert.equal(h.made[0].terminated,true);
  assert.deepEqual([h.model.status().state,h.model.status().retryMs,h.model.status().restarts],["restarting",0,1]);
  assert.equal(h.alive(),0);
  h.fire(0);
  assert.deepEqual([h.made.length,h.alive(),h.model.status().state],[2,1,"loading"]);
  h.made[1].onerror();
  assert.equal(h.model.status().retryMs,10000);
  assert.equal(modelCard(h.model.status()).lines[0],"Starting again in 10 s · the model worker stopped");
  h.fire(10000);
  h.made[2].onerror();
  h.fire(20000);
  h.made[3].onerror();
  assert.equal(h.model.status().retryMs,20000,"the pause stops growing at the last one");
  h.fire(20000);
  assert.deepEqual([h.made.length,h.alive()],[5,1]);
  h.made[0].onerror();h.made[1].say({type:"ready",bytes:1});
  assert.equal(h.model.status().state,"loading","an old worker's last words change nothing");
});

test("an answered pass makes the next restart immediate again",async()=>{
  const h=harness();
  h.made[0].onerror();h.fire(0);h.made[1].onerror();h.fire(10000);
  const w=h.made[2];
  h.ready(w);
  const pass=h.model.hidden(["drone order"]);
  const sent=w.sent.find(m=>m.type==="hidden");
  w.say({type:"hidden",key:sent.key,hidden:[vector()],tokens:[60],forwardMs:980});
  assert.equal((await pass).hidden[0].length,896);
  w.onerror();
  assert.equal(h.model.status().retryMs,0);
});

test("a pass that fails or runs past its deadline starts the worker again, a refused request does not, and time in a hidden tab never counts",async()=>{
  const h=harness();
  const w=h.made[0];
  h.ready(w);
  const refused=h.model.hidden(["x".repeat(300)]);
  w.say({type:"hidden",key:w.sent.at(-1).key,refused:true,error:"give one to 8 texts of 1 to 256 characters"});
  assert.deepEqual(await refused,{refused:"give one to 8 texts of 1 to 256 characters"});
  assert.equal(h.model.status().state,"ready");

  const slow=h.model.hidden(["drone order"]);
  h.hidden=true;
  h.fire(30000);
  assert.equal(h.model.status().state,"ready","a deadline that ends while the tab is hidden waits again");
  h.hidden=false;
  h.model.wake();
  assert.equal(h.timers.filter(t=>t.live&&t.ms===30000).length,1,"waking re-arms one deadline, never two");
  h.fire(30000);
  assert.equal(await slow,null);
  assert.deepEqual([h.model.status().state,h.model.status().reason],["restarting","a pass took longer than 30 s"]);
  h.fire(0);
  const next=h.made[1];
  h.ready(next);
  const broken=h.model.hidden(["drone order"]);
  next.say({type:"hidden",key:next.sent.at(-1).key,error:"the forward pass failed"});
  assert.equal(await broken,null);
  assert.deepEqual([h.model.status().state,h.model.status().reason],["restarting","a pass failed: the forward pass failed"]);
  assert.equal(await h.model.hidden(["drone order"]),null,"no pass is sent while it starts again");
});

test("a package that does not match or does not fit fails for good, says so plainly, and no other worker is started",()=>{
  for(const message of ["MiniMac-13 shard mismatch layer-3.bin","MiniMac-13 manifest mismatch","no room in memory for 1,013 MB of weights"]){
    const h=harness();
    h.made[0].say({type:"error",message,bytes:4096});
    h.made[0].onerror?.();
    assert.equal(h.model.status().state,"failed");
    assert.equal(h.made.length,1);
    assert.equal(h.made[0].terminated,true);
    assert.equal(h.timers.length,0);
    assert.match(modelCard(h.model.status()).lines[0],/^Could not load · (the file layer-3\.bin does not match the package's list of files|the package's list of files is not the one this page was built for|no room in memory for 1,013 MB of weights) · the simulator goes on without it$/);
  }
});

test("a load the server did not answer starts again with the pauses, and a package that does not match after that still fails for good",()=>{
  const h=harness();
  h.made[0].say({type:"error",passing:true,message:"the page could not reach the model's file manifest.json"});
  assert.deepEqual([h.model.status().state,h.model.status().retryMs,h.alive()],["restarting",0,0]);
  assert.equal(modelCard(h.model.status()).lines[0],"Starting again now · the page could not reach the model's file manifest.json");
  h.fire(0);
  h.made[1].say({type:"error",passing:true,message:"the server answered 503 for layer-3.bin"});
  assert.deepEqual([h.model.status().state,h.model.status().retryMs],["restarting",10000]);
  h.fire(10000);
  h.ready(h.made[2]);
  assert.deepEqual([h.model.status().state,h.alive()],["ready",1]);
  h.made[2].say({type:"error",passing:false,message:"MiniMac-13 manifest mismatch"});
  assert.deepEqual([h.model.status().state,h.alive(),h.made.length],["failed",0,3]);
});
