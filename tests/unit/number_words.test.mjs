import test from "node:test";
import assert from "node:assert/strict";
import {tripLines,lastLine,sheetLines} from "../../scripts/number_words.js";

const lately=(minimac,planner,count=40)=>({count,minimac,planner});
const side=(by,value,changes={})=>({by,value,planner:105,minimac:100,read:by==="minimac"&&value!==null,share:by==="minimac"?.62:0,lately:lately(24,25),...changes});
const charge=(by,value,changes={})=>side(by,value,{planner:3,minimac:3.1,lately:lately(.4,.5),...changes});
const minimacAhead={seconds:side("minimac",100),energy:charge("minimac",3.1)};
const plannerAhead={seconds:side("planner",105,{lately:lately(31,25)}),energy:charge("planner",3)};
const quote={seconds:125,energy:3.4};

test("the card says the stated number and whose in one line, and both recent errors in the next",()=>{
  assert.deepEqual(tripLines(minimacAhead,125),["MiniMac expects 1 min 40 s and 3.1% of its charge.","Lately 24 s off, the route planner 25 s."]);
  assert.deepEqual(tripLines(plannerAhead,125),["The route planner expects 1 min 45 s and 3% of its charge.","Lately 25 s off, MiniMac 31 s."]);
});

test("the card says how far MiniMac is from being compared, says when it is still reading, and mixes sides in one line",()=>{
  const few={...plannerAhead,seconds:side("planner",105,{lately:lately(31,25,6)})};
  assert.deepEqual(tripLines(few,125),["The route planner expects 1 min 45 s and 3% of its charge.","MiniMac is still learning here: 6 of 10 deliveries compared."]);
  assert.equal(tripLines({...few,seconds:side("planner",105,{lately:null})},125)[1],"MiniMac is still learning here: 0 of 10 deliveries compared.");
  const reading={seconds:side("minimac",null),energy:charge("minimac",null)};
  assert.deepEqual(tripLines(reading,125),["MiniMac is reading this order. The route planner quoted 2 min 5 s.","Lately 24 s off, the route planner 25 s."]);
  assert.deepEqual(tripLines({...minimacAhead,energy:charge("planner",3)},125),["MiniMac expects 1 min 40 s. The route planner expects 3% of its charge.","Lately MiniMac 24 s off, the route planner 25 s."]);
  assert.equal(tripLines({...plannerAhead,energy:charge("minimac",null)},125)[0],"The route planner expects 1 min 45 s.");
});

test("the card says nothing rather than a negative or empty number",()=>{
  assert.deepEqual(tripLines({...plannerAhead,seconds:side("planner",-3,{planner:-3})},125),[]);
  assert.equal(tripLines({...plannerAhead,energy:charge("planner",-0.2,{planner:-0.2})},125)[0],"The route planner expects 1 min 45 s.");
  assert.equal(tripLines({...plannerAhead,energy:charge("planner",Number.NaN)},125)[0],"The route planner expects 1 min 45 s.");
  assert.deepEqual(tripLines(null,125),["The route planner quoted 2 min 5 s."]);
  assert.deepEqual(tripLines(null,Number.NaN),[]);
  assert.deepEqual(tripLines({seconds:side("minimac",null),energy:charge("minimac",null)},Number.NaN),["MiniMac is reading this order.","Lately 24 s off, the route planner 25 s."]);
});

test("the last delivery is one line with the number it carried and whose",()=>{
  assert.equal(lastLine(98,minimacAhead),"Last delivery took 1 min 38 s, MiniMac had expected 1 min 40 s.");
  assert.equal(lastLine(98,plannerAhead),"Last delivery took 1 min 38 s, the route planner had expected 1 min 45 s.");
  assert.equal(lastLine(98,{...minimacAhead,seconds:side("minimac",100,{read:false,share:0})}),"Last delivery took 1 min 38 s, before MiniMac had read the order.");
  assert.equal(lastLine(98,null),"Last delivery took 1 min 38 s.");
  assert.equal(lastLine(98,{...plannerAhead,seconds:side("planner",-1)}),"Last delivery took 1 min 38 s.");
  assert.equal(lastLine(Number.NaN,plannerAhead),null);
});

