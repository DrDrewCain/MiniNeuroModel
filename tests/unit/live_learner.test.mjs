import test from "node:test";
import assert from "node:assert/strict";
import {createLiveLearner,createBank,predictBank,learnBank,withUsualMiss,KIND_CAP,USUAL_QUOTE,JOINED,STATED} from "../../scripts/live_learner.js";
import {createGate,gateStep,latelyOf,blendOf} from "../../scripts/stated_number.js";

function seeded(seed){
  let a=seed>>>0;
  return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};
}
const rule=x=>({seconds:40+.12*x[0]+9*x[1]-.5*x[2],energy:2+.004*x[0]+.8*x[1]});
const facts=random=>[200+random()*1800,random()*2.5,random()*12];
const quoteOf=x=>({seconds:rule(x).seconds*1.3+25,energy:rule(x).energy*2.6});
const identity={physics:2,model:"m1",template:"t1"};
const quoted={physics:2,quote:1};
const learner=(heads={raw:identity,latent:identity})=>createLiveLearner({heads,quote:quoted});
const teach=(live,{kind="drone",machine="D1",count,random,from=0,inputs=x=>({raw:x}),outcome=rule,into=[]})=>{
  for(let n=from;n<from+count;n++){
    const x=facts(random);
    live.offer({job:machine+":"+n,kind,machine,t:n,quote:quoteOf(x),inputs:inputs(x)});
    const scored=live.deliver(machine+":"+n,{outcome:outcome(x),teaches:true});
    if(scored)into.push(scored.lesson);
  }
};

test("a bank learns a linear rule with no learning rate, and a column a thousand times larger changes no prediction",()=>{
  const random=seeded(3),plain=createBank(),scaled=createBank();
  for(let n=0;n<60;n++){
    const x=facts(random),truth=rule(x),y=Float64Array.of(truth.seconds,truth.energy);
    learnBank(plain,Float64Array.from(x),y);
    learnBank(scaled,Float64Array.of(x[0]*1000,x[1],x[2]),y);
  }
  const x=facts(random),truth=rule(x);
  const a=predictBank(plain,Float64Array.from(x)),b=predictBank(scaled,Float64Array.of(x[0]*1000,x[1],x[2]));
  assert.ok(Math.abs(a[0]-truth.seconds)<1&&Math.abs(a[1]-truth.energy)<.05,"learned "+a.join(", ")+" for "+truth.seconds+", "+truth.energy);
  for(let j=0;j<2;j++)assert.ok(Math.abs(a[j]-b[j])<1e-9*Math.max(1,Math.abs(a[j])),"column scaled: "+a[j]+" and "+b[j]);
});

test("a feature that has not changed in any lesson so far carries no weight",()=>{
  const random=seeded(4),bank=createBank();
  for(let n=0;n<30;n++){const x=facts(random),t=rule(x);learnBank(bank,Float64Array.of(x[0],x[1],7),Float64Array.of(t.seconds,t.energy));}
  const x=facts(random);
  assert.deepEqual(predictBank(bank,Float64Array.of(x[0],x[1],7)),predictBank(bank,Float64Array.of(x[0],x[1],7000)));
});

test("before the first lesson of its kind a head says nothing, and nothing is scored for it",()=>{
  const live=learner(),random=seeded(6),x=facts(random);
  const said=live.offer({job:"A",kind:"rover",machine:"R1",t:0,quote:quoteOf(x),inputs:{raw:x}});
  assert.equal(said.raw,null);
  assert.deepEqual(said.quote,quoteOf(x));
  const scored=live.deliver("A",{outcome:rule(x),teaches:true});
  assert.equal(scored.error.raw,null);
  assert.ok(scored.error.quote);
  const y=facts(random),next=live.offer({job:"B",kind:"rover",machine:"R2",t:1,quote:quoteOf(y),inputs:{raw:y}});
  assert.deepEqual(next.raw,rule(x),"after one lesson a head says that lesson");
  assert.equal(live.offer({job:"C",kind:"drone",machine:"D1",t:2,quote:quoteOf(y),inputs:{raw:y}}).raw,null,"another kind still knows nothing");
});

