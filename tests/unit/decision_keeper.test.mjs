import test from "node:test";
import assert from "node:assert/strict";
import {createDecisionKeeper,placeLabel,startDecisions,madeNow} from "../../scripts/decision_keeper.js";
import {manifestHash} from "../../scripts/minimac_web.js";
import {LEARNER_VERSION} from "../../scripts/live_learner.js";
import {VERSION as PHYSICS_VERSION} from "../../scripts/ledger.js";
import {QUOTE_VERSION} from "../../scripts/dispatch.js";
import {THOUGHTS_NOT_KEPT,COPY_STOPPED} from "../../scripts/thoughts.js";
import {thoughtId,isThought} from "../../scripts/thoughts.js";
import {offerFacts,TEMPLATE_VERSION} from "../../scripts/offer_facts.js";
import {teaches} from "../../scripts/policy.js";
import {decisionView,recordLine} from "../../scripts/decision_view.js";
import {decisionFeed} from "../../scripts/observatory.js";

const VISIT="0123456789abcdef0123456789abcdef";
const MODEL="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
const made=()=>({model:MODEL,lessons:4,learner:2,physics:1,planner:1,seed:null});
const air={windSpeed:4,windToward:[1,0],temperature:12,rain:0};
const kinds={D1:"drone",D2:"drone",R1:"rover",W1:"walker"};
const bid=(vehicle,kind,value,changes={})=>({vehicle,kind,value,reason:null,cause:null,seconds:value/2,energy:value/100,wh:value/10,late:false,...changes});

function world({answers=new Map(),live=true,lessons=new Map(),replies=null}={}){
  const written=[],told=[];
  const store={add:record=>{written.push(record);return Promise.resolve("added");}};
  const minimac={answerOf:(job,machine)=>answers.get(job+" "+machine)??null,lessonOf:(job,machine)=>lessons.get(job+" "+machine)??Promise.resolve(true),
    ...(replies?{replyOf:(job,machine)=>replies.get(job+" "+machine)??null}:{})};
  const keeper=createDecisionKeeper({store,visit:VISIT,made,minimac:()=>live?minimac:null});
  keeper.use("chicago:loop",{kindOf:id=>kinds[id]??null,air:()=>air,scale:1});
  keeper.subscribe(()=>told.push(written.length));
  const listeners=new Set();
  keeper.follow({onTrip:listener=>{listeners.add(listener);return ()=>listeners.delete(listener);}});
  const order=(id,{from={name:"Jimmy John's",x:100,z:0},to={name:"Gateway Center IV",x:100,z:200},due=610,kind="deliver",at=10}={})=>
    keeper.booked({type:"order",id,kind,from,to,due,at});
  const dispatch=(id,vehicle,{bids=[bid(vehicle,kinds[vehicle],120),bid("D2","drone",150)],rule="frugal",allowed=600}={})=>
    keeper.dispatched({event:"dispatch",id,vehicle,from:[0,2,0],to:[100,2,0],quote:{pickup:104,drop:212,climb:10,crossings:2},bid:{seconds:60,energy:20,payload:1.5,charge:80,length:300,climb:10},bids,rule,busy:1,unseen:2,allowed});
  const assign=(id,vehicle,at=10)=>keeper.booked({type:"assigned",id,vehicle,at});
  const trip=(job,machine,{outcome="delivered",seconds=55,energy=8,offer=1,placed="auto",...more}={})=>{
    for(const listener of listeners)listener({id:machine,kind:kinds[machine],outcome,seconds,energy,held:0,legs:[{distance:300,energy,seconds,waits:{signal:0,giveWay:0,start:0,handling:0,held:0,pointTaken:0,planner:0,charging:0,wind:0}}],...more,job:{id:job,offer,placed}});
  };
  return {keeper,written,told,order,dispatch,assign,trip};
}

const settle=()=>new Promise(resolve=>setImmediate(resolve));