test("the sheet under way: the number and whose, both errors, how the planner's number is made, and MiniMac's share",()=>{
  assert.deepEqual(sheetLines(minimacAhead,{quote,took:null}),{lines:[
    "MiniMac expects 1 min 40 s and 3.1% of its charge.",
    "Lately 24 s off, the route planner 25 s.",
    "The route planner's number is its quote of 2 min 5 s less the 20 s it is usually over.",
    "MiniMac's reading of the order makes up 62% of its number; the same facts as plain numbers make up the rest."],other:null});
  const closer={...plannerAhead,seconds:side("planner",105,{lately:lately(24,25)})};
  assert.deepEqual(sheetLines(closer,{quote,took:null}).lines,[
    "The route planner expects 1 min 45 s and 3% of its charge.",
    "Lately 25 s off, MiniMac 24 s.",
    "MiniMac was closer lately, but not by enough to be sure.",
    "The route planner's number is its quote of 2 min 5 s less the 20 s it is usually over."]);
  assert.ok(!sheetLines(plannerAhead,{quote,took:null}).lines.some(line=>line.includes("closer")));
  const ended=sheetLines(closer,{quote,took:110}).lines;
  assert.ok(ended.includes("MiniMac had been closer lately, but not by enough to be sure."),ended.join("\n"));
  assert.ok(!ended.includes("MiniMac was closer lately, but not by enough to be sure."));
});

test("the sheet gives MiniMac's share also when it is small, the planner's usual miss either way, and the charge where its side differs",()=>{
  const share=value=>sheetLines({...minimacAhead,seconds:side("minimac",100,{share:value})},{quote,took:null}).lines.find(line=>line.startsWith("MiniMac's reading"));
  assert.equal(share(.04),"MiniMac's reading of the order makes up 4% of its number; the same facts as plain numbers make up the rest.");
  assert.equal(share(.003),"MiniMac's reading of the order makes up less than 1% of its number; the same facts as plain numbers make up the rest.");
  assert.equal(share(.9996),"MiniMac's reading of the order makes up more than 99% of its number; the same facts as plain numbers make up the rest.");
  const made=planner=>sheetLines({...plannerAhead,seconds:side("planner",planner,{planner,lately:lately(31,25)})},{quote:{seconds:100,energy:3},took:null}).lines.find(line=>line.startsWith("The route planner's number"));
  assert.equal(made(105),"The route planner's number is its quote of 1 min 40 s plus the 5 s it is usually under.");
  assert.equal(made(100.4),undefined);
  assert.equal(sheetLines(plannerAhead,{quote:null,took:null}).lines.find(line=>line.startsWith("The route planner's number")),undefined);
  const mixed={...minimacAhead,energy:charge("planner",3,{lately:lately(1.8,1.5)})};
  assert.deepEqual(sheetLines(mixed,{quote,took:null}).lines.slice(0,3),[
    "MiniMac expects 1 min 40 s. The route planner expects 3% of its charge.",
    "Lately MiniMac 24 s off, the route planner 25 s.",
    "For charge, the route planner's number: lately 1.5% off, MiniMac 1.8%."]);
});