test("every prediction is made at the offer and scored before the outcome is learned; delivery takes no facts",()=>{
  const live=learner(),random=seeded(7);
  teach(live,{count:20,random,inputs:x=>({raw:x,latent:[x[0]/100,x[1],x[2],1]})});
  const x=facts(random),said=live.offer({job:"K",kind:"drone",machine:"D1",t:99,quote:quoteOf(x),inputs:{raw:x}});
  assert.equal(said.latent,null,"a head whose vector has not come yet says nothing");
  const latent=live.hear("K","latent",[x[0]/100,x[1],x[2],1]);
  assert.ok(latent,"a vector heard before the outcome gives a prediction");
  const before=JSON.stringify(live.save());
  const outcome={seconds:rule(x).seconds+30,energy:rule(x).energy};
  const scored=live.deliver("K",{outcome,teaches:true,facts:[1e9,1e9,1e9]});
  assert.equal(scored.error.raw.seconds,said.raw.seconds-outcome.seconds,"the raw head is scored on what it said at the offer");
  assert.equal(scored.error.quote.seconds,said.quote.seconds-outcome.seconds);
  assert.equal(scored.error.latent.seconds,latent.seconds-outcome.seconds);
  assert.notEqual(JSON.stringify(live.save()),before,"it learned after scoring");
  assert.equal(live.deliver("K",{outcome,teaches:true}),null,"an order is learned once");
  assert.equal(live.hear("K","latent",[1,2,3,4]),null,"nothing is heard for an order already delivered");
});

test("a trip that does not teach is dropped unlearned",()=>{
  const live=learner(),random=seeded(9);
  teach(live,{count:5,random});
  const before=JSON.stringify(live.save()),x=facts(random);
  live.offer({job:"C",kind:"drone",machine:"D1",t:9,quote:quoteOf(x),inputs:{raw:x}});
  assert.equal(live.deliver("C",{outcome:rule(x),teaches:false}),null);
  assert.equal(live.pending("C"),false);
  assert.equal(JSON.stringify(live.save()),before);
});

test("the quote is never an input: another quote changes no head's prediction",()=>{
  const a=learner(),b=learner(),random=seeded(11);
  for(let n=0;n<15;n++){
    const x=facts(random);
    a.offer({job:"J"+n,kind:"rover",machine:"R1",t:n,quote:quoteOf(x),inputs:{raw:x}});
    b.offer({job:"J"+n,kind:"rover",machine:"R1",t:n,quote:{seconds:1e6,energy:-5},inputs:{raw:x}});
    a.deliver("J"+n,{outcome:rule(x),teaches:true});b.deliver("J"+n,{outcome:rule(x),teaches:true});
  }
  const x=facts(random);
  assert.deepEqual(a.offer({job:"Z",kind:"rover",machine:"R1",t:20,quote:quoteOf(x),inputs:{raw:x}}).raw,b.offer({job:"Z",kind:"rover",machine:"R1",t:20,quote:{seconds:1,energy:1},inputs:{raw:x}}).raw);
});

test("a machine starts as its kind and, delivering beside the others, becomes itself",()=>{
  const live=learner(),random=seeded(13);
  teach(live,{kind:"rover",machine:"R1",count:40,random});
  const x=facts(random);
  const first=live.offer({job:"R2-first",kind:"rover",machine:"R2",t:50,quote:quoteOf(x),inputs:{raw:x}}).raw;
  assert.ok(Math.abs(first.seconds-rule(x).seconds)<1,"a new machine begins with its kind's view: "+first.seconds+" for "+rule(x).seconds);
  live.drop("R2-first");
  for(let n=0;n<30;n++){
    teach(live,{kind:"rover",machine:"R1",count:1,random,from:100+n});
    teach(live,{kind:"rover",machine:"R2",count:1,random,from:100+n,outcome:x=>({seconds:rule(x).seconds+60,energy:rule(x).energy})});
  }
  const y=facts(random);
  const r2=live.offer({job:"R2-late",kind:"rover",machine:"R2",t:200,quote:quoteOf(y),inputs:{raw:y}}).raw;
  const r1=live.offer({job:"R1-late",kind:"rover",machine:"R1",t:200,quote:quoteOf(y),inputs:{raw:y}}).raw;
  assert.ok(Math.abs(r2.seconds-(rule(y).seconds+60))<15,"R2 has learned it is a minute slower: "+(r2.seconds-rule(y).seconds));
  assert.ok(Math.abs(r1.seconds-rule(y).seconds)<15,"R1 is still itself: "+(r1.seconds-rule(y).seconds));
});

