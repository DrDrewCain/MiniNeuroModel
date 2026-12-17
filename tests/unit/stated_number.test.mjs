import test from "node:test";
import assert from "node:assert/strict";
import {shownNumber,keptStated,createGate,gateStep,latelyOf,blendOf,plannerNumber,sideOf,statedAt,readIn,settledWith,opensWith,GATE} from "../../scripts/stated_number.js";

const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const sd=xs=>{const m=mean(xs);return Math.sqrt(xs.reduce((a,b)=>a+(b-m)**2,0)/Math.max(1,xs.length-1));};

test("the comparison is fixed: at least 10, the last 40, z 1.28, and it closes at zero or less",()=>{
  assert.deepEqual(GATE,{least:10,window:40,z:1.28});
  const gate=createGate();
  for(let n=1;n<=9;n++)gateStep(gate,{seq:n,planner:5,minimac:4});
  assert.equal(gate.open,false,"nine deliveries are not enough, however clear");
  gateStep(gate,{seq:10,planner:5,minimac:4});
  assert.equal(gate.open,true);
  assert.equal(gate.first,10);
  gateStep(gate,{seq:11,planner:1,minimac:null});
  assert.equal(gate.seen,11,"a delivery without MiniMac's number is counted but not compared");
  assert.equal(gate.rows.length,10);
  for(let n=12;n<=21;n++)gateStep(gate,{seq:n,planner:4,minimac:5});
  assert.equal(gate.open,false,"once the mean is zero it closes");
  assert.equal(gate.first,10,"the first opening is kept");
});

test("it opens only when the lower bound of the gain is above zero, and stays open while the mean is",()=>{
  const gains=[3,-2,4,-1,2,3,-3,5,1,-2,2,2];
  const gate=createGate(),expected=[];
  let open=false;
  gains.forEach((d,i)=>{
    gateStep(gate,{seq:i+1,planner:10,minimac:10-d});
    const kept=gains.slice(0,i+1).slice(-40),m=mean(kept),lower=kept.length>1?m-1.28*sd(kept)/Math.sqrt(kept.length):-Infinity;
    open=open?m>0:kept.length>=10&&lower>0;
    expected.push(open);
    assert.equal(gate.open,open,"after "+(i+1));
  });
  assert.ok(expected.includes(false));
  const long=createGate();
  for(let n=1;n<=60;n++)gateStep(long,{seq:n,planner:n<=20?1:10,minimac:n<=20?10:1});
  assert.equal(long.rows.length,40,"only the last 40 count");
  assert.equal(long.open,true,"the 20 bad ones at the start have left the window");
});

test("lately is both errors over the deliveries the comparison used",()=>{
  const gate=createGate();
  assert.equal(latelyOf(gate),null);
  gateStep(gate,{seq:1,planner:30,minimac:20});
  gateStep(gate,{seq:2,planner:20,minimac:28});
  gateStep(gate,{seq:3,planner:9,minimac:null});
  assert.deepEqual(latelyOf(gate),{count:2,minimac:24,planner:25});
});

test("the joined number weighs MiniMac and the plain numbers by how right each has lately been, and falls back to the plain numbers",()=>{
  const raw={seconds:100,energy:4},hidden={seconds:80,energy:6};
  const both=blendOf(raw,hidden,{hidden:{seconds:[10,30],energy:[1]},raw:{seconds:[40],energy:[1]}});
  const a=1/20,b=1/40;
  assert.equal(both.estimate.seconds,(a*80+b*100)/(a+b));
  assert.equal(both.share.seconds,a/(a+b));
  assert.equal(both.estimate.energy,(1*6+1*4)/2);
  assert.equal(both.share.energy,.5);
  const unread=blendOf(raw,null,{hidden:{seconds:[10],energy:[1]},raw:{seconds:[40],energy:[1]}});
  assert.deepEqual(unread,{estimate:raw,share:{seconds:0,energy:0}});
  const young=blendOf(raw,hidden,{hidden:{seconds:[],energy:[]},raw:{seconds:[40],energy:[1]}});
  assert.deepEqual(young,{estimate:raw,share:{seconds:0,energy:0}},"before MiniMac has been scored, the plain numbers alone");
  assert.equal(blendOf(null,hidden,{hidden:{seconds:[1],energy:[1]},raw:{seconds:[1],energy:[1]}}),null);
});

test("the planner's number is its quote less its usual miss, and the bare quote before the first",()=>{
  assert.deepEqual(plannerNumber({seconds:125,energy:4},null),{seconds:125,energy:4});
  assert.deepEqual(plannerNumber({seconds:125,energy:4},{seconds:40,energy:1,count:2}),{seconds:105,energy:3.5});
});

test("each side is chosen by its own comparison",()=>{
  const open=createGate(),closed=createGate();
  for(let n=1;n<=10;n++){gateStep(open,{seq:n,planner:5,minimac:4});gateStep(closed,{seq:n,planner:4,minimac:5});}
  assert.equal(sideOf({seconds:open,energy:closed}).seconds,"minimac");
  assert.equal(sideOf({seconds:open,energy:closed}).energy,"planner");
  assert.deepEqual(sideOf(null),{seconds:"planner",energy:"planner"});
});

