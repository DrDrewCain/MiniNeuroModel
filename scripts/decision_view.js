// @ts-check
import {duration,placeName} from "./observatory.js";
import {championsOf,chosenBy} from "./thoughts.js";
import {bidWeights,QUOTE_VERSION} from "./dispatch.js";
import {shownNumber} from "./stated_number.js";
import {sheetLines} from "./number_words.js";

/** @typedef {import("./thoughts.js").Decision} Decision */
/** @typedef {import("./thoughts.js").Outcome} Outcome */
/** @typedef {import("./thoughts.js").Step} Step */
/** @typedef {import("./thoughts.js").Limit} Limit */
/** @typedef {import("./thoughts.js").PlannerReason} PlannerReason */
/** @typedef {import("./thoughts.js").UntaughtReason} UntaughtReason */
/** @typedef {import("./thoughts.js").Estimate} Estimate */
/** @typedef {{heard:boolean,reading?:import("./number_words.js").Reading,expected:Estimate|null|undefined,stated?:import("./stated_number.js").Stated|null,minimac?:Estimate|null}} Answer */
/** @typedef {{decision:Decision,outcome:Outcome|null}} Kept */
/** @typedef {{waiting?:boolean,answer?:Answer|null,earlier?:Kept|null,running?:boolean}} Moment */
/** @typedef {{name:string,chosen:boolean,ruled:boolean,line:string,count:number}} MachineRow */
/** @typedef {{title:string,places:string,note:string|null,who:string,why:string|null,orders:string|null,reason:string,explained:boolean,result:string[],legend:string,shown:MachineRow[],more:MachineRow[],moreLabel:string|null,counts:string|null,readTitle:string,read:string|null,readNote:string}} DecisionView */

export const UNEXPLAINED="The record does not explain this choice.";
const WIND="Head and across are the two parts of the wind.";
const WIND_B="Head and across are the two parts of the wind; route, climb and crossings are from the route planner's route.";
export const READ_NOTE="Exactly as MiniMac reads it. "+WIND;
export const READ_NOTE_B="Exactly as MiniMac reads it. "+WIND_B;
const NOT_RUNNING="MiniMac is not running.";
const UNBEATEN="; no other free machine was near enough to beat it";
/** @type {Readonly<Record<Limit,readonly [string,string]>>} */
const LIMIT_WORDS=Object.freeze({payload:["cannot carry the weight","cannot carry the weight"],parcel:["does not carry this parcel","do not carry this parcel"],
  route:["has no way there","have no way there"],charge:["has too little charge","have too little charge"],wind:["cannot fly there: too windy","cannot fly there: too windy"]});
/** @type {Readonly<Record<PlannerReason,string>>} */
const PLANNER_WHY=Object.freeze({"not earned yet":"MiniMac has not earned this choice yet.","out of time":"MiniMac ran out of time.","model not ready":"MiniMac was not ready."});
/** @type {Readonly<Record<UntaughtReason,string>>} */
const UNTAUGHT=Object.freeze({
  "not delivered":"it was not delivered",
  "not the first offer":"it was offered to another machine first",
  "placed by hand":"the order was placed by hand",
  "fleet stopped":"the fleet was stopped",
  "not measured":"it was not measured",
  "not read":"it had not read the order",
  "called off":"it was called off",
  "given back":"it was given back",
  "lesson not kept":"the lesson was not kept",
  "waited for wind or charge":"it waited for the wind or for charge on the way",
  "waited for the planner":"it waited while its way was planned",
});

/** @param {number} value @param {number} places */
const trimmed=(value,places)=>String(Number(value.toFixed(places)));
/** @param {number} value */
const percent=value=>trimmed(value,1)+"%";
/** @param {number} value */
const wattHours=value=>trimmed(value,Math.abs(value)>=10?0:1)+"\u00a0Wh";
/** @param {string} text */
const capital=text=>text.charAt(0).toUpperCase()+text.slice(1);
/** @param {Step} step */
const secondsOf=step=>step.quote?step.quote.seconds:null;
/** @param {Decision} decision */
const isVisit=decision=>decision.rule==="soonest"||decision.rule==="typed weights";
/** @param {Decision} decision */
const reached=decision=>isVisit(decision)?"arrived":"was delivered";
/** @param {readonly string[]} names */
const listed=names=>names.length<2?names.join(""):names.slice(0,-1).join(", ")+" and "+names[names.length-1];
const PLANNER_ONE_WEIGHTS=Object.freeze(["time","energy","climb","load","wind"]);
/** @param {Decision} decision */
function weights(decision){
  const names=decision.made.planner===QUOTE_VERSION?["time",...Object.keys(bidWeights)]:decision.made.planner===1?PLANNER_ONE_WEIGHTS:null;
  return "the planner's fixed weights"+(names?" for "+listed(names):"");
}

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

