import test from "node:test";
import assert from "node:assert/strict";
import {createLiveModel,startLearner,offerFor,HEADS,BLEND,MINIMAC_HEAD,RAW_HEAD} from "../../scripts/live_model.js";
import {USUAL_QUOTE,JOINED} from "../../scripts/live_learner.js";
import {TEMPLATE_VERSION} from "../../scripts/offer_facts.js";
import {serveLearner} from "../../scripts/learner_service.js";
import {offerFacts} from "../../scripts/offer_facts.js";
import {mapStore} from "./lesson_store.mjs";
import {isRunning,statusOf} from "../../scripts/machine_model.js";

const settle=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};


function learnerWorker(store){
  const worker={onmessage:null,onerror:null,sent:[],terminate(){worker.terminated=true;}};
  const serve=serveLearner({post:message=>setImmediate(()=>worker.onmessage?.({data:structuredClone(message)})),store});
  worker.postMessage=message=>{worker.sent.push(message);serve(structuredClone(message));};
  return worker;
}

function fakeModel(){
  const calls=[];
  let state="loading";
  return {calls,set state(value){state=value;},status:()=>({state}),
    hidden:texts=>new Promise(resolve=>calls.push({texts,resolve})),
    answer(index=0,fill=1){const [call]=calls.splice(index,1);call.resolve({hidden:[Float32Array.from({length:8},(_,i)=>fill*(i+1))],tokens:[60],forwardMs:900});return call;},
    fail(index=0){const [call]=calls.splice(index,1);call.resolve(null);return call;},
    refuse(index=0){const [call]=calls.splice(index,1);call.resolve({refused:"too long"});return call;}};
}

let clock=0;
function world({model=fakeModel(),store=mapStore(),lineLimit,rate,worker=learnerWorker,wait}={}){
  const learner=startLearner({worker:()=>worker(store),...(wait?{wait}:{})});
  const live=createLiveModel({model,learner,now:()=>clock,...(lineLimit?{lineLimit}:{}),...(rate?{rate}:{})});
  const listeners=new Set();
  const fleet={onTrip:listener=>{listeners.add(listener);return ()=>listeners.delete(listener);}};
  const kinds={D1:"drone",D2:"drone",R1:"rover"};
  live.use("site:camp",{kindOf:id=>kinds[id]??null,air:()=>({windSpeed:4,windToward:[1,0],temperature:12,rain:0}),scale:1});
  live.follow(fleet);
  const offer=(job,machine,{seconds=60,at=10,pickup={x:100,z:0},drop={x:100,z:200}}={})=>{
    live.booked({type:"order",id:job,kind:"deliver",from:{name:"a",...pickup},to:{name:"b",...drop},due:at+600,at});
    live.dispatched({event:"dispatch",id:job,vehicle:machine,from:[0,2,0],to:[pickup.x,2,pickup.z],quote:{pickup:104,drop:212,climb:10,crossings:2},bid:{seconds,energy:20,payload:1.5,charge:80,length:300,climb:10}});
    live.booked({type:"assigned",id:job,vehicle:machine,at});
  };
  const trip=(job,machine,{outcome="delivered",seconds=55,energy=8,offer=1,placed="auto"}={})=>{
    for(const listener of listeners)listener({id:machine,kind:"drone",outcome,seconds,energy,distance:300,held:0,legs:[{distance:300,energy,seconds,waits:{signal:0,giveWay:0,start:0,handling:0,held:0,pointTaken:0,planner:0,charging:0,wind:0}}],quoted:{seconds:60,energy:20},job:{id:job,kind:"deliver",at:10,due:610,offer,placed}});
  };
  return {live,learner,model,store,offer,trip};
}

test("every order a machine gets goes to one pass on the facts it had at the offer, and its expectation comes back before the delivery",async()=>{
  const {live,learner,model,offer,trip}=world();
  await settle();
  offer("S1","D1");
  assert.equal(model.calls.length,0,"no pass before the model is ready");
  assert.equal(live.summary().waiting,1,"the order waits in line with its facts");
  model.state="ready";live.pump();
  assert.equal(model.calls.length,1);
  const facts=offerFacts({kind:"drone",from:{x:0,z:0},pickup:{x:100,z:0},drop:{x:100,z:200},kg:1.5,charge:80,air:{windSpeed:4,windToward:[1,0],temperature:12,rain:0},t:10,due:610,route:{toPickup:104,toDrop:212,climb:10,crossings:2}});
  assert.deepEqual(model.calls[0].texts,[facts.textB],"MiniMac reads the offer with the planner's route");
  live.pump();
  assert.equal(model.calls.length,1,"one pass at a time");
  model.answer();
  await settle();
  assert.equal(learner.expected("S1#1"),null,"a pass made before any drone lesson gives no estimate, never 0");
  assert.deepEqual(live.summary().lastAnswered,{job:"S1",machine:"D1"});
  trip("S1","D1");
  await settle();
  assert.equal(learner.state().lessons,1);
  assert.equal(learner.kind("drone").lessons,1);
  offer("S2","D2");
  model.answer(0,1);
  await settle();
  const second=learner.expected("S2#1");
  assert.ok(second&&Math.abs(second.seconds-55)<1e-6,"after one lesson the head says that lesson");
  assert.equal(live.summary().answered,2);
});

const firstRead=model=>/pickup (\d+) m/.exec(model.calls[0]?.texts[0]??"")?.[1];

