import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {reasonFor,decisionView,decisionLine,recordLine,earlierId,UNEXPLAINED,READ_NOTE,READ_NOTE_B} from "../../scripts/decision_view.js";
import {duration} from "../../scripts/observatory.js";
import {decisionRecord,outcomeRecord,compared,stepOf,thoughtId} from "../../scripts/thoughts.js";
import {chooseVehicle,bidRow,bidWeights,QUOTE_VERSION} from "../../scripts/dispatch.js";

const VISIT="0123456789abcdef0123456789abcdef";
const MODEL="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
const made={model:MODEL,lessons:3,learner:1,physics:1,planner:QUOTE_VERSION,seed:null};
const TEXT="drone order: pickup 512 m, drop 1200 m, 2.5 kg, charge 87%, wind 4 m/s, head -2, across 3, 12 C, rain 0, due 600 s";
const BANNED=/head|pass|ridge/i;

function machine(id,kind,{x=0,z=0,speed=5,payload=20,cost=1,charge=90,busy=false,rangeKm=10}={}){
  return {id,kind,air:kind==="drone",speed,payload,range:5000,rangeKm,charge,busy,
    pose:()=>({x,y:2,z,yaw:0}),
    routeTo:(point,from={x,z})=>{const length=Math.hypot(point.x-from.x,point.z-from.z)*cost;return {length,seconds:length/speed,climb:0,energy:length*.02,spare:charge-length*.04-12};},
    assign:()=>({recalled:false})};
}

function decided(vehicles,order,{heard=()=>undefined,text=TEXT,rule=null,n=1,from="Jimmy John's",to="Gateway Center IV"}={}){
  const pick=chooseVehicle(vehicles,order);
  assert.ok(pick.vehicle,"nobody was chosen");
  const row={vehicle:pick.vehicle.id,bids:pick.bids.map(bidRow),rule:rule??pick.rule,busy:pick.busy,unseen:pick.unseen,
    allowed:Number.isFinite(order.due)?Math.round((order.due-order.at)*1000)/1000:null};
  const parts=compared(row,heard);
  const record=decisionRecord({visit:VISIT,order:"T"+n,offer:1,place:"camp",from,to,machine:pick.vehicle.id,kind:pick.vehicle.kind,t:100,
    text,template:1,...parts,by:"planner",why:"not earned yet",made});
  return {pick,record};
}

const row=(vehicle,kind,value,changes={})=>({vehicle,kind,value,reason:null,cause:null,seconds:value/2,energy:value/100,wh:value/10,late:false,...changes});
const unable=(vehicle,kind,cause)=>({vehicle,kind,value:null,reason:vehicle+" cannot",cause,seconds:null,energy:null,wh:null,late:null});

function fromRows(bids,{vehicle=bids[0].vehicle,rule="frugal",allowed=600,busy=0,unseen=0,offer=1}={}){
  const parts=compared({vehicle,bids,rule,busy,unseen,allowed},()=>undefined);
  return decisionRecord({visit:VISIT,order:"S1",offer,place:"chicago",from:"Jimmy John's",to:"Gateway Center IV",machine:vehicle,kind:bids.find(bid=>bid.vehicle===vehicle).kind,t:100,
    text:TEXT,template:1,...parts,by:"planner",why:"not earned yet",made});
}

const deliver={id:"Q",kind:"deliver",to:{x:40,y:1,z:0},payload:1,at:0,due:60};
const rows=view=>[...view.shown,...view.more];
const shown=view=>[view.title,view.places,view.note??"",view.who,view.why??"",view.orders??"",view.reason,...view.result,view.legend,...rows(view).flatMap(item=>[item.name,item.line]),view.moreLabel??"",view.counts??""].join("\n");

test("a tie on the planner's score goes to the machine it priced first, and the sentence says it was a tie",()=>{
  const {pick,record}=decided([machine("D1","drone"),machine("D2","drone")],deliver);
  assert.equal(pick.vehicle.id,"D1");
  assert.equal(record.steps[0].score,record.steps[1].score);
  const reason=reasonFor(record);
  assert.equal(reason?.machine,"D1");
  assert.match(reason.sentence,/^D1 and D2 were equal under the planner's fixed weights for time, energy, load and wind, at [0-9.]+; the planner keeps the one it priced first, D1\.$/);
});

test("when nobody can be on time the planner takes the soonest and the sentence says nobody could be on time",()=>{
  const {pick,record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("R1","rover",{speed:2})],{...deliver,due:5});
  assert.equal(pick.vehicle.id,"D1");
  const reason=reasonFor(record);
  assert.equal(reason?.machine,"D1");
  assert.match(reason.sentence,/^None of the machines compared could be on time, so the planner took the soonest: D1 in 15 s, R1 in 20 s\.$/);
  assert.match(reason.sentence,/R1/);
});

test("of two machines on time the one needing fewer watt-hours wins, and the sentence gives both figures",()=>{
  const {pick,record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("D2","drone",{speed:6}),machine("R1","rover",{speed:2})],{...deliver,due:60});
  assert.equal(pick.vehicle.id,"R1");
  const reason=reasonFor(record);
  assert.equal(reason?.machine,"R1");
  assert.equal(reason.sentence,"Each kind put forward its best under the planner's fixed weights. R1 and D2 could both be on time, and R1 needs less energy: 2\u00a0Wh against 4.8\u00a0Wh.");
});

