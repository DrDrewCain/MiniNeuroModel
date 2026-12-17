// @ts-check
import {duration} from "./observatory.js";
import {championsOf,chosenBy} from "./thoughts.js";

/** @typedef {import("./thoughts.js").Decision} Decision */
/** @typedef {import("./thoughts.js").Outcome} Outcome */
/** @typedef {import("./thoughts.js").Step} Step */
/** @typedef {import("./thoughts.js").Limit} Limit */
/** @typedef {import("./thoughts.js").PlannerReason} PlannerReason */
/** @typedef {import("./thoughts.js").UntaughtReason} UntaughtReason */
/** @typedef {{name:string,chosen:boolean,status:string,lines:string[]}} MachineView */
/** @typedef {{title:string,note:string|null,who:string,why:string|null,machines:MachineView[],counts:string|null,reason:string,explained:boolean,read:string|null,readNote:string|null,result:string[]}} DecisionView */

export const UNEXPLAINED="The record does not explain this choice.";
/** @type {Readonly<Record<Limit,string>>} */
const LIMIT_WORDS=Object.freeze({payload:"cannot carry the weight",parcel:"does not carry this parcel",route:"has no way there",charge:"too little charge",wind:"too windy"});
/** @type {Readonly<Record<PlannerReason,string>>} */
const PLANNER_WHY=Object.freeze({"not earned yet":"MiniMac has not earned this choice yet.","out of time":"MiniMac ran out of time.","model not ready":"MiniMac was not ready."});
/** @type {Readonly<Record<UntaughtReason,string>>} */
const UNTAUGHT=Object.freeze({"not delivered":"it was not delivered","not the first offer":"it was offered to another machine first","placed by hand":"the order was placed by hand",
  "fleet stopped":"the fleet was stopped","not measured":"it was not measured","not read":"it had not read the order"});
/** @type {Readonly<Record<string,readonly [string,string]>>} */
const KIND_WORDS=Object.freeze({drone:["drone","drones"],rover:["rover","rovers"],walker:["walking courier","walking couriers"],android:["android","androids"]});

/** @param {number} value @param {number} places */
const trimmed=(value,places)=>String(Number(value.toFixed(places)));
/** @param {number} value */
const percent=value=>trimmed(value,1)+"%";
/** @param {number} value */
const wattHours=value=>trimmed(value,Math.abs(value)>=10?0:1)+" Wh";
/** @param {string} kind @param {boolean} [many] */
const kindWord=(kind,many=false)=>(KIND_WORDS[kind]??[kind,kind+"s"])[many?1:0];
/** @param {string} text */
const capital=text=>text.charAt(0).toUpperCase()+text.slice(1);
/** @param {Step} step */
const secondsOf=step=>step.quote?step.quote.seconds:null;

/** @param {number} a @param {number} b @param {number} places @returns {[string,string]} */
function twoFigures(a,b,places){
  for(let d=places;d<3;d++)if(a===b||trimmed(a,d)!==trimmed(b,d))return [trimmed(a,d),trimmed(b,d)];
  return [trimmed(a,3),trimmed(b,3)];
}

/** @param {readonly Step[]} steps @param {(step:Step)=>number|null} measure @returns {Step|null} */
function lowest(steps,measure){
  let best=null,most=Infinity;
  for(const step of steps){
    const value=measure(step);
    if(value===null)return null;
    if(value<most){best=step;most=value;}
  }
  return best;
}

const UNBEATEN="; no other free machine was near enough to beat it";

/** @param {Step} winner @param {Decision} decision */
function onlyOne(winner,decision){
  if(decision.unseen&&winner.score!==null)return winner.option+" has the lowest planner score, "+trimmed(winner.score,1)+UNBEATEN;
  return winner.option+" was the only machine that could take it"+(decision.steps.length>1?", the others were ruled out":"");
}

/** @param {Step} winner @param {readonly Step[]} pool @param {string} where */
function byWeights(winner,pool,where){
  const rival=lowest(pool.filter(step=>step!==winner),step=>step.score);
  if(!rival||winner.score===null||rival.score===null)return null;
  const [mine,theirs]=twoFigures(winner.score,rival.score,0);
  if(winner.score===rival.score)return winner.option+" and "+rival.option+" tie on the planner's score of "+mine+where+"; the planner keeps the one it priced first, "+winner.option;
  return winner.option+" has the lowest planner score"+where+", "+mine+" against "+theirs+" for "+rival.option+"; the score adds time, energy, climb, load and wind with fixed weights";
}