test("a trip's end is counted on one clock, so at four times the speed MiniMac does not pick an order whose trip is already over",async()=>{
  for(const [rate,picked] of [[1,"100"],[4,"300"]]){
    clock=0;
    const {live,model,offer}=world({rate});
    await settle();
    offer("S1","D1",{seconds:400,pickup:{x:300,z:0}});
    offer("S2","D2",{seconds:60,pickup:{x:100,z:0}});
    clock=20000;
    model.state="ready";live.pump();
    assert.equal(firstRead(model),picked,"at rate "+rate);
  }
});

test("a waiting order follows a change of speed during the visit",async()=>{
  for(const [from,to,picked] of [[1,4,"300"],[4,1,"100"],[1,1,"100"]]){
    clock=0;
    const {live,model,offer}=world({rate:from});
    await settle();
    offer("S1","D1",{seconds:400,pickup:{x:300,z:0}});
    offer("S2","D2",{seconds:60,pickup:{x:100,z:0}});
    clock=4000;
    live.setRate(to);
    clock=20000;
    model.state="ready";live.pump();
    assert.equal(firstRead(model),picked,"from rate "+from+" to "+to);
  }
});

test("the facts of an offer come from one function, so the record and the pass read the same text",async()=>{
  const {live,model,offer}=world();
  model.state="ready";
  await settle();
  offer("S1","D1");
  const row={event:"dispatch",id:"S1",vehicle:"D1",from:[0,2,0],quote:{pickup:104,drop:212,climb:10,crossings:2},bid:{seconds:60,energy:20,payload:1.5,charge:80}};
  const around={kindOf:id=>id==="D1"?"drone":null,air:()=>({windSpeed:4,windToward:[1,0],temperature:12,rain:0}),scale:1};
  const made=offerFor(row,{from:{x:100,z:0},to:{x:100,z:200},due:610},10,around);
  assert.equal(made?.facts.textB,model.calls[0].texts[0]);
  assert.equal(offerFor({...row,quote:undefined},{from:{x:100,z:0},to:{x:100,z:200},due:610},10,around),null,"no route from the planner, no offer");
  assert.deepEqual([made?.machine,made?.kind,made?.quote],["D1","drone",{seconds:60,energy:20}]);
  assert.equal(offerFor({...row,bid:{seconds:60}},{from:{x:100,z:0},to:{x:100,z:200},due:610},10,around),null);
  assert.equal(offerFor({...row,vehicle:"X9"},{from:{x:100,z:0},to:{x:100,z:200},due:610},10,around),null);
  assert.ok(live.summary().waiting>=0);
});

test("what MiniMac heard of an order can be asked before and after its trip, whichever listener runs first",async()=>{
  const {live,learner,model,offer,trip}=world();
  model.state="ready";
  await settle();
  offer("S1","D1");
  assert.deepEqual(live.answerOf("S1","D1"),{heard:false,reading:"reading",expected:undefined,stated:null,minimac:null});
  assert.equal(live.answerOf("S1","D2"),null);
  assert.equal(live.answerOf("S9","D1"),null);
  model.answer();
  await settle();
  const quoted={by:"planner",value:60,planner:60,read:true,share:0,lately:null};
  const stated={seconds:quoted,energy:{...quoted,value:20,planner:20}};
  assert.deepEqual(live.answerOf("S1","D1"),{heard:true,reading:"reading",expected:null,stated,minimac:null},"with no delivery yet the planner's bare quote is the number, and MiniMac has read the order");
  trip("S1","D1");
  await settle();
  assert.equal(learner.expected("S1#1"),undefined,"the learner forgets the job at its delivery");
  assert.deepEqual(live.answerOf("S1","D1"),{heard:true,reading:"never",expected:null,stated,minimac:null});
  assert.equal(live.answerOf("S1","D2"),null);
});

test("an order delivered before its pass is done counts as not answered and is never filled in afterwards",async()=>{
  const {live,learner,model,offer,trip}=world();
  model.state="ready";
  await settle();
  offer("S1","D1");
  offer("S2","D2");
  assert.equal(model.calls.length,1);
  trip("S1","D1");
  trip("S2","D2");
  model.answer();
  await settle();
  assert.equal(model.calls.length,0,"the delivered order still in line is not passed");
  assert.deepEqual([live.summary().answered,live.summary().late],[0,2]);
  assert.ok(live.lines("D1").includes("0 of 2 orders answered · 2 were delivered before MiniMac had read them"),live.lines("D1").join(" / "));
  assert.equal(learner.state().lessons,0,"MiniMac learned nothing it did not answer");
  assert.equal(learner.kind("drone").taught[RAW_HEAD],2,"the raw head still learns both deliveries");
  assert.equal(learner.kind("drone").errors[MINIMAC_HEAD].seconds.paired,0,"MiniMac is never scored for an order it did not answer in time");
});

test("when offers come faster than passes the newest that can still be answered go first, and what the line leaves out is counted",async()=>{
  const {live,model,offer}=world({lineLimit:3});
  model.state="ready";
  await settle();
  clock=0;
  offer("S1","D1",{seconds:60});
  offer("S2","D2",{seconds:0.2});
  offer("S3","R1",{seconds:600});
  offer("S4","D1",{seconds:0.1});
  offer("S5","D2",{seconds:90});
  assert.equal(model.calls.length,1);
  assert.deepEqual(live.summary().leftOut,1,"the line holds three and counts the oldest it let go");
  clock+=1000;
  model.answer();
  await settle();
  assert.match(model.calls[0].texts[0],/^drone order/);
  const next=model.calls[0];
  clock+=1000;
  model.answer();
  await settle();
  assert.ok(next.texts[0].startsWith("drone order"),"S5, the newest that can still be answered, went first");
  assert.match(model.calls[0].texts[0],/^rover order/,"then S3, since S4 will be delivered before a pass could end");
});