test("a decision is written once, when the order is given to its machine, with the places, the text MiniMac reads and every machine compared",async()=>{
  const {keeper,written,order,dispatch,assign}=world();
  order("S1");
  dispatch("S1","D1");
  assert.equal(written.length,0,"nothing is written before the order is given");
  assign("S1","D1");
  await settle();
  assert.equal(written.length,1);
  const [decision]=written;
  assert.ok(isThought(decision));
  assert.equal(decision.id,thoughtId(VISIT,"S1",1));
  assert.deepEqual([decision.place,decision.from,decision.to,decision.machine,decision.kind,decision.t],["chicago:loop","Jimmy John's","Gateway Center IV","D1","drone",10]);
  const facts=offerFacts({kind:"drone",from:{x:0,z:0},pickup:{x:100,z:0},drop:{x:100,z:200},kg:1.5,charge:80,air,t:10,due:610,route:{toPickup:104,toDrop:212,climb:10,crossings:2}},1);
  assert.equal(decision.text,facts.textB);
  assert.equal(decision.template,TEMPLATE_VERSION);
  assert.deepEqual([decision.by,decision.why,decision.rule,decision.busy,decision.unseen,decision.allowed],["planner","not earned yet","frugal",1,2,600]);
  assert.deepEqual(decision.steps.map(step=>[step.option,step.answer]),[["D1","none"],["D2","none"]]);
  assert.deepEqual(decision.made,made());
  dispatch("S1","D1");
  assign("S1","D1",11);
  await settle();
  assert.equal(written.length,2,"a second giving of the order is a second offer");
  assert.equal(written[1].id,thoughtId(VISIT,"S1",2));
  assert.deepEqual(keeper.latest(5).map(entry=>entry.decision.id),[thoughtId(VISIT,"S1",2),thoughtId(VISIT,"S1",1)]);
});

test("a clicked spot is a decision without text and without a due time, named by its label",async()=>{
  const {written,order,dispatch,assign}=world();
  order("O1",{kind:"visit",from:null,to:{name:"Millennium Park",x:5,z:5},due:undefined});
  dispatch("O1","D2",{bids:[bid("D2","drone",40),bid("D1","drone",60)],rule:"soonest",allowed:null});
  assign("O1","D2");
  await settle();
  assert.deepEqual([written[0].text,written[0].from,written[0].to,written[0].rule,written[0].allowed],[null,null,"Millennium Park","soonest",null]);
});

test("a place name is kept as text, trimmed, and shortened with an ellipsis when it is too long",()=>{
  assert.equal(placeLabel({name:"  Union Station "}),"Union Station");
  assert.equal(placeLabel({name:""}),null);
  assert.equal(placeLabel(null),null);
  assert.equal(placeLabel({name:7}),null);
  const long=placeLabel({name:"\u{1F681}".repeat(60)});
  assert.ok(long.length<=80&&long.endsWith("…"),long);
  assert.ok(!/[\ud800-\udbff]…/.test(long),"no half of a pair is left before the ellipsis");
});

test("nothing is written for an order given without its dispatch row, or with a row the record refuses",async()=>{
  const {keeper,written,order,dispatch,assign}=world();
  order("S1");
  assign("S1","D1");
  order("S2");
  dispatch("S2","D1",{rule:"nearest"});
  assign("S2","D1");
  order("S3");
  dispatch("S3","D2");
  assign("S3","D1");
  await settle();
  assert.equal(written.length,0);
  assert.equal(keeper.state().missed,3);
});

test("the outcome says what the trip took, how far off MiniMac was and that it learned, when MiniMac read the order and the trip teaches",async()=>{
  const answers=new Map([["S1 D1",{heard:true,expected:{seconds:50,energy:7}}]]);
  const {keeper,written,told,order,dispatch,assign,trip}=world({answers});
  order("S1");dispatch("S1","D1");assign("S1","D1");
  trip("S1","D1");
  await settle();
  assert.equal(written.length,2);
  assert.deepEqual(written[1],{format:"minimac-thought",version:2,type:"outcome",id:thoughtId(VISIT,"S1",1),seconds:55,energy:8,error:{seconds:-5,energy:-1},taught:true,why:null,stated:null});
  assert.deepEqual(keeper.find("S1","D1")?.outcome,written[1]);
  assert.ok(told.length>=2,"the lists are told about the decision and its outcome");
});

test("a trip that does not teach says why, in the record's own words",async()=>{
  const cases=[
    [{},{heard:false,expected:undefined},"not read"],
    [{outcome:"failed",seconds:null,energy:null},{heard:true,expected:null},"not delivered"],
    [{offer:2},{heard:true,expected:null},"not the first offer"],
    [{placed:"click"},{heard:true,expected:null},"placed by hand"],
    [{energy:Number.NaN},{heard:true,expected:null},"not measured"]
  ];
  for(const [changes,answer,why] of cases){
    const {written,order,dispatch,assign,trip}=world({answers:new Map([["S1 D1",answer]])});
    order("S1");dispatch("S1","D1");assign("S1","D1");
    trip("S1","D1",changes);
    await settle();
    assert.equal(written[1].taught,false,why);
    assert.equal(written[1].why,why);
    assert.equal(written[1].error,null,why);
  }
  const {written,order,dispatch,assign,trip}=world({live:false});
  order("S1");dispatch("S1","D1");assign("S1","D1");
  trip("S1","D1");
  await settle();
  assert.equal(written[1].why,"not read","without MiniMac on the page nothing was read");
});

