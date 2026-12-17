import test from "node:test";
import assert from "node:assert/strict";
import {createDecisionKeeper,placeLabel} from "../../scripts/decision_keeper.js";
import {thoughtId,isThought} from "../../scripts/thoughts.js";
import {offerFacts,TEMPLATE_VERSION} from "../../scripts/offer_facts.js";

const VISIT="0123456789abcdef0123456789abcdef";
const MODEL="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
const made=()=>({model:MODEL,lessons:4,learner:2,physics:1,planner:1,seed:null});
const air={windSpeed:4,windToward:[1,0],temperature:12,rain:0};
const kinds={D1:"drone",D2:"drone",R1:"rover",W1:"walker"};
const bid=(vehicle,kind,value,changes={})=>({vehicle,kind,value,reason:null,cause:null,seconds:value/2,energy:value/100,wh:value/10,late:false,...changes});

function world({answers=new Map(),live=true}={}){
  const written=[],told=[];
  const store={add:record=>{written.push(record);return Promise.resolve("added");}};
  const minimac={answerOf:(job,machine)=>answers.get(job+" "+machine)??null};
  const keeper=createDecisionKeeper({store,visit:VISIT,made,minimac:()=>live?minimac:null});
  keeper.use("chicago:loop",{kindOf:id=>kinds[id]??null,air:()=>air,scale:1});
  keeper.subscribe(()=>told.push(written.length));
  const listeners=new Set();
  keeper.follow({onTrip:listener=>{listeners.add(listener);return ()=>listeners.delete(listener);}});
  const order=(id,{from={name:"Jimmy John's",x:100,z:0},to={name:"Gateway Center IV",x:100,z:200},due=610,kind="deliver",at=10}={})=>
    keeper.booked({type:"order",id,kind,from,to,due,at});
  const dispatch=(id,vehicle,{bids=[bid(vehicle,kinds[vehicle],120),bid("D2","drone",150)],rule="frugal",allowed=600}={})=>
    keeper.dispatched({event:"dispatch",id,vehicle,from:[0,2,0],to:[100,2,0],bid:{seconds:60,energy:20,payload:1.5,charge:80,length:300,climb:10},bids,rule,busy:1,unseen:2,allowed});
  const assign=(id,vehicle,at=10)=>keeper.booked({type:"assigned",id,vehicle,at});
  const trip=(job,machine,{outcome="delivered",seconds=55,energy=8,offer=1,placed="auto"}={})=>{
    for(const listener of listeners)listener({id:machine,kind:kinds[machine],outcome,seconds,energy,job:{id:job,offer,placed}});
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
  const facts=offerFacts({kind:"drone",from:{x:0,z:0},pickup:{x:100,z:0},drop:{x:100,z:200},kg:1.5,charge:80,air,t:10,due:610},1);
  assert.equal(decision.text,facts.textA);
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
  assert.deepEqual(written[1],{format:"minimac-thought",version:1,type:"outcome",id:thoughtId(VISIT,"S1",1),seconds:55,energy:8,error:{seconds:-5,energy:-1},taught:true,why:null});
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
