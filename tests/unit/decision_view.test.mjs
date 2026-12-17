import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {reasonFor,decisionView,UNEXPLAINED} from "../../scripts/decision_view.js";
import {decisionRecord,outcomeRecord,compared,stepOf,thoughtId} from "../../scripts/thoughts.js";
import {chooseVehicle,bidRow} from "../../scripts/dispatch.js";

const VISIT="0123456789abcdef0123456789abcdef";
const MODEL="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
const made={model:MODEL,lessons:3,learner:1,physics:1,planner:1,seed:null};
const TEXT="drone order: pickup 512 m, drop 1200 m, 2.5 kg, charge 87%, wind 4 m/s, head -2, across 3, 12 C, rain 0, due 600 s";
const BANNED=/head|pass|ridge/i;

function machine(id,kind,{x=0,z=0,speed=5,payload=20,cost=1,charge=90,busy=false,rangeKm=10}={}){
  return {id,kind,air:kind==="drone",speed,payload,range:5000,rangeKm,charge,busy,
    pose:()=>({x,y:2,z,yaw:0}),
    routeTo:(point,from={x,z})=>{const length=Math.hypot(point.x-from.x,point.z-from.z)*cost;return {length,seconds:length/speed,climb:0,energy:length*.02,spare:charge-length*.04-12};},
    assign:()=>({recalled:false})};
}

function decided(vehicles,order,{heard=()=>undefined,text=TEXT,rule=null,n=1}={}){
  const pick=chooseVehicle(vehicles,order);
  assert.ok(pick.vehicle,"nobody was chosen");
  const row={vehicle:pick.vehicle.id,bids:pick.bids.map(bidRow),rule:rule??pick.rule,busy:pick.busy,unseen:pick.unseen,
    allowed:Number.isFinite(order.due)?Math.round((order.due-order.at)*1000)/1000:null};
  const parts=compared(row,heard);
  const record=decisionRecord({visit:VISIT,order:"T"+n,offer:1,place:"camp",machine:pick.vehicle.id,kind:pick.vehicle.kind,t:100,
    text,template:1,...parts,by:"planner",why:"not earned yet",made});
  return {pick,record};
}

const deliver={id:"Q",kind:"deliver",to:{x:40,y:1,z:0},payload:1,at:0,due:60};
const shown=view=>[view.title,view.who,view.why??"",...view.machines.flatMap(item=>[item.name,item.status,...item.lines]),view.counts??"",view.reason,view.readNote??"",...view.result].join("\n");

test("a tie on the planner's score goes to the machine it priced first, and the sentence says it was a tie",()=>{
  const {pick,record}=decided([machine("D1","drone"),machine("D2","drone")],deliver);
  assert.equal(pick.vehicle.id,"D1");
  assert.equal(record.steps[0].score,record.steps[1].score);
  const reason=reasonFor(record);
  assert.equal(reason?.machine,"D1");
  assert.match(reason.sentence,/tie/);
  assert.match(reason.sentence,/D2/);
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
  assert.equal(reason.sentence,"Each kind put forward the machine with its lowest planner score; R1 and D2 could both be on time, and R1 needs less energy: 2 Wh against 4.8 Wh.");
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
  assert.deepEqual(view.machines.map(item=>[item.name,item.status]),[["D1","sent"],["D2","ruled out: cannot carry the weight"],["R1","ruled out: too little charge"]]);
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
  const alone=decided([machine("D1","drone",{speed:3}),machine("D2","drone",{x:10,speed:9})],order,{text:null,n:2}).record;
  assert.equal(alone.unseen,1);
  assert.equal(reasonFor(alone)?.sentence,"D2 could get there soonest, in 3 s; no other free machine was near enough to beat it.");
  const view=decisionView(record,null);
  assert.equal(view.read,null);
  assert.equal(view.readNote,"MiniMac read nothing for this order.");
  assert.ok(!/to spare|late/.test(shown(view)));
});

test("a standard order kept for ground machines says no drone was asked",()=>{
  const {record}=decided([machine("R1","rover",{speed:2}),machine("W1","walker",{speed:1})],{...deliver,due:100},{rule:"ground first"});
  const reason=reasonFor(record);
  assert.equal(reason?.machine,"R1");
  assert.match(reason.sentence,/^Standard orders go to a ground machine that can be on time, so no drone was asked/);
});

