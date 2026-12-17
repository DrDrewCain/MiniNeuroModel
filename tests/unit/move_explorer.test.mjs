import test from "node:test";
import assert from "node:assert/strict";
import {moveExplorer} from "../../scripts/move_explorer.js";

const ask=(explorer,id,clock,options,context={})=>explorer.steer({id,clock,mode:"out",along:0,options,...context});

test("an explored move is held for a seeded one to six seconds, and every choice is logged with the options offered",()=>{
  const run=()=>{
    const explorer=moveExplorer({seed:4,p:.3});
    const picks=[];
    for(let t=0;t<600;t++)picks.push(ask(explorer,"R1",t,[1,.5,0]));
    return {picks,log:explorer.log("R1")};
  };
  const first=run();
  assert.deepEqual(run(),first);
  const held=first.log.filter(entry=>entry.explored);
  assert.ok(held.length>=15,"only "+held.length+" explored holds");
  for(const entry of held){
    assert.ok(entry.held>=1&&entry.held<=6&&Number.isInteger(entry.held));
    assert.deepEqual(entry.options,[1,.5,0]);
    for(let t=entry.from;t<entry.from+entry.held&&t<600;t++)assert.equal(first.picks[t],entry.choice);
  }
  const defaulted=first.picks.filter(pick=>pick===null).length;
  assert.ok(defaulted>200&&defaulted<560,defaulted+" seconds left to the planner");
});

test("a held choice that the hard limits no longer offer is dropped at once",()=>{
  const explorer=moveExplorer({seed:4,p:1});
  const pick=ask(explorer,"R1",0,[1,.5,0]);
  assert.ok(Number.isInteger(pick));
  const narrowed=ask(explorer,"R1",1,[0]);
  assert.equal(narrowed,0);
});

test("waiting at a kerb and slowing before a crowd are explored more often than elsewhere",()=>{
  const share=context=>{
    const explorer=moveExplorer({seed:9,p:.3});
    for(let t=0;t<3000;t++)ask(explorer,"R1",t,[1,.5,0],context);
    const log=explorer.log("R1").filter(e=>e.explored);
    return log.reduce((sum,e)=>sum+e.held,0)/3000;
  };
  assert.ok(share({kerb:true})>share({})*1.3);
  assert.ok(share({crowd:true})>share({})*1.3);
});

test("routes are explored for a seeded share of orders, among the routes the limits allow, and each choice is logged",()=>{
  const explorer=moveExplorer({seed:2,p:.3});
  const options=[{length:100,crossings:1},{length:120,crossings:0},{length:140,crossings:2}];
  const picks=Array.from({length:200},(_,k)=>explorer.routes({id:"R1",clock:k,options}));
  assert.ok(picks.filter(p=>p===null).length>100);
  assert.ok(picks.filter(p=>Number.isInteger(p)).every(p=>p>=0&&p<3));
  assert.equal(explorer.routeLog("R1").length,picks.filter(p=>p!==null).length);
  assert.equal(explorer.routes({id:"R1",clock:999,options:[options[0]]}),null);
});