test("when the world changes, the bank leans on its shorter memories and does better than its longest",()=>{
  const bank=createBank(),random=seeded(17);
  const changed=x=>({seconds:rule(x).seconds*1.8+50,energy:rule(x).energy});
  for(let n=0;n<200;n++){const x=facts(random),t=rule(x);learnBank(bank,Float64Array.from(x),Float64Array.of(t.seconds,t.energy));}
  let bankMiss=0,longMiss=0;
  for(let n=0;n<60;n++){
    const x=Float64Array.from(facts(random)),t=changed(x);
    if(n>=30){
      bankMiss+=Math.abs(predictBank(bank,x)[0]-t.seconds);
      const longest={...bank,fits:[bank.fits[0],null,null],misses:[bank.misses[0],[],[]]};
      longMiss+=Math.abs(predictBank(longest,x)[0]-t.seconds);
    }
    learnBank(bank,x,Float64Array.of(t.seconds,t.energy));
  }
  assert.ok(bankMiss<longMiss,"bank "+bankMiss.toFixed(1)+" against the longest memory "+longMiss.toFixed(1));
});

test("what it learned stays: a restored learner predicts exactly the same",()=>{
  const live=learner(),random=seeded(19),lessons=[];
  for(let n=0;n<45;n++)teach(live,{machine:"D"+(1+n%3),count:1,from:n,random,inputs:x=>({raw:x,latent:[x[0]/100,x[1],x[2],1]}),into:lessons});
  const saved=JSON.parse(JSON.stringify(live.save())),again=learner();
  assert.deepEqual(again.restore(saved,structuredClone(lessons)),{loaded:["raw","latent"],refused:[]});
  const x=facts(random),inputs={raw:x,latent:[x[0]/100,x[1],x[2],1]};
  assert.deepEqual(again.offer({job:"Q",kind:"drone",machine:"D2",t:60,quote:quoteOf(x),inputs}),live.offer({job:"Q",kind:"drone",machine:"D2",t:60,quote:quoteOf(x),inputs}));
  assert.deepEqual(again.kind("drone"),live.kind("drone"));
});

test("lessons of another physics, model package, text template or planner do not load, each for the heads that depend on it",()=>{
  const heads=({physics=2,model="m1",template="t1",planner="p1"}={})=>({"raw A":{physics,template},"hidden A":{physics,model,template},"raw B":{physics,template,planner},"hidden B":{physics,model,template,planner}});
  const live=createLiveLearner({heads:heads(),quote:quoted}),random=seeded(21);
  teach(live,{count:12,random,inputs:x=>({"raw A":x,"hidden A":[x[0],x[1]],"raw B":[...x,1],"hidden B":[x[1],x[2]]})});
  const saved=JSON.parse(JSON.stringify(live.save()));
  const load=change=>createLiveLearner({heads:heads(change),quote:quoted}).restore(saved);
  assert.deepEqual(load({}).refused,[]);
  assert.deepEqual(load({physics:3}).loaded,[]);
  assert.deepEqual(load({model:"m2"}).refused,["hidden A","hidden B"]);
  assert.deepEqual(load({template:"t2"}).loaded,[]);
  assert.deepEqual(load({planner:"p2"}).refused,["raw B","hidden B"]);
  assert.deepEqual(createLiveLearner({heads:heads(),quote:quoted}).restore({...saved,version:saved.version+1}).loaded,[]);
});

