import test from "node:test";
import assert from "node:assert/strict";
import {createCopier,decisionRecord,outcomeRecord,stepOf,thoughtId,LIMITS,COPY_STOPPED} from "../../scripts/thoughts.js";

const VISIT="0123456789abcdef0123456789abcdef";
const ORIGIN="http://127.0.0.1:7464";
const MODEL="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
const decision=(n,text="drone order: pickup 512 m")=>decisionRecord({visit:VISIT,order:"T"+n,offer:1,place:"chicago",machine:"D1",kind:"drone",t:n,text,template:1,
  steps:[stepOf({option:"D1",kind:"drone",quote:{seconds:100,energy:2},score:130,wh:12,late:false,ruled:null},null)],choice:"D1",by:"planner",why:"not earned yet",rule:"frugal",busy:0,unseen:0,unlisted:0,allowed:300,made:{model:MODEL,lessons:0,learner:1,physics:1,planner:1,seed:null}});

function memorySource(records){
  const rows=records.map((record,i)=>({seq:i+1,record}));
  let mark=0;
  return {rows,mark:()=>mark,pending:async limit=>rows.filter(row=>row.seq>mark).slice(0,limit),confirm:async seq=>{mark=Math.max(mark,seq);}};
}
function clock(){
  const waits=[],queue=[];
  return {waits,queue,later:(run,ms)=>{waits.push(ms);queue.push(run);},
    async next(){const run=queue.shift();assert.ok(run,"a timer was due");run();await settle();},
    async drain(limit=200){for(let n=0;n<limit&&queue.length;n++)await this.next();assert.equal(queue.length,0,"timers left");}};
}
const settle=async()=>{for(let n=0;n<20;n++)await new Promise(resolve=>setImmediate(resolve));};
function server(answer=()=>200){
  const calls=[],kept=[];
  return {calls,kept,fetch:async(url,init)=>{
    const records=JSON.parse(init.body).records;
    calls.push({url,init,records});
    const status=answer(records,calls.length);
    if(status instanceof Error)throw status;
    if(status===200)kept.push(...records);
    return {status};
  }};
}
const copier=(source,net,time,options={})=>createCopier({source,origin:ORIGIN,fetch:net.fetch,later:time.later,signal:()=>new AbortController().signal,...options});

test("records go oldest first in batches of at most 32, and what the server confirmed is never sent again",async()=>{
  const source=memorySource(Array.from({length:70},(_,n)=>decision(n+1)));
  const net=server(),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  assert.deepEqual(net.calls.map(c=>c.records.length),[32,32,6]);
  assert.deepEqual(net.kept.map(r=>r.order),source.rows.map(r=>r.record.order));
  assert.equal(source.mark(),70);
  assert.equal(copy.state().copied,70);
  copy.nudge();
  await time.drain();
  assert.equal(net.calls.length,3);
});

test("a batch is packed by bytes so that no request passes the request limit",async()=>{
  const wide="一".repeat(LIMITS.text);
  const source=memorySource(Array.from({length:20},(_,n)=>decision(n+1,wide)));
  const net=server(),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  assert.ok(net.calls.length>1);
  for(const call of net.calls)assert.ok(new TextEncoder().encode(call.init.body).length<=LIMITS.request);
  assert.equal(net.kept.length,20);
});

test("after a failure the rest is sent again after pauses that grow and then stop growing",async()=>{
  const source=memorySource([decision(1),decision(2)]);
  const net=server((_,call)=>call<=10?Error("connection refused"):call===11?503:200),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  assert.deepEqual(time.waits,[0,2000,4000,8000,16000,32000,64000,128000,256000,300000,300000,300000]);
  assert.equal(net.kept.length,2);
  assert.equal(copy.state().failures,0);
});

test("the pauses start small again after a success",async()=>{
  const source=memorySource([decision(1)]);
  const net=server((_,call)=>call===1||call===3?503:200),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  source.rows.push({seq:2,record:decision(2)});
  copy.nudge();
  await time.drain();
  assert.deepEqual(time.waits,[0,2000,0,2000]);
});

test("a server that does not keep thoughts stops the copy for this visit",async()=>{
  const source=memorySource([decision(1)]);
  const net=server(()=>404),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  copy.nudge();
  await time.drain();
  assert.equal(net.calls.length,1);
  assert.equal(copy.state().stopped,COPY_STOPPED.notKept);
  assert.equal(source.mark(),0);
});

test("a full store on the server stops the copy and says so",async()=>{
  const source=memorySource([decision(1)]);
  const net=server(()=>507),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  copy.nudge();
  await time.drain();
  assert.equal(net.calls.length,1);
  assert.equal(copy.state().stopped,COPY_STOPPED.full);
});

test("a refused batch is sent again one record at a time, the bad record is counted and the rest goes through",async()=>{
  const source=memorySource(Array.from({length:5},(_,n)=>decision(n+1)));
  const net=server(records=>records.some(r=>r.order==="T3")?400:200),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  assert.deepEqual(net.calls.map(c=>c.records.length),[5,1,1,1,1,1]);
  assert.deepEqual(net.kept.map(r=>r.order),["T1","T2","T4","T5"]);
  assert.equal(copy.state().refused,1);
  assert.equal(copy.state().stopped,null);
  assert.equal(source.mark(),5);
});

