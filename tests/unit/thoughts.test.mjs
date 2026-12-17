import test from "node:test";
import assert from "node:assert/strict";
import {decisionRecord,outcomeRecord,stepOf,plannedOf,compared,chosenBy,newVisit,thoughtId,isThought,decisionProblem,lineBytes,LIMITS,RULES,RULED_OUT,THOUGHT_FORMAT,THOUGHT_VERSION,OUTCOME_VERSION} from "../../scripts/thoughts.js";

const VISIT="0123456789abcdef0123456789abcdef";
const MODEL="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
const made={model:MODEL,lessons:12,learner:1,physics:1,planner:1,seed:null};
const priced=(option,changes={})=>({option,kind:"drone",quote:{seconds:150,energy:3.9},score:203.4,wh:21.06,late:false,ruled:null,...changes});
const ruledOut=(option,ruled,changes={})=>({option,kind:"rover",quote:null,score:null,wh:null,late:null,ruled,...changes});
const offered=(changes={})=>({visit:VISIT,order:"T17",offer:1,place:"chicago",machine:"D3",kind:"drone",t:812.5,
  text:"drone order: pickup 512 m, drop 1200 m, 2.5 kg, charge 87%, wind 4 m/s, head -2, across 3, 12 C, rain 0, due 600 s",template:1,
  steps:[stepOf(priced("D3"),{seconds:141.2,energy:3.25},{seconds:18.4,energy:.41,count:40})],choice:"D3",by:"planner",why:"not earned yet",
  rule:"frugal",busy:0,unseen:0,unlisted:0,allowed:600,made,...changes});

test("a decision holds exactly the documented fields and its id is the visit, the order and the offer",()=>{
  const record=decisionRecord(offered());
  assert.deepEqual(Object.keys(record).sort(),["allowed","busy","by","choice","format","from","id","kind","machine","made","offer","order","place","rule","steps","t","template","text","to","type",
    "unlisted","unseen","version","why"]);
  assert.equal(record.from,null);
  assert.equal(record.to,null);
  assert.equal(record.format,THOUGHT_FORMAT);
  assert.equal(record.version,THOUGHT_VERSION);
  assert.equal(record.type,"decision");
  assert.equal(record.id,VISIT+":T17#1");
  assert.equal(record.id,thoughtId(VISIT,"T17",1));
  assert.deepEqual(record.steps,[{option:"D3",kind:"drone",answer:"expected",expected:{seconds:141.2,energy:3.25},lately:{seconds:18.4,energy:.41,count:40},
    quote:{seconds:150,energy:3.9},score:203.4,wh:21.06,late:false,ruled:null}]);
  assert.deepEqual(record.made,made);
  assert.ok(isThought(record));
});

test("a decision keeps the names of the places the order goes from and to, as text",()=>{
  const record=decisionRecord(offered({from:"Jimmy John's",to:"Gateway Center IV"}));
  assert.equal(record.from,"Jimmy John's");
  assert.equal(record.to,"Gateway Center IV");
  assert.equal(decisionRecord(offered({from:null,to:"<b>Millennium Park</b>"})).to,"<b>Millennium Park</b>");
  assert.ok(isThought(record));
});

test("a visit id is 32 hex characters from the crypto source, so the same order in two visits has two ids",()=>{
  let calls=0;
  const source={getRandomValues:bytes=>{calls++;bytes.set(Array.from({length:bytes.length},(_,i)=>i*17+calls));return bytes;}};
  const first=newVisit(source),second=newVisit(source);
  assert.match(first,/^[0-9a-f]{32}$/);
  assert.notEqual(first,second);
  assert.notEqual(thoughtId(first,"T1",1),thoughtId(second,"T1",1));
  assert.match(newVisit(),/^[0-9a-f]{32}$/);
});

test("the three states of a step stay apart: an expectation, read without lessons, and no answer",()=>{
  const plan=priced("D1");
  assert.deepEqual(stepOf(plan,{seconds:9,energy:1}),{...stepOf(plan,undefined),answer:"expected",expected:{seconds:9,energy:1}});
  assert.deepEqual(stepOf(plan,null),{...stepOf(plan,undefined),answer:"no lessons yet"});
  assert.deepEqual(stepOf(plan,undefined),{option:"D1",kind:"drone",answer:"none",expected:null,lately:null,quote:{seconds:150,energy:3.9},score:203.4,wh:21.06,late:false,ruled:null});
});