test("a head takes a vector of any width, fixed by the first one it hears",()=>{
  const live=learner();
  live.offer({job:"A",kind:"drone",machine:"D1",t:0,quote:{seconds:10,energy:1},inputs:{latent:new Float32Array(896).fill(.01)}});
  live.deliver("A",{outcome:{seconds:12,energy:1},teaches:true});
  assert.ok(live.offer({job:"B",kind:"drone",machine:"D1",t:1,quote:{seconds:10,energy:1},inputs:{latent:new Float32Array(896).fill(.02)}}).latent);
  assert.equal(live.offer({job:"C",kind:"drone",machine:"D1",t:2,quote:{seconds:10,energy:1},inputs:{latent:[1,2,3]}}).latent,null);
});

test("the same lessons give the same learner, and a kind keeps at most its cap of lessons",()=>{
  const run=()=>{const live=learner({raw:identity}),lessons=[];teach(live,{count:KIND_CAP+5,random:seeded(23),into:lessons});return {live,lessons};};
  const a=run(),b=run();
  assert.equal(JSON.stringify(a.live.save()),JSON.stringify(b.live.save()));
  assert.deepEqual(a.lessons,b.lessons);
  assert.equal(a.live.memory("raw","drone"),KIND_CAP);
  assert.deepEqual([...a.live.needed()].sort((p,q)=>p-q),a.lessons.slice(5).map(lesson=>lesson.seq),"only the lessons still in a memory are needed");
});

test("the quote's usual miss is the mean of its earlier misses only: a constant miss is gone after the first, and nothing is said before it",()=>{
  const run=misses=>{let usual;return misses.map(seconds=>{const step=withUsualMiss({seconds,energy:seconds/10},usual);usual=step.usual;return step.corrected&&step.corrected.seconds;});};
  assert.deepEqual(run([-39,-39,-39,-39]),[null,0,0,0]);
  assert.deepEqual(run([-30,-50,-40]),[null,-50+30,-40+40]);
  assert.deepEqual(run([10]),[null]);
});

test("each scored delivery carries the quote with its usual miss for that kind, and a reload goes on from the same usual miss",()=>{
  const live=learner({raw:identity}),random=seeded(29),lessons=[];
  const late=x=>({seconds:rule(x).seconds,energy:rule(x).energy});
  teach(live,{count:3,random,into:lessons,outcome:late});
  const errors=lessons.map(lesson=>lesson.scored.error);
  assert.equal(errors[0][USUAL_QUOTE],null);
  const quoteMisses=errors.map(error=>error.quote.seconds);
  assert.ok(Math.abs(errors[2][USUAL_QUOTE].seconds-(quoteMisses[2]-(quoteMisses[0]+quoteMisses[1])/2))<1e-9);
  const again=learner({raw:identity});
  again.restore(structuredClone(live.save()),structuredClone(lessons));
  const x=facts(random);
  for(const one of [live,again])one.offer({job:"N",kind:"drone",machine:"D1",t:9,quote:quoteOf(x),inputs:{raw:x}});
  assert.deepEqual(again.deliver("N",{outcome:late(x),teaches:true}).error[USUAL_QUOTE],live.deliver("N",{outcome:late(x),teaches:true}).error[USUAL_QUOTE]);
});

test("when MiniMac's hidden state comes, the raw head predicts again, so a lesson that lands in between is in both",()=>{
  const live=learner(),random=seeded(31),latent=x=>[x[0]/100,x[1],x[2],1];
  teach(live,{count:6,random,inputs:x=>({raw:x,latent:latent(x)})});
  const x=facts(random);
  const atOffer=live.offer({job:"K",kind:"drone",machine:"D1",t:50,quote:quoteOf(x),inputs:{raw:x}}).raw;
  teach(live,{count:1,random,from:60,inputs:y=>({raw:y,latent:latent(y)}),outcome:y=>({seconds:rule(y).seconds+90,energy:rule(y).energy})});
  live.hear("K","latent",latent(x));
  const now=live.offer({job:"K2",kind:"drone",machine:"D1",t:51,quote:quoteOf(x),inputs:{raw:x}}).raw;
  assert.notDeepEqual(now,atOffer,"the lesson in between changed the raw head");
  const outcome=rule(x);
  const scored=live.deliver("K",{outcome,teaches:true});
  assert.equal(scored.error.raw.seconds,now.seconds-outcome.seconds);
  live.drop("K2");
  const y=facts(random);
  const alone=live.offer({job:"L",kind:"drone",machine:"D1",t:70,quote:quoteOf(y),inputs:{raw:y}}).raw;
  teach(live,{count:1,random,from:80});
  assert.equal(live.deliver("L",{outcome:rule(y),teaches:true}).error.raw.seconds,alone.seconds-rule(y).seconds,"without MiniMac's answer the raw head's offer stands");
});