test("the weights the sentence names are the planner's own, time and then every weight in bidWeights, so a weight added there is named and climb, which counts once in the seconds, is not",()=>{
  const close=fromRows([row("D4","drone",57),row("D3","drone",57.2)],{vehicle:"D4"});
  assert.equal(reasonFor(close)?.sentence,"D4 and D3 were almost equal. The planner's fixed weights for time, energy, load and wind put D4 first, 57 against 57.2.");
  bidWeights.climb=.3;
  try{
    assert.equal(reasonFor(close)?.sentence,"D4 and D3 were almost equal. The planner's fixed weights for time, energy, load, wind and climb put D4 first, 57 against 57.2.");
  }finally{
    delete bidWeights.climb;
  }
});

test("a record names the weights of the planner that made it: planner 1 weighed climb too, an unknown planner gets no list",()=>{
  const close=fromRows([row("D4","drone",57),row("D3","drone",57.2)],{vehicle:"D4"});
  const by=planner=>reasonFor({...close,made:{...close.made,planner}})?.sentence;
  assert.equal(by(QUOTE_VERSION),"D4 and D3 were almost equal. The planner's fixed weights for time, energy, load and wind put D4 first, 57 against 57.2.");
  assert.equal(by(1),"D4 and D3 were almost equal. The planner's fixed weights for time, energy, climb, load and wind put D4 first, 57 against 57.2.");
  assert.equal(by(QUOTE_VERSION+1),"D4 and D3 were almost equal. The planner's fixed weights put D4 first, 57 against 57.2.");
  const apart=fromRows([row("R2","rover",1025.045),row("R1","rover",1494.1)]);
  assert.equal(reasonFor({...apart,made:{...apart.made,planner:1}})?.sentence,"The planner's fixed weights for time, energy, climb, load and wind put R2 first, 1025 against 1494 for R1.");
  const tie=fromRows([row("D1","drone",40),row("D2","drone",40)],{vehicle:"D1"});
  assert.match(reasonFor({...tie,made:{...tie.made,planner:0}})?.sentence??"",/^D1 and D2 were equal under the planner's fixed weights, at 40;/);
});

test("the planner's fixed weights are said in plain words, and two close scores are called almost equal",()=>{
  const close=fromRows([row("D4","drone",57),row("D3","drone",57.2),row("D1","drone",57.6)]);
  assert.equal(reasonFor(close)?.sentence,"D4 and D3 were almost equal. The planner's fixed weights for time, energy, load and wind put D4 first, 57 against 57.2.");
  const apart=fromRows([row("R2","rover",1025.045),row("R1","rover",1494.1)]);
  assert.equal(reasonFor(apart)?.sentence,"The planner's fixed weights for time, energy, load and wind put R2 first, 1025 against 1494 for R1.");
  for(const record of [close,apart])assert.ok(!/score/.test(shown(decisionView(record,null))),shown(decisionView(record,null)));
});

test("a single machine is the only one that could take it",()=>{
  const {record}=decided([machine("D1","drone")],deliver);
  const reason=reasonFor(record);
  assert.equal(reason?.machine,"D1");
  assert.match(reason.sentence,/^D1 was the only machine that could take it\.$/);
});

test("when every rival is ruled out the sentence says so and each rival is listed with its limit",()=>{
  const {record}=decided([machine("D1","drone",{x:30}),machine("D2","drone",{x:35,payload:.5}),machine("R1","rover",{charge:13,cost:3})],deliver);
  assert.equal(record.unseen,0);
  const reason=reasonFor(record);
  assert.equal(reason?.machine,"D1");
  assert.match(reason.sentence,/the others were ruled out/);
  const view=decisionView(record,null);
  assert.deepEqual(view.shown.map(item=>[item.name,item.chosen]),[["D1",true]]);
  assert.deepEqual(view.more.map(item=>[item.name,item.line,item.ruled]),[["D2","cannot carry the weight",true],["R1","has too little charge",true]]);
  assert.equal(view.moreLabel,"2 more");
});

test("machines ruled out for the same reason share one line",()=>{
  const record=fromRows([row("D1","drone",90),unable("W1","walker","parcel"),unable("R1","rover","parcel"),unable("W2","walker","route"),unable("R2","rover","parcel"),unable("R3","rover","parcel")]);
  const view=decisionView(record,null);
  assert.deepEqual(rows(view).filter(item=>item.ruled).map(item=>item.name+" "+item.line),["W1, R1, R2 and R3 do not carry this parcel","W2 has no way there"]);
  assert.equal(view.moreLabel,"5 more");
});

test("the chosen machine, the rival the reason names and the nearest other are shown, and the rest wait behind a button",()=>{
  const drones=[row("D2","drone",55.1,{seconds:32,energy:14.4,wh:98}),...["D6","D1","D3","D5","D4"].map((id,k)=>row(id,"drone",55.2+k*.3,{seconds:33,energy:14.5,wh:98}))];
  const rovers=[row("R3","rover",931,{seconds:898,energy:22,wh:33,late:true}),row("R1","rover",1022.9,{seconds:986,energy:24.6,wh:37,late:true}),row("R2","rover",1187.8,{seconds:1145,energy:28.7,wh:43,late:true})];
  const record=fromRows([...drones,...rovers,unable("W1","walker","parcel"),unable("W2","walker","parcel")],{allowed:112});
  const reason=reasonFor(record);
  assert.equal(reason?.sentence,"Each kind put forward its best under the planner's fixed weights. D2 is the only one of them that can be on time, and R3 would be 13 min 6 s late.");
  const view=decisionView(record,null);
  assert.deepEqual(view.shown.map(item=>item.name),["D2","R3","D6"]);
  assert.deepEqual(view.shown.map(item=>item.line),["32 s · 14.4% · on time","14 min 58 s · 22% · late by 13 min 6 s","33 s · 14.5% · on time"]);
  assert.equal(view.moreLabel,"8 more");
  assert.equal(view.more.at(-1).name+" "+view.more.at(-1).line,"W1 and W2 do not carry this parcel");
  assert.equal(view.legend,"Route planner's time · charge · on time or late");
});

test("a click goes to the machine that gets there soonest and has no due time to meet",()=>{
  const order={id:"O1",kind:"click",to:{x:40,y:1,z:0},at:0};
  const {pick,record}=decided([machine("D1","drone"),machine("D2","drone",{x:10,speed:9,cost:3})],order,{text:null});
  assert.equal(record.rule,"soonest");
  assert.equal(record.allowed,null);
  const reason=reasonFor(record);
  assert.equal(pick.vehicle.id,"D1");
  assert.equal(reason?.machine,"D1");
  assert.equal(reason.sentence,"D1 could get there soonest, in 8 s; D2 would take 10 s.");
  assert.equal(decisionView(record,null).legend,"Route planner's time · charge");
  const alone=decided([machine("D1","drone",{speed:3}),machine("D2","drone",{x:10,speed:9})],order,{text:null,n:2}).record;
  assert.equal(alone.unseen,1);
  assert.equal(reasonFor(alone)?.sentence,"D2 could get there soonest, in 3 s; no other free machine was near enough to beat it.");
  const view=decisionView(record,null);
  assert.equal(view.read,null);
  assert.equal(view.readNote,"MiniMac read nothing for this place.");
  assert.ok(!/to spare|late|on time/.test(rows(view).map(item=>item.line).join("\n")),shown(view));
  assert.equal(decided([machine("D1","drone")],order,{text:null,from:null,to:"Millennium Park",n:3}).record.to,"Millennium Park");
  assert.equal(decisionView(decided([machine("D1","drone")],order,{text:null,from:null,to:"Millennium Park",n:3}).record,null).places,"to Millennium Park");
});

test("a standard order kept for ground machines says no drone was asked",()=>{
  const {record}=decided([machine("R1","rover",{speed:2}),machine("W1","walker",{speed:1})],{...deliver,due:100},{rule:"ground first"});
  const reason=reasonFor(record);
  assert.equal(reason?.machine,"R1");
  assert.match(reason.sentence,/^Standard orders go to a ground machine that can be on time, so no drone was asked\. [A-Z]/);
});

test("an open trip says it has not ended, and the chosen machine comes first with the planner's quote and what MiniMac expected",()=>{
  const heard=option=>option==="R1"?{expected:{seconds:31,energy:.7},lately:{seconds:4.2,energy:.1,count:12}}:undefined;
  const {record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("R1","rover",{speed:2})],{...deliver,due:60},{heard});
  const view=decisionView(record,null);
  assert.equal(view.title,"Why R1 took this order");
  assert.equal(view.places,"Jimmy John's to Gateway Center IV");
  assert.deepEqual(view.result,["The trip has not ended yet."]);
  assert.deepEqual(view.shown.map(item=>[item.name,item.chosen,item.line]),[["R1",true,"20 s (31 s) · 0.8% (0.7%) · on time"],["D1",false,"15 s · 2.4% · on time"]]);
  assert.equal(view.legend,"Route planner's time · charge · on time or late; MiniMac's in brackets");
  assert.equal(view.orders,"The route planner still gives out the orders.");
  assert.equal(view.who,"Chosen by the route planner");
  assert.equal(view.why,"MiniMac has not earned this choice yet.");
  assert.equal(view.read,TEXT);
  assert.equal(view.readNote,"Exactly as MiniMac reads it. Head and across are the two parts of the wind.");
  assert.equal(view.moreLabel,null);
  assert.ok(!/answered|Route planner:/.test(shown(view)),shown(view));
  assert.ok(!BANNED.test(shown(view)),shown(view));
});