test("three records refused in a row stop the copy rather than refusing them all",async()=>{
  const source=memorySource(Array.from({length:40},(_,n)=>decision(n+1)));
  const net=server(()=>400),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  assert.deepEqual(net.calls.map(c=>c.records.length),[32,1,1,1]);
  assert.equal(copy.state().stopped,COPY_STOPPED.refused);
  assert.equal(copy.state().refused,3);
  assert.equal(source.mark(),3);
});

test("records refused one at a time as they arrive also stop the copy after three",async()=>{
  const source=memorySource([]);
  const net=server(()=>400),time=clock(),copy=copier(source,net,time);
  for(let n=1;n<=5;n++){
    source.rows.push({seq:n,record:decision(n)});
    copy.nudge();
    await time.drain();
  }
  assert.equal(net.calls.length,3);
  assert.equal(copy.state().refused,3);
  assert.equal(copy.state().stopped,COPY_STOPPED.refused);
});

test("a refused record between accepted ones is skipped and the copy goes on",async()=>{
  const source=memorySource([]);
  const net=server(records=>records[0].order==="T2"||records[0].order==="T4"?400:200),time=clock(),copy=copier(source,net,time);
  for(let n=1;n<=6;n++){
    source.rows.push({seq:n,record:decision(n)});
    copy.nudge();
    await time.drain();
  }
  assert.deepEqual(net.kept.map(r=>r.order),["T1","T3","T5","T6"]);
  assert.equal(copy.state().refused,2);
  assert.equal(copy.state().stopped,null);
});

for(const origin of ["https://127.0.0.1:7464","http://localhost:7464","http://evil.example","null","","http://127.0.0.1:7464/x","http://127.0.0.1.evil.example:80","http://127.0.0.1"])
  test("a page at "+JSON.stringify(origin)+" never sends anything",async()=>{
    const source=memorySource([decision(1)]);
    const net=server(),time=clock(),copy=copier(source,net,time,{origin});
    copy.nudge();
    await time.drain();
    assert.equal(net.calls.length,0);
    assert.equal(copy.state().stopped,COPY_STOPPED.off);
  });

test("the request goes to the page's own server, never follows a redirect and carries the page's headers",async()=>{
  const source=memorySource([decision(1),outcomeRecord({id:thoughtId(VISIT,"T1",1),seconds:90,energy:1.5,error:null,taught:true,why:null})]);
  const net=server(),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  const [{url,init}]=net.calls;
  assert.equal(url,ORIGIN+"/thoughts");
  assert.equal(init.method,"POST");
  assert.equal(init.mode,"same-origin");
  assert.equal(init.credentials,"same-origin");
  assert.equal(init.redirect,"error");
  assert.equal(init.cache,"no-store");
  assert.deepEqual(init.headers,{"Content-Type":"application/json","X-MiniMac":"1"});
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(init.body),{records:source.rows.map(r=>r.record)});
});

test("a nudge never waits for the network, and a hanging request is given up and sent again",async()=>{
  const source=memorySource([decision(1)]);
  const controllers=[];
  let calls=0;
  const fetch=(url,init)=>{calls++;return calls===1?new Promise((_,reject)=>init.signal.addEventListener("abort",()=>reject(Error("aborted")))):Promise.resolve({status:200});};
  const time=clock();
  const copy=createCopier({source,origin:ORIGIN,fetch,later:time.later,signal:()=>{const c=new AbortController();controllers.push(c);return c.signal;}});
  assert.equal(copy.nudge(),undefined);
  await time.next();
  assert.equal(copy.state().busy,true);
  copy.nudge();
  assert.equal(time.queue.length,0);
  controllers[0].abort();
  await settle();
  assert.equal(copy.state().failures,1);
  await time.drain();
  assert.equal(calls,2);
  assert.equal(source.mark(),1);
});

test("a record added while a request is out is sent after it",async()=>{
  const source=memorySource([decision(1)]);
  let release=()=>{};
  const net=server(),time=clock();
  const fetch=(url,init)=>net.calls.length?net.fetch(url,init):new Promise(resolve=>{release=()=>resolve(net.fetch(url,init));});
  const copy=createCopier({source,origin:ORIGIN,fetch,later:time.later,signal:()=>new AbortController().signal});
  copy.nudge();
  await time.next();
  source.rows.push({seq:2,record:decision(2)});
  copy.nudge();
  release();
  await settle();
  await time.drain();
  assert.deepEqual(net.kept.map(r=>r.order),["T1","T2"]);
});

test("a store that cannot be read is tried again later and nothing is thrown at the page",async()=>{
  let reads=0;
  const source={pending:async()=>{reads++;if(reads===1)throw Error("blocked");return [];},confirm:async()=>{}};
  const net=server(),time=clock(),copy=copier(source,net,time);
  copy.nudge();
  await time.drain();
  assert.deepEqual(time.waits,[0,2000]);
  assert.equal(copy.state().failures,0);
});

test("a change of state is told, and a listener that throws changes nothing",async()=>{
  const source=memorySource([decision(1)]);
  let told=0;
  const net=server(),time=clock(),copy=copier(source,net,time,{onChange:()=>{told++;throw Error("listener");}});
  copy.nudge();
  await time.drain();
  assert.ok(told>0);
  assert.equal(net.kept.length,1);
});