test("the record never says taught where the learner's rule does not teach: seconds held by a Stop the keeper was not told of say fleet stopped, held seconds that are not a measured number say not measured",async()=>{
  for(const [held,why] of [[0,null],[120,"fleet stopped"],[1/60,"fleet stopped"],[undefined,"not measured"],[null,"not measured"],["0","not measured"],[-0.5,"not measured"]]){
    const {written,order,dispatch,assign,trip}=world({answers:new Map([["S1 D1",{heard:true,expected:{seconds:50,energy:7}}]])});
    order("S1");dispatch("S1","D1");assign("S1","D1");
    trip("S1","D1",{held});
    await settle();
    assert.equal(written[1].why,why,"held "+String(held));
    assert.equal(written[1].taught,teaches({outcome:"delivered",held,legs:[{waits:{signal:0,giveWay:0,start:0,handling:0,held:0,pointTaken:0,planner:0,charging:0,wind:0}}],job:{offer:1,placed:"auto"}}),"held "+String(held));
  }
});

test("a trip that charged or waited for the wind on the way says so at once, without waiting on the learner, one also held by a Stop says fleet stopped, and one placed by a click says placed by hand",async()=>{
  const still={signal:0,giveWay:0,start:0,handling:0,held:0,pointTaken:0,planner:0,charging:0,wind:0};
  for(const [held,waited,placed,why] of [[0,{wind:30},"auto","waited for wind or charge"],[0,{charging:5},"auto","waited for wind or charge"],[120,{wind:30},"auto","fleet stopped"],
    [0,{wind:30},"click","placed by hand"],[0,{giveWay:30,pointTaken:12,planner:4},"auto",null],[0,{planner:12},"auto","waited for the planner"],
    [0,{wind:30,planner:12},"auto","waited for wind or charge"],[120,{planner:12},"auto","fleet stopped"]]){
    const unanswered=why===null?new Map():new Map([["S1 D1",new Promise(()=>{})]]);
    const {written,order,dispatch,assign,trip}=world({answers:new Map([["S1 D1",{heard:true,expected:{seconds:50,energy:7}}]]),lessons:unanswered});
    order("S1");dispatch("S1","D1");assign("S1","D1");
    trip("S1","D1",{held,placed,legs:[{distance:100,energy:3,seconds:20,waits:still},{distance:200,energy:5,seconds:35,waits:{...still,...waited}}]});
    await settle();
    assert.equal(written[1].why,why,JSON.stringify([held,waited,placed]));
  }
});

test("a trip after the fleet was stopped does not teach, and a trip for an unknown order or another machine writes nothing",async()=>{
  const answers=new Map([["S1 D1",{heard:true,expected:{seconds:50,energy:7}}]]);
  const {keeper,written,order,dispatch,assign,trip}=world({answers});
  order("S1");dispatch("S1","D1");assign("S1","D1");
  keeper.halted();
  trip("S9","D1");
  trip("S1","D2");
  trip("S1","D1");
  await settle();
  assert.equal(written.length,2);
  assert.equal(written[1].why,"fleet stopped");
  trip("S1","D1");
  await settle();
  assert.equal(written.length,2,"an outcome is written once");
});

test("a new site starts its own list, and the latest list keeps a bounded number of decisions",async()=>{
  const {keeper,written,order,dispatch,assign}=world();
  for(let n=1;n<=210;n++){order("S"+n);dispatch("S"+n,"D1");assign("S"+n,"D1");}
  await settle();
  assert.equal(written.length,210);
  assert.equal(keeper.latest(500).length,200);
  assert.equal(keeper.latest(6)[0].decision.order,"S210");
  keeper.use("tokyo:shinjuku",{kindOf:id=>kinds[id]??null,air:()=>null,scale:1});
  assert.deepEqual(keeper.latest(6),[]);
  assert.equal(keeper.find("S210","D1"),null);
});

test("what MiniMac made of an order can be asked by the decision's id while its trip is under way, and not after",async()=>{
  const answers=new Map([["S1 D1",{heard:true,expected:{seconds:69,energy:20}}]]);
  const {keeper,order,dispatch,assign,trip}=world({answers});
  const id=thoughtId(VISIT,"S1",1);
  assert.equal(keeper.answer(id),null);
  order("S1");dispatch("S1","D1");assign("S1","D1");
  assert.deepEqual(keeper.answer(id),{heard:true,expected:{seconds:69,energy:20}});
  assert.equal(keeper.answer(thoughtId("fedcba9876543210fedcba9876543210","S1",1)),null,"a kept decision of an earlier visit with the same order and machine hears nothing of this trip");
  assert.equal(keeper.answer(thoughtId(VISIT,"S1",2)),null);
  trip("S1","D1");
  await settle();
  assert.equal(keeper.answer(id),null,"after the trip the outcome speaks");
  const off=world({answers,live:false});
  off.order("S1");off.dispatch("S1","D1");off.assign("S1","D1");
  assert.equal(off.keeper.answer(id),null);
});