test("the sheet after the trip: what the stated number missed by, and the other side's miss",()=>{
  assert.deepEqual(sheetLines(minimacAhead,{quote,took:98}),{lines:[
    "MiniMac had expected 1 min 40 s, 2 s more than it took.",
    "At that time 24 s off, the route planner 25 s.",
    "The route planner's number is its quote of 2 min 5 s less the 20 s it is usually over.",
    "MiniMac's reading of the order makes up 62% of its number; the same facts as plain numbers make up the rest."],
    other:"The route planner had expected 1 min 45 s, 7 s more than it took."});
  const planner={...plannerAhead,seconds:side("planner",105,{read:true,lately:lately(31,25)})};
  assert.equal(sheetLines(planner,{quote,took:110}).lines[0],"The route planner had expected 1 min 45 s, 5 s less than it took.");
  assert.equal(sheetLines(planner,{quote,took:110}).other,"MiniMac had expected 1 min 40 s, 10 s less than it took.");
  assert.equal(sheetLines(plannerAhead,{quote,took:110}).other,null,"that MiniMac had not read the order is said once, where the sheet says why it did not learn");
  assert.equal(sheetLines({...planner,seconds:side("planner",105,{read:true,minimac:null})},{quote,took:110}).other,null);
  const unread={seconds:side("minimac",100,{read:false,share:0}),energy:charge("minimac",3.1,{read:false,share:0})};
  const said=sheetLines(unread,{quote,took:98});
  assert.equal(said.lines[0],"The same facts as plain numbers gave 1 min 40 s, 2 s more than it took.","that MiniMac had not read the order is said where it is the reason it did not learn");
  assert.ok(!said.lines.some(line=>line.startsWith("MiniMac's reading")));
  assert.equal(sheetLines({...minimacAhead,seconds:side("minimac",98.4)},{quote,took:98}).lines[0],"MiniMac had expected 1 min 38 s, right to the second.");
  assert.equal(sheetLines({...minimacAhead,seconds:side("minimac",18.4)},{quote,took:19.3}).lines[0],"MiniMac had expected 18 s, 1 s less than it took.","the miss agrees with the seconds the page shows");
  assert.equal(sheetLines({...minimacAhead,seconds:side("minimac",98.6)},{quote,took:98.4}).lines[0],"MiniMac had expected 1 min 39 s, 1 s more than it took.");
  assert.deepEqual(sheetLines({...plannerAhead,seconds:side("planner",-2,{planner:-2})},{quote,took:98}),{lines:[],other:null});
});

test("an order MiniMac will not read is not said to be read",()=>{
  const reading={seconds:side("minimac",null),energy:charge("minimac",null)};
  assert.deepEqual(tripLines(reading,125,"never"),["MiniMac will not read this order. The route planner quoted 2 min 5 s.","Lately 24 s off, the route planner 25 s."]);
  assert.equal(sheetLines(reading,{quote,took:null,reading:"never"}).lines[0],"MiniMac will not read this order. The route planner quoted 2 min 5 s.");
  assert.equal(sheetLines(reading,{quote,took:null}).lines[0],"MiniMac is reading this order. The route planner quoted 2 min 5 s.");
});

test("MiniMac's share is said only where MiniMac's number is the one stated",()=>{
  const planner={seconds:side("planner",105,{read:true,lately:lately(31,25)}),energy:charge("planner",3,{read:true})};
  assert.deepEqual(sheetLines(planner,{quote,took:null}).lines,[
    "The route planner expects 1 min 45 s and 3% of its charge.",
    "Lately 25 s off, MiniMac 31 s.",
    "The route planner's number is its quote of 2 min 5 s less the 20 s it is usually over."]);
  const mixed={seconds:side("planner",105,{read:true,lately:lately(31,25)}),energy:charge("minimac",3.1,{share:.3})};
  assert.equal(sheetLines(mixed,{quote,took:null}).lines.at(-1),"MiniMac's reading of the order makes up 30% of its number; the same facts as plain numbers make up the rest.");
});