test("a thought without an answer is stored as that and cannot be filled in later",()=>{
  const record=decisionRecord(offered({steps:[stepOf(priced("D3"),undefined)],why:"model not ready"}));
  assert.equal(record.steps[0].answer,"none");
  assert.throws(()=>{record.steps[0].expected={seconds:1,energy:1};},TypeError);
  assert.throws(()=>{record.steps.push(stepOf(priced("D4"),null));},TypeError);
  assert.throws(()=>{record.why=null;},TypeError);
  assert.equal(record.steps[0].expected,null);
});

test("the form holds several steps in order, up to the limit",()=>{
  const steps=Array.from({length:LIMITS.steps},(_,i)=>stepOf(priced("D"+(i+1)),i%3===0?{seconds:i,energy:i/10}:i%3===1?null:undefined));
  const record=decisionRecord(offered({steps}));
  assert.deepEqual(record.steps.map(s=>s.option),steps.map(s=>s.option));
  assert.throws(()=>decisionRecord(offered({steps:[...steps,stepOf(priced("X"),null)]})),/steps/);
  assert.throws(()=>decisionRecord(offered({steps:[]})),/steps/);
});

const refusals=[
  ["a number that is not finite",{t:Number.NaN}],
  ["an infinite quote",{steps:[stepOf(priced("D3",{quote:{seconds:Infinity,energy:1}}),null)]}],
  ["a quote with an extra key",{steps:[{...stepOf(priced("D3"),null),quote:{seconds:1,energy:1,x:1}}]}],
  ["a limit outside the list",{steps:[stepOf(priced("D3"),null),stepOf(ruledOut("R1","tired"),undefined)]}],
  ["a priced machine without a quote",{steps:[stepOf(priced("D3",{quote:null,late:null}),null)]}],
  ["a priced machine without a score",{steps:[stepOf(priced("D3",{score:null}),null)]}],
  ["a priced machine without its lateness",{steps:[stepOf(priced("D3",{late:null}),null)]}],
  ["a ruled-out machine with a score",{steps:[stepOf(priced("D3"),null),stepOf(ruledOut("R1","charge",{quote:{seconds:9,energy:1},late:false,score:12}),undefined)]}],
  ["a ruled-out machine with watt-hours",{steps:[stepOf(priced("D3"),null),stepOf(ruledOut("R1","charge",{quote:{seconds:9,energy:1},late:false,wh:3}),undefined)]}],
  ["a machine that cannot carry it with a quote",{steps:[stepOf(priced("D3"),null),stepOf(ruledOut("R1","payload",{quote:{seconds:9,energy:1},late:false}),undefined)]}],
  ["lateness without a quote",{steps:[stepOf(priced("D3"),null),stepOf(ruledOut("R1","route",{late:true}),undefined)]}],
  ["a lateness that is not true or false",{steps:[stepOf(priced("D3",{late:0}),null)]}],
  ["a kind that is not a name",{steps:[stepOf(priced("D3",{kind:"drone one"}),null)]}],
  ["two steps for one machine",{steps:[stepOf(priced("D3"),null),stepOf(priced("D3"),undefined)]}],
  ["a choice that is not on the list",{choice:"D9"}],
  ["a choice that was ruled out",{steps:[stepOf(ruledOut("D3","payload"),null)]}],
  ["a rule outside the list",{rule:"nearest"}],
  ["MiniMac choosing by the planner's rule",{by:"minimac",why:null,rule:"frugal"}],
  ["the planner choosing by MiniMac's rule",{rule:"expected frugal"}],
  ["a negative busy count",{busy:-1}],
  ["an unseen count that is not whole",{unseen:1.5}],
  ["an unlisted count as text",{unlisted:"2"}],
  ["a time allowed as true",{allowed:true}],
  ["no text although MiniMac answered",{text:null}],
  ["an offer that is not a whole number",{offer:1.5}],
  ["an offer of zero",{offer:0}],
  ["an order with a separator in it",{order:"T1#2"}],
  ["a visit that is not hex",{visit:"x".repeat(32)}],
  ["a text that is too long",{text:"a".repeat(LIMITS.text+1)}],
  ["a text with half a surrogate pair",{text:"pickup \ud83d m"}],
  ["an empty text",{text:""}],
  ["a reason when MiniMac chose",{by:"minimac",why:"out of time"}],
  ["the planner without a reason",{by:"planner",why:null}],
  ["a reason outside the list",{why:"tired"}],
  ["a chooser outside the list",{by:"someone"}],
  ["an expectation marked as no answer",{steps:[{...stepOf(priced("D3"),undefined),expected:{seconds:1,energy:1}}]}],
  ["an answer without its expectation",{steps:[{...stepOf(priced("D3"),undefined),answer:"expected"}]}],
  ["a step with an extra key",{steps:[{...stepOf(priced("D3"),null),note:"x"}]}],
  ["a model hash in capitals",{made:{...made,model:MODEL.toUpperCase()}}],
  ["a seed that is not whole",{made:{...made,seed:1.5}}],
  ["lessons as text",{made:{...made,lessons:"12"}}],
  ["a boolean template",{template:true}],
  ["a place name that is too long",{to:"a".repeat(LIMITS.name+1)}],
  ["an empty place name",{from:""}],
  ["a place name that is not text",{to:5}],
  ["a place name with half a surrogate pair",{from:"Caf\ud83d"}]
];
for(const [name,changes] of refusals)test("a decision is refused for "+name,()=>{
  assert.throws(()=>decisionRecord(offered(changes)),TypeError);
});