test("the quote's usual miss and its errors belong to one physics and one planner's quote: after a change of either they start afresh",()=>{
  const under=(physics,quote=1)=>createLiveLearner({heads:{raw:{physics,template:"t1"}},quote:{physics,quote}});
  const live=under(1),random=seeded(37),lessons=[];
  teach(live,{count:4,random,into:lessons});
  const saved=structuredClone(live.save());
  for(const changed of [under(2),under(1,2)]){
    changed.restore(structuredClone(saved),structuredClone(lessons));
    const status=changed.status("kind:drone");
    assert.equal(status.errors.quote.seconds.paired,0,"no quote error of the old versions is counted");
    assert.ok(status.recent.every(s=>s.error.quote===null&&s.error[USUAL_QUOTE]===null));
    const x=facts(random);
    changed.offer({job:"N",kind:"drone",machine:"D1",t:9,quote:quoteOf(x),inputs:{raw:x}});
    assert.equal(changed.deliver("N",{outcome:rule(x),teaches:true}).error[USUAL_QUOTE],null,"the first delivery under the new versions has no usual miss");
  }
  const kept=under(1);
  kept.restore(structuredClone(saved),structuredClone(lessons));
  assert.equal(kept.status("kind:drone").errors.quote.seconds.paired,4);
});

test("what starts afresh after a change stays afresh at the next reload: no old lesson, quote error or usual miss comes back",()=>{
  const under=physics=>createLiveLearner({heads:{raw:{physics,template:"t1"}},quote:{physics,quote:1}});
  const old=under(1),random=seeded(41),lessons=[];
  teach(old,{count:5,random,into:lessons});
  const first=under(2);
  first.restore(structuredClone(old.save()),structuredClone(lessons));
  teach(first,{count:3,random,from:5,into:lessons});
  const second=under(2);
  assert.deepEqual(second.restore(structuredClone(first.save()),structuredClone(lessons)).loaded,["raw"]);
  assert.equal(second.memory("raw","drone"),3);
  assert.equal(second.lessonsOf("raw","D1"),first.lessonsOf("raw","D1"));
  assert.equal(second.status("kind:drone").errors.quote.seconds.paired,3);
  const x=facts(random);
  for(const one of [first,second])one.offer({job:"N",kind:"drone",machine:"D1",t:20,quote:quoteOf(x),inputs:{raw:x}});
  assert.deepEqual(second.deliver("N",{outcome:rule(x),teaches:true}).error,first.deliver("N",{outcome:rule(x),teaches:true}).error);
});

const blended=(heads={raw:identity,hidden:identity},quote=quoted)=>createLiveLearner({heads,quote,blend:{hidden:"hidden",raw:"raw"}});
const seen=x=>[x[0]/100,x[1]*x[1],x[2],1];
function blendRun(live,{count,random,from=0,kind="drone",machine="D1",hear=true,outcome=rule,into=[],scored=[]}){
  for(let n=from;n<from+count;n++){
    const x=facts(random),job=kind+":"+n;
    live.offer({job,kind,machine,t:n,quote:quoteOf(x),inputs:{raw:x}});
    if(hear)live.hear(job,"hidden",seen(x));
    const done=live.deliver(job,{outcome:outcome(x),teaches:true});
    if(done){into.push(done.lesson);scored.push(done);}
  }
  return {into,scored};
}
function reference(scored){
  const windows={hidden:{seconds:[],energy:[]},raw:{seconds:[],energy:[]}},gates={seconds:createGate(),energy:createGate()},joined=[];
  for(const s of scored){
    joined.push({windows:structuredClone(windows)});
    if(s.lesson.heads.hidden)for(const target of ["seconds","energy"]){
      const base=s.error[USUAL_QUOTE]?.[target]??s.error.quote[target],learned=s.error[JOINED]?.[target];
      gateStep(gates[target],{seq:s.lesson.seq,planner:Math.abs(base),minimac:Number.isFinite(learned)?Math.abs(learned):null});
    }
    for(const head of ["hidden","raw"])if(s.error[head])for(const target of ["seconds","energy"]){windows[head][target].push(Math.abs(s.error[head][target]));if(windows[head][target].length>40)windows[head][target].shift();}
  }
  return {windows,gates,joined};
}