test("MiniMac is said to have learned only when the learner has kept the lesson, and the outcome waits for it and is written once",async()=>{
  const answers=new Map([["S1 D1",{heard:true,expected:{seconds:50,energy:7}}],["S2 D1",{heard:true,expected:{seconds:50,energy:7}}]]);
  let keep=()=>{};
  const lessons=new Map([["S1 D1",new Promise(resolve=>{keep=resolve;})],["S2 D1",Promise.resolve(false)]]);
  const {keeper,written,order,dispatch,assign,trip}=world({answers,lessons});
  order("S1");dispatch("S1","D1");assign("S1","D1");
  const id=thoughtId(VISIT,"S1",1);
  trip("S1","D1");
  await settle();
  assert.equal(written.length,1,"nothing is written before the learner answers");
  assert.equal(keeper.waiting(id),true,"the decision still waits for its outcome");
  assert.equal(recordLine(keeper.entry(id),keeper.waiting(id)).split(" · ").at(-1),"on the way");
  trip("S1","D1");
  keep(true);
  await settle();
  assert.equal(written.length,2,"written once");
  assert.deepEqual([written[1].taught,written[1].why,written[1].error],[true,null,{seconds:-5,energy:-1}]);
  order("S2");dispatch("S2","D1");assign("S2","D1",20);
  trip("S2","D1");
  await settle();
  assert.deepEqual([written[3].taught,written[3].why,written[3].error],[false,"lesson not kept",{seconds:-5,energy:-1}]);
  assert.equal(decisionView(keeper.entry(written[3].id).decision,written[3]).result.at(-1),"MiniMac did not learn from it: the lesson was not kept.");
});


test("a decision waits for its outcome only while its trip can still end on this page",async()=>{
  const {keeper,order,dispatch,assign,trip}=world();
  order("S1");dispatch("S1","D1");assign("S1","D1");
  order("S2");dispatch("S2","R1");assign("S2","R1");
  const [second,first]=keeper.latest(2).map(entry=>entry.decision.id);
  assert.equal(keeper.latest(5).length,2);
  assert.deepEqual([keeper.waiting(first),keeper.waiting(second)],[true,true]);
  trip("S1","D1");
  assert.deepEqual([keeper.waiting(first),keeper.waiting(second)],[false,true]);
  keeper.use("tokyo:shinjuku",{kindOf:id=>kinds[id]??null,air:()=>null,scale:1});
  assert.equal(keeper.waiting(second),false,"a trip left behind by a change of place will not be seen to end");
  assert.equal(keeper.waiting("an earlier visit:S1#1"),false);
});

test("a new place starts a new visit, so an order number that comes again there is not taken for one already kept",async()=>{
  const written=[],ids=new Set();
  const store={add:record=>{const fresh=!ids.has(record.id);ids.add(record.id);written.push(record);return Promise.resolve(fresh?"added":"duplicate");}};
  const keeper=createDecisionKeeper({store,visit:VISIT,made,renew:()=>"fedcba9876543210fedcba9876543210"});
  const around={kindOf:id=>kinds[id]??null,air:()=>air,scale:1};
  const decide=()=>{
    keeper.booked({type:"order",id:"S1",kind:"deliver",from:{name:"A",x:100,z:0},to:{name:"B",x:100,z:200},due:610,at:10});
    keeper.dispatched({event:"dispatch",id:"S1",vehicle:"D1",from:[0,2,0],bid:{seconds:60,energy:20,payload:1.5,charge:80},bids:[bid("D1","drone",120)],rule:"frugal",busy:0,unseen:0,allowed:600});
    keeper.booked({type:"assigned",id:"S1",vehicle:"D1",at:10});
  };
  keeper.use("chicago:loop",around);
  decide();
  keeper.use("chicago:loop",around);
  decide();
  await settle();
  assert.deepEqual(written.map(record=>record.id),[thoughtId(VISIT,"S1",1),thoughtId("fedcba9876543210fedcba9876543210","S1",1)]);
  assert.equal(ids.size,2);
});

test("what made a decision names the model package, the lessons so far and the versions of the learner, the physics and the planner",()=>{
  assert.deepEqual(madeNow(7),{model:manifestHash,lessons:7,learner:LEARNER_VERSION,physics:PHYSICS_VERSION,planner:QUOTE_VERSION,seed:null});
});