test("a finished trip that did not teach says what it took, how far off both were, and why MiniMac did not learn from it",()=>{
  const heard=option=>option==="R1"?{expected:{seconds:31,energy:.7},lately:null}:undefined;
  const {record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("R1","rover",{speed:2})],{...deliver,due:60},{heard});
  const ended=outcomeRecord({id:record.id,seconds:26,energy:.9,error:{seconds:5,energy:-.2},taught:false,why:"fleet stopped"});
  const view=decisionView(record,ended);
  assert.equal(record.choice,"R1");
  assert.deepEqual(view.result,["MiniMac expected 31 s and 0.7% of its charge.",
    "Took 26 s and 0.9% of its charge.","MiniMac expected 5 s more than it took.","The route planner quoted 6 s less than it took.",
    "MiniMac did not learn from it: the fleet was stopped."]);
  const taught=decisionView(record,outcomeRecord({id:record.id,seconds:26,energy:.9,error:{seconds:5,energy:-.2},taught:true,why:null}));
  assert.equal(taught.result.at(-1),"MiniMac learned from this trip.");
  const lost=decisionView(record,outcomeRecord({id:record.id,seconds:null,energy:null,error:null,taught:false,why:"not delivered"}));
  assert.deepEqual(lost.result,["It was not delivered.","MiniMac did not learn from it: it was not delivered."]);
  const unread=decisionView(record,outcomeRecord({id:record.id,seconds:26,energy:.9,error:null,taught:false,why:"not read"}));
  assert.equal(unread.result.at(-1),"MiniMac did not learn from it: it had not read the order.");
  const broken=decisionView(record,outcomeRecord({id:record.id,seconds:1952,energy:31,error:{seconds:-1717,energy:-20},taught:false,why:"waited for wind or charge"}));
  assert.equal(broken.result.at(-1),"MiniMac did not learn from it: it waited for the wind or for charge on the way.");
  const planned=decisionView(record,outcomeRecord({id:record.id,seconds:240,energy:9,error:{seconds:-30,energy:-1},taught:false,why:"waited for the planner"}));
  assert.equal(planned.result.at(-1),"MiniMac did not learn from it: it waited while its way was planned.");
});