test("a pass that fails puts its order back in line, and a change of place drops the line and the old place's answers",async()=>{
  const {live,learner,model,offer}=world();
  model.state="ready";
  await settle();
  offer("S1","D1");
  model.fail();
  await settle();
  assert.equal(live.summary().waiting,0);
  assert.equal(model.calls.length,1,"the order went back in line and was passed again");
  live.use("city:Chicago",{kindOf:()=>"drone",air:()=>null,scale:.25});
  offer("C1","D1");
  model.answer();
  await settle();
  assert.equal(learner.expected("S1#1"),undefined);
  assert.equal(live.summary().late,1,"the old place's answer is discarded and counted");
  assert.equal(live.summary().place,"city:Chicago");
});

test("a request the worker refuses is counted and never sent again, so a bad text cannot loop",async()=>{
  const {live,model,offer}=world();
  model.state="ready";
  await settle();
  offer("S1","D1");
  model.refuse();
  await settle();
  assert.equal(model.calls.length,0);
  assert.deepEqual([live.summary().refused,live.summary().waiting,live.summary().answered],[1,0,0]);
});

test("a delivery during which the fleet was stopped, a released order, a click and a second offer never teach",async()=>{
  const {live,learner,model,offer,trip}=world();
  model.state="ready";
  await settle();
  offer("S1","D1");offer("S2","D2");offer("S3","R1");
  live.halted();
  for(const call of [...model.calls])model.answer();
  await settle();
  trip("S1","D1");
  offer("S4","D1");trip("S4","D1",{outcome:"released"});
  offer("S5","D2");trip("S5","D2",{placed:"click"});
  offer("S6","D2");trip("S6","D2",{offer:2});
  await settle();
  assert.equal(learner.kind("drone")?.taught[RAW_HEAD]??0,0);
  offer("S7","D1");trip("S7","D1");
  await settle();
  assert.equal(learner.kind("drone").taught[RAW_HEAD],1);
});