test("decisions are kept, copied to the local server, and the page speaks of the copy only when it fails",async()=>{
  const posted=[];
  const fetch=async(url,init)=>{posted.push([url,JSON.parse(init.body).records.map(record=>record.type)]);return {status:200};};
  const started=startDecisions({factory:undefined,origin:"http://127.0.0.1:7464",minimac:()=>null,lessons:()=>3,fetch,later:run=>setImmediate(run)});
  started.keeper.use("chicago:loop",{kindOf:id=>kinds[id]??null,air:()=>air,scale:1});
  started.keeper.booked({type:"order",id:"S1",kind:"deliver",from:{name:"A",x:100,z:0},to:{name:"B",x:100,z:200},due:610,at:10});
  started.keeper.dispatched({event:"dispatch",id:"S1",vehicle:"D1",from:[0,2,0],bid:{seconds:60,energy:20,payload:1.5,charge:80},bids:[bid("D1","drone",120)],rule:"frugal",busy:0,unseen:0,allowed:600});
  started.keeper.booked({type:"assigned",id:"S1",vehicle:"D1",at:10});
  for(let i=0;i<20&&!posted.length;i++)await settle();
  assert.deepEqual(posted,[["http://127.0.0.1:7464/thoughts",["decision"]]]);
  assert.equal((await started.store.history({limit:5})).entries[0].decision.made.lessons,3);
  assert.equal(started.failure(),THOUGHTS_NOT_KEPT,"a browser that keeps nothing is said");
  const quiet=startDecisions({factory:undefined,origin:"https://example.org",minimac:()=>null,lessons:()=>0,fetch,later:run=>setImmediate(run)});
  assert.equal(quiet.copier.state().stopped,COPY_STOPPED.off);
  const kept=(await started.store.history({limit:1})).entries[0].decision;
  const missing=startDecisions({factory:undefined,origin:"http://127.0.0.1:7464",minimac:()=>null,lessons:()=>0,fetch:async()=>({status:404}),later:run=>setImmediate(run)});
  await missing.store.add(kept);
  missing.copier.nudge();
  for(let i=0;i<20&&!missing.copier.state().stopped;i++)await settle();
  assert.equal(missing.copier.state().stopped,COPY_STOPPED.notKept);
  assert.equal(missing.failure(),THOUGHTS_NOT_KEPT,"a server without a thoughts folder is not a failure");
  const full=startDecisions({factory:undefined,origin:"http://127.0.0.1:7464",minimac:()=>null,lessons:()=>0,fetch:async()=>({status:507}),later:run=>setImmediate(run)});
  await full.store.add(kept);
  full.copier.nudge();
  for(let i=0;i<20&&!full.copier.state().stopped;i++)await settle();
  assert.equal(full.failure(),COPY_STOPPED.full);
});

function said(keeper,order,machine){
  const entry=keeper.latest(200).find(found=>found.decision.order===order&&found.decision.machine===machine);
  assert.ok(entry,"a decision for "+order+" by "+machine);
  const waiting=keeper.waiting(entry.decision.id);
  const line=recordLine(entry,waiting).split(" · ").at(-1);
  const board=decisionFeed(keeper.latest(200),recordLine,keeper.waiting,200).find(item=>item.id===entry.decision.id);
  assert.equal(board?.text,recordLine(entry,waiting),"the board and the Flight Record give the same line");
  assert.equal(keeper.entry(entry.decision.id),entry,"the line opens this decision");
  const sheet=decisionView(entry.decision,entry.outcome,{waiting}).result;
  return {why:entry.outcome?.why??null,seconds:entry.outcome?.seconds??null,waiting,line,sheet};
}

const visitOrder=(id,label="Millennium Park")=>({kind:"visit",from:null,to:{name:label,x:5,z:5},due:undefined});

test("an order that is delivered says the same in the keeper, the line and the sheet",async()=>{
  const {keeper,order,dispatch,assign,trip}=world({answers:new Map([["S1 D1",{heard:true,expected:{seconds:50,energy:7}}]])});
  order("S1");dispatch("S1","D1");assign("S1","D1");
  trip("S1","D1",{seconds:72,energy:8});
  await settle();
  const now=said(keeper,"S1","D1");
  assert.deepEqual([now.why,now.seconds,now.waiting,now.line],[null,72,false,"took 1\u00a0min\u00a012\u00a0s"]);
  assert.equal(now.sheet[1],"Took 1 min 12 s and 8% of its charge.");
  assert.equal(now.sheet.at(-1),"MiniMac learned from this trip.");
});

test("an order that fails on the way says the same in the keeper, the line and the sheet",async()=>{
  const {keeper,order,dispatch,assign,trip}=world();
  order("S1");dispatch("S1","D1");assign("S1","D1");
  keeper.booked({type:"failed",id:"S1",vehicle:"D1",at:40,reason:"Low charge"});
  trip("S1","D1",{outcome:"failed",seconds:30,energy:9});
  const now=said(keeper,"S1","D1");
  assert.deepEqual([now.why,now.seconds,now.waiting,now.line],["not delivered",null,false,"not delivered"]);
  assert.deepEqual(now.sheet,["It was not delivered.","MiniMac did not learn from it: it was not delivered."]);
});