test("MiniMac's own number shows on a trip under way once its answer is in, and says that it did not affect the choice",()=>{
  const {record}=decided([machine("D3","drone")],deliver);
  const under=answer=>decisionView(record,null,{answer}).result;
  assert.deepEqual(under(null),["The trip has not ended yet."]);
  assert.deepEqual(under({heard:false,expected:undefined}),["The trip has not ended yet."],"while it is still reading, nothing");
  assert.deepEqual(under({heard:true,expected:undefined}),["The trip has not ended yet."]);
  assert.deepEqual(under({heard:true,expected:{seconds:69,energy:20}}),
    ["MiniMac expects 1 min 9 s and 20% of its charge. The answer came after D3 was sent, so it did not affect the choice.","The trip has not ended yet."]);
  assert.deepEqual(under({heard:true,expected:null}),["MiniMac has read this order and has no drone lessons yet.","The trip has not ended yet."]);
  const walker=decided([machine("W1","walker",{speed:1.4})],{...deliver,due:4000}).record;
  assert.deepEqual(decisionView(walker,null,{answer:{heard:true,expected:null}}).result[0],"MiniMac has read this order and has no walker lessons yet.");
  const ended=outcomeRecord({id:record.id,seconds:70,energy:13.3,error:{seconds:-1,energy:6.7},taught:true,why:null});
  assert.deepEqual(decisionView(record,ended,{answer:{heard:true,expected:null}}).result.slice(0,3),
    ["MiniMac expected 1 min 9 s and 20% of its charge. The answer came after D3 was sent, so it did not affect the choice.","Took 1 min 10 s and 13.3% of its charge.","MiniMac expected 1 s less than it took."],
    "a kept decision works MiniMac's number out from what the trip took and how far off it was");
  const unknown=outcomeRecord({id:record.id,seconds:70,energy:13.3,error:null,taught:false,why:"not read"});
  assert.equal(decisionView(record,unknown).result[0],"Took 1 min 10 s and 13.3% of its charge.");
});

test("text with markup in it is kept as text, character for character",()=>{
  const text="<img src=x onerror=alert(1)> & <b>bold</b>";
  const {record}=decided([machine("D1","drone")],deliver,{text});
  assert.equal(decisionView(record,null).read,text);
  const source=readFileSync(new URL("../../scripts/decision_view.js",import.meta.url),"utf8");
  for(const word of ["innerHTML","outerHTML","insertAdjacentHTML","document.write"])assert.ok(!source.includes(word),"decision_view.js uses "+word);
});

test("nothing is made up when a number is missing: no sentence without the watt-hours it needs, and no empty figures on the list",()=>{
  const {record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("R1","rover",{speed:2})],{...deliver,due:60});
  const steps=record.steps.map(step=>({...step,wh:null}));
  const missing=decisionRecord({visit:VISIT,order:"T9",offer:1,place:"camp",machine:record.machine,kind:record.kind,t:100,text:TEXT,template:1,
    steps,choice:record.choice,by:"planner",why:"out of time",rule:"frugal",busy:0,unseen:0,unlisted:0,allowed:60,made});
  assert.equal(reasonFor(missing),null);
  const view=decisionView(missing,outcomeRecord({id:missing.id,seconds:30,energy:null,error:null,taught:false,why:"not measured"}));
  assert.equal(view.reason,UNEXPLAINED);
  assert.equal(view.explained,false);
  const text=shown(view);
  for(const bad of [/null/,/NaN/,/undefined/,/Infinity/,/[0-9]\s?Wh/,/% of its charge\./,/—/,/ \(\)/])assert.ok(!bad.test(text),bad+" in:\n"+text);
  assert.ok(view.result.includes("Took 30 s."),view.result.join(" | "));
});

test("a choice the named rule does not give is not explained",()=>{
  const {record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("R1","rover",{speed:2})],{...deliver,due:60});
  const other=record.steps.find(step=>step.option!==record.choice).option;
  const wrong=decisionRecord({visit:VISIT,order:"T8",offer:1,place:"camp",machine:other,kind:"drone",t:100,text:TEXT,template:1,
    steps:record.steps.map(step=>stepOf(step,undefined)),choice:other,by:"planner",why:"out of time",rule:record.rule,busy:0,unseen:0,unlisted:0,allowed:60,made});
  assert.equal(reasonFor(wrong),null);
  assert.equal(decisionView(wrong,null).reason,"The record does not explain this choice.");
  assert.equal(decisionView(wrong,null).title,"Why "+other+" took this order");
  const minimac=decisionRecord({visit:VISIT,order:"T7",offer:1,place:"camp",machine:record.machine,kind:record.kind,t:100,text:TEXT,template:1,
    steps:record.steps,choice:record.choice,by:"minimac",why:null,rule:"expected frugal",busy:0,unseen:0,unlisted:0,allowed:60,made});
  assert.equal(reasonFor(minimac),null);
  assert.equal(decisionView(minimac,null).who,"Chosen by MiniMac");
});

