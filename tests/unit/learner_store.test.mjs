import test from "node:test";
import assert from "node:assert/strict";
import {serialize} from "node:v8";
import {serveLearner} from "../../scripts/learner_service.js";
import {KIND_CAP} from "../../scripts/live_learner.js";
import {HEADS,QUOTE,BLEND,MINIMAC_HEAD,RAW_HEAD} from "../../scripts/live_model.js";
import {mapStore} from "./lesson_store.mjs";

function seeded(seed){
  let a=seed>>>0;
  return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};
}

test("each delivery writes one lesson and the place's counts, never the whole memory, so a write does not grow with the lessons",async()=>{
  const store=mapStore(),random=seeded(5);
  const serve=serveLearner({post:()=>{},store});
  serve({type:"use",place:"camp",heads:HEADS,quote:QUOTE});
  for(let n=1;n<=60;n++){
    const job="S"+n+"#1",machine="D"+(1+n%6);
    serve({type:"offer",place:"camp",job,kind:"drone",machine,t:n,quote:{seconds:60,energy:20},inputs:{[RAW_HEAD]:Array.from({length:10},()=>Math.round(random()*1000))}});
    serve({type:"hear",place:"camp",job,head:MINIMAC_HEAD,vector:Float32Array.from({length:896},()=>random()*4-2)});
    await serve({type:"deliver",place:"camp",job,kind:"drone",machine,outcome:{seconds:50+random()*20,energy:5+random()},teaches:true});
  }
  const sizes=store.writes.map(write=>serialize(write).length);
  assert.equal(sizes.length,60);
  assert.ok(sizes.at(-1)<8000,"a write is "+sizes.at(-1)+" bytes");
  assert.ok(sizes.at(-1)-sizes[9]<1000,"a write grew from "+sizes[9]+" to "+sizes.at(-1)+" bytes");
});

test("a lesson's vector leaves with the kind's cap and the lesson with its machine's, in the same write, and a reload replays the rest to exactly the same learner",async()=>{
  const store=mapStore(),heads={[RAW_HEAD]:{physics:1}};
  const posts=[[],[]];
  const first=serveLearner({post:message=>posts[0].push(message),store});
  first({type:"use",place:"p",heads,quote:QUOTE});
  const facts=n=>[n%17,(n*7)%11,(n*3)%5];
  for(let n=1;n<=KIND_CAP+20;n++){
    const x=facts(n);
    const machine=n<=KIND_CAP?"D1":"D"+(1+n%2);
    first({type:"offer",place:"p",job:"J"+n+"#1",kind:"drone",machine,t:n,quote:{seconds:50,energy:5},inputs:{[RAW_HEAD]:x}});
    await first({type:"deliver",place:"p",job:"J"+n+"#1",kind:"drone",machine,outcome:{seconds:40+2*x[0]+x[1],energy:4+x[2]/10},teaches:true});
  }
  assert.equal(store.inputs.size,KIND_CAP,"the vectors kept are the kind's last "+KIND_CAP);
  assert.equal(store.lessons.size,KIND_CAP+10,"D1's last "+KIND_CAP+" lessons stay for its own shift, and D2's ten");
  assert.deepEqual(store.writes.at(-1).change.drop,[[20,RAW_HEAD]]);
  assert.deepEqual(store.writes.at(-1).change.remove,[10],"lesson 20 stays for D1's own shift, and lesson 10 has just left it");
  assert.ok(store.lessons.has("p\u000020")&&!store.inputs.has("p\u000020\u0000"+RAW_HEAD));
  const second=serveLearner({post:message=>posts[1].push(message),store});
  await second({type:"use",place:"p",heads,quote:QUOTE});
  const used=posts[1].find(message=>message.type==="used");
  assert.deepEqual([used.loaded,used.refused,used.taught[RAW_HEAD]],[[RAW_HEAD],[],KIND_CAP+20]);
  for(const serve of [first,second])await serve({type:"offer",place:"p",job:"Q#1",kind:"drone",machine:"D1",t:999,quote:{seconds:50,energy:5},inputs:{[RAW_HEAD]:[4,5,2]}});
  const [a,b]=posts.map(list=>list.findLast(message=>message.type==="expected").expected[RAW_HEAD]);
  assert.ok(a);
  assert.deepEqual(b,a,"the reloaded learner says exactly what the first one says");
  assert.deepEqual(used.kinds.drone,posts[0].findLast(message=>message.type==="scored").kindStatus);
});

test("the comparison and the joined number survive a reload, past the kind's cap, and say the same afterwards",async()=>{
  const store=mapStore(),random=seeded(9),posts=[[],[]];
  const first=serveLearner({post:message=>posts[0].push(message),store});
  first({type:"use",place:"camp",heads:HEADS,quote:QUOTE,blend:BLEND});
  const offer=(serve,n,x)=>serve({type:"offer",place:"camp",job:"S"+n+"#1",kind:"drone",machine:"D"+(1+n%3),t:n,quote:{seconds:1.3*(40+x[0]/10)+20,energy:5},inputs:{[RAW_HEAD]:x}});
  const hear=(serve,n,x)=>serve({type:"hear",place:"camp",job:"S"+n+"#1",head:MINIMAC_HEAD,vector:Float32Array.from({length:16},(_,i)=>x[i%x.length]/(i+1))});
  for(let n=1;n<=KIND_CAP+30;n++){
    const x=Array.from({length:14},()=>Math.round(random()*1000));
    offer(first,n,x);hear(first,n,x);
    await first({type:"deliver",place:"camp",job:"S"+n+"#1",kind:"drone",machine:"D"+(1+n%3),outcome:{seconds:40+x[0]/10+random()*4,energy:5+random()},teaches:true});
  }
  const before=posts[0].findLast(message=>message.type==="scored").kindStatus.gates;
  assert.equal(before.seconds.open,true);
  const second=serveLearner({post:message=>posts[1].push(message),store});
  await second({type:"use",place:"camp",heads:HEADS,quote:QUOTE,blend:BLEND});
  assert.deepEqual(posts[1].find(message=>message.type==="used").kinds.drone.gates,before);
  const x=Array.from({length:14},()=>Math.round(random()*1000));
  for(const serve of [first,second]){offer(serve,999,x);await hear(serve,999,x);}
  const [a,b]=posts.map(list=>list.findLast(message=>message.type==="heard").stated);
  assert.equal(a.seconds.by,"minimac");
  assert.deepEqual(b,a,"the reloaded learner states exactly the same number, from the same side");
});