test("a clicked place that is reached says the same in the keeper, the line and the sheet",async()=>{
  const {keeper,written,order,dispatch,assign}=world();
  order("O1",visitOrder("O1"));
  dispatch("O1","D2",{bids:[bid("D2","drone",40)],rule:"soonest",allowed:null});
  assign("O1","D2",100);
  keeper.booked({type:"arrived",id:"O1",vehicle:"D2",distance:40,energy:2.5,at:106});
  await settle();
  assert.deepEqual(written[1],{format:"minimac-thought",version:2,type:"outcome",id:thoughtId(VISIT,"O1",1),seconds:6,energy:2.5,error:null,taught:false,why:"placed by hand",stated:null});
  const now=said(keeper,"O1","D2");
  assert.deepEqual([now.waiting,now.line],[false,"arrived after 6\u00a0s"]);
  assert.equal(now.sheet[0],"Arrived after 6 s and 2.5% of its charge.");
  assert.equal(now.sheet.at(-1),"MiniMac did not learn from it: the place was chosen by hand.");
  keeper.booked({type:"cancelled",id:"O1",vehicle:"D2",at:107,reason:"Replaced by a later click"});
  await settle();
  assert.equal(written.length,2,"a place reached has ended, a later click does not end it again");
});

test("a clicked place called off by a later click says the same in the keeper, the line and the sheet",async()=>{
  const {keeper,written,order,dispatch,assign}=world();
  order("O1",visitOrder("O1"));
  dispatch("O1","D2",{bids:[bid("D2","drone",40)],rule:"soonest",allowed:null});
  assign("O1","D2",100);
  keeper.booked({type:"cancelled",id:"O1",vehicle:"D2",at:103,reason:"Replaced by a later click"});
  await settle();
  assert.equal(written[1].why,"called off");
  const now=said(keeper,"O1","D2");
  assert.deepEqual([now.seconds,now.waiting,now.line],[null,false,"called off"]);
  assert.deepEqual(now.sheet,["Called off before it arrived.","MiniMac did not learn from it: it was called off."]);
});

test("a clicked place called off by a command after a Stop says the same in the keeper, the line and the sheet",async()=>{
  const {keeper,order,dispatch,assign}=world();
  order("O1",visitOrder("O1"));
  dispatch("O1","D2",{bids:[bid("D2","drone",40)],rule:"soonest",allowed:null});
  assign("O1","D2",100);
  keeper.halted();
  keeper.booked({type:"cancelled",id:"O1",vehicle:"D2",at:101,reason:"by the command: go home"});
  const now=said(keeper,"O1","D2");
  assert.deepEqual([now.why,now.seconds,now.line,now.sheet[0]],["called off",null,"called off","Called off before it arrived."]);
});

test("a clicked place reached after a Stop in between says the same in the keeper, the line and the sheet",async()=>{
  const {keeper,order,dispatch,assign}=world();
  order("O1",visitOrder("O1"));
  dispatch("O1","D2",{bids:[bid("D2","drone",40)],rule:"soonest",allowed:null});
  assign("O1","D2",100);
  keeper.halted();
  keeper.booked({type:"arrived",id:"O1",vehicle:"D2",distance:40,energy:3,at:172});
  const now=said(keeper,"O1","D2");
  assert.deepEqual([now.why,now.seconds,now.line,now.sheet[0]],["placed by hand",72,"arrived after 1\u00a0min\u00a012\u00a0s","Arrived after 1 min 12 s and 3% of its charge."]);
});

test("a clicked place given back for a charge and sent to another machine ends for the first one",async()=>{
  const {keeper,order,dispatch,assign}=world();
  order("O1",visitOrder("O1"));
  dispatch("O1","D2",{bids:[bid("D2","drone",40),bid("D1","drone",60)],rule:"soonest",allowed:null});
  assign("O1","D2",100);
  keeper.booked({type:"released",id:"O1",vehicle:"D2",at:104,reason:"had to charge"});
  dispatch("O1","D1",{bids:[bid("D1","drone",60)],rule:"soonest",allowed:null});
  assign("O1","D1",104);
  const first=said(keeper,"O1","D2"),second=said(keeper,"O1","D1");
  assert.deepEqual([first.why,first.seconds,first.line,first.sheet[0]],["given back",null,"given back","Given back before it arrived."]);
  assert.deepEqual([second.why,second.line],[null,"on the way"]);
});