test("lessons are kept per place and come back after a reload, and a model package of another hash does not load them",async()=>{
  const store=mapStore();
  const first=world({store});
  first.model.state="ready";
  await settle();
  first.offer("S1","D1");first.model.answer();await settle();first.trip("S1","D1");await settle();
  assert.equal(first.learner.state().saved,1);
  const again=world({store});
  await settle();
  assert.equal(again.learner.state().lessons,1);
  assert.equal(again.learner.kind("drone").lessons,1);
  assert.match(again.live.lines("D1").join("\n"),/Learned from 1 drone delivery, shared by all drones · it was D1's own/);
  const saved=store.values.get("site:camp");
  saved.learner.heads[MINIMAC_HEAD].identity={...HEADS[MINIMAC_HEAD],model:"another package"};
  store.values.set("site:camp",saved);
  const other=world({store});
  await settle();
  other.offer("S2","D2");other.model.state="ready";other.live.pump();other.model.answer();
  await settle();
  assert.equal(other.learner.expected("S2#1"),null,"MiniMac's lessons from another package are not loaded");
  assert.ok(other.learner.expected("S2#1",RAW_HEAD),"the raw head does not depend on the package and keeps its lessons");
});

test("the card states one number and whose it is, then how far MiniMac is from being compared, and the last delivery in one line",async()=>{
  const {live,model,offer,trip}=world();
  await settle();
  assert.deepEqual(live.lines("D1"),["No drone delivery has taught MiniMac yet"]);
  offer("S1","D1");
  assert.equal(live.lines("D1")[0],"The route planner quoted 1 min.","before the learner has answered, only the quote is known");
  await settle();
  assert.deepEqual(live.lines("D1").slice(0,2),["The route planner expects 1 min and 20% of its charge.","MiniMac is still learning here: 0 of 10 deliveries compared."]);
  model.state="ready";live.pump();model.answer();
  await settle();
  trip("S1","D1");
  await settle();
  assert.deepEqual(live.lines("D1"),["Last delivery took 55 s, the route planner had expected 1 min.","Learned from 1 drone delivery, shared by all drones · it was D1's own"]);
  assert.equal(live.lines("D2")[0],"Learned from 1 drone delivery, shared by all drones · none by D2 yet");
  offer("S2","D2",{seconds:70});model.answer();
  await settle();
  assert.equal(live.lines("D2")[0],"The route planner expects 1 min 5 s and 8% of its charge.","its quote less the 5 s and 12% it was over on the one delivery so far");
  trip("S2","D2",{seconds:50});
  await settle();
  assert.equal(live.lines("D2")[0],"Last delivery took 50 s, the route planner had expected 1 min 5 s.");
  assert.deepEqual(live.lines("R1"),["No rover delivery has taught MiniMac yet"]);
  assert.ok(!live.lines("D2").some(line=>line.includes("still gives out")),"that the planner gives out the orders is said in the sheet, not on the card");
  offer("S3","D1");trip("S3","D1",{seconds:48});
  await settle();
  assert.equal(live.lines("D1")[0],"Last delivery took 48 s.","a trip that ended before the learner answered had no number stated");
  assert.ok(live.lines("D1").includes("Learned from 2 drone deliveries, shared by all drones · 1 was D1's own"),"a delivery MiniMac did not answer in time does not teach it");
  offer("S4","R1");model.answer();await settle();model.answer();await settle();trip("S4","R1");
  await settle();
  assert.ok(live.lines("R1").includes("Learned from 1 rover delivery, shared by all rovers · it was R1's own"),live.lines("R1").join(" / "));
});

test("a new physics version leaves the old lessons unread, and the card says there are none yet",async()=>{
  const store=mapStore();
  const first=world({store});
  first.model.state="ready";
  await settle();
  first.offer("S1","D1");first.model.answer();await settle();first.trip("S1","D1");await settle();
  const saved=store.values.get("site:camp");
  for(const head of Object.values(saved.learner.heads))head.identity={...head.identity,physics:-1};
  store.values.set("site:camp",saved);
  const again=world({store});
  await settle();
  assert.equal(again.learner.state().lessons,0);
  assert.deepEqual(again.live.lines("D1"),["No drone delivery has taught MiniMac yet"]);
});

test("two tabs on the same place: the first to keep its lessons keeps them, and the other says its own are kept for this visit only",async()=>{
  const store=mapStore();
  const a=world({store}),b=world({store});
  a.model.state=b.model.state="ready";
  await settle();
  a.offer("S1","D1");a.model.answer();await settle();a.trip("S1","D1");await settle();
  b.offer("S1","D1");b.model.answer();await settle();b.trip("S1","D1",{seconds:99});await settle();
  assert.equal(store.values.get("site:camp").writes,1);
  assert.equal(b.learner.state().unkept,"another tab is keeping this place's lessons");
  assert.ok(b.live.lines("D1").includes("Lessons are kept for this visit only · another tab is keeping this place's lessons"));
  a.offer("S2","D2");a.model.answer();await settle();a.trip("S2","D2");await settle();
  assert.equal(store.values.get("site:camp").writes,2,"the first tab keeps saving");
  assert.equal(b.learner.state().lessons,1,"the other tab still learns for its visit");
  const reloaded=world({store});
  await settle();
  assert.equal(reloaded.learner.state().lessons,2,"the first tab's lessons were not wiped");
});

test("a browser that will not keep lessons still learns for the visit and says so in one short line",async()=>{
  const refusing={load:async()=>{throw Error("SecurityError");},swap:async()=>{throw Error("SecurityError");}};
  const {live,learner,model,offer,trip}=world({store:refusing});
  model.state="ready";
  await settle();
  offer("S1","D1");model.answer();await settle();trip("S1","D1");await settle();
  offer("S2","D2");model.answer();await settle();
  assert.ok(learner.expected("S2#1"),"it learned from the first delivery");
  assert.equal(learner.state().lessons,1);
  assert.ok(live.lines("D1").includes("Lessons are kept for this visit only · this browser does not let the page keep them"));
});

test("a delivery that ends while the learner is still refitting waits its turn: every prediction is made at its offer and scored before its own lesson",async()=>{
  const store=mapStore(),posted=[];
  const serve=serveLearner({post:message=>posted.push(message),store});
  serve({type:"use",place:"p",heads:{[RAW_HEAD]:{physics:1}},quote:{physics:1,quote:1}});
  const vector=n=>[n,n%7,n%3];
  for(let n=1;n<=4;n++)serve({type:"offer",place:"p",job:"J"+n,kind:"drone",machine:"D1",t:n,quote:{seconds:50,energy:5},inputs:{[RAW_HEAD]:vector(n)}});
  serve({type:"deliver",place:"p",job:"J1",kind:"drone",machine:"D1",outcome:{seconds:40+1,energy:4},teaches:true});
  serve({type:"offer",place:"p",job:"J5",kind:"drone",machine:"D1",t:5,quote:{seconds:50,energy:5},inputs:{[RAW_HEAD]:vector(5)}});
  serve({type:"deliver",place:"p",job:"J2",kind:"drone",machine:"D1",outcome:{seconds:40+2,energy:4},teaches:true});
  await serve({type:"deliver",place:"p",job:"J5",kind:"drone",machine:"D1",outcome:{seconds:40+5,energy:4},teaches:true});
  const order=posted.map(m=>m.type+(m.job?":"+m.job:""));
  assert.deepEqual(order,["used","expected:J1","expected:J2","expected:J3","expected:J4","scored:J1","saved","expected:J5","scored:J2","saved","scored:J5","saved"]);
  const expected=Object.fromEntries(posted.filter(m=>m.type==="expected").map(m=>[m.job,m.expected[RAW_HEAD]]));
  assert.equal(expected.J2,null,"J2 was offered before any lesson, so it says nothing, even though J1 was learned before J2 was delivered");
  assert.equal(expected.J5.seconds,41,"J5 was offered after J1's lesson and before J2's");
  const scored=posted.filter(m=>m.type==="scored");
  assert.equal(scored[0].error[RAW_HEAD],null);
  assert.equal(scored[2].error[RAW_HEAD].seconds,41-45);
});

test("an order offered again to another machine becomes that machine's own: the first lets it go, its old place leaves the line, and the first offer's pass is never heard for the second",async()=>{
  const {live,learner,model,offer,trip}=world();
  model.state="ready";
  await settle();
  offer("S0","D2");model.answer();await settle();trip("S0","D2");await settle();
  assert.equal(learner.kind("drone").taught[MINIMAC_HEAD],1);
  offer("S8","R1");
  offer("S1","D1");
  assert.equal(live.summary().waiting,1);
  offer("S1","D2");
  assert.equal(live.summary().waiting,1,"the first offer's place in line is gone");
  assert.ok(!live.lines("D1").some(line=>line.includes("expects")),"the first machine no longer shows the order");
  assert.match(live.lines("D2")[0],/^The route planner (expects|quoted) /);
  model.answer();await settle();
  model.answer();await settle();
  assert.ok(learner.expected("S1#2"),"the second offer was taken by the learner and heard");
  assert.match(live.lines("D2")[0],/^The route planner (expects|quoted) /);
  offer("S3","D1");
  assert.equal(model.calls.length,1,"the first offer's pass is under way");
  offer("S3","D2");
  model.answer();await settle();
  assert.equal(learner.expected("S3#2"),undefined,"a pass on the first machine's facts is not heard for the second");
  trip("S3","D1",{outcome:"released"});await settle();
  assert.match(live.lines("D2")[0],/^The route planner (expects|quoted) /,"a trip end from the first machine leaves the second machine's offer alone");
  model.answer();await settle();
  assert.ok(learner.expected("S3#2"));
  const s=live.summary();
  assert.equal(s.withdrawn,2);
  assert.equal(s.offered,s.answered+s.late+s.leftOut+s.refused+s.withdrawn+s.waiting+(s.passing?1:0));
});

test("once MiniMac is closer by enough, the card states its number after its reading lands, and the last delivery keeps it",async()=>{
  const {live,learner,model,offer,trip}=world();
  model.state="ready";
  await settle();
  const xs=Array.from({length:40},(_,n)=>100+(n*37)%900);
  for(const [n,x] of xs.entries()){
    offer("S"+n,"D1",{pickup:{x,z:0}});model.answer(0,x/100);await settle();trip("S"+n,"D1",{seconds:30+x/20,energy:4+x/200});await settle();
  }
  assert.equal(learner.kind("drone").gates.seconds.open,true,"the comparison opened for time");
  offer("S99","D2",{pickup:{x:600,z:0}});
  await settle();
  const [reading,lately]=live.lines("D2");
  assert.equal(reading,"MiniMac is reading this order. The route planner quoted 1 min.");
  assert.match(lately,/^Lately ([\d.]+ s|under 0\.1 s|\d+ min( \d+ s)?) off, the route planner ([\d.]+ s|under 0\.1 s|\d+ min( \d+ s)?)\.$/);
  model.answer(0,6);
  await settle();
  const said=live.lines("D2")[0];
  assert.match(said,/^MiniMac expects (\d+ min( \d+ s)?|\d+ s)( and [\d.]+% of its charge)?\.$/);
  const stated=learner.stated("S99#1");
  assert.equal(stated?.seconds.read,true);
  trip("S99","D2",{seconds:62});
  await settle();
  assert.equal(live.lines("D2")[0],"Last delivery took 1 min 2 s, MiniMac had expected "+said.replace(/^MiniMac expects /,"").replace(/ and .*$/,"").replace(/\.$/,"")+".");
});

test("a trip that ends between the end of a pass and the learner's reply keeps MiniMac's reading, as the learner scored it",async()=>{
  let holding=false;
  const workers=[];
  const made=world({worker:store=>{const worker=heldWorker(store,message=>holding&&message.type==="heard");workers.push(worker);return worker;}});
  const {live,learner,model,offer,trip}=made;
  model.state="ready";
  await settle();
  const xs=Array.from({length:40},(_,n)=>100+(n*37)%900);
  for(const [n,x] of xs.entries()){
    offer("S"+n,"D1",{pickup:{x,z:0}});model.answer(0,x/100);await settle();trip("S"+n,"D1",{seconds:30+x/20,energy:4+x/200});await settle();
  }
  assert.equal(learner.kind("drone").gates.seconds.open,true);
  offer("S99","D2",{pickup:{x:600,z:0}});
  await settle();
  const atOffer=learner.expected("S99#1",JOINED);
  holding=true;
  model.answer(0,6);
  await settle();
  assert.equal(workers[0].held.length,1,"the learner's reply is still on its way");
  trip("S99","D2",{seconds:62});
  holding=false;
  for(const send of workers[0].held.splice(0))send();
  await settle();
  const answer=live.answerOf("S99","D2");
  assert.equal(answer?.stated?.seconds.read,true,"MiniMac had read the order");
  assert.ok(answer?.minimac&&atOffer&&answer.minimac.seconds!==atOffer.seconds,"MiniMac's number is the one with its reading");
  assert.equal(answer?.stated?.seconds.value,answer?.minimac?.seconds);
  assert.match(live.lines("D2")[0],/^Last delivery took 1 min 2 s, MiniMac had expected \d/);
});

const openComparison=async({live,learner,model,offer,trip})=>{
  model.state="ready";
  await settle();
  const xs=Array.from({length:40},(_,n)=>100+(n*37)%900);
  for(const [n,x] of xs.entries()){
    offer("S"+n,"D1",{pickup:{x,z:0}});model.answer(0,x/100);await settle();trip("S"+n,"D1",{seconds:30+x/20,energy:4+x/200});await settle();
  }
  assert.equal(learner.kind("drone").gates.seconds.open,true);
};

test("with the model not running every trip is the planner's, nothing waits for a pass, and the card says nothing of MiniMac",async()=>{
  const {live,learner,model,offer,trip}=world();
  model.state="failed";
  await settle();
  assert.deepEqual(live.lines("D1"),[]);
  offer("S1","D1");
  await settle();
  assert.equal(learner.stated("S1#1")?.seconds.by,"planner");
  assert.deepEqual(live.lines("D1"),["The route planner expects 1 min and 20% of its charge."]);
  assert.equal(live.answerOf("S1","D1")?.reading,"off");
  assert.equal(model.calls.length,0);
  trip("S1","D1");
  await settle();
  assert.deepEqual(live.lines("D1"),["Last delivery took 55 s, the route planner had expected 1 min."]);
  for(let n=2;n<=30;n++){offer("S"+n,"D1");await settle();trip("S"+n,"D1");await settle();}
  assert.equal(learner.kind("drone").gates.seconds.seen,0,"the plain numbers alone never feed the comparison");
  assert.deepEqual(live.lines("D1"),["Last delivery took 55 s, the route planner had expected 55 s."],"its quote less the 5 s it is usually over");
  assert.equal(live.summary().late,0);
});

test("a model that stops after the comparison opened leaves every new trip to the planner",async()=>{
  const made=world();
  await openComparison(made);
  made.model.state="failed";
  made.offer("S99","D2",{pickup:{x:600,z:0}});
  await settle();
  assert.equal(made.learner.stated("S99#1")?.seconds.by,"planner");
  assert.equal(made.live.lines("D2").length,1);
  assert.match(made.live.lines("D2")[0],/^The route planner expects /);
});

test("whether MiniMac reads a new order follows the one rule of whether its model is running",async()=>{
  for(const state of ["loading","ready","restarting","failed","off"]){
    const made=world();
    await openComparison(made);
    made.model.state=state;
    made.offer("S99","D2",{pickup:{x:600,z:0}});
    await settle();
    assert.equal(made.learner.stated("S99#1")?.seconds.by,isRunning(statusOf(state))?"minimac":"planner",state);
  }
});

test("while the model loads, an order MiniMac will read has not been read yet",async()=>{
  const made=world();
  await openComparison(made);
  made.model.state="loading";
  made.offer("S99","D2",{pickup:{x:600,z:0}});
  await settle();
  assert.equal(made.learner.stated("S99#1")?.seconds.by,"minimac");
  assert.equal(made.live.lines("D2")[0],"MiniMac has not read this order yet. The route planner quoted 1 min.");
  assert.equal(made.live.answerOf("S99","D2")?.reading,"waiting");
  made.model.state="ready";made.live.pump();
  assert.equal(made.live.lines("D2")[0],"MiniMac is reading this order. The route planner quoted 1 min.");
  made.model.answer(0,6);
  await settle();
  assert.match(made.live.lines("D2")[0],/^MiniMac expects /);
});

test("a late reply from the place before never lands on this place's trip of the same number and machine",async()=>{
  const workers=[];
  let holding=true;
  const hold=message=>holding&&message.place==="site:camp"&&(message.type==="scored"||message.type==="saved");
  const made=world({worker:store=>{const worker=heldWorker(store,hold);workers.push(worker);return worker;},wait:()=>()=>{}});
  await settle();
  made.model.state="ready";
  made.offer("S1","D1");made.live.pump();made.model.answer();await settle();
  made.trip("S1","D1");
  made.live.use("site:other",otherPlace);
  await settle();
  made.offer("S1","D1",{seconds:70});made.live.pump();made.model.answer();await settle();
  made.trip("S1","D1",{seconds:66});
  await settle();
  const before=made.live.answerOf("S1","D1"),card=made.live.lines("D1");
  assert.equal(before?.stated?.seconds.planner,70);
  assert.equal(card[0],"Last delivery took 1 min 6 s, the route planner had expected 1 min 10 s.");
  holding=false;
  for(const send of workers[0].held.splice(0))send();
  await settle();
  assert.deepEqual(made.live.answerOf("S1","D1"),before);
  assert.deepEqual(made.live.lines("D1"),card);
});

test("a trip that teaches nothing and ends before the learner's reply keeps MiniMac's reading too, and says when the reply is in",async()=>{
  let holding=false;
  const workers=[];
  const made=world({worker:store=>{const worker=heldWorker(store,message=>holding&&message.type==="heard");workers.push(worker);return worker;}});
  await openComparison(made);
  const {live,learner,model,offer,trip}=made;
  offer("S99","D2",{pickup:{x:600,z:0}});
  await settle();
  const atOffer=learner.expected("S99#1",JOINED);
  holding=true;
  model.answer(0,6);
  await settle();
  live.halted();
  trip("S99","D2",{seconds:62});
  const reply=live.replyOf("S99","D2");
  assert.ok(reply,"a reply is on its way");
  assert.equal(live.replyOf("S99","D1"),null);
  let replied=false;
  reply.then(()=>{replied=true;});
  holding=false;
  for(const send of workers[0].held.splice(0))send();
  await settle();
  assert.equal(replied,true);
  const answer=live.answerOf("S99","D2");
  assert.equal(answer?.stated?.seconds.read,true);
  assert.ok(answer?.minimac&&atOffer&&answer.minimac.seconds!==atOffer.seconds);
  assert.equal(answer?.stated?.seconds.value,answer?.minimac?.seconds);
  assert.match(live.lines("D2")[0],/^Last delivery took 1 min 2 s, MiniMac had expected \d/);
  offer("S100","D2");trip("S100","D2");
  assert.equal(live.replyOf("S100","D2"),null,"nothing to wait for when the page had no number or reading");
});

const deadWorker=()=>{const worker={onmessage:null,onerror:null,terminate(){},postMessage(){}};setImmediate(()=>worker.onerror?.());return worker;};
const deafWorker=store=>{const worker=learnerWorker(store),post=worker.postMessage;worker.postMessage=message=>{if(message.type!=="deliver")post(message);};return worker;};

async function lessonAfter(options,{fill=1,made=world(options)}={}){
  await settle();
  made.model.state="ready";
  made.offer("S1","D1");
  made.live.pump();
  made.model.answer(0,fill);
  await settle();
  made.trip("S1","D1");
  const kept=await made.live.lessonOf("S1","D1");
  return {kept,lessons:made.learner.state().lessons,made};
}

test("MiniMac's lesson from a trip counts only when the learner confirms that it kept it",async()=>{
  const plain=await lessonAfter({});
  assert.deepEqual([plain.kept,plain.lessons],[true,1]);
  const dead=await lessonAfter({worker:deadWorker});
  assert.deepEqual([dead.kept,dead.lessons],[false,0],"a learner whose worker does not start keeps nothing");
  const broken=await lessonAfter({},{fill:Number.NaN});
  assert.deepEqual([broken.kept,broken.lessons],[false,0],"numbers that are not finite teach MiniMac nothing");
  let expire=()=>{};
  const deaf=world({worker:deafWorker,wait:fn=>{expire=fn;return ()=>{};}});
  await settle();
  deaf.model.state="ready";deaf.offer("S1","D1");deaf.live.pump();deaf.model.answer();await settle();
  deaf.trip("S1","D1");
  const pending=deaf.live.lessonOf("S1","D1");
  expire();
  assert.equal(await pending,false,"without a confirmation within the limit the lesson was not kept");
  assert.equal(deaf.live.lessonOf("S1","D2"),null);
});

test("a worker that stops before the trip ends loses the order it was offered, and that is said at once",async()=>{
  const workers=[];
  const made=world({worker:store=>{const worker=learnerWorker(store);workers.push(worker);return worker;},wait:()=>()=>{}});
  await settle();
  made.model.state="ready";made.offer("S1","D1");made.live.pump();made.model.answer();await settle();
  workers[0].onerror();
  await settle();
  made.trip("S1","D1");
  assert.equal(await made.live.lessonOf("S1","D1"),false);
});

test("a worker that stops after the trip ended takes the lesson with it, and the next one counts again",async()=>{
  const workers=[];
  const made=world({worker:store=>{const worker=learnerWorker(store);workers.push(worker);return worker;}});
  await settle();
  made.model.state="ready";made.offer("S1","D1");made.live.pump();made.model.answer();await settle();
  made.trip("S1","D1");
  const pending=made.live.lessonOf("S1","D1");
  workers[0].onerror();
  assert.equal(await pending,false);
  await settle();
  made.offer("S2","D1");made.live.pump();made.model.answer();await settle();
  made.trip("S2","D1");
  assert.equal(await made.live.lessonOf("S2","D1"),true);
});

test("with two tabs on one place only the tab whose lessons are saved says MiniMac learned",async()=>{
  const store=mapStore();
  const tabs=[world({store}),world({store})];
  await settle();
  const first=await lessonAfter({},{made:tabs[0]});
  const second=await lessonAfter({},{made:tabs[1]});
  assert.equal(first.kept,true);
  assert.equal(second.kept,false);
  assert.match(second.made.learner.state().unkept??"",/another tab/);
});

const otherPlace={kindOf:id=>({D1:"drone",D2:"drone",R1:"rover"})[id]??null,air:()=>({windSpeed:4,windToward:[1,0],temperature:12,rain:0}),scale:1};

function heldWorker(store,hold){
  const worker={onmessage:null,onerror:null,held:[],terminate(){}};
  const serve=serveLearner({post:message=>{const send=()=>worker.onmessage?.({data:structuredClone(message)});if(hold(message))worker.held.push(send);else setImmediate(send);},store});
  worker.postMessage=message=>{serve(structuredClone(message));};
  return worker;
}

test("a lesson is counted against its own place, so a change of place while two trips end does not make a lost lesson look kept",async()=>{
  const made=world({wait:()=>()=>{}});
  await settle();
  made.model.state="ready";
  made.offer("S1","D1");made.live.pump();made.model.answer(0,1);await settle();
  made.offer("S2","D2");made.live.pump();made.model.answer(0,Number.NaN);await settle();
  made.trip("S1","D1");made.trip("S2","D2");
  const kept=[made.live.lessonOf("S1","D1"),made.live.lessonOf("S2","D2")];
  made.live.use("site:other",otherPlace);
  assert.deepEqual(await Promise.all(kept),[true,false]);
});

test("the same order number ending in two places keeps the two lessons apart, and the slow one still settles",async()=>{
  const workers=[];
  let holding=true;
  const hold=message=>holding&&message.place==="site:camp"&&(message.type==="scored"||message.type==="saved");
  const made=world({worker:store=>{const worker=heldWorker(store,hold);workers.push(worker);return worker;},wait:()=>()=>{}});
  await settle();
  made.model.state="ready";
  made.offer("S1","D1");made.live.pump();made.model.answer();await settle();
  made.trip("S1","D1");
  const first=made.live.lessonOf("S1","D1");
  made.live.use("site:other",otherPlace);
  await settle();
  made.offer("S1","D1");made.live.pump();made.model.answer();await settle();
  made.trip("S1","D1");
  assert.equal(await made.live.lessonOf("S1","D1"),true);
  holding=false;
  for(const send of workers[0].held.splice(0))send();
  assert.equal(await Promise.race([first,settle().then(()=>"never settled")]),true);
});

test("the planner's route at the offer goes into both MiniMac's text and the plain numbers, never its seconds or energy",()=>{
  const around={kindOf:id=>({D1:"drone",R1:"rover"})[id]??null,air:()=>({windSpeed:4,windToward:[1,0],temperature:12,rain:0}),scale:.25};
  const order={from:{x:100,z:0},to:{x:100,z:200},due:610};
  const drone=offerFor({vehicle:"D1",from:[0,2,0],quote:{pickup:56.73,drop:682.153,climb:182.647,crossings:0},bid:{seconds:141.385,energy:6.345,payload:1.6,charge:78.039}},order,10,around);
  assert.deepEqual(drone?.facts.b.slice(10),[57,682,183,0]);
  assert.ok(drone?.facts.textB.endsWith(", route 57 m and 682 m, climb 183 m, 0 crossings"));
  assert.ok(!/141|6\.3/.test(drone?.facts.textB??""),"the quote's seconds and energy are not in the text");
  const rover=offerFor({vehicle:"R1",from:[0,0,0],quote:{pickup:2.239,drop:806.893,climb:0,crossings:null},bid:{seconds:504.518,energy:13.486,payload:1.6,charge:74.564}},order,10,around);
  assert.ok(rover?.facts.textB.endsWith(", route 2 m and 807 m, climb 0 m, 0 crossings"),"a ground route that does not count crossings says 0, as measured");
  assert.equal(TEMPLATE_VERSION,2);
  assert.equal(HEADS[MINIMAC_HEAD].template,2);
  assert.ok("planner" in HEADS[MINIMAC_HEAD]&&"planner" in HEADS[RAW_HEAD],"route metres change with the planner, so both heads carry its version");
  assert.deepEqual(BLEND,{hidden:MINIMAC_HEAD,raw:RAW_HEAD});
});

test("the plain numbers of set B go to the learner, with the joined number and the stated number coming back",async()=>{
  const {live,learner,model,offer,trip,store}=world();
  model.state="ready";
  await settle();
  offer("S1","D1");
  model.answer();
  await settle();
  trip("S1","D1");
  await settle();
  offer("S2","D2");
  await settle();
  assert.ok(learner.expected("S2#1",JOINED),"the joined number is known at the offer");
  const before=learner.stated("S2#1");
  assert.equal(before?.seconds.by,"planner");
  assert.equal(before?.seconds.value,55,"the quote of 60 s less the 5 s it was over on the one delivery so far");
  model.answer();
  await settle();
  assert.ok(learner.stated("S2#1"));
  const sent=[...store.writes].length;
  assert.ok(sent>=1);
});

test("a delivery and an offer in one step, in the order the page gets them: the offer is predicted with that delivery learned",async()=>{
  const {learner,model,offer,trip}=world();
  model.state="ready";
  await settle();
  offer("S1","D1");
  model.answer();
  await settle();
  trip("S1","D1",{seconds:55});
  offer("S2","D2");
  await settle();
  const said=learner.expected("S2#1",RAW_HEAD);
  assert.ok(said&&Math.abs(said.seconds-55)<1e-9,"the lesson that ended in the same step is in the prediction");
  assert.equal(learner.stated("S2#1")?.seconds.value,55,"and in the planner's usual miss");
});

test("what a trip ends with keeps the number stated at the offer and the plain numbers, and the learner forgets them",async()=>{
  const {live,learner,model,offer,trip}=world();
  model.state="ready";
  await settle();
  offer("S1","D1");
  model.answer();
  await settle();
  trip("S1","D1");
  await settle();
  offer("S2","D2");
  await settle();
  const stated=learner.stated("S2#1"),minimac=learner.expected("S2#1",JOINED);
  assert.ok(stated&&minimac);
  assert.deepEqual(live.answerOf("S2","D2"),{heard:false,reading:"reading",expected:undefined,stated,minimac});
  trip("S2","D2",{seconds:58});
  await settle();
  assert.deepEqual(live.answerOf("S2","D2"),{heard:false,reading:"never",expected:undefined,stated,minimac});
  assert.equal(learner.stated("S2#1"),null,"the learner keeps no number for an order that ended");
  offer("S3","D1");
  await settle();
  assert.ok(learner.stated("S3#1"));
  live.halted();
  trip("S3","D1",{outcome:"failed",seconds:null,energy:null});
  await settle();
  assert.equal(learner.stated("S3#1"),null,"nor for an order that ended without a lesson");
  assert.ok(live.answerOf("S3","D1")?.stated);
});

test("MiniMac's own number follows its reading on either side, so both misses can be told after the trip",async()=>{
  const {live,learner,model,offer,trip}=world();
  model.state="ready";
  await settle();
  for(let n=1;n<=3;n++){
    offer("S"+n,"D1",{seconds:60+n});
    model.answer(0,n);
    await settle();
    trip("S"+n,"D1",{seconds:50+n*3});
    await settle();
  }
  offer("S9","D2",{seconds:70});
  await settle();
  const atOffer=learner.expected("S9#1",JOINED);
  model.answer(0,5);
  await settle();
  const atRead=learner.expected("S9#1",JOINED);
  assert.ok(atOffer&&atRead);
  assert.notDeepEqual(atRead,atOffer,"the reading moved MiniMac's number");
  assert.equal(learner.stated("S9#1")?.seconds.by,"planner");
  assert.deepEqual(live.answerOf("S9","D2")?.minimac,atRead);
});

test("an order left out of the line or refused is one MiniMac will not read, and the answer says so",async()=>{
  const {live,model,offer}=world({lineLimit:1});
  await settle();
  offer("S1","D1");offer("S2","D2");
  await settle();
  assert.equal(live.answerOf("S1","D1")?.reading,"never","left out of the line");
  assert.equal(live.answerOf("S2","D2")?.reading,"waiting","still in line while the model loads");
  model.state="ready";live.pump();
  assert.equal(live.answerOf("S2","D2")?.reading,"reading","being read");
  model.refuse();
  await settle();
  assert.equal(live.answerOf("S2","D2")?.reading,"never","refused");
});