test("a decision may hold no text when MiniMac read nothing, and no time allowed when the order has no due time",()=>{
  const click=decisionRecord(offered({text:null,steps:[stepOf(priced("D3"),undefined),stepOf(priced("D4",{score:300}),undefined)],rule:"soonest",allowed:null}));
  assert.equal(click.text,null);
  assert.equal(click.allowed,null);
  assert.ok(isThought(click));
  const minimac=decisionRecord(offered({by:"minimac",why:null,rule:"expected frugal"}));
  assert.equal(minimac.rule,"expected frugal");
});

test("the planner's quote is kept on the steps only, so a decision that still carries one of its own is refused",()=>{
  const record=decisionRecord(offered());
  assert.equal(decisionProblem({...record,quote:{seconds:150,energy:3.9}}),"keys");
});

test("the rules and the limits are closed lists named after what the dispatcher does",()=>{
  assert.deepEqual(RULES,["typed weights","soonest","frugal","ground first","expected frugal"]);
  assert.deepEqual(RULED_OUT,["payload","parcel","route","charge","wind"]);
});

const row=(vehicle,kind,value,changes={})=>({vehicle,kind,value,reason:null,cause:null,seconds:value/2,energy:value/100,wh:value/10,late:false,...changes});
const unable=(vehicle,kind,cause)=>({vehicle,kind,value:null,reason:vehicle+" cannot",cause,seconds:null,energy:null,wh:null,late:null});

test("a bid row from the dispatcher becomes the planner's half of a step",()=>{
  assert.deepEqual(plannedOf(row("D1","drone",120)),{option:"D1",kind:"drone",quote:{seconds:60,energy:1.2},score:120,wh:12,late:false,ruled:null});
  assert.deepEqual(plannedOf(unable("R1","rover","payload")),{option:"R1",kind:"rover",quote:null,score:null,wh:null,late:null,ruled:"payload"});
  assert.deepEqual(plannedOf({...unable("R2","rover","charge"),seconds:30,energy:4,late:true}),{option:"R2",kind:"rover",quote:{seconds:30,energy:4},score:null,wh:null,late:true,ruled:"charge"});
});