test("watt-hours never break away from their number",()=>{
  const {record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("D2","drone",{speed:6}),machine("R1","rover",{speed:2})],{...deliver,due:60});
  const sentence=reasonFor(record)?.sentence??"";
  assert.match(sentence,/[0-9]\u00a0Wh/);
  assert.ok(!/[0-9] Wh/.test(sentence),sentence);
});

test("one line names the machine, the places and who chose, for the lists that open a decision",()=>{
  const {record}=decided([machine("D2","drone")],deliver);
  assert.equal(decisionLine(record),"D2 · Jimmy John's to Gateway Center IV · route planner");
  const click=decided([machine("D1","drone")],{id:"O1",kind:"click",to:{x:40,y:1,z:0},at:0},{text:null,from:null,to:"Millennium Park"}).record;
  assert.equal(decisionLine(click),"D1 · to Millennium Park · route planner");
});

test("the Flight Record's line also says how the trip ended, or that no outcome came",()=>{
  const {record}=decided([machine("D2","drone")],deliver);
  assert.equal(recordLine({decision:record,outcome:null}),"D2 · Jimmy John's to Gateway Center IV · route planner · on the way");
  assert.equal(recordLine({decision:record,outcome:null},false),"D2 · Jimmy John's to Gateway Center IV · route planner · no end recorded so far");
  assert.deepEqual(decisionView(record,null).result,["The trip has not ended yet."]);
  assert.deepEqual(decisionView(record,null,{waiting:false}).result,["No end of the trip has been recorded so far."]);
  assert.equal(recordLine({decision:record,outcome:outcomeRecord({id:record.id,seconds:123,energy:4,error:null,taught:false,why:"not read"})}),
    "D2 · Jimmy John's to Gateway Center IV · route planner · took 2\u00a0min\u00a03\u00a0s");
  assert.equal(recordLine({decision:record,outcome:outcomeRecord({id:record.id,seconds:null,energy:null,error:null,taught:false,why:"not delivered"})}),
    "D2 · Jimmy John's to Gateway Center IV · route planner · not delivered");
});

test("a decision with no place names says so plainly instead of inventing one",()=>{
  const {record}=decided([machine("D1","drone")],deliver,{from:null,to:null});
  assert.equal(decisionView(record,null).places,"to an unnamed spot");
});

test("busy machines, machines never asked and machines left off the list are counted in plain words",()=>{
  const vehicles=[0,1,2,3,4,5].map(k=>machine("D"+(k+1),"drone",{x:k*40,busy:k===1}));
  const {record}=decided(vehicles,{...deliver,to:{x:3,y:2,z:0}});
  const view=decisionView({...record,unlisted:2},null);
  assert.equal(view.counts,"Also: 1 busy · "+record.unseen+" not asked, too far away to win · 2 more compared but not listed");
  assert.ok(record.unseen>0);
  assert.equal(decisionView(decided([machine("D1","drone")],deliver).record,null).counts,null);
});

const FIXTURE=new URL("./fixtures/decisions/recorded.json.gz",import.meta.url);
const PHYSICS=new URL("./fixtures/decisions/physics.json.gz",import.meta.url);
const KEYS=["vehicle","kind","value","cause","seconds","energy","wh","late"];

function replayed(fixture){
  const recorded=JSON.parse(gunzipSync(readFileSync(fixture)).toString());
  const seen={},rules={},unexplained=[];
  let n=0,windy=0;
  for(const [place,rows] of Object.entries(recorded.places)){
    for(const row of rows){
      n++;
      const bids=row.bids.map(values=>Object.fromEntries(KEYS.map((key,k)=>[key,values[k]])));
      const parts=compared({...row,bids},()=>undefined);
      const record=decisionRecord({visit:VISIT,order:"R"+n,offer:1,place,machine:row.vehicle,kind:bids.find(bid=>bid.vehicle===row.vehicle).kind,t:0,
        text:null,template:1,...parts,by:"planner",why:"not earned yet",made});
      const reason=reasonFor(record);
      seen[place]=(seen[place]??0)+1;
      const kinds=new Set(bids.filter(bid=>bid.value!==null).map(bid=>bid.kind)).size;
      const label=row.rule+(row.rule==="frugal"&&kinds>1?" across kinds":"");
      rules[label]=(rules[label]??0)+1;
      if(record.steps.some(step=>step.ruled==="wind"))windy++;
      if(reason?.machine!==row.vehicle)unexplained.push(place+" "+row.vehicle+" "+row.rule);
    }
  }
  return {n,seen,rules,unexplained,windy};
}