/** @typedef {{text:string,rival:string|null}} Said */

/** @param {Decision} decision */
const someRuledOut=decision=>decision.steps.some(step=>step.ruled!==null);

/** @param {string} scope */
const theOnly=scope=>scope?"the only one"+scope:"the only machine";

/** @param {Step} winner @param {Decision} decision @param {string} scope @returns {Said} */
function onlyOne(winner,decision,scope){
  if(decision.unseen&&someRuledOut(decision))return {text:winner.option+" was the only one of those compared that could take it, the others were ruled out",rival:null};
  if(decision.unseen&&winner.score!==null)return {text:"No other free machine was near enough to beat "+winner.option+" under the planner's fixed weights",rival:null};
  return {text:winner.option+" was "+theOnly(scope)+" that could take it"+(decision.steps.length>1?", the others were ruled out":""),rival:null};
}

/** @param {number} a @param {number} b */
const almostEqual=(a,b)=>Math.abs(a-b)<=.02*Math.max(Math.abs(a),Math.abs(b));

/** @param {Step} winner @param {readonly Step[]} pool @param {Decision} decision @returns {Said|null} */
function byWeights(winner,pool,decision){
  const rival=lowest(pool.filter(step=>step!==winner),step=>step.score);
  if(!rival||winner.score===null||rival.score===null)return null;
  const [mine,theirs]=twoFigures(winner.score,rival.score,0);
  if(winner.score===rival.score)return {text:winner.option+" and "+rival.option+" were equal under "+weights(decision)+", at "+mine+"; the planner keeps the one it priced first, "+winner.option,rival:rival.option};
  if(almostEqual(winner.score,rival.score))return {text:winner.option+" and "+rival.option+" were almost equal. "+capital(weights(decision))+" put "+winner.option+" first, "+mine+" against "+theirs,rival:rival.option};
  return {text:capital(weights(decision))+" put "+winner.option+" first, "+mine+" against "+theirs+" for "+rival.option,rival:rival.option};
}

/** @param {Step} winner @param {readonly Step[]} pool @param {Decision} decision @param {string} scope @returns {Said|null} */
function soonest(winner,pool,decision,scope){
  const rival=lowest(pool.filter(step=>step!==winner),secondsOf);
  const mine=secondsOf(winner);
  if(mine===null)return null;
  if(!rival&&decision.unseen&&someRuledOut(decision))return {text:winner.option+" was the only one of those compared that could go, in "+duration(mine),rival:null};
  if(!rival&&decision.unseen)return {text:winner.option+" could get there soonest, in "+duration(mine)+UNBEATEN,rival:null};
  if(!rival)return {text:winner.option+" was "+theOnly(scope)+" that could go",rival:null};
  const theirs=secondsOf(rival);
  if(theirs===null)return null;
  if(mine===theirs)return {text:winner.option+" and "+rival.option+" would both take "+duration(mine)+"; the planner keeps the one it asked first, "+winner.option,rival:rival.option};
  const slower=duration(mine)===duration(theirs)?"a moment longer":duration(theirs);
  return {text:winner.option+" could get there soonest, in "+duration(mine)+"; "+rival.option+" would take "+slower,rival:rival.option};
}

/** @param {Step} step @param {number|null} allowed */
function lateBy(step,allowed){
  const seconds=secondsOf(step);
  return seconds===null||allowed===null?null:duration(seconds-allowed);
}

/** @param {boolean} crowded @param {boolean} partial @param {string} scope */
const among=(crowded,partial,scope)=>crowded?" of them":partial?" of those compared":scope;