test("the stated number: the planner's at once, MiniMac's when its reading lands, and the plain numbers for an order it never read",()=>{
  const open=createGate();
  for(let n=1;n<=10;n++)gateStep(open,{seq:n,planner:5,minimac:4});
  const gates={seconds:open,energy:createGate()},planner={seconds:105,energy:3.5};
  const start=statedAt(gates,planner);
  assert.deepEqual(start.seconds,{by:"minimac",value:null,planner:105,read:false,share:0,lately:{count:10,minimac:4,planner:5}});
  assert.deepEqual(start.energy,{by:"planner",value:3.5,planner:3.5,read:false,share:0,lately:null});
  const read=readIn(start,{seconds:98,energy:3},{seconds:.6,energy:.4});
  assert.deepEqual(read.seconds,{...start.seconds,value:98,read:true,share:.6});
  assert.deepEqual(read.energy,{...start.energy,read:true},"the planner's number stays as it was, marked as read by MiniMac and with no share of a number nobody sees there");
  assert.deepEqual(readIn(read,{seconds:1,energy:1},{seconds:1,energy:1}),read,"a number once fixed never changes");
  const cold=readIn(start,null,{seconds:0,energy:0});
  assert.deepEqual(cold.energy,{...start.energy,read:true},"MiniMac read the order even when it had no lesson yet to make a number from");
  assert.deepEqual(cold.seconds,start.seconds,"with no number of its own, MiniMac's side still waits");
  const unread=settledWith(start,{seconds:101,energy:3.2});
  assert.deepEqual(unread.seconds,{...start.seconds,value:101});
  assert.deepEqual(settledWith(start,null).seconds,{...start.seconds,by:"planner",value:105},"without even a plain estimate, the planner's");
  assert.equal(statedAt(null,planner).seconds.by,"planner");
});

test("what is kept states one number per target, with MiniMac's own beside the planner's, and never two numbers for MiniMac",()=>{
  const lately={count:12,minimac:20,planner:24};
  const side=(by,value,changes={})=>({by,value,planner:63,read:false,share:0,lately,...changes});
  const read={seconds:side("minimac",58,{read:true,share:.6}),energy:side("planner",7,{planner:7})};
  assert.deepEqual(keptStated(read,{seconds:57,energy:7.4}),{
    seconds:{by:"minimac",value:58,planner:63,minimac:58,read:true,share:.6,lately},
    energy:{by:"planner",value:7,planner:7,minimac:null,read:false,share:0,lately}
  },"MiniMac's own number is kept only where MiniMac had read the order");
  assert.equal(keptStated({...read,energy:side("planner",7,{planner:7,read:true})},{seconds:57,energy:7.4}).energy.minimac,7.4);
  const unread={seconds:side("minimac",null),energy:side("minimac",null,{planner:7})};
  assert.deepEqual(keptStated(unread,{seconds:59,energy:6.8}).seconds,{by:"minimac",value:59,planner:63,minimac:null,read:false,share:0,lately},"the plain numbers stood in, and nothing is kept as MiniMac's own");
  assert.deepEqual(keptStated(unread,null).energy,{by:"planner",value:7,planner:7,minimac:null,read:false,share:0,lately},"with nothing from MiniMac the planner's number was the one stated");
});

test("one function says which number is stated and whose: under way, once the trip ended, and from the record",()=>{
  const lately={count:12,minimac:20,planner:24};
  const side=(by,value,changes={})=>({by,value,planner:63,read:false,share:0,lately,...changes});
  const stated={seconds:side("minimac",null),energy:side("planner",7,{planner:7})};
  const minimac={seconds:59,energy:6.8};
  assert.deepEqual(shownNumber({answer:{stated,minimac}}),{seconds:{...stated.seconds,minimac:59},energy:{...stated.energy,minimac:6.8}},"under way MiniMac's number is not stated before its reading");
  assert.deepEqual(shownNumber({answer:{stated,minimac},ended:true}),keptStated(stated,minimac));
  const kept=keptStated(readIn(stated,{seconds:58,energy:7.1},{seconds:.5,energy:.5}),{seconds:58,energy:7.1});
  assert.deepEqual(shownNumber({answer:{stated,minimac},outcome:{stated:kept}}),kept,"the record wins over what the page still holds");
  assert.deepEqual(shownNumber({answer:{stated,minimac},outcome:{}}),keptStated(stated,minimac),"an outcome of version 1 falls back to what the page holds");
  assert.equal(shownNumber({answer:{heard:true,expected:null}}),null);
  assert.equal(shownNumber({answer:null,outcome:null}),null);
});

test("close to the threshold the spread divides by n-1, not n",()=>{
  const rows=mean=>Array.from({length:10},(_,i)=>({seq:i,minimac:2,planner:2+mean+(i<5?1:-1)}));
  assert.equal(opensWith(rows(.415),false),false,"the lower bound is -0.012 with n-1 and would be +0.010 with n");
  assert.equal(opensWith(rows(.43),false),true,"the lower bound is +0.003 with n-1");
});