test("the reason reproduces the planner's choice over the recorded orders from the camp, Chicago and Tokyo",()=>{
  const {n,seen,rules,unexplained}=replayed(FIXTURE);
  assert.ok(n>=200,"only "+n+" recorded orders");
  for(const place of ["camp","chicago","tokyo"])assert.ok((seen[place]??0)>=50,place+" has "+(seen[place]??0)+" orders");
  for(const rule of ["frugal","frugal across kinds","ground first","soonest"])assert.ok((rules[rule]??0)>=5,rule+" chose "+(rules[rule]??0)+" times: "+JSON.stringify(rules));
  assert.deepEqual(unexplained,[]);
});

test("the reason reproduces the planner's choice over orders recorded with this branch's flight and energy at the camp and in Chicago, among them orders the wind kept some drones from",()=>{
  const {n,seen,rules,unexplained,windy}=replayed(PHYSICS);
  assert.ok(n>=500,"only "+n+" recorded orders");
  for(const place of ["camp","chicago"])assert.ok((seen[place]??0)>=100,place+" has "+(seen[place]??0)+" orders");
  assert.ok(windy>=30,"only "+windy+" orders with a drone the wind ruled out");
  for(const rule of ["frugal","frugal across kinds","ground first","soonest"])assert.ok((rules[rule]??0)>=5,rule+" chose "+(rules[rule]??0)+" times: "+JSON.stringify(rules));
  assert.deepEqual(unexplained,[]);
});

test("where the search stopped early, being the only one on time is said of the machines compared",()=>{
  const record=fromRows([row("D1","drone",40,{seconds:4,wh:2}),row("R1","rover",80,{seconds:120,wh:1,late:true})],{allowed:60,unseen:1});
  assert.equal(reasonFor(record)?.sentence,"D1 is the only one of those compared that can be on time, and R1 would be 1 min late.");
  const crowded=fromRows([row("D1","drone",40,{seconds:4,wh:2}),row("D2","drone",50,{seconds:5,wh:2}),row("R1","rover",80,{seconds:120,wh:1,late:true})],{allowed:60,unseen:2});
  assert.match(reasonFor(crowded)?.sentence??"",/D1 is the only one of them that can be on time/,"with two drones compared, only each kind's best is meant");
  const everyone=fromRows([row("D1","drone",40,{seconds:4,wh:2}),row("R1","rover",80,{seconds:120,wh:1,late:true})],{allowed:60,unseen:0});
  assert.equal(reasonFor(everyone)?.sentence,"D1 is the only one that can be on time, and R1 would be 1 min late.");
});

test("no machine is said to be too far to beat the chosen one when a free machine near it was ruled out",()=>{
  const ruledNear=fromRows([row("D1","drone",40),unable("R1","rover","parcel")],{unseen:1});
  const said=reasonFor(ruledNear)?.sentence??"";
  assert.doesNotMatch(said,/near enough/);
  assert.equal(said,"D1 was the only one of those compared that could take it, the others were ruled out.");
  const nobodyRuled=fromRows([row("D1","drone",40)],{unseen:1});
  assert.equal(reasonFor(nobodyRuled)?.sentence,"No other free machine was near enough to beat D1 under the planner's fixed weights.");
  const click=fromRows([row("D1","drone",40,{seconds:8}),unable("R1","rover","route")],{rule:"soonest",allowed:null,unseen:1});
  const going=reasonFor(click)?.sentence??"";
  assert.doesNotMatch(going,/near enough/);
  assert.equal(going,"D1 was the only one of those compared that could go, in 8 s.");
});

test("a sentence about the machines compared never leaves out one of them that could be on time or was near",()=>{
  let seed=7;
  const next=()=>{seed=(seed*1103515245+12345)&0x7fffffff;return seed/0x7fffffff;};
  const kinds=["drone","rover","walker"];
  let compared=0,near=0;
  for(let k=0;k<3000;k++){
    const fleet=Array.from({length:1+Math.floor(next()*14)},(_,i)=>machine("M"+(i+1),kinds[Math.floor(next()*3)],{x:Math.floor(next()*20)*8-80,z:next()<.5?0:Math.floor(next()*10)*8,
      speed:[2,2,5][Math.floor(next()*3)],payload:next()<.8?20:1,charge:next()<.9?90:13,busy:next()<.2}));
    const order={id:"Q",kind:next()<.15?"click":"deliver",to:{x:40,y:1,z:0},payload:next()<.7?1:6,at:0,due:[10,30,60,600][Math.floor(next()*4)]};
    let record;
    try{record=decided(fleet,order,{text:null}).record;}catch{continue;}
    const said=reasonFor(record)?.sentence??"";
    if(/of those compared that can be on time/.test(said)){
      compared++;
      assert.ok(!record.steps.some(step=>step.option!==record.choice&&step.ruled===null&&step.late===false),said);
    }
    if(/near enough/.test(said)){
      near++;
      assert.ok(!record.steps.some(step=>step.ruled!==null),said);
    }
  }
  assert.ok(compared>0&&near>0,"both sentences were seen: "+compared+" and "+near);
});