test("the reply to a delivery carries the number stated before its lesson, never one made after the outcome was known",async()=>{
  const random=seeded(11),posts=[];
  const serve=serveLearner({post:message=>posts.push(message),store:mapStore()});
  serve({type:"use",place:"camp",heads:HEADS,quote:QUOTE,blend:BLEND});
  const offer=(job,n,x)=>serve({type:"offer",place:"camp",job,kind:"drone",machine:"D"+(1+n%3),t:n,quote:{seconds:1.3*(40+x[0]/10)+20,energy:5},inputs:{[RAW_HEAD]:x}});
  const hear=(job,x)=>serve({type:"hear",place:"camp",job,head:MINIMAC_HEAD,vector:Float32Array.from({length:16},(_,i)=>x[i%x.length]/(i+1))});
  for(let n=1;n<=80;n++){
    const x=Array.from({length:14},()=>Math.round(random()*1000));
    offer("S"+n+"#1",n,x);hear("S"+n+"#1",x);
    await serve({type:"deliver",place:"camp",job:"S"+n+"#1",kind:"drone",machine:"D"+(1+n%3),outcome:{seconds:40+x[0]/10+random()*4,energy:5+random()},teaches:true});
  }
  const x=Array.from({length:14},()=>Math.round(random()*1000));
  offer("Q#1",81,x);await hear("Q#1",x);
  const heard=posts.findLast(message=>message.type==="heard"&&message.job==="Q#1");
  assert.equal(heard.stated.seconds.by,"minimac");
  assert.equal(heard.stated.seconds.read,true);
  await serve({type:"deliver",place:"camp",job:"Q#1",kind:"drone",machine:"D1",outcome:{seconds:heard.joined.seconds+300,energy:heard.joined.energy+40},teaches:true});
  const scored=posts.findLast(message=>message.type==="scored"&&message.job==="Q#1");
  assert.deepEqual(scored.stated,heard.stated,"the stated number is the one fixed when MiniMac's reading landed");
  assert.deepEqual(scored.joined,heard.joined,"MiniMac's own number is the one it had before the outcome");
  offer("Q#2",82,x);await hear("Q#2",x);
  const again=posts.findLast(message=>message.type==="heard"&&message.job==="Q#2");
  assert.notDeepEqual(again.joined,heard.joined,"the lesson moved MiniMac, so a number made after the outcome would differ");
});

test("one service moves between places with nothing of one place in the other, and each comes back as it was",async()=>{
  const random=seeded(12),posts=[],store=mapStore();
  const serve=serveLearner({post:message=>posts.push(message),store});
  await serve({type:"use",place:"camp",heads:HEADS,quote:QUOTE,blend:BLEND});
  for(let n=1;n<=60;n++){
    const x=Array.from({length:14},()=>Math.round(random()*1000));
    serve({type:"offer",place:"camp",job:"S"+n+"#1",kind:"drone",machine:"D1",t:n,quote:{seconds:1.3*(40+x[0]/10)+20,energy:5},inputs:{[RAW_HEAD]:x}});
    serve({type:"hear",place:"camp",job:"S"+n+"#1",head:MINIMAC_HEAD,vector:Float32Array.from({length:16},(_,i)=>x[i%x.length]/(i+1))});
    await serve({type:"deliver",place:"camp",job:"S"+n+"#1",kind:"drone",machine:"D1",outcome:{seconds:40+x[0]/10+random()*4,energy:5+random()},teaches:true});
  }
  const camp=posts.findLast(message=>message.type==="scored").kindStatus;
  assert.equal(camp.gates.seconds.open,true);
  await serve({type:"use",place:"chicago",heads:HEADS,quote:QUOTE,blend:BLEND});
  const fresh=posts.findLast(message=>message.type==="used");
  assert.equal(fresh.place,"chicago");
  assert.deepEqual(fresh.kinds,{});
  assert.equal(fresh.taught[RAW_HEAD]??0,0);
  await serve({type:"offer",place:"chicago",job:"C1#1",kind:"drone",machine:"D1",t:1,quote:{seconds:90,energy:5},inputs:{[RAW_HEAD]:Array.from({length:14},()=>500)}});
  const offered=posts.findLast(message=>message.type==="expected");
  assert.deepEqual([offered.stated.seconds.by,offered.stated.seconds.planner],["planner",90],"no usual miss and no comparison from the camp");
  await serve({type:"use",place:"camp",heads:HEADS,quote:QUOTE,blend:BLEND});
  const back=posts.findLast(message=>message.type==="used");
  assert.equal(back.taught[RAW_HEAD],60);
  assert.deepEqual(back.kinds.drone.gates,camp.gates);
});