test("small errors keep enough digits to be told apart, as in the camp",()=>{
  const camp={seconds:side("minimac",20,{lately:lately(.39,.98)}),energy:charge("planner",.9,{planner:.9,lately:lately(.018,.025)})};
  assert.deepEqual(tripLines(camp,21),["MiniMac expects 20 s. The route planner expects 0.9% of its charge.","Lately MiniMac 0.4 s off, the route planner 1 s."]);
  assert.equal(sheetLines(camp,{quote:{seconds:21,energy:1},took:null}).lines[2],"For charge, the route planner's number: lately 0.025% off, MiniMac 0.018%.");
  assert.equal(tripLines({...camp,seconds:side("minimac",20,{lately:lately(.03,12.4)})},21)[1],"Lately MiniMac under 0.1 s off, the route planner 12 s.");
  assert.equal(tripLines({seconds:side("planner",20),energy:charge("planner",.04,{planner:.04})},21)[0],"The route planner expects 20 s and 0.04% of its charge.");
});

test("while the model loads MiniMac has not read the order yet, and with the model not running the card and sheet speak only of the planner",()=>{
  const reading={seconds:side("minimac",null),energy:charge("minimac",null)};
  assert.equal(tripLines(reading,125,"waiting")[0],"MiniMac has not read this order yet. The route planner quoted 2 min 5 s.");
  assert.equal(sheetLines(reading,{quote,took:null,reading:"waiting"}).lines[0],"MiniMac has not read this order yet. The route planner quoted 2 min 5 s.");
  const off={seconds:side("planner",105,{lately:null}),energy:charge("planner",3,{lately:null})};
  assert.deepEqual(tripLines(off,125,"off"),["The route planner expects 1 min 45 s and 3% of its charge."]);
  assert.deepEqual(sheetLines(off,{quote,took:null,reading:"off"}).lines,[
    "The route planner expects 1 min 45 s and 3% of its charge.",
    "The route planner's number is its quote of 2 min 5 s less the 20 s it is usually over."]);
  assert.deepEqual(tripLines(plannerAhead,125,"off"),["The route planner expects 1 min 45 s and 3% of its charge."],"no recent errors either");
});

test("after the trip the errors and the count are those at the time of the offer",()=>{
  const few={...plannerAhead,seconds:side("planner",105,{read:true,lately:lately(31,25,6)})};
  assert.equal(sheetLines(few,{quote,took:110}).lines[1],"MiniMac was still learning here: 6 of 10 deliveries compared.");
  const mixed={...minimacAhead,energy:charge("planner",3,{lately:lately(1.8,1.5)})};
  assert.deepEqual(sheetLines(mixed,{quote,took:98}).lines.slice(1,3),[
    "At that time MiniMac 24 s off, the route planner 25 s.",
    "For charge, the route planner's number: at that time 1.5% off, MiniMac 1.8%."]);
  const never={seconds:side("planner",105,{lately:null}),energy:charge("planner",3,{lately:null})};
  assert.deepEqual(sheetLines(never,{quote,took:110}).lines,[
    "The route planner had expected 1 min 45 s, 5 s less than it took.",
    "The route planner's number is its quote of 2 min 5 s less the 20 s it is usually over."],"MiniMac neither read it nor had anything to compare");
});

test("an ended trip that only the plain numbers spoke for names whose errors those were, for time and for charge",()=>{
  const unread={seconds:side("minimac",100,{read:false,share:0,minimac:null,lately:lately(3.9,19)}),energy:charge("minimac",3.1,{read:false,share:0,minimac:null})};
  assert.deepEqual(sheetLines(unread,{quote,took:98}).lines.slice(0,2),["The same facts as plain numbers gave 1 min 40 s, 2 s more than it took.","At that time MiniMac 3.9 s off, the route planner 19 s."]);
  const chargeUnread={seconds:side("planner",105,{read:false,minimac:null,lately:lately(31,25)}),energy:charge("minimac",3.1,{read:false,share:0,minimac:null})};
  assert.ok(sheetLines(chargeUnread,{quote,took:110}).lines.some(line=>line.startsWith("For charge, MiniMac's number: at that time ")),sheetLines(chargeUnread,{quote,took:110}).lines.join("\n"));
});