test("an offer after a give-back names the machine that gave it back and says the choice was among the rest",()=>{
  const first=fromRows([row("D1","drone",80),row("R2","rover",95)]);
  const earlier={decision:first,outcome:outcomeRecord({id:first.id,seconds:null,energy:null,error:null,taught:false,why:"given back"})};
  const alone=fromRows([row("R2","rover",95),unable("W1","walker","parcel")],{offer:2});
  assert.equal(earlierId(alone),first.id);
  assert.equal(earlierId(first),null);
  assert.equal(reasonFor(alone,earlier)?.sentence,"D1 had it before and gave it back, so the planner chose among the rest. R2 was the only one of the rest that could take it, the others were ruled out.");
  assert.equal(decisionView(alone,null,{earlier}).reason,reasonFor(alone,earlier)?.sentence);
  const across=fromRows([row("R2","rover",95),row("D3","drone",400,{seconds:700,late:true})],{offer:2});
  assert.equal(reasonFor(across,earlier)?.sentence,"D1 had it before and gave it back, so the planner chose among the rest. R2 is the only one of the rest that can be on time, and D3 would be 1 min 40 s late.");
  const soon=fromRows([row("R2","rover",95)],{offer:2,rule:"soonest"});
  assert.equal(reasonFor(soon,earlier)?.sentence,"D1 had it before and gave it back, so the planner chose among the rest. R2 was the only one of the rest that could go.");
});

test("an offer after a give-back without the earlier decision at hand claims nothing about machines it did not compare",()=>{
  const alone=fromRows([row("R2","rover",95)],{offer:2});
  assert.equal(reasonFor(alone)?.sentence,"R2 was the only one of those compared that could take it.");
  const across=fromRows([row("R2","rover",95),row("D3","drone",400,{seconds:700,late:true})],{offer:3});
  assert.equal(reasonFor(across)?.sentence,"R2 is the only one of those compared that can be on time, and D3 would be 1 min 40 s late.");
});

test("an offer that compared the machine which had it before again reads like a first offer",()=>{
  const first=fromRows([row("D1","drone",80)]);
  const earlier={decision:first,outcome:outcomeRecord({id:first.id,seconds:null,energy:null,error:null,taught:false,why:"given back"})};
  const again=fromRows([row("R2","rover",95),unable("D1","drone","charge")],{offer:2});
  assert.equal(reasonFor(again,earlier)?.sentence,"R2 was the only machine that could take it, the others were ruled out.");
});

test("a clicked place is titled by where the machine was sent, and its reason for not teaching names no order",()=>{
  const click=decided([machine("D1","drone")],{id:"O1",kind:"click",to:{x:40,y:1,z:0},at:0},{text:null,from:null,to:"Millennium Park"}).record;
  const order=decided([machine("D2","drone")],deliver).record;
  assert.equal(click.rule,"soonest");
  assert.equal(decisionView(click,null).title,"Why D1 was sent there");
  assert.equal(decisionView(order,null).title,"Why D2 took this order");
  const byHand=record=>outcomeRecord({id:record.id,seconds:6,energy:2.5,error:null,taught:false,why:"placed by hand"});
  assert.equal(decisionView(click,byHand(click)).result.at(-1),"MiniMac did not learn from it: the place was chosen by hand.");
  assert.equal(decisionView(order,byHand(order)).result.at(-1),"MiniMac did not learn from it: the order was placed by hand.");
});

const lately=(minimac,planner,count=40)=>({count,minimac,planner});
const sideOf=(by,value,changes={})=>({by,value,planner:20,read:by==="minimac"&&value!==null,share:by==="minimac"?.62:0,lately:lately(4,5),...changes});
function numbered(){
  const {record}=decided([machine("D3","drone")],deliver);
  const quote=record.steps.find(step=>step.option===record.choice).quote;
  return {record,quote};
}

test("the sheet states the number and whose, both recent errors, how the planner's number is made and MiniMac's share, in that order",()=>{
  const {record,quote}=numbered();
  const planner=quote.seconds-3;
  const stated={seconds:sideOf("minimac",6,{planner}),energy:sideOf("minimac",.8,{planner:quote.energy,lately:lately(.1,.2)})};
  const view=decisionView(record,null,{answer:{heard:true,expected:{seconds:6,energy:.8},stated,minimac:{seconds:6,energy:.8}}});
  assert.deepEqual(view.result,[
    "MiniMac expects 6 s and 0.8% of its charge.",
    "Lately 4 s off, the route planner 5 s.",
    "The route planner's number is its quote of "+duration(quote.seconds)+" less the 3 s it is usually over.",
    "MiniMac's reading of the order makes up 62% of its number; the same facts as plain numbers make up the rest.",
    "The trip has not ended yet."]);
  assert.equal(view.who,"Chosen by the route planner");
  assert.equal(view.orders,"The route planner still gives out the orders.");
  assert.ok(!/joined|gate|facts B/i.test(view.result.join(" ")));
  const reading={seconds:sideOf("minimac",null,{planner}),energy:sideOf("minimac",null,{planner:quote.energy})};
  assert.equal(decisionView(record,null,{answer:{heard:false,expected:undefined,stated:reading,minimac:{seconds:7,energy:.9}}}).result[0],
    "MiniMac is reading this order. The route planner quoted "+duration(quote.seconds)+".");
});