test("a drone the wind rules out with a time but no energy, because its price in that wind is not a number, is kept as a step with neither quote nor lateness, and the decision record takes it",()=>{
  const windy={...unable("D3","drone","wind"),seconds:407.111,late:true};
  assert.deepEqual(plannedOf(windy),{option:"D3",kind:"drone",quote:null,score:null,wh:null,late:null,ruled:"wind"});
  const dispatch={vehicle:"W2",rule:"frugal",busy:0,unseen:0,allowed:600,bids:[windy,row("W2","walker",300)]};
  const record=decisionRecord(offered({machine:"W2",kind:"walker",...compared(dispatch,()=>undefined)}));
  assert.deepEqual(record.steps.map(step=>[step.option,step.ruled,step.quote,step.late]),[["D3","wind",null,null],["W2",null,{seconds:150,energy:3},false]]);
});

test("the steps keep the dispatcher's order and MiniMac's answer only where it read the order",()=>{
  const dispatch={vehicle:"R1",rule:"frugal",busy:2,unseen:1,allowed:300,bids:[row("D1","drone",90),unable("D2","drone","payload"),row("R1","rover",140,{wh:3})]};
  const heard=option=>option==="R1"?{expected:{seconds:70,energy:1.1},lately:{seconds:9,energy:.2,count:5}}:undefined;
  const got=compared(dispatch,heard);
  assert.deepEqual(got.steps.map(step=>[step.option,step.answer]),[["D1","none"],["D2","none"],["R1","expected"]]);
  assert.deepEqual(got.steps[2].lately,{seconds:9,energy:.2,count:5});
  assert.deepEqual([got.choice,got.rule,got.busy,got.unseen,got.unlisted,got.allowed],["R1","frugal",2,1,0,300]);
  const record=decisionRecord(offered({...got,machine:"R1",kind:"rover"}));
  assert.equal(chosenBy(record.rule,record.steps)?.option,"R1");
});

test("between kinds on time with the same watt-hours the kind asked first keeps the order, as in the dispatcher",()=>{
  const steps=bids=>bids.map(bid=>stepOf(plannedOf(bid),undefined));
  assert.equal(chosenBy("frugal",steps([row("D1","drone",90,{wh:5}),row("R1","rover",140,{wh:5})]))?.option,"D1");
  assert.equal(chosenBy("frugal",steps([row("R1","rover",140,{wh:5}),row("D1","drone",90,{wh:5})]))?.option,"R1");
});

test("past sixteen machines the chosen one, the best of every other kind and the nearest rivals stay, in order, and the rest are counted",()=>{
  const bids=[...Array.from({length:12},(_,k)=>row("D"+(k+1),"drone",100+k)),row("W1","walker",500,{wh:1}),...Array.from({length:6},(_,k)=>row("R"+(k+1),"rover",200+k*50)),unable("A1","android","route")];
  const dispatch={vehicle:"D1",rule:"frugal",busy:0,unseen:0,allowed:null,bids:bids.map(bid=>bid.vehicle==="D1"?{...bid,wh:.5}:bid)};
  const got=compared(dispatch,()=>undefined);
  assert.equal(chosenBy("frugal",dispatch.bids.map(bid=>stepOf(plannedOf(bid),undefined)))?.option,"D1");
  assert.equal(got.steps.length,LIMITS.steps);
  assert.equal(got.unlisted,bids.length-LIMITS.steps);
  const kept=got.steps.map(step=>step.option);
  for(const must of ["D1","D12","W1","R1"])assert.ok(kept.includes(must),must+" was cut: "+kept.join(" "));
  assert.deepEqual(kept,bids.map(bid=>bid.vehicle).filter(name=>kept.includes(name)));
  assert.ok(!kept.includes("R6")&&!kept.includes("A1"),"far rivals were kept before near ones: "+kept.join(" "));
});

test("cutting the list never changes which machine the rule picks",()=>{
  for(let seed=1;seed<=40;seed++){
    let state=seed;
    const random=()=>(state=(state*16807)%2147483647)/2147483647;
    const kinds=["drone","rover","walker"];
    const bids=Array.from({length:24},(_,k)=>random()<.15?unable("M"+k,kinds[k%3],"charge"):row("M"+k,kinds[k%3],Math.round(random()*500),{wh:Math.round(random()*50),late:random()<.3}));
    const steps=bids.map(bid=>stepOf(plannedOf(bid),undefined));
    const full=chosenBy("frugal",steps);
    if(!full)continue;
    const got=compared({vehicle:full.option,rule:"frugal",busy:0,unseen:0,allowed:null,bids},()=>undefined);
    assert.equal(chosenBy("frugal",got.steps)?.option,full.option,"seed "+seed);
  }
});

