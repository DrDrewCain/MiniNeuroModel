import {readFileSync,writeFileSync} from "node:fs";
import {createLiveModel,startLearner,offerFor,MINIMAC_HEAD,RAW_HEAD} from "./live_model.js";
import {serveLearner} from "./learner_service.js";
import {JOINED,STATED,USUAL_QUOTE} from "./live_learner.js";
import {createGate,gateStep,meanOf,TARGETS} from "./stated_number.js";

const USAGE="replay_number.mjs --hidden <hidden.jsonl> [--prep <prep.json>] [--dump <dump.jsonl>] [--order recorded|offers-first] [--keep <runs.json>] <recording.jsonl>...";
const SOURCES=Object.freeze({"quote v1":"quote","v1 + usual miss":USUAL_QUOTE,plain:RAW_HEAD,MiniMac:MINIMAC_HEAD,joined:JOINED});

const isRecord=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const lines=path=>readFileSync(path,"utf8").trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));
const hundredths=x=>Math.round(x*100)/100;
const kindOf=id=>({D:"drone",R:"rover",W:"walker"})[id[0]]??null;

function argumentsOf(argv){
  const named={};
  const files=[];
  for(let i=0;i<argv.length;i++){
    const word=argv[i];
    if(word.startsWith("--")){named[word.slice(2)]=argv[++i]??"";continue;}
    files.push(word);
  }
  if(!named.hidden||!files.length)throw Error(USAGE);
  const order=named.order??"recorded";
  if(order!=="recorded"&&order!=="offers-first")throw Error(USAGE);
  return {hidden:named.hidden,prep:named.prep??null,dump:named.dump??null,keep:named.keep??null,order,files};
}

function memoryStore(){
  const values=new Map(),lessons=new Map(),inputs=new Map();
  const id=(...parts)=>parts.join("\u0000");
  const within=(map,key)=>[...map].filter(([at])=>at.startsWith(key+"\u0000")).map(([,value])=>structuredClone(value));
  return {
    load:async key=>({record:values.has(key)?structuredClone(values.get(key)):undefined,lessons:within(lessons,key),inputs:within(inputs,key)}),
    swap:async(key,value,expected,change)=>{
      if((values.get(key)?.writes??0)!==expected)return false;
      values.set(key,structuredClone(value));
      lessons.set(id(key,change.put.seq),structuredClone(change.put));
      for(const input of change.inputs)inputs.set(id(key,input.seq,input.head),structuredClone(input));
      for(const seq of change.remove)lessons.delete(id(key,seq));
      for(const [seq,head] of change.drop)inputs.delete(id(key,seq,head));
      return true;
    }};
}

function inProcessWorker(heard){
  let last=Promise.resolve();
  const worker={onmessage:null,onerror:null,terminate(){},
    postMessage(message){last=serve(structuredClone(message));},
    settled:()=>last};
  const serve=serveLearner({post:message=>{heard(message);worker.onmessage?.({data:structuredClone(message)});},store:memoryStore()});
  return worker;
}

const breathe=()=>new Promise(resolve=>setImmediate(resolve));

const RANK={dispatch:0,done:1};
const offersFirst=rows=>rows.map((row,index)=>({row,index})).sort((a,b)=>(a.row.t??-Infinity)-(b.row.t??-Infinity)||(RANK[a.row.type]??2)-(RANK[b.row.type]??2)||a.index-b.index).map(({row})=>row);