/** @param {Step} winner @param {readonly Step[]} pool @param {Decision} decision */
function soonest(winner,pool,decision){
  const rival=lowest(pool.filter(step=>step!==winner),secondsOf);
  const mine=secondsOf(winner);
  if(mine===null)return null;
  if(!rival&&decision.unseen)return winner.option+" could get there soonest, in "+duration(mine)+UNBEATEN;
  if(!rival)return winner.option+" was the only machine that could go";
  const theirs=secondsOf(rival);
  if(theirs===null)return null;
  if(mine===theirs)return winner.option+" and "+rival.option+" would both take "+duration(mine)+"; the planner keeps the one it asked first, "+winner.option;
  const slower=duration(mine)===duration(theirs)?"a moment longer":duration(theirs);
  return winner.option+" could get there soonest, in "+duration(mine)+"; "+rival.option+" would take "+slower;
}

/** @param {Step} step @param {number|null} allowed */
function lateBy(step,allowed){
  const seconds=secondsOf(step);
  return seconds===null||allowed===null?null:duration(seconds-allowed);
}

/** @param {Step} winner @param {readonly Step[]} rivals @param {number|null} allowed @param {boolean} crowded */
function acrossKinds(winner,rivals,allowed,crowded){
  if(winner.late){
    const rival=lowest(rivals,secondsOf),mine=secondsOf(winner),theirs=rival?secondsOf(rival):null;
    if(!rival||mine===null||theirs===null)return null;
    return (crowded?"none of them":"none of the machines compared")+" could be on time, so the planner took the soonest: "+winner.option+" in "+duration(mine)+", "+rival.option+" in "+duration(theirs);
  }
  const onTime=rivals.filter(step=>step.late===false);
  if(!onTime.length){
    const rival=lowest(rivals,secondsOf);
    if(!rival)return null;
    const late=lateBy(rival,allowed);
    return winner.option+" is the only one"+(crowded?" of them":"")+" that can be on time, and "+rival.option+" would be "+(late?late+" late":"late");
  }
  const rival=lowest(onTime,step=>step.wh);
  if(!rival||winner.wh===null||rival.wh===null)return null;
  if(winner.wh===rival.wh)return winner.option+" and "+rival.option+" could both be on time and need the same energy, "+wattHours(winner.wh)+"; the planner keeps the one it found first, "+winner.option;
  return winner.option+" and "+rival.option+" could both be on time, and "+winner.option+" needs less energy: "+wattHours(winner.wh)+" against "+wattHours(rival.wh);
}

/** @param {Step} winner @param {Decision} decision */
function frugal(winner,decision){
  const steps=decision.steps,allowed=decision.allowed,priced=steps.filter(step=>step.ruled===null);
  if(priced.length===1)return onlyOne(winner,decision);
  const champions=championsOf(steps);
  if(champions.length===1)return byWeights(winner,priced," among the "+kindWord(winner.kind,true));
  const crowded=champions.some(champion=>priced.filter(step=>step.kind===champion.kind).length>1);
  const across=acrossKinds(winner,champions.filter(step=>step!==winner),allowed,crowded);
  if(!across)return null;
  return capital((crowded?"each kind put forward the machine with its lowest planner score; ":"")+across);
}

/** @param {Decision} decision @param {Step} winner @returns {string|null} */
function sentenceFor(decision,winner){
  const steps=decision.steps,priced=steps.filter(step=>step.ruled===null);
  if(decision.rule==="typed weights")return priced.length===1?onlyOne(winner,decision):byWeights(winner,priced,"");
  if(decision.rule==="soonest")return soonest(winner,priced,decision);
  const said=frugal(winner,decision);
  if(decision.rule==="frugal"||!said)return said;
  return "Standard orders go to a ground machine that can be on time, so no drone was asked; "+said;
}

/** @param {Decision} decision @returns {{machine:string,sentence:string}|null} */
export function reasonFor(decision){
  const winner=chosenBy(decision.rule,decision.steps);
  if(!winner||winner.option!==decision.choice)return null;
  const sentence=sentenceFor(decision,winner);
  return sentence?{machine:winner.option,sentence:sentence+"."}:null;
}

/** @param {Step} step @param {Decision} decision */
function timing(step,decision){
  const parts=[],seconds=secondsOf(step);
  if(seconds!==null&&decision.allowed!==null&&step.late!==null)parts.push(step.late?"late by "+duration(seconds-decision.allowed):duration(decision.allowed-seconds)+" to spare");
  if(step.score!==null)parts.push("score "+trimmed(step.score,1));
  return parts.length?capital(parts.join(" · ")):null;
}