test("an outcome holds the id, what it took, the error and whether it taught",()=>{
  const id=thoughtId(VISIT,"T17",1);
  const taught=outcomeRecord({id,seconds:139.9,energy:3.31,error:{seconds:1.3,energy:-.06},taught:true,why:null,stated:null});
  assert.deepEqual(Object.keys(taught).sort(),["energy","error","format","id","seconds","stated","taught","type","version","why"]);
  assert.equal(taught.type,"outcome");
  assert.ok(isThought(taught));
  assert.equal(outcomeRecord({id,seconds:139.9,energy:3.31,error:null,taught:false,why:"not read"}).why,"not read");
  assert.equal(outcomeRecord({id,seconds:1952,energy:31,error:{seconds:-1717,energy:-20},taught:false,why:"waited for wind or charge"}).why,"waited for wind or charge");
  assert.equal(outcomeRecord({id,seconds:240,energy:9,error:{seconds:-30,energy:-1},taught:false,why:"waited for the planner"}).why,"waited for the planner");
  assert.equal(outcomeRecord({id,seconds:null,energy:null,error:null,taught:false,why:"called off"}).why,"called off");
  assert.equal(outcomeRecord({id,seconds:null,energy:null,error:null,taught:false,why:"given back"}).why,"given back");
  assert.equal(outcomeRecord({id,seconds:55,energy:8,error:{seconds:-5,energy:-1},taught:false,why:"lesson not kept"}).why,"lesson not kept");
  const failed=outcomeRecord({id,seconds:null,energy:null,error:null,taught:false,why:"not delivered"});
  assert.equal(failed.seconds,null);
  assert.throws(()=>outcomeRecord({id,seconds:139.9,energy:3.31,error:null,taught:true,why:"fleet stopped"}),TypeError);
  assert.throws(()=>outcomeRecord({id,seconds:139.9,energy:3.31,error:null,taught:false,why:null}),TypeError);
  assert.throws(()=>outcomeRecord({id,seconds:null,energy:3.31,error:{seconds:1,energy:1},taught:false,why:"not measured"}),TypeError);
  assert.throws(()=>outcomeRecord({id:"T17#1",seconds:null,energy:null,error:null,taught:false,why:"not delivered"}),TypeError);
  assert.throws(()=>outcomeRecord({id,seconds:null,energy:null,error:null,taught:0,why:"not delivered"}),TypeError);
});

test("the largest decision the checks accept is still well inside the record limit",()=>{
  const wide="一".repeat(LIMITS.label),long="一".repeat(LIMITS.text),number=-1.2345678901234567e-300;
  const lately={seconds:999999999999.9999,energy:999999999999.9999,count:1e6};
  const steps=Array.from({length:LIMITS.steps},(_,k)=>({option:wide.slice(0,-1)+String.fromCharCode(0x4e00+k),kind:"K".repeat(64),answer:"expected",expected:{seconds:number,energy:number},lately,
    quote:{seconds:number,energy:number},score:number,wh:number,late:false,ruled:null}));
  const named="一".repeat(LIMITS.name);
  const record=decisionRecord(offered({visit:"f".repeat(32),order:"O".repeat(64),offer:999999,place:wide,from:named,to:named,machine:"M".repeat(64),kind:"K".repeat(64),
    t:number,text:long,template:1e6,steps,choice:steps[0].option,rule:"ground first",busy:1e6,unseen:1e6,unlisted:1e6,allowed:number,
    made:{...made,lessons:1e9,learner:1e6,physics:1e6,planner:1e6,seed:Number.MAX_SAFE_INTEGER}}));
  assert.ok(lineBytes(record)<LIMITS.record*.85,"largest record is "+lineBytes(record)+" bytes");
  assert.ok(2*LIMITS.record+64<=LIMITS.request);
});