test("the joined number is scored beside both heads, each weighed by its own last 40 errors of the kind",()=>{
  const live=blended(),random=seeded(31);
  const {scored}=blendRun(live,{count:50,random});
  const {joined}=reference(scored);
  scored.forEach((s,i)=>{
    const y={seconds:s.lesson.y[0],energy:s.lesson.y[1]},back=e=>e?{seconds:e.seconds+y.seconds,energy:e.energy+y.energy}:null;
    const expected=blendOf(back(s.error.raw),back(s.error.hidden),joined[i].windows);
    if(!expected){assert.equal(s.error[JOINED],null);return;}
    for(const target of ["seconds","energy"])assert.ok(Math.abs(s.error[JOINED][target]-(expected.estimate[target]-y[target]))<1e-9,"delivery "+i+" "+target);
  });
  assert.ok(scored.at(-1).error[JOINED],"the joined number is scored");
});

test("the comparison follows the fixed rule for each kind and each of time and energy, against the quote with its usual miss",()=>{
  const live=blended(),random=seeded(32);
  const drones=blendRun(live,{count:45,random});
  const rovers=blendRun(live,{count:12,random,kind:"rover",machine:"R1",outcome:x=>({seconds:rule(x).seconds*3,energy:rule(x).energy})});
  for(const [kind,{scored}] of [["drone",drones],["rover",rovers]]){
    const {gates}=reference(scored),said=live.kind(kind).gates;
    for(const target of ["seconds","energy"])assert.deepEqual(said[target],{open:gates[target].open,first:gates[target].first,seen:gates[target].seen,lately:latelyOf(gates[target])},kind+" "+target);
  }
  assert.equal(live.kind("drone").gates.seconds.open,true,"MiniMac's learner beats a quote that is 30% long");
});

test("the side is fixed at the offer; MiniMac's number is fixed when its reading lands, and an order it never read keeps the plain numbers",()=>{
  const live=blended(),random=seeded(33);
  const x=facts(random);
  live.offer({job:"early",kind:"drone",machine:"D2",t:-1,quote:quoteOf(x),inputs:{raw:x}});
  assert.equal(live.statedOf("early").seconds.by,"planner");
  assert.equal(live.statedOf("early").seconds.value,quoteOf(x).seconds,"before any miss, the bare quote");
  blendRun(live,{count:80,random});
  assert.equal(live.kind("drone").gates.seconds.open,true);
  const early=live.deliver("early",{outcome:rule(x),teaches:true});
  assert.equal(early.error[STATED].seconds,quoteOf(x).seconds-rule(x).seconds,"the trip keeps the side it started with");
  const y=facts(random);
  live.offer({job:"read",kind:"drone",machine:"D1",t:100,quote:quoteOf(y),inputs:{raw:y}});
  const pending=live.statedOf("read");
  assert.equal(pending.seconds.by,"minimac");
  assert.equal(pending.seconds.value,null,"no number before MiniMac has read the order");
  assert.ok(pending.seconds.lately.count>=10);
  live.hear("read","hidden",seen(y));
  const fixed=live.statedOf("read");
  assert.equal(fixed.seconds.read,true);
  assert.ok(fixed.seconds.share>0&&fixed.seconds.share<1);
  const z=facts(random),zx=facts(random);
  live.offer({job:"between",kind:"drone",machine:"D1",t:101,quote:quoteOf(zx),inputs:{raw:zx}});
  live.hear("between","hidden",seen(zx));
  live.deliver("between",{outcome:rule(zx),teaches:true});
  assert.deepEqual(live.statedOf("read"),fixed,"a lesson that lands later does not change it");
  const read=live.deliver("read",{outcome:rule(y),teaches:true});
  assert.ok(Math.abs(read.error[STATED].seconds-(fixed.seconds.value-rule(y).seconds))<1e-9);
  live.offer({job:"unread",kind:"drone",machine:"D1",t:102,quote:quoteOf(z),inputs:{raw:z}});
  const plain=live.statedOf("unread");
  assert.equal(plain.seconds.value,null);
  const unread=live.deliver("unread",{outcome:rule(z),teaches:true});
  assert.equal(unread.error[STATED].seconds,unread.error.raw.seconds,"an order never read: the plain numbers were the number");
  assert.equal(unread.error[STATED].seconds,unread.error[JOINED].seconds);
});