test("an order given back and given to another machine ends for the first one, and each line opens its own decision",async()=>{
  const {keeper,order,dispatch,assign,trip}=world();
  order("H1");dispatch("H1","R1",{bids:[bid("R1","rover",36),bid("D2","drone",150)]});assign("H1","R1",10);
  keeper.booked({type:"released",id:"H1",vehicle:"R1",at:12,reason:"R1 gave the order back"});
  trip("H1","R1",{outcome:"released",seconds:2,energy:0.1});
  dispatch("H1","D2",{bids:[bid("D2","drone",150)]});assign("H1","D2",12);
  trip("H1","D2",{seconds:80,energy:9,offer:2});
  const first=said(keeper,"H1","R1"),second=said(keeper,"H1","D2");
  assert.deepEqual([first.why,first.line,first.sheet[0]],["given back","given back","Given back before it was delivered."]);
  assert.deepEqual([second.why,second.line,second.sheet[0]],["not the first offer","took 1\u00a0min\u00a020\u00a0s","Took 1 min 20 s and 9% of its charge."]);
  const ids=keeper.latest(5).map(entry=>entry.decision.id);
  assert.deepEqual(ids,[thoughtId(VISIT,"H1",2),thoughtId(VISIT,"H1",1)]);
  assert.equal(keeper.entry(ids[1])?.decision.machine,"R1","the first offer's line opens the first offer");
});

test("an order left on the way by a change of place says the same in the keeper, the line and the sheet",async()=>{
  const {keeper,written,order,dispatch,assign,trip}=world();
  order("S1");dispatch("S1","D1");assign("S1","D1");
  const entry=keeper.latest(1)[0];
  keeper.use("tokyo:shinjuku",{kindOf:id=>kinds[id]??null,air:()=>null,scale:1});
  trip("S1","D1");
  await settle();
  assert.equal(written.length,1,"nothing is made up for a trip that was not seen to end");
  assert.equal(keeper.waiting(entry.decision.id),false);
  assert.equal(recordLine(entry,false).split(" · ").at(-1),"no end recorded so far");
  assert.deepEqual(decisionView(entry.decision,null,{waiting:false}).result,["No end of the trip has been recorded so far."]);
});

test("an order delivered after a Stop in between says the same in the keeper, the line and the sheet",async()=>{
  const {keeper,order,dispatch,assign,trip}=world({answers:new Map([["S1 D1",{heard:true,expected:{seconds:50,energy:7}}]])});
  order("S1");dispatch("S1","D1");assign("S1","D1");
  keeper.halted();
  trip("S1","D1",{seconds:72,energy:8});
  const now=said(keeper,"S1","D1");
  assert.deepEqual([now.why,now.line],["fleet stopped","took 1\u00a0min\u00a012\u00a0s"]);
  assert.equal(now.sheet.at(-1),"MiniMac did not learn from it: the fleet was stopped.");
});

test("an order still on the way says so in the keeper, the line and the sheet",()=>{
  const {keeper,order,dispatch,assign}=world();
  order("S1");dispatch("S1","D1");assign("S1","D1");
  const now=said(keeper,"S1","D1");
  assert.deepEqual([now.why,now.waiting,now.line,now.sheet],[null,true,"on the way",["The trip has not ended yet."]]);
});

test("a measured trip that taught nothing keeps MiniMac's expectation and its miss beside the reason it did not learn",async()=>{
  const expected={heard:true,expected:{seconds:50,energy:7}};
  const answers=new Map([["S1 D1",expected],["S2 D1",expected],["S3 D1",expected],["S4 D1",{heard:false,expected:undefined}]]);
  const {keeper,written,order,dispatch,assign,trip}=world({answers});
  for(const job of ["S1","S2","S3","S4"]){order(job);dispatch(job,"D1");assign(job,"D1");}
  trip("S2","D1",{seconds:72,energy:8,offer:2});
  trip("S3","D1",{seconds:72,energy:8,placed:"click"});
  trip("S4","D1",{seconds:72,energy:8,offer:2});
  keeper.halted();
  trip("S1","D1",{seconds:72,energy:8});
  await settle();
  const miss={seconds:-22,energy:-1};
  const ends=written.filter(record=>record.type==="outcome");
  assert.ok(ends.every(isThought));
  assert.deepEqual(ends.map(end=>[end.id.slice(-4),end.why,end.error]),[["S2#1","not the first offer",miss],["S3#1","placed by hand",miss],["S4#1","not the first offer",null],["S1#1","fleet stopped",miss]]);
  const reasons={S1:"the fleet was stopped",S2:"it was offered to another machine first",S3:"the order was placed by hand"};
  for(const [job,reason] of Object.entries(reasons)){
    assert.deepEqual(said(keeper,job,"D1").sheet,["MiniMac expected 50 s and 7% of its charge. The answer came after D1 was sent, so it did not affect the choice.","Took 1 min 12 s and 8% of its charge.","MiniMac expected 22 s less than it took.",
      "The route planner quoted 12 s less than it took.","MiniMac did not learn from it: "+reason+"."],job);
  }
  assert.equal(said(keeper,"S4","D1").sheet[0],"Took 1 min 12 s and 8% of its charge.","without a number from MiniMac there is no miss to keep");
});