test("an open trip says it has not ended, and the chosen machine comes first with the planner's quote and what MiniMac expected",()=>{
  const heard=option=>option==="R1"?{expected:{seconds:31,energy:.7},lately:{seconds:4.2,energy:.1,count:12}}:undefined;
  const {record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("R1","rover",{speed:2})],{...deliver,due:60},{heard});
  const view=decisionView(record,null);
  assert.deepEqual(view.result,["The trip has not ended yet."]);
  assert.equal(view.machines[0].name,"R1");
  assert.equal(view.machines[0].status,"sent");
  assert.ok(view.machines[0].lines.some(line=>line.startsWith("Route planner: 20 s")),view.machines[0].lines.join(" | "));
  assert.ok(view.machines[0].lines.includes("MiniMac expected 31 s · 0.7% of its charge"),view.machines[0].lines.join(" | "));
  assert.ok(view.machines[0].lines.includes("MiniMac has been off by 4 s and 0.1% of charge over its last 12"),view.machines[0].lines.join(" | "));
  assert.ok(!view.machines[1].lines.some(line=>line.startsWith("MiniMac")),"MiniMac did not read D1");
  assert.equal(view.who,"Chosen by the route planner");
  assert.equal(view.why,"MiniMac has not earned this choice yet.");
  assert.equal(view.read,TEXT);
  assert.ok(!BANNED.test(shown(view)),shown(view));
});

test("a finished trip that did not teach says what it took, how far off both were, and why MiniMac did not learn from it",()=>{
  const heard=option=>option==="R1"?{expected:{seconds:31,energy:.7},lately:null}:undefined;
  const {record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("R1","rover",{speed:2})],{...deliver,due:60},{heard});
  const ended=outcomeRecord({id:record.id,seconds:26,energy:.9,error:{seconds:5,energy:-.2},taught:false,why:"fleet stopped"});
  const view=decisionView(record,ended);
  assert.deepEqual(view.result,["Took 26 s and 0.9% of its charge.","MiniMac expected 5 s more than it took.","The route planner quoted 6 s less than it took.",
    "MiniMac did not learn from it: the fleet was stopped."]);
  const taught=decisionView(record,outcomeRecord({id:record.id,seconds:26,energy:.9,error:{seconds:5,energy:-.2},taught:true,why:null}));
  assert.equal(taught.result.at(-1),"MiniMac learned from this trip.");
  const lost=decisionView(record,outcomeRecord({id:record.id,seconds:null,energy:null,error:null,taught:false,why:"not delivered"}));
  assert.deepEqual(lost.result,["The trip ended without a measured time.","MiniMac did not learn from it: it was not delivered."]);
  const unread=decisionView(record,outcomeRecord({id:record.id,seconds:26,energy:.9,error:null,taught:false,why:"not read"}));
  assert.equal(unread.result.at(-1),"MiniMac did not learn from it: it had not read the order.");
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
  for(const bad of [/null/,/NaN/,/undefined/,/Infinity/,/ Wh/,/% of its charge\./,/—/])assert.ok(!bad.test(text),bad+" in:\n"+text);
  assert.ok(view.result.includes("Took 30 s."),view.result.join(" | "));
});

test("a choice the named rule does not give is not explained",()=>{
  const {record}=decided([machine("D1","drone",{speed:8,cost:3}),machine("R1","rover",{speed:2})],{...deliver,due:60});
  const other=record.steps.find(step=>step.option!==record.choice).option;
  const wrong=decisionRecord({visit:VISIT,order:"T8",offer:1,place:"camp",machine:other,kind:"drone",t:100,text:TEXT,template:1,
    steps:record.steps.map(step=>stepOf(step,undefined)),choice:other,by:"planner",why:"out of time",rule:record.rule,busy:0,unseen:0,unlisted:0,allowed:60,made});
  assert.equal(reasonFor(wrong),null);
  assert.equal(decisionView(wrong,null).reason,"The record does not explain this choice.");
  const minimac=decisionRecord({visit:VISIT,order:"T7",offer:1,place:"camp",machine:record.machine,kind:record.kind,t:100,text:TEXT,template:1,
    steps:record.steps,choice:record.choice,by:"minimac",why:null,rule:"expected frugal",busy:0,unseen:0,unlisted:0,allowed:60,made});
  assert.equal(reasonFor(minimac),null);
  assert.equal(decisionView(minimac,null).who,"Chosen by MiniMac");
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
const KEYS=["vehicle","kind","value","cause","seconds","energy","wh","late"];

test("the reason reproduces the planner's choice over the recorded orders from the camp, Chicago and Tokyo",()=>{
  const recorded=JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString());
  const seen={},rules={},unexplained=[];
  let n=0;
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
      if(reason?.machine!==row.vehicle)unexplained.push(place+" "+row.vehicle+" "+row.rule);
    }
  }
  assert.ok(n>=200,"only "+n+" recorded orders");
  for(const place of ["camp","chicago","tokyo"])assert.ok((seen[place]??0)>=50,place+" has "+(seen[place]??0)+" orders");
  for(const rule of ["frugal","frugal across kinds","ground first","soonest"])assert.ok((rules[rule]??0)>=5,rule+" chose "+(rules[rule]??0)+" times: "+JSON.stringify(rules));
  assert.deepEqual(unexplained,[]);
});