async function replay(file,vectors,prep,order){
  const recorded=lines(file),rows=order==="offers-first"?offersFirst(recorded):recorded,header=rows.find(row=>row.type==="header");
  if(!header)throw Error(file+" has no header");
  const scored=[],atOffer=new Map(),read=new Set();
  const facts={compared:0,textDiffers:0,numbersDiffer:0,unread:0};
  const worker=inProcessWorker(message=>{
    if(message.type!=="scored"||typeof message.job!=="string"||typeof message.machine!=="string"||!isRecord(message.error))return;
    const order=message.job.replace(/#\d+$/,"");
    scored.push({key:header.place+"-"+header.seed+"-"+order+"-"+message.machine,kind:String(message.kind),error:message.error});
  });
  const learner=startLearner({worker:()=>worker,wait:()=>()=>{}});
  const model={status:()=>({state:"ready"}),
    hidden:async texts=>{const vector=vectors.get(texts[0]??"");if(!vector)facts.unread++;return vector?{hidden:[vector],tokens:[0],forwardMs:0}:{refused:"not recorded"};}};
  const live=createLiveModel({model,learner,now:()=>0});
  let air=null;
  const around={kindOf,air:()=>air,scale:header.perMetre};
  live.use(header.place+":"+header.seed,around);
  const settle=async()=>{await worker.settled();for(let i=0;i<4;i++)await breathe();await worker.settled();};
  await settle();
  for(const row of rows){
    if(row.type==="dispatch"&&row.order?.from&&row.order?.to){
      air=row.air;
      const order={from:row.order.from,to:row.order.to,due:row.order.due};
      const known=prep?.get(header.place+"-"+header.seed+"-"+row.id+"-"+row.vehicle);
      const made=offerFor(row,order,row.t,around);
      if(known){
        facts.compared++;
        if(made?.facts.textB!==known.textB)facts.textDiffers++;
        if(JSON.stringify(made?.facts.b)!==JSON.stringify(known.b))facts.numbersDiffer++;
      }
      live.booked({type:"order",id:row.id,from:order.from,to:order.to,due:order.due});
      live.dispatched(row);
      live.booked({type:"assigned",id:row.id,vehicle:row.vehicle,at:row.t});
      await settle();
    }
    if(row.type==="done"){
      const answer=live.answerOf(row.job?.id,row.vehicle),planner=answer?.stated;
      if(answer?.heard)read.add(header.place+"-"+header.seed+"-"+row.job.id+"-"+row.vehicle);
      if(planner&&Number.isFinite(row.seconds)&&Number.isFinite(row.energy))atOffer.set(header.place+"-"+header.seed+"-"+row.job.id+"-"+row.vehicle,{seconds:planner.seconds.planner-row.seconds,energy:planner.energy.planner-row.energy});
      live.delivered({id:row.vehicle,kind:row.kind,outcome:row.outcome,seconds:row.seconds,energy:row.energy,held:row.held,legs:row.legs,quoted:row.quoted,job:row.job});
      await settle();
    }
  }
  const gates={};
  for(const kind of ["drone","rover","walker"])gates[kind]=learner.kind(kind)?.gates??null;
  return {place:header.place,seed:header.seed,scored:scored.map(s=>({...s,atOffer:atOffer.get(s.key)??null,read:read.has(s.key)})),facts,gates};
}

function figures(list,target){
  const gate=createGate(),base=[],learned=[],gated=[],stated=[],offered=[];
  for(const s of list){
    const quoted=s.error.quote;
    if(!quoted)continue;
    const planner=Math.abs((s.error[USUAL_QUOTE]??quoted)[target]),joined=s.error[JOINED],minimac=joined?Math.abs(joined[target]):null;
    base.push(planner);learned.push(minimac??planner);gated.push(gate.open&&minimac!==null?minimac:planner);
    const said=s.error[STATED];
    if(said)stated.push(Math.abs(said[target]));
    if(s.atOffer)offered.push(Math.abs(s.atOffer[target]));
    if(s.read)gateStep(gate,{seq:base.length,planner,minimac});
  }
  const after=xs=>xs.length>10?hundredths(meanOf(xs.slice(10))):null;
  return {n:base.length,first:gate.first,base:after(base),plannerAtOffer:after(offered),learner:after(learned),gated:after(gated),stated:after(stated),lastOpen:gate.open};
}

function against(page,measured){
  const worst={};
  let compared=0,missing=0;
  const first=[];
  for(const s of page){
    const known=measured.get(s.key);
    if(!known){missing++;continue;}
    compared++;
    for(const [name,source] of Object.entries(SOURCES))for(const target of TARGETS){
      const a=known[name]?.[target],b=s.error[source]?.[target];
      const gap=Number.isFinite(a)&&Number.isFinite(b)?Math.abs(Number(a)-Number(b)):a===undefined||a===null?(b===undefined||b===null?0:Infinity):Infinity;
      worst[name+" "+target]=Math.max(worst[name+" "+target]??0,gap);
      if(gap>1e-6&&first.length<6&&name!=="quote v1"&&name!=="v1 + usual miss")first.push({key:s.key,kind:s.kind,at:compared,name,target,page:b,measured:a});
    }
  }
  return {compared,missing,measuredOnly:measured.size-compared,worst,first};
}

async function main(){
  const {hidden,prep:prepPath,dump,keep,order,files}=argumentsOf(process.argv.slice(2));
  const kept=[];
  const prep=prepPath?new Map(JSON.parse(readFileSync(prepPath,"utf8")).flatMap(run=>run.lessons.map(l=>[l.key,{b:l.b,textB:l.textB}]))):null;
  const byKey=new Map(lines(hidden).filter(row=>Array.isArray(row.B)).map(row=>[row.key,row.B]));
  const vectors=new Map();
  if(prep)for(const [key,lesson] of prep){const vector=byKey.get(key);if(vector)vectors.set(lesson.textB,vector);}
  const measured=new Map();
  if(dump)for(const run of lines(dump))if(run.facts==="B"&&run.withHidden)for(const s of run.scored)measured.set(s.key,s.error);
  for(const file of files){
    const run=await replay(file,vectors,prep,order);
    kept.push({place:run.place,seed:run.seed,order,facts:run.facts,gates:run.gates,scored:run.scored});
    const mine=new Set(run.scored.map(s=>s.key)),measuredHere=new Map([...measured].filter(([key])=>key.startsWith(run.place+"-"+run.seed+"-")));
    console.log(JSON.stringify({place:run.place,seed:run.seed,order,facts:run.facts,lessons:mine.size,errors:dump?against(run.scored,measuredHere):null}));
    for(const kind of ["drone","rover","walker"]){
      const list=run.scored.filter(s=>s.kind===kind);
      if(list.length<2)continue;
      for(const target of TARGETS)console.log([run.place,run.seed,"B hidden",kind,target,"joined"].join(" "),JSON.stringify({...figures(list,target),page:run.gates[kind]?.[target]??null}));
    }
  }
  if(keep)writeFileSync(keep,JSON.stringify(kept));
}

await main();