const lately={count:40,minimac:24,planner:25};
const minimacSide=(value,changes={})=>({by:"minimac",value,planner:63,read:value!==null,share:value===null?0:.62,lately,...changes});
const plannerSide=(value)=>({by:"planner",value,planner:value,read:false,share:0,lately:null});
const kept=(side,minimac)=>({...side,minimac});

test("the outcome keeps which number was stated and whose, also when the trip taught nothing",async()=>{
  const stated={seconds:minimacSide(52),energy:{...plannerSide(7.5),read:true}};
  for(const changes of [{},{offer:2}]){
    const answers=new Map([["S1 D1",{heard:true,expected:{seconds:50,energy:7},stated,minimac:{seconds:52,energy:7.2}}]]);
    const {written,order,dispatch,assign,trip}=world({answers});
    order("S1");dispatch("S1","D1");assign("S1","D1");
    trip("S1","D1",changes);
    await settle();
    assert.deepEqual(written[1].stated,{seconds:kept(stated.seconds,52),energy:kept(stated.energy,7.2)},"with MiniMac's own number beside the planner's");
    assert.ok(isThought(written[1]));
  }
});

test("an order MiniMac never read keeps the plain numbers as its stated number, marked as not read, and nothing as MiniMac's own",async()=>{
  const answers=new Map([["S1 D1",{heard:false,expected:undefined,stated:{seconds:minimacSide(null),energy:plannerSide(7.5)},minimac:{seconds:51,energy:7.2}}]]);
  const {written,order,dispatch,assign,trip}=world({answers});
  order("S1");dispatch("S1","D1");assign("S1","D1");
  trip("S1","D1");
  await settle();
  assert.deepEqual(written[1].stated.seconds,kept(minimacSide(51,{read:false,share:0}),null));
  assert.deepEqual(written[1].stated.energy,kept(plannerSide(7.5),null));
  assert.equal(written[1].why,"not read");
});

test("a trip that teaches nothing waits for the learner's reply when one is on its way, and keeps what the learner said",async()=>{
  let answer;
  const reply=new Promise(resolve=>{answer=resolve;});
  const pending={seconds:minimacSide(null),energy:plannerSide(7.5)};
  const answers=new Map([["S1 D1",{heard:true,expected:undefined,stated:pending,minimac:{seconds:51,energy:7.2}}]]);
  const {keeper,written,order,dispatch,assign,trip}=world({answers,replies:new Map([["S1 D1",reply]])});
  order("S1");dispatch("S1","D1");assign("S1","D1");
  trip("S1","D1",{offer:2});
  await settle();
  assert.equal(written.length,1,"no outcome before the reply");
  assert.equal(keeper.waiting(written[0].id),true);
  const read={seconds:minimacSide(49),energy:{...plannerSide(7.5),read:true}};
  answers.set("S1 D1",{heard:true,expected:undefined,stated:read,minimac:{seconds:49,energy:7.1}});
  answer();
  await settle();
  assert.equal(written[1].why,"not the first offer");
  assert.deepEqual(written[1].stated.seconds,kept(minimacSide(49),49));
  assert.equal(written[1].stated.energy.read,true);
  const {written:at,order:o,dispatch:d,assign:a,trip:t}=world({answers,replies:new Map()});
  o("S1");d("S1","D1");a("S1","D1");
  t("S1","D1",{offer:2});
  await settle();
  assert.equal(at.length,2,"with no reply on its way it closes at once");
});

test("an outcome the record refuses is counted as refused, never thrown, and the trip is not said to go on",async()=>{
  const unhandled=[];
  const listen=reason=>unhandled.push(reason);
  process.on("unhandledRejection",listen);
  try{
    const bad={seconds:minimacSide(52,{share:1.5}),energy:plannerSide(7.5)};
    for(const changes of [{},{offer:2}]){
      const answers=new Map([["S1 D1",{heard:true,expected:{seconds:50,energy:7},stated:bad,minimac:{seconds:52,energy:7.2}}]]);
      const {keeper,written,order,dispatch,assign,trip}=world({answers});
      order("S1");dispatch("S1","D1");assign("S1","D1");
      assert.doesNotThrow(()=>trip("S1","D1",changes));
      await settle();await settle();
      assert.equal(written.length,1);
      assert.equal(keeper.state().refused,1,JSON.stringify(changes));
      assert.equal(keeper.waiting(written[0].id),false);
    }
    await settle();
    assert.deepEqual(unhandled,[]);
  }finally{process.off("unhandledRejection",listen);}
});
