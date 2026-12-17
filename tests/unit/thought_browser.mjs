import {spawn} from "node:child_process";

const [port,chrome,profile]=process.argv.slice(2);
const origin="http://127.0.0.1:"+port;

const scenario=async()=>{
  const T=await import("/thoughts.js");
  const visit=T.newVisit();
  const model="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
  const decide=(n,place="chicago")=>T.decisionRecord({visit,order:"T"+n,offer:1,place,machine:"D1",kind:"drone",t:n,text:"drone order\nnumber "+n+" é \u{1F681}",template:1,
    steps:[T.stepOf({option:"D1",kind:"drone",quote:{seconds:100,energy:2},score:130,wh:12,late:false,ruled:null},n%2?{seconds:90+n,energy:2}:undefined)],choice:"D1",by:"planner",why:n%2?"not earned yet":"model not ready",rule:"frugal",busy:0,unseen:0,unlisted:0,allowed:300,
    made:{model,lessons:n,learner:1,physics:1,planner:1,seed:null}});
  const end=n=>T.outcomeRecord({id:T.thoughtId(visit,"T"+n,1),seconds:88,energy:1.9,error:null,taught:true,why:null});
  const orders=rows=>rows.map(({record})=>record.type==="decision"?"d"+record.order:"o"+record.id.split(":")[1]);
  const play=async backend=>{
    const store=T.thoughtStore({backend,cap:6,batch:4});
    const first=await Promise.all([decide(1),decide(1,"boston"),end(1),decide(2),end(2),decide(3)].map(r=>store.add(r)));
    const second=await Promise.all([decide(4),decide(5)].map(r=>store.add(r)));
    return {store,first,second,pending:orders(await store.pending(100)),state:store.state()};
  };
  const name="thought-check-"+visit;
  const idb=await play(T.indexedBackend(indexedDB,name));
  const memory=await play(T.memoryBackend());
  const reopened=T.thoughtStore({backend:T.indexedBackend(indexedDB,name)});
  await reopened.ready;
  const again=await reopened.add(decide(2,"elsewhere"));
  const records=(await reopened.pending(100)).map(row=>row.record);
  const copier=T.createCopier({source:reopened,origin:location.origin});
  copier.nudge();
  const began=Date.now();
  while((await reopened.pending(100)).length&&!copier.state().stopped&&Date.now()-began<20000)await new Promise(r=>setTimeout(r,20));
  const last=T.thoughtStore({backend:T.indexedBackend(indexedDB,name)});
  await last.ready;
  const left=(await last.pending(100)).length,lastState=last.state();
  const pieces=[];
  let before=null;
  for(let k=0;k<3;k++){
    const piece=await last.history({before,limit:2});
    pieces.push({orders:piece.entries.map(entry=>entry.decision.order+(entry.outcome?"+":"")),end:piece.next===null});
    before=piece.next;
  }
  const next=[...T.THOUGHT_UPGRADES,(db,tx)=>{tx.objectStore("thoughts").createIndex("t","t");}];
  const upgraded=T.thoughtStore({backend:T.indexedBackend(indexedDB,name,next)});
  await upgraded.ready;
  const afterUpgrade={state:upgraded.state(),pending:(await upgraded.pending(100)).length,again:await upgraded.add(decide(2,"elsewhere")),fresh:await upgraded.add(decide(6))};
  afterUpgrade.pendingNow=orders(await upgraded.pending(100));
  const older=T.thoughtStore({backend:T.indexedBackend(indexedDB,name)});
  await older.ready;
  const olderAdd=await older.add(decide(7));
  const shape=await new Promise((resolve,reject)=>{
    const request=indexedDB.open(name);
    request.onsuccess=()=>{const db=request.result,tx=db.transaction("thoughts","readonly"),rows=tx.objectStore("thoughts");
      const count=rows.count();count.onsuccess=()=>{resolve({version:db.version,indexes:Array.from(rows.indexNames).sort(),rows:count.result});db.close();};};
    request.onerror=()=>reject(request.error);
  });
  return {idb:{first:idb.first,second:idb.second,pending:idb.pending,state:idb.state},memory:{first:memory.first,second:memory.second,pending:memory.pending,state:memory.state},
    reopened:reopened.state(),again,records,copier:copier.state(),left,lastState,pieces,afterUpgrade,older:{state:older.state(),add:olderAdd},shape};
};

const browser=spawn(chrome,["--headless=new","--remote-debugging-port=0","--user-data-dir="+profile,"--no-first-run","--no-default-browser-check",
  "--disable-extensions","--disable-background-networking","--disable-component-update","--disable-sync","--disable-default-apps",
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1","about:blank"],{stdio:["ignore","ignore","pipe"]});
const exited=new Promise(resolve=>browser.on("exit",resolve));
try{
  const endpoint=await new Promise((resolve,reject)=>{
    let said="";
    browser.stderr.on("data",chunk=>{said+=chunk;const found=/DevTools listening on (ws:\/\/\S+)/.exec(said);if(found)resolve(found[1]);});
    browser.on("exit",()=>reject(Error("Chrome stopped: "+said)));
    setTimeout(()=>reject(Error("Chrome did not start")),30000);
  });
  const socket=new WebSocket(endpoint);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  const waiting=new Map();
  let next=0;
  socket.onmessage=({data})=>{
    const message=JSON.parse(data);
    const caller=waiting.get(message.id);
    if(!caller)return;
    waiting.delete(message.id);
    if(message.error)caller.reject(Error(JSON.stringify(message.error)));
    else caller.resolve(message.result);
  };
  const send=(method,params={},sessionId=undefined)=>new Promise((resolve,reject)=>{
    const id=++next;
    waiting.set(id,{resolve,reject});
    socket.send(JSON.stringify({id,method,params,sessionId}));
  });
  const {targetId}=await send("Target.createTarget",{url:origin+"/thoughts.js"});
  const {sessionId}=await send("Target.attachToTarget",{targetId,flatten:true});
  const evaluate=async expression=>{
    const reply=await send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true},sessionId);
    if(reply.exceptionDetails)throw Error(JSON.stringify(reply.exceptionDetails));
    return reply.result.value;
  };
  const began=Date.now();
  while(await evaluate("location.origin+' '+document.readyState")!==origin+" complete"){
    if(Date.now()-began>20000)throw Error("the page did not load");
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  console.log(JSON.stringify(await evaluate("("+scenario.toString()+")()")));
  socket.close();
}finally{
  browser.kill();
  await exited;
}