test("a learner saved halfway and restored goes on exactly as one that never stopped",()=>{
  const straight=blended(),random=seeded(34);
  const all=blendRun(straight,{count:90,random});
  const again=seeded(34),first=blended(),part=blendRun(first,{count:50,random:again});
  const restored=blended();
  assert.deepEqual(restored.restore(structuredClone(first.save()),structuredClone(part.into)).refused,[]);
  const rest=blendRun(restored,{count:40,random:again,from:50});
  assert.deepEqual(rest.scored.map(s=>s.error),all.scored.slice(50).map(s=>s.error));
  assert.deepEqual(restored.kind("drone").gates,straight.kind("drone").gates);
});

test("a new head, model or planner's quote starts the comparison and the joined number afresh",()=>{
  const live=blended(),random=seeded(35);
  const {into}=blendRun(live,{count:80,random});
  assert.equal(live.kind("drone").gates.seconds.open,true);
  for(const [heads,quote] of [[{raw:identity,hidden:{...identity,model:"m2"}},quoted],[{raw:{...identity,template:"t2"},hidden:identity},quoted],[{raw:identity,hidden:identity},{...quoted,quote:2}]]){
    const changed=blended(heads,quote);
    changed.restore(structuredClone(live.save()),structuredClone(into));
    assert.deepEqual(changed.kind("drone").gates.seconds,{open:false,first:null,seen:0,lately:null});
    assert.ok(changed.kind("drone").recent.every(s=>s.error[JOINED]===null&&s.error[STATED]===null));
  }
  const same=blended();
  same.restore(structuredClone(live.save()),structuredClone(into));
  assert.deepEqual(same.kind("drone").gates,live.kind("drone").gates);
});

test("only deliveries MiniMac had read before they ended feed the comparison",()=>{
  const live=blended(),random=seeded(36);
  blendRun(live,{count:80,random,hear:false});
  assert.deepEqual(live.kind("drone").gates.seconds,{open:false,first:null,seen:0,lately:null},"the plain numbers alone never open it");
  const {scored}=blendRun(live,{count:12,random,from:80});
  assert.equal(live.kind("drone").gates.seconds.seen,12);
  assert.equal(live.kind("drone").gates.seconds.lately.count,12);
  const {gates}=reference(scored);
  assert.deepEqual(live.kind("drone").gates.seconds.lately,latelyOf(gates.seconds));
});

test("an order offered while MiniMac cannot read is the planner's, even with the comparison open",()=>{
  const live=blended(),random=seeded(37);
  blendRun(live,{count:80,random});
  assert.equal(live.kind("drone").gates.seconds.open,true);
  const x=facts(random);
  live.offer({job:"off",kind:"drone",machine:"D1",t:200,quote:quoteOf(x),inputs:{raw:x},reads:false});
  assert.equal(live.statedOf("off").seconds.by,"planner");
  assert.equal(live.statedOf("off").energy.by,"planner");
  assert.equal(live.statedOf("off").seconds.lately,null);
  live.offer({job:"on",kind:"drone",machine:"D1",t:201,quote:quoteOf(x),inputs:{raw:x}});
  assert.equal(live.statedOf("on").seconds.by,"minimac");
});