/** @param {Step} winner @param {readonly Step[]} rivals @param {number|null} allowed @param {boolean} crowded @param {boolean} partial @param {string} scope @returns {Said|null} */
function acrossKinds(winner,rivals,allowed,crowded,partial,scope){
  if(winner.late){
    const rival=lowest(rivals,secondsOf),mine=secondsOf(winner),theirs=rival?secondsOf(rival):null;
    if(!rival||mine===null||theirs===null)return null;
    return {text:(crowded?"none of them":"none of the machines compared")+" could be on time, so the planner took the soonest: "+winner.option+" in "+duration(mine)+", "+rival.option+" in "+duration(theirs),rival:rival.option};
  }
  const onTime=rivals.filter(step=>step.late===false);
  if(!onTime.length){
    const rival=lowest(rivals,secondsOf);
    if(!rival)return null;
    const late=lateBy(rival,allowed);
    return {text:winner.option+" is the only one"+among(crowded,partial,scope)+" that can be on time, and "+rival.option+" would be "+(late?late+" late":"late"),rival:rival.option};
  }
  const rival=lowest(onTime,step=>step.wh);
  if(!rival||winner.wh===null||rival.wh===null)return null;
  if(winner.wh===rival.wh)return {text:winner.option+" and "+rival.option+" could both be on time and need the same energy, "+wattHours(winner.wh)+"; the planner keeps the one it found first, "+winner.option,rival:rival.option};
  return {text:winner.option+" and "+rival.option+" could both be on time, and "+winner.option+" needs less energy: "+wattHours(winner.wh)+" against "+wattHours(rival.wh),rival:rival.option};
}

/** @param {Step} winner @param {Decision} decision @param {string} scope @returns {Said|null} */
function frugal(winner,decision,scope){
  const steps=decision.steps,priced=steps.filter(step=>step.ruled===null);
  if(priced.length===1)return onlyOne(winner,decision,scope);
  const champions=championsOf(steps);
  if(champions.length===1)return byWeights(winner,priced,decision);
  const crowded=champions.some(champion=>priced.filter(step=>step.kind===champion.kind).length>1);
  const across=acrossKinds(winner,champions.filter(step=>step!==winner),decision.allowed,crowded,decision.unseen>0,scope);
  if(!across)return null;
  return {text:(crowded?"Each kind put forward its best under the planner's fixed weights. ":"")+capital(across.text),rival:across.rival};
}

/** @param {Decision} decision @param {Step} winner @param {string} scope @returns {Said|null} */
function sentenceFor(decision,winner,scope){
  const priced=decision.steps.filter(step=>step.ruled===null);
  if(decision.rule==="typed weights")return priced.length===1?onlyOne(winner,decision,scope):byWeights(winner,priced,decision);
  if(decision.rule==="soonest")return soonest(winner,priced,decision,scope);
  const said=frugal(winner,decision,scope);
  if(decision.rule==="frugal"||!said)return said;
  return {text:"Standard orders go to a ground machine that can be on time, so no drone was asked. "+capital(said.text),rival:said.rival};
}