test("a newline or control character in a text stays inside one JSON line",()=>{
  const text="line one\nline two\r \u0085\u0000\u001b end";
  const record=decisionRecord(offered({text,place:"new\nyork"}));
  const line=JSON.stringify(record);
  assert.ok(!/[\n\r\u0000\u001b]/.test(line));
  assert.equal(JSON.parse(line).text,text);
});

const sideOf=(by,changes={})=>({by,value:by==="planner"?105:98,planner:105,minimac:98,read:by==="minimac",share:by==="minimac"?.62:0,lately:{count:40,minimac:24,planner:25},...changes});
const statedNow={seconds:sideOf("minimac"),energy:sideOf("planner",{value:3.5,planner:3.5,minimac:null,lately:null})};

test("an outcome of version 2 keeps the number that was stated and whose it was, and outcomes of version 1 stay readable",()=>{
  const id=thoughtId(VISIT,"T18",1);
  const kept=outcomeRecord({id,seconds:96,energy:3.1,error:{seconds:2,energy:.1},taught:true,why:null,stated:statedNow});
  assert.equal(kept.version,OUTCOME_VERSION);
  assert.equal(OUTCOME_VERSION,2);
  assert.deepEqual(kept.stated,statedNow);
  assert.ok(isThought(kept));
  assert.equal(outcomeRecord({id,seconds:96,energy:3.1,error:null,taught:false,why:"not read",stated:null}).stated,null);
  const unread={...statedNow,seconds:sideOf("minimac",{value:101,minimac:null,read:false,share:0})};
  assert.ok(isThought({...kept,stated:unread}),"an order MiniMac never read keeps the plain numbers as the value of MiniMac's side, and nothing as its own");
  assert.ok(isThought({...kept,stated:{...statedNow,seconds:sideOf("planner",{read:false,minimac:null})}}));
  assert.ok(isThought({...kept,stated:{...statedNow,energy:{...statedNow.energy,read:true}}}),"the planner's side says whether MiniMac had read the order");
  const old={format:THOUGHT_FORMAT,version:1,type:"outcome",id,seconds:96,energy:3.1,error:{seconds:2,energy:.1},taught:true,why:null};
  assert.ok(isThought(old),"a version 1 outcome stays readable");
  assert.ok(!isThought({...old,stated:statedNow}),"version 1 has no stated number");
  const {stated,...without}=kept;
  assert.ok(stated&&!isThought(without),"version 2 always says, even if only null");
  for(const [why,bad] of [
    ["the planner's side is the planner's number",{...statedNow,energy:sideOf("planner",{value:3.4,planner:3.5})}],
    ["a share is a fraction",{...statedNow,seconds:sideOf("minimac",{share:1.2})}],
    ["no share without MiniMac's reading",{...statedNow,seconds:sideOf("minimac",{read:false,share:.3})}],
    ["the planner's side has no share",{...statedNow,energy:sideOf("planner",{value:3.5,planner:3.5,share:.2})}],
    ["the planner's side has no share once MiniMac has read the order",{...statedNow,energy:sideOf("planner",{value:3.5,planner:3.5,read:true,share:.2})}],
    ["only MiniMac or the planner",{...statedNow,seconds:sideOf("someone")}],
    ["lately counts at least one delivery",{...statedNow,seconds:sideOf("minimac",{lately:{count:0,minimac:1,planner:1}})}],
    ["errors are not negative",{...statedNow,seconds:sideOf("minimac",{lately:{count:3,minimac:-1,planner:1}})}],
    ["a number is a number",{...statedNow,seconds:sideOf("minimac",{value:null,minimac:null})}],
    ["MiniMac's side states MiniMac's number",{...statedNow,seconds:sideOf("minimac",{value:97})}],
    ["MiniMac's own number is a number or nothing",{...statedNow,energy:sideOf("planner",{value:3.5,planner:3.5,minimac:"3"})}],
    ["both time and energy",{seconds:statedNow.seconds}],
    ["nothing is MiniMac's own where it had not read the order",{...statedNow,seconds:sideOf("minimac",{value:101,minimac:101,read:false,share:0})}],
    ["nor beside the planner's number",{...statedNow,seconds:sideOf("planner",{read:false})}],
  ])assert.ok(!isThought({...kept,stated:bad}),why);
});
