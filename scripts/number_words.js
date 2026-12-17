// @ts-check
import {duration} from "./observatory.js";
import {GATE} from "./stated_number.js";

/** @typedef {import("./stated_number.js").Shown} Shown */
/** @typedef {import("./stated_number.js").ShownSide} ShownSide */
/** @typedef {import("./stated_number.js").Estimate} Estimate */
/** @typedef {"reading"|"waiting"|"never"|"off"} Reading */

/** @param {unknown} value @returns {value is number} */
const sayable=value=>typeof value==="number"&&Number.isFinite(value)&&value>=0;
/** @param {number} value */
const charge=value=>String(value>=1||value===0?Number(value.toFixed(1)):Number(value.toPrecision(2)))+"%";
/** @param {number} value */
const offBy=value=>value>=10?duration(value):value<.05?"under 0.1 s":String(Number(value.toFixed(1)))+" s";
/** @param {ShownSide} side */
const whose=side=>side.by==="minimac"?"MiniMac":"the route planner";
/** @param {ShownSide} side */
const other=side=>side.by==="minimac"?"the route planner":"MiniMac";
/** @param {string} text */
const capital=text=>text.charAt(0).toUpperCase()+text.slice(1);
/** @param {ShownSide} side */
const pending=side=>side.by==="minimac"&&side.value===null;
/** @param {ShownSide} side */
const unread=side=>side.by==="minimac"&&!side.read;
/** @param {ShownSide} side */
const compared=side=>side.lately!==null&&side.lately.count>=GATE.least?side.lately:null;

/** @type {Record<Reading,string>} */
const PENDING={reading:"MiniMac is reading this order.",waiting:"MiniMac has not read this order yet.",never:"MiniMac will not read this order.",off:"MiniMac will not read this order."};

/** @param {Shown} shown @param {number|null} quoted @param {Reading} reading @returns {string|null} */
function numberSentence(shown,quoted,reading){
  const time=shown.seconds,energy=shown.energy;
  if(pending(time))return PENDING[reading]+(sayable(quoted)?" The route planner quoted "+duration(quoted)+".":"");
  if(!sayable(time.value))return null;
  const expects=capital(whose(time))+" expects "+duration(time.value);
  if(pending(energy)||!sayable(energy.value))return expects+".";
  if(energy.by===time.by)return expects+" and "+charge(energy.value)+" of its charge.";
  return expects+". "+capital(whose(energy))+" expects "+charge(energy.value)+" of its charge.";
}

/** @param {Shown} shown @param {boolean} ended */
function latelySentence(shown,ended){
  const time=shown.seconds,lately=compared(time);
  if(ended&&!time.read&&time.lately===null)return null;
  if(!lately)return "MiniMac "+(ended?"was":"is")+" still learning here: "+(time.lately?.count??0)+" of "+GATE.least+" deliveries compared.";
  const own=time.by==="minimac"?lately.minimac:lately.planner,theirs=time.by==="minimac"?lately.planner:lately.minimac;
  const mixed=shown.energy.by!==time.by||ended&&unread(time);
  return (ended?"At that time ":"Lately ")+(mixed?whose(time)+" ":"")+offBy(own)+" off, "+other(time)+" "+offBy(theirs)+".";
}

/** @param {Shown} shown @param {boolean} ended */
function chargeSentence(shown,ended){
  const energy=shown.energy,lately=compared(energy);
  if(energy.by===shown.seconds.by||!lately)return null;
  const own=energy.by==="minimac"?lately.minimac:lately.planner,theirs=energy.by==="minimac"?lately.planner:lately.minimac;
  return "For charge, "+whose(energy)+"'s number: "+(ended?"at that time ":"lately ")+charge(own)+" off, "+other(energy)+" "+charge(theirs)+".";
}

/** @param {ShownSide} time @param {boolean} ended */
function closerSentence(time,ended){
  const lately=compared(time);
  if(time.by!=="planner"||!lately||lately.minimac>=lately.planner)return null;
  return ended?"MiniMac had been closer lately, but not by enough to be sure.":"MiniMac was closer lately, but not by enough to be sure.";
}

/** @param {ShownSide} time @param {Estimate|null} quote */
function plannerSentence(time,quote){
  if(!quote||!sayable(quote.seconds)||!Number.isFinite(time.planner))return null;
  const usual=quote.seconds-time.planner;
  if(Math.abs(usual)<1)return null;
  return "The route planner's number is its quote of "+duration(quote.seconds)+(usual>0?" less the "+duration(usual)+" it is usually over.":" plus the "+duration(-usual)+" it is usually under.");
}

/** @param {number} share */
function shareText(share){
  const whole=Math.round(share*100);
  return whole<1?"less than 1%":whole>99?"more than 99%":whole+"%";
}

/** @param {Shown} shown */
function shareSentence(shown){
  const side=[shown.seconds,shown.energy].find(side=>side.by==="minimac"&&side.read&&Number.isFinite(side.share));
  return side?"MiniMac's reading of the order makes up "+shareText(side.share)+" of its number; the same facts as plain numbers make up the rest.":null;
}

/** @param {number} expected @param {number} took */
function missText(expected,took){
  const miss=Math.round(expected)-Math.round(took);
  if(miss===0)return "right to the second";
  return duration(Math.abs(miss))+(miss>0?" more":" less")+" than it took";
}

/** @param {ShownSide} time @param {number} took */
function statedMiss(time,took){
  if(!sayable(time.value))return null;
  const said=duration(time.value)+", "+missText(time.value,took)+".";
  return unread(time)?"The same facts as plain numbers gave "+said:capital(whose(time))+" had expected "+said;
}

/** @param {ShownSide} time @param {number} took */
function otherMiss(time,took){
  if(time.by==="minimac")return sayable(time.planner)?"The route planner had expected "+duration(time.planner)+", "+missText(time.planner,took)+".":null;
  if(!time.read)return null;
  return sayable(time.minimac)?"MiniMac had expected "+duration(time.minimac)+", "+missText(time.minimac,took)+".":null;
}

/** @param {Shown|null} shown @param {number|null} quoted @param {Reading} [reading] @returns {string[]} */
export function tripLines(shown,quoted,reading="reading"){
  if(!shown)return sayable(quoted)?["The route planner quoted "+duration(quoted)+"."]:[];
  const said=numberSentence(shown,quoted,reading);
  if(!said)return [];
  const lately=reading==="off"?null:latelySentence(shown,false);
  return lately?[said,lately]:[said];
}

/** @param {number} took @param {Shown|null} shown @returns {string|null} */
export function lastLine(took,shown){
  if(!sayable(took))return null;
  const line="Last delivery took "+duration(took);
  const time=shown?.seconds;
  if(!time)return line+".";
  if(unread(time))return line+", before MiniMac had read the order.";
  return sayable(time.value)?line+", "+whose(time)+" had expected "+duration(time.value)+".":line+".";
}

/** @param {Shown} shown @param {{quote:Estimate|null,took:number|null,reading?:Reading}} trip @returns {{lines:string[],other:string|null}} */
export function sheetLines(shown,{quote,took,reading="reading"}){
  const time=shown.seconds,ended=sayable(took);
  const first=ended?statedMiss(time,took):numberSentence(shown,quote?.seconds??null,reading);
  if(!first)return {lines:[],other:null};
  const off=!ended&&reading==="off";
  const lines=off?[first,plannerSentence(time,quote)]:[first,latelySentence(shown,ended),chargeSentence(shown,ended),closerSentence(time,ended),plannerSentence(time,quote),shareSentence(shown)];
  return {lines:lines.filter(line=>line!==null),other:ended?otherMiss(time,took):null};
}