/** @param {Decision} decision */
export const earlierId=decision=>decision.offer>1?decision.id.replace(/#\d+$/,"#"+(decision.offer-1)):null;

/** @param {Decision} decision @param {Kept|null} earlier */
function leftOut(decision,earlier){
  if(decision.offer<2)return null;
  if(!earlier)return {scope:" of those compared",lead:""};
  const machine=earlier.decision.machine;
  if(decision.steps.some(step=>step.option===machine))return null;
  return {scope:" of the rest",lead:machine+" had it before"+(earlier.outcome?.why==="given back"?" and gave it back":"")+", so the planner chose among the rest. "};
}

/** @param {Decision} decision @param {Kept|null} [earlier] @returns {{machine:string,sentence:string,rival:string|null}|null} */
export function reasonFor(decision,earlier=null){
  const winner=chosenBy(decision.rule,decision.steps);
  if(!winner||winner.option!==decision.choice)return null;
  const left=leftOut(decision,earlier);
  const said=sentenceFor(decision,winner,left?.scope??"");
  return said?{machine:winner.option,sentence:(left?.lead??"")+said.text+".",rival:said.rival}:null;
}

/** @param {Step} step @param {(estimate:{seconds:number,energy:number})=>string} figure @param {string} planned */
function besideMiniMac(step,figure,planned){
  if(step.answer==="expected"&&step.expected)return planned+" ("+figure(step.expected)+")";
  return planned;
}

/** @param {Step} step @param {Decision} decision */
function figuresOf(step,decision){
  if(!step.quote)return "";
  const parts=[besideMiniMac(step,estimate=>duration(estimate.seconds),duration(step.quote.seconds)),besideMiniMac(step,estimate=>percent(estimate.energy),percent(step.quote.energy))];
  if(step.answer==="no lessons yet")parts[0]+=" (no lessons yet)";
  if(decision.allowed!==null&&step.late!==null)parts.push(step.late?"late by "+duration(step.quote.seconds-decision.allowed):"on time");
  return parts.join(" · ");
}

/** @param {Step} step @param {Decision} decision @returns {MachineRow} */
const pricedRow=(step,decision)=>({name:step.option,chosen:step.option===decision.choice,ruled:false,line:figuresOf(step,decision),count:1});

/** @param {readonly Step[]} steps @returns {MachineRow[]} */
function ruledRows(steps){
  /** @type {Map<Limit,string[]>} */
  const groups=new Map();
  for(const step of steps)if(step.ruled)groups.set(step.ruled,[...(groups.get(step.ruled)??[]),step.option]);
  return Array.from(groups,([limit,names])=>({name:listed(names),chosen:false,ruled:true,line:LIMIT_WORDS[limit][names.length>1?1:0],count:names.length}));
}

/** @param {Decision} decision @param {string|null} rival */
function machineRows(decision,rival){
  /** @param {Step} step */
  const rank=step=>(decision.rule==="soonest"?secondsOf(step):step.score)??Infinity;
  const chosen=decision.steps.filter(step=>step.option===decision.choice);
  const others=decision.steps.filter(step=>step.option!==decision.choice&&step.ruled===null).sort((a,b)=>rank(a)-rank(b));
  const rivals=[...others.filter(step=>step.option===rival),...others.filter(step=>step.option!==rival)];
  const shown=[...chosen,...rivals.slice(0,2)].map(step=>pricedRow(step,decision));
  const more=[...rivals.slice(2).sort((a,b)=>rank(a)-rank(b)).map(step=>pricedRow(step,decision)),...ruledRows(decision.steps)];
  return {shown,more};
}

/** @param {Decision} decision */
function legendOf(decision){
  const minimac=decision.steps.some(step=>step.answer==="expected");
  return "Route planner's time · charge"+(decision.allowed!==null?" · on time or late":"")+(minimac?"; MiniMac's in brackets":"");
}

/** @param {Decision} decision */
function countsLine(decision){
  const parts=[];
  if(decision.busy)parts.push(decision.busy+" busy");
  if(decision.unseen)parts.push(decision.unseen+" not asked, too far away to win");
  if(decision.unlisted)parts.push(decision.unlisted+" more compared but not listed");
  return parts.length?"Also: "+parts.join(" · "):null;
}

/** @param {{from:string|null,to:string|null}} decision */
export function placesOf(decision){
  return (decision.from!==null?placeName({name:decision.from})+" to ":"to ")+placeName({name:decision.to});
}

/** @param {number} difference @param {string} who @param {string} verb */
function missLine(difference,who,verb){
  if(Math.abs(difference)<1)return who+" was right to the second.";
  return who+" "+verb+" "+duration(Math.abs(difference))+(difference>0?" more":" less")+" than it took.";
}

/** @param {number} seconds @param {number} energy */
const estimateText=(seconds,energy)=>duration(seconds)+" and "+percent(energy)+" of its charge";

/** @param {Decision} decision @param {Outcome|null} outcome @param {Answer|null} answer @returns {string|null} */
function minimacLine(decision,outcome,answer){
  const chosen=decision.steps.find(step=>step.option===decision.choice);
  const late=chosen?.answer==="none"?" The answer came after "+decision.machine+" was sent, so it did not affect the choice.":"";
  if(outcome){
    const error=outcome.error;
    if(!error||outcome.seconds===null||outcome.energy===null)return null;
    return "MiniMac expected "+estimateText(outcome.seconds+error.seconds,outcome.energy+error.energy)+"."+late;
  }
  if(!answer?.heard)return null;
  if(answer.expected===null)return "MiniMac has read this order and has no "+decision.kind+" lessons yet.";
  if(!answer.expected)return null;
  return "MiniMac expects "+estimateText(answer.expected.seconds,answer.expected.energy)+"."+late;
}

/** @param {Decision} decision @param {Outcome} outcome */
function unmeasuredEnd(decision,outcome){
  if(outcome.why==="called off")return "Called off before it "+reached(decision)+".";
  if(outcome.why==="given back")return "Given back before it "+reached(decision)+".";
  if(outcome.why==="not delivered")return "It was not delivered.";
  return "The trip ended without a measured time.";
}

/** @param {Decision} decision @param {UntaughtReason} why */
const untaughtWords=(decision,why)=>why==="placed by hand"&&isVisit(decision)?"the place was chosen by hand":UNTAUGHT[why];

/** @param {Decision} decision @param {Outcome} outcome */
const tookLine=(decision,outcome)=>outcome.seconds===null?unmeasuredEnd(decision,outcome):(isVisit(decision)?"Arrived after ":"Took ")+duration(outcome.seconds)+(outcome.energy!==null?" and "+percent(outcome.energy)+" of its charge":"")+".";
/** @param {Decision} decision @param {Outcome} outcome */
const learnedLine=(decision,outcome)=>outcome.taught||!outcome.why?"MiniMac learned from this trip.":"MiniMac did not learn from it: "+untaughtWords(decision,outcome.why)+".";

/** @param {Decision} decision @param {Outcome|null} outcome @param {boolean} waiting @param {Answer|null} answer */
function resultLines(decision,outcome,waiting,answer){
  const shown=shownNumber({answer,outcome});
  if(shown)return numberedLines(decision,outcome,waiting,shown,answer?.reading??"reading");
  const said=minimacLine(decision,outcome,answer);
  const lines=said?[said]:[];
  if(!outcome)return [...lines,waiting?"The trip has not ended yet.":"No end of the trip has been recorded so far."];
  const chosen=decision.steps.find(step=>step.option===decision.choice);
  lines.push(tookLine(decision,outcome));
  if(outcome.seconds!==null){
    if(outcome.error)lines.push(missLine(outcome.error.seconds,"MiniMac","expected"));
    if(chosen?.quote)lines.push(missLine(chosen.quote.seconds-outcome.seconds,"The route planner","quoted"));
  }
  lines.push(learnedLine(decision,outcome));
  return lines;
}

/** @param {Decision} decision @param {Outcome|null} outcome @param {boolean} waiting @param {import("./stated_number.js").Shown} shown @param {import("./number_words.js").Reading} reading */
function numberedLines(decision,outcome,waiting,shown,reading){
  const quote=decision.steps.find(step=>step.option===decision.choice)?.quote??null;
  if(!outcome)return [...sheetLines(shown,{quote,took:null,reading}).lines,waiting?"The trip has not ended yet.":"No end of the trip has been recorded so far."];
  if(outcome.seconds===null)return [tookLine(decision,outcome),learnedLine(decision,outcome)];
  const {lines,other}=sheetLines(shown,{quote,took:outcome.seconds});
  return [tookLine(decision,outcome),...lines,...(other?[other]:[]),learnedLine(decision,outcome)];
}

/** @param {Decision} decision @param {boolean} running */
function readNoteOf(decision,running){
  const what=isVisit(decision)?"place":"order";
  if(decision.text===null)return running?"MiniMac read nothing for this "+what+".":"There is no text for this "+what+".";
  if(running)return decision.template>=2?READ_NOTE_B:READ_NOTE;
  return "The "+what+" as text. "+(decision.template>=2?WIND_B:WIND);
}

/** @param {Decision} decision @param {Outcome|null} outcome @param {Moment} [moment] @returns {DecisionView} */
export function decisionView(decision,outcome,{waiting=true,answer=null,earlier=null,running=true}={}){
  const reason=reasonFor(decision,earlier);
  const {shown,more}=machineRows(decision,reason?.rival??null);
  const hidden=more.reduce((sum,row)=>sum+row.count,0);
  return {
    title:"Why "+decision.machine+(isVisit(decision)?" was sent there":" took this order"),
    places:placesOf(decision),
    note:decision.offer>1?"This was offer "+decision.offer+" of the order.":null,
    who:decision.by==="minimac"?"Chosen by MiniMac":"Chosen by the route planner",
    why:decision.why?running||outcome?PLANNER_WHY[decision.why]:NOT_RUNNING:null,
    orders:decision.by==="planner"&&!isVisit(decision)?"The route planner still gives out the orders.":null,
    reason:reason?reason.sentence:UNEXPLAINED,
    explained:reason!==null,
    result:resultLines(decision,outcome,waiting,answer),
    legend:legendOf(decision),
    shown,
    more,
    moreLabel:hidden?hidden+" more":null,
    counts:countsLine(decision),
    readTitle:isVisit(decision)?"Place text":"Order text",
    read:decision.text,
    readNote:readNoteOf(decision,running)
  };
}

/** @param {Decision} decision */
export function decisionLine(decision){
  return decision.machine+" · "+placesOf(decision)+" · "+(decision.by==="minimac"?"MiniMac":"route planner");
}

/** @type {ReadonlySet<string|null>} */
const ENDS_SAID_AS_KEPT=new Set(["not delivered","called off","given back"]);

/** @param {Decision} decision @param {Outcome|null} outcome @param {boolean} waiting */
function endLine(decision,outcome,waiting){
  if(!outcome)return waiting?"on the way":"no end recorded so far";
  if(outcome.seconds!==null)return (isVisit(decision)?"arrived after ":"took ")+duration(outcome.seconds).replace(/ /g,"\u00a0");
  return outcome.why&&ENDS_SAID_AS_KEPT.has(outcome.why)?outcome.why:"ended without a measured time";
}

/** @param {{decision:Decision,outcome:Outcome|null}} entry @param {boolean} [waiting] */
export function recordLine({decision,outcome},waiting=true){
  return decisionLine(decision)+" · "+endLine(decision,outcome,waiting);
}

const STYLE=`
.dv-sheet{max-width:100%;font-size:12px;line-height:1.45}
.dv-sheet[hidden],.dv-sheet [hidden]{display:none}
.dv-sheet button{background:none;border:1px solid var(--edge);color:#c3d5d9;border-radius:7px;padding:6px 9px;font:inherit}
.dv-sheet button:hover{background:#ffffff0d}
.dv-sheet button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dv-sheet .dv-back{margin-bottom:12px}
.dv-sheet h1{font-size:17px;font-weight:600;letter-spacing:-.02em;margin:0}
.dv-sheet h2{font-size:12px;font-weight:600;color:var(--quiet);margin:16px 0 6px;letter-spacing:0}
.dv-sheet p{margin:0}
.dv-sheet .dv-quiet{color:var(--quiet)}
.dv-sheet .dv-small{color:var(--quiet);font-size:11px}
.dv-sheet .dv-who{font-size:13px;margin-top:10px}
.dv-sheet .dv-reason{font-size:13px}
.dv-sheet .dv-unexplained{color:var(--quiet);font-style:italic}
.dv-sheet ol{list-style:none;margin:0;padding:0}
.dv-sheet .dv-result li{padding:2px 0}
.dv-sheet .dv-row{display:flex;align-items:baseline;gap:8px;padding:5px 0;border-top:1px solid #ffffff10}
.dv-sheet .dv-row b{font-size:12.5px;letter-spacing:-.01em;white-space:nowrap}
.dv-sheet .dv-row span{color:var(--quiet)}
.dv-sheet .dv-row .dv-sent{color:var(--accent)}
.dv-sheet .dv-row.dv-chosen{border:1px solid #99ffe536;background:#8ff4d512;border-radius:9px;padding:5px 8px}
.dv-sheet .dv-row.dv-ruled b{font-weight:500;color:#c3d5d9}
.dv-sheet .dv-toggle{margin-top:6px}
.dv-sheet .dv-counts{color:var(--quiet);margin-top:6px}
.dv-sheet .dv-read{white-space:pre-wrap;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;border:1px solid var(--edge);border-radius:10px;padding:8px 10px}
.dv-sheet .dv-read.dv-none{font-family:inherit;font-size:12px;color:var(--quiet);border:0;padding:0}
.dv-sheet .dv-read+.dv-small{margin-top:5px}
.dv-record[hidden]{display:none}
.dv-record h2{font-size:12px;font-weight:600;color:var(--quiet);margin:14px 0 6px;letter-spacing:0}
.dv-record ol{list-style:none;margin:0;padding:0}
.dv-record li{border-top:1px solid #ffffff17;padding:7px 0}
.dv-record .dv-small{color:var(--quiet);font-size:11px;margin:0 0 6px}
.dv-record button{background:none;border:0;color:inherit;font:inherit;line-height:1.45;text-align:left;padding:0;width:100%;cursor:pointer;border-radius:6px}
.dv-record button:hover{color:var(--accent);background:none}
.dv-record button:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.dv-record .dv-older{width:auto;border:1px solid var(--edge);border-radius:7px;padding:6px 9px;margin-top:8px;color:#c3d5d9}`;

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

/** @param {MachineRow} row */
function rowItem(row){
  const item=make("li","dv-row"+(row.chosen?" dv-chosen":"")+(row.ruled?" dv-ruled":""));
  item.append(make("b",null,row.name));
  if(row.chosen)item.append(make("span","dv-sent","sent"));
  if(row.line)item.append(make("span",null,row.line));
  return item;
}

/** @param {HTMLElement} node @param {string|null} text */
function fill(node,text){
  node.textContent=text??"";
  node.hidden=text===null;
}

/** @param {HTMLElement} root @param {{back:()=>void,find?:(id:string)=>Kept|null}} options */
export function createDecisionSheet(root,{back,find=()=>null}){
  installStyle();
  const sheet=make("section","dv-sheet"),button=make("button","dv-back","Back"),title=make("h1",null),places=make("p","dv-quiet"),note=make("p","dv-quiet");
  const who=make("p","dv-who"),why=make("p","dv-quiet"),orders=make("p","dv-quiet"),reason=make("p","dv-reason"),result=make("ol","dv-result");
  const legend=make("p","dv-small"),shown=make("ol","dv-machines"),more=make("ol","dv-machines"),counts=make("p","dv-counts"),toggle=make("button","dv-toggle");
  const readTitle=make("h2",null,"Order text"),read=make("p","dv-read"),readNote=make("p","dv-small");
  let label="",open=false;
  button.type=toggle.type="button";
  button.onclick=()=>back();
  const reveal=()=>{
    more.hidden=!open||!label;
    counts.hidden=counts.textContent===""||(Boolean(label)&&!open);
    toggle.hidden=!label;
    toggle.textContent=open?"Fewer":label;
    toggle.setAttribute("aria-expanded",String(open));
  };
  toggle.onclick=()=>{open=!open;reveal();};
  sheet.setAttribute("aria-label","Why this decision was made");
  sheet.hidden=true;
  sheet.append(button,title,places,note,who,why,orders,make("h2",null,"What settled it"),reason,make("h2",null,"How it went"),result,
    make("h2",null,"Machines compared"),legend,shown,more,counts,toggle,readTitle,read,readNote);
  root.append(sheet);
  /** @param {Decision} decision @param {Outcome|null} outcome @param {Moment} moment @param {boolean} fresh */
  function paint(decision,outcome,moment,fresh){
    const earlier=earlierId(decision);
    const view=decisionView(decision,outcome,{...moment,earlier:earlier?find(earlier):null});
    sheet.dataset.decision=decision.id;
    title.textContent=view.title;
    places.textContent=view.places;
    fill(note,view.note);
    who.textContent=view.who;
    fill(why,view.why);
    fill(orders,view.orders);
    reason.textContent=view.reason;
    reason.classList.toggle("dv-unexplained",!view.explained);
    result.replaceChildren(...view.result.map(line=>make("li",null,line)));
    legend.textContent=view.legend;
    shown.replaceChildren(...view.shown.map(rowItem));
    more.replaceChildren(...view.more.map(rowItem));
    counts.textContent=view.counts??"";
    label=view.moreLabel??"";
    if(fresh)open=false;
    reveal();
    readTitle.textContent=view.readTitle;
    read.textContent=view.read??view.readNote;
    read.classList.toggle("dv-none",view.read===null);
    fill(readNote,view.read===null?null:view.readNote);
    sheet.hidden=false;
    if(fresh)button.focus({preventScroll:true});
  }
  return {
    element:sheet,
    /** @param {Decision} decision @param {Outcome|null} outcome @param {Moment} [moment] */
    show:(decision,outcome,moment={})=>paint(decision,outcome,moment,true),
    /** @param {Decision} decision @param {Outcome|null} outcome @param {Moment} [moment] */
    update:(decision,outcome,moment={})=>paint(decision,outcome,moment,false),
    hide(){sheet.hidden=true;}
  };
}

export const RECORD_PIECE=20;

/**
 * @param {HTMLElement} root
 * @param {{history:(piece:{before:number|null,limit:number})=>Promise<{entries:Kept[],next:number|null}>,failure:()=>string|null,waiting?:(id:string)=>boolean,answer?:(decision:Decision)=>Answer|null,live?:(id:string)=>Kept|null,piece?:number,onReading?:(reading:boolean)=>void,running?:()=>boolean}} options
 */
export function createDecisionRecord(root,{history,failure,waiting=()=>false,answer=()=>null,live=()=>null,piece=RECORD_PIECE,onReading=()=>{},running=()=>true}){
  installStyle();
  const box=make("div","dv-record"),note=make("p","dv-small"),list=make("ol",null),empty=make("p","dv-small","No decisions kept yet."),older=make("button","dv-older","Older");
  /** @type {{entry:Kept,said:string}|null} */
  let reading=null;
  /** @type {Map<string,Kept>} */
  const loaded=new Map();
  const sheet=createDecisionSheet(root,{back:()=>{closeDecision();},find:id=>live(id)??loaded.get(id)??null});
  /** @type {number|null} */
  let next=null;
  let count=0,loading=false;
  older.type="button";
  list.tabIndex=-1;
  /** @param {string|null|undefined} id */
  const lineOf=id=>Array.from(list.querySelectorAll("button")).find(button=>button.dataset.decision===id)??null;
  /** @param {Kept} entry */
  function momentOf(entry){
    const id=entry.decision.id;
    return {waiting:waiting(id),answer:entry.outcome?null:answer(entry.decision),running:running()};
  }
  /** @param {Kept} entry */
  function open(entry){
    const moment=momentOf(entry);
    reading={entry,said:JSON.stringify(moment)};
    box.hidden=true;
    onReading(true);
    sheet.show(entry.decision,entry.outcome,moment);
    root.scrollIntoView?.({block:"start"});
  }
  function follow(){
    if(!reading)return;
    const entry=live(reading.entry.decision.id)??reading.entry,moment=momentOf(entry),said=JSON.stringify(moment);
    if(entry.outcome===reading.entry.outcome&&said===reading.said)return;
    reading={entry,said};
    sheet.update(entry.decision,entry.outcome,moment);
  }
  function closeDecision(){
    if(!reading||root.closest("[hidden]"))return false;
    const id=reading.entry.decision.id;
    reading=null;
    sheet.hide();
    box.hidden=false;
    onReading(false);
    (lineOf(id)??list).focus({preventScroll:true});
    return true;
  }
  /** @param {Kept} entry */
  function item(entry){
    loaded.set(entry.decision.id,entry);
    const li=make("li",null),button=make("button",null,recordLine(entry,waiting(entry.decision.id)));
    button.type="button";
    button.dataset.decision=entry.decision.id;
    button.onclick=()=>open(live(entry.decision.id)??entry);
    li.append(button);
    return li;
  }
  function freshen(){
    for(const button of Array.from(list.querySelectorAll("button"))){
      const id=button.dataset.decision,entry=id?live(id):null;
      const text=entry?recordLine(entry,waiting(entry.decision.id)):null;
      if(text!==null&&button.textContent!==text)button.textContent=text;
    }
  }
  function paint(){
    older.hidden=next===null;
    empty.hidden=count>0||loading;
    fill(note,failure());
  }
  /** @param {boolean} fresh */
  async function load(fresh){
    if(loading)return;
    loading=true;
    try{
      const got=await history({before:fresh?null:next,limit:piece});
      const focused=document.activeElement instanceof HTMLElement&&list.contains(document.activeElement)?document.activeElement.dataset.decision:null;
      if(fresh){list.replaceChildren();loaded.clear();count=0;}
      list.append(...got.entries.map(item));
      count+=got.entries.length;
      next=got.next;
      if(focused&&!list.contains(document.activeElement))(lineOf(focused)??list).focus({preventScroll:true});
    }catch{next=null;}
    finally{loading=false;paint();}
  }
  older.onclick=()=>{void load(false);};
  box.append(make("h2",null,"Decisions"),note,list,empty,older);
  root.append(box);
  paint();
  return {
    element:box,
    refresh(){
      reading=null;
      sheet.hide();
      box.hidden=false;
      onReading(false);
      return load(true);
    },
    refreshIfIdle(){
      follow();
      if(!box.hidden&&count<=piece)return load(true);
      freshen();
      paint();
      return Promise.resolve();
    },
    closeDecision
  };
}