/** @param {Step} step @param {Decision} decision @param {boolean} chosen */
function minimacLines(step,decision,chosen){
  const lines=[];
  if(step.answer==="expected"&&step.expected)lines.push("MiniMac expected "+duration(step.expected.seconds)+" · "+percent(step.expected.energy)+" of its charge");
  if(step.answer==="no lessons yet")lines.push("MiniMac read it but has no "+kindWord(step.kind)+" lessons yet");
  if(step.answer==="none"&&chosen&&decision.text!==null)lines.push("MiniMac had not answered when it was sent");
  if(step.lately)lines.push("MiniMac has been off by "+duration(step.lately.seconds)+" and "+percent(step.lately.energy)+" of charge over its last "+step.lately.count);
  return lines;
}

/** @param {Step} step @param {Decision} decision @returns {MachineView} */
function machineView(step,decision){
  const chosen=step.option===decision.choice,lines=[];
  if(step.quote)lines.push("Route planner: "+duration(step.quote.seconds)+" · "+percent(step.quote.energy)+" of its charge"+(step.wh!==null?" · "+wattHours(step.wh):""));
  const when=step.ruled===null?timing(step,decision):null;
  if(when)lines.push(when);
  lines.push(...minimacLines(step,decision,chosen));
  return {name:step.option,chosen,status:chosen?"sent":step.ruled?"ruled out: "+LIMIT_WORDS[step.ruled]:"",lines};
}

/** @param {Decision} decision */
function ordered(decision){
  /** @param {Step} step */
  const rank=step=>(decision.rule==="soonest"?secondsOf(step):step.score)??Infinity;
  const others=decision.steps.filter(step=>step.option!==decision.choice);
  const priced=others.filter(step=>step.ruled===null).sort((a,b)=>rank(a)-rank(b));
  return [...decision.steps.filter(step=>step.option===decision.choice),...priced,...others.filter(step=>step.ruled!==null)];
}

/** @param {Decision} decision */
function countsLine(decision){
  const parts=[];
  if(decision.busy)parts.push(decision.busy+" busy");
  if(decision.unseen)parts.push(decision.unseen+" not asked, too far away to win");
  if(decision.unlisted)parts.push(decision.unlisted+" more compared but not listed");
  return parts.length?"Also: "+parts.join(" · "):null;
}

/** @param {number} difference @param {string} who @param {string} verb */
function missLine(difference,who,verb){
  if(difference===0)return who+" "+verb+" exactly what it took.";
  return who+" "+verb+" "+duration(Math.abs(difference))+(difference>0?" more":" less")+" than it took.";
}

/** @param {Decision} decision @param {Outcome|null} outcome */
function resultLines(decision,outcome){
  if(!outcome)return ["The trip has not ended yet."];
  const lines=[],chosen=decision.steps.find(step=>step.option===decision.choice);
  if(outcome.seconds===null)lines.push("The trip ended without a measured time.");
  else{
    lines.push("Took "+duration(outcome.seconds)+(outcome.energy!==null?" and "+percent(outcome.energy)+" of its charge":"")+".");
    if(outcome.error)lines.push(missLine(outcome.error.seconds,"MiniMac","expected"));
    if(chosen?.quote)lines.push(missLine(chosen.quote.seconds-outcome.seconds,"The route planner","quoted"));
  }
  lines.push(outcome.taught||!outcome.why?"MiniMac learned from this trip.":"MiniMac did not learn from it: "+UNTAUGHT[outcome.why]+".");
  return lines;
}

/** @param {Decision} decision @param {Outcome|null} outcome @returns {DecisionView} */
export function decisionView(decision,outcome){
  const reason=reasonFor(decision);
  return {
    title:"Why "+decision.machine+" took order "+decision.order,
    note:decision.offer>1?"This was offer "+decision.offer+" of the order.":null,
    who:decision.by==="minimac"?"Chosen by MiniMac":"Chosen by the route planner",
    why:decision.why?PLANNER_WHY[decision.why]:null,
    machines:ordered(decision).map(step=>machineView(step,decision)),
    counts:countsLine(decision),
    reason:reason?reason.sentence:UNEXPLAINED,
    explained:reason!==null,
    read:decision.text,
    readNote:decision.text===null?"MiniMac read nothing for this order.":null,
    result:resultLines(decision,outcome)
  };
}