test("a saved open comes back only if its rows support it: at least 10 and a mean gain above zero",()=>{
  const opened=record=>{const saved=structuredClone(record);saved.blend.gates.drone.seconds={open:true,first:12,seen:80};return saved;};
  const unread=blended(),random=seeded(38);
  const plain=blendRun(unread,{count:80,random,hear:false});
  const back=blended();
  back.restore(opened(unread.save()),structuredClone(plain.into));
  assert.equal(back.kind("drone").gates.seconds.open,false,"rows of orders MiniMac never read support nothing");
  const few=blended(),again=seeded(39);
  const read=blendRun(few,{count:8,random:again});
  const short=blended();
  short.restore(opened(few.save()),structuredClone(read.into));
  assert.ok(short.kind("drone").gates.seconds.lately.count<10);
  assert.equal(short.kind("drone").gates.seconds.open,false,"fewer than 10 rows");
  const worse=blended(),third=seeded(40);
  const exact=blendRun(worse,{count:30,random:third,outcome:x=>({seconds:quoteOf(x).seconds,energy:quoteOf(x).energy})});
  const losing=blended();
  losing.restore(opened(worse.save()),structuredClone(exact.into));
  const rows=losing.kind("drone").gates.seconds.lately;
  assert.ok(rows.count>=10&&rows.minimac>=rows.planner,"the planner was no worse");
  assert.equal(losing.kind("drone").gates.seconds.open,false,"no mean gain");
});

test("a missing or absurd usual miss is treated as none",()=>{
  const live=blended(),random=seeded(41);
  const {into}=blendRun(live,{count:20,random});
  const x=facts(random),quote=quoteOf(x);
  for(const usual of [{seconds:1e9,energy:1,count:2},{seconds:5,energy:1,count:0},{seconds:5,energy:1e6,count:2},{seconds:-7200*3,energy:1,count:3}]){
    const saved=structuredClone(live.save());
    saved.usual.drone=usual;
    const back=blended();
    back.restore(saved,structuredClone(into));
    back.offer({job:"q",kind:"drone",machine:"D1",t:300,quote,inputs:{raw:x}});
    assert.equal(back.statedOf("q").seconds.planner,quote.seconds,JSON.stringify(usual));
  }
  const saved=structuredClone(live.save());
  const back=blended();
  back.restore(saved,structuredClone(into));
  back.offer({job:"q",kind:"drone",machine:"D1",t:300,quote,inputs:{raw:x}});
  assert.notEqual(back.statedOf("q").seconds.planner,quote.seconds,"a sound usual miss is kept");
});

test("the number scored is the one stated at the offer, not one made at the delivery",()=>{
  const live=blended(),random=seeded(42);
  blendRun(live,{count:5,random});
  const x=facts(random);
  live.offer({job:"early",kind:"drone",machine:"D2",t:5,quote:quoteOf(x),inputs:{raw:x}});
  live.hear("early","hidden",seen(x));
  const stated=live.statedOf("early");
  assert.equal(stated.seconds.by,"planner");
  assert.notEqual(stated.seconds.value,quoteOf(x).seconds,"the planner's number at the offer has its usual miss of five deliveries");
  blendRun(live,{count:80,random,from:5});
  assert.equal(live.kind("drone").gates.seconds.open,true);
  live.offer({job:"probe",kind:"drone",machine:"D2",t:90,quote:quoteOf(x),inputs:{raw:x}});
  assert.equal(live.statedOf("probe").seconds.by,"minimac","the same order offered now would be MiniMac's");
  const done=live.deliver("early",{outcome:rule(x),teaches:true});
  assert.ok(Math.abs(done.error[STATED].seconds-(stated.seconds.value-rule(x).seconds))<1e-9);
  assert.ok(Math.abs(done.error[STATED].energy-(stated.energy.value-rule(x).energy))<1e-9);
});