test("after the trip the sheet says what it took, what the stated number missed by and the other side's miss, from the record",()=>{
  const {record,quote}=numbered();
  const planner=quote.seconds-3;
  assert.equal(planner,5);
  const kept={seconds:{...sideOf("minimac",6,{planner}),minimac:6},energy:{...sideOf("minimac",.8,{planner:quote.energy,lately:lately(.1,.2)}),minimac:.8}};
  const ended=outcomeRecord({id:record.id,seconds:planner-1.5,energy:.9,error:{seconds:2,energy:0},taught:true,why:null,stated:kept});
  assert.deepEqual(decisionView(record,ended).result,[
    "Took 4 s and 0.9% of its charge.",
    "MiniMac had expected 6 s, 2 s more than it took.",
    "At that time 4 s off, the route planner 5 s.",
    "The route planner's number is its quote of "+duration(quote.seconds)+" less the 3 s it is usually over.",
    "MiniMac's reading of the order makes up 62% of its number; the same facts as plain numbers make up the rest.",
    "The route planner had expected 5 s, 1 s more than it took.",
    "MiniMac learned from this trip."]);
  assert.ok(!decisionView(record,ended).result.some(line=>line.startsWith("Shown")));
  const lost=outcomeRecord({id:record.id,seconds:null,energy:null,error:null,taught:false,why:"not delivered",stated:kept});
  assert.deepEqual(decisionView(record,lost).result,["It was not delivered.","MiniMac did not learn from it: it was not delivered."],"a trip that never ended is not compared with any number");
});

test("an old record without a stated number keeps its lines, and a planner exact to the second says so",()=>{
  const {record,quote}=numbered();
  const exact=outcomeRecord({id:record.id,seconds:quote.seconds+.4,energy:.9,error:null,taught:false,why:"not read"});
  assert.ok(decisionView(record,exact).result.includes("The route planner was right to the second."));
  const old={format:"minimac-thought",version:1,type:"outcome",id:record.id,seconds:quote.seconds+10,energy:.9,error:{seconds:3,energy:0},taught:true,why:null};
  assert.deepEqual(decisionView(record,old).result.slice(2,4),["MiniMac expected 3 s more than it took.","The route planner quoted 10 s less than it took."]);
});

test("the text MiniMac read is named for an order or for a place, and the note says where the route figures come from",()=>{
  const click=decided([machine("D1","drone")],{id:"O1",kind:"click",to:{x:40,y:1,z:0},at:0},{text:null,from:null,to:"Millennium Park"}).record;
  const order=decided([machine("D2","drone")],deliver,{text:null}).record;
  assert.deepEqual([decisionView(click,null).readTitle,decisionView(click,null).readNote],["Place text","MiniMac read nothing for this place."]);
  assert.equal(decisionView(click,null).orders,null,"a clicked place is no order, so nothing is said about who gives out the orders");
  assert.deepEqual([decisionView(order,null).readTitle,decisionView(order,null).readNote],["Order text","MiniMac read nothing for this order."]);
  const textB={...decided([machine("D3","drone")],deliver).record,template:2};
  assert.equal(decisionView(textB,null).readNote,READ_NOTE_B);
  assert.equal(READ_NOTE_B,"Exactly as MiniMac reads it. Head and across are the two parts of the wind; route, climb and crossings are from the route planner's route.");
});

test("while the model is not running the sheet says so, and only a running model is said to read the text",()=>{
  const {record}=decided([machine("D1","drone")],deliver);
  const off=decisionView(record,null,{running:false});
  assert.equal(off.why,"MiniMac is not running.");
  assert.equal(off.readNote,"The order as text. Head and across are the two parts of the wind.");
  assert.equal(decisionView({...record,why:"out of time"},null,{running:false}).why,"MiniMac is not running.");
  assert.equal(decisionView(record,null).why,"MiniMac has not earned this choice yet.");
  assert.equal(decisionView(record,null).readNote,READ_NOTE);
  assert.equal(decisionView({...record,template:2},null,{running:false}).readNote,"The order as text. Head and across are the two parts of the wind; route, climb and crossings are from the route planner's route.");
  const visit=decided([machine("D1","drone")],{id:"O1",kind:"click",to:{x:40,y:1,z:0},at:0},{from:null,to:"Millennium Park"}).record;
  assert.equal(decisionView(visit,null,{running:false}).readNote,"The place as text. Head and across are the two parts of the wind.");
  assert.equal(decisionView(visit,null).readNote,READ_NOTE);
  const blank=decided([machine("D2","drone")],deliver,{text:null}).record;
  assert.equal(decisionView(blank,null,{running:false}).readNote,"There is no text for this order.");
  const said=[off.who,off.why,off.orders,off.reason,...off.result,off.readNote].filter(Boolean).join("\n");
  assert.deepEqual(said.split("\n").filter(line=>/MiniMac/.test(line)),["MiniMac is not running."],said);
});

test("a trip that ended unread says once that MiniMac had not read it, running or not",()=>{
  const {record}=decided([machine("D1","drone")],deliver);
  const side=value=>({by:"planner",value,planner:value,minimac:null,read:false,share:0,lately:null});
  const ended=outcomeRecord({id:record.id,seconds:26,energy:.9,error:null,taught:false,why:"not read",stated:{seconds:side(24),energy:side(.8)}});
  for(const running of [true,false])
    assert.deepEqual(decisionView(record,ended,{running}).result.filter(line=>/MiniMac/.test(line)),["MiniMac did not learn from it: it had not read the order."]);
});

test("a trip that has ended keeps the reason the planner chose, whatever the model's state now",()=>{
  const {record}=decided([machine("D1","drone")],deliver);
  const ended=outcomeRecord({id:record.id,seconds:26,energy:.9,error:{seconds:1,energy:0},taught:true,why:null});
  const view=decisionView(record,ended,{running:false});
  assert.equal(view.why,"MiniMac has not earned this choice yet.");
  assert.equal(view.result.at(-1),"MiniMac learned from this trip.");
  assert.equal(decisionView(record,null,{running:false}).why,"MiniMac is not running.");
});