const STYLE=`
.dv-sheet{max-width:100%;font-size:12px;line-height:1.45}
.dv-sheet[hidden]{display:none}
.dv-sheet .dv-back{background:none;border:1px solid var(--edge);color:#c3d5d9;margin-bottom:12px}
.dv-sheet .dv-back:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dv-sheet h1{font-size:17px;font-weight:600;letter-spacing:-.02em;margin:0 0 4px}
.dv-sheet h2{font-size:12px;font-weight:600;color:var(--quiet);margin:16px 0 6px;letter-spacing:0}
.dv-sheet p{margin:0}
.dv-sheet .dv-quiet{color:var(--quiet)}
.dv-sheet .dv-who{font-size:13px;margin-top:6px}
.dv-sheet ol{list-style:none;margin:0;padding:0}
.dv-sheet .dv-machine{padding:7px 0;border-top:1px solid #ffffff10}
.dv-sheet .dv-machine div+div{color:var(--quiet)}
.dv-sheet .dv-name{display:flex;align-items:baseline;gap:8px}
.dv-sheet .dv-name b{font-size:13px;letter-spacing:-.01em}
.dv-sheet .dv-name span{color:var(--quiet)}
.dv-sheet .dv-chosen{border:1px solid #99ffe536;background:#8ff4d512;border-radius:10px;padding:7px 9px;margin-bottom:4px}
.dv-sheet .dv-chosen .dv-name span{color:var(--accent)}
.dv-sheet .dv-counts{color:var(--quiet);margin-top:6px}
.dv-sheet .dv-reason{font-size:13px}
.dv-sheet .dv-unexplained{color:var(--quiet);font-style:italic}
.dv-sheet .dv-read{white-space:pre-wrap;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;border:1px solid var(--edge);border-radius:10px;padding:8px 10px}
.dv-sheet .dv-read.dv-none{font-family:inherit;font-size:12px;color:var(--quiet);border:0;padding:0}
.dv-sheet .dv-result li{padding:3px 0}`;

/** @template {keyof HTMLElementTagNameMap} K @param {K} tag @param {string|null} className @param {string|null} [text] @returns {HTMLElementTagNameMap[K]} */
function make(tag,className,text=null){
  const node=document.createElement(tag);
  if(className)node.className=className;
  if(text!==null)node.textContent=text;
  return node;
}

function installStyle(){
  if(document.getElementById("decisionViewStyle"))return;
  const style=make("style",null,STYLE);
  style.id="decisionViewStyle";
  document.head.append(style);
}

/** @param {MachineView} machine */
function machineItem(machine){
  const item=make("li","dv-machine"+(machine.chosen?" dv-chosen":"")),name=make("div","dv-name");
  name.append(make("b",null,machine.name));
  if(machine.status)name.append(make("span",null,machine.status));
  item.append(name,...machine.lines.map(line=>make("div",null,line)));
  return item;
}

/** @param {HTMLElement} root @param {{back:()=>void}} options */
export function createDecisionSheet(root,{back}){
  installStyle();
  const sheet=make("section","dv-sheet"),button=make("button","dv-back","Back"),title=make("h1",null),note=make("p","dv-quiet");
  const who=make("p","dv-who"),why=make("p","dv-quiet"),machines=make("ol","dv-machines"),counts=make("p","dv-counts");
  const reason=make("p","dv-reason"),read=make("p","dv-read"),result=make("ol","dv-result");
  button.type="button";
  button.onclick=()=>back();
  sheet.setAttribute("aria-label","Why this decision was made");
  sheet.hidden=true;
  sheet.append(button,title,note,who,why,make("h2",null,"Machines compared"),machines,counts,make("h2",null,"What settled it"),reason,
    make("h2",null,"Order text given to MiniMac"),read,make("h2",null,"How it went"),result);
  sheet.addEventListener("keydown",event=>{
    if(event.key!=="Escape")return;
    event.preventDefault();
    back();
  });
  root.append(sheet);
  return {
    element:sheet,
    /** @param {Decision} decision @param {Outcome|null} outcome */
    show(decision,outcome){
      const view=decisionView(decision,outcome);
      title.textContent=view.title;
      note.textContent=view.note??"";
      note.hidden=view.note===null;
      who.textContent=view.who;
      why.textContent=view.why??"";
      why.hidden=view.why===null;
      machines.replaceChildren(...view.machines.map(machineItem));
      counts.textContent=view.counts??"";
      counts.hidden=view.counts===null;
      reason.textContent=view.reason;
      reason.classList.toggle("dv-unexplained",!view.explained);
      read.textContent=view.read??view.readNote??"";
      read.classList.toggle("dv-none",view.read===null);
      result.replaceChildren(...view.result.map(line=>make("li",null,line)));
      sheet.hidden=false;
      button.focus({preventScroll:true});
    },
    hide(){sheet.hidden=true;}
  };
}
