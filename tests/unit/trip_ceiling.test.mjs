import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ceilingOrders,spread,summarise} from "../../scripts/trip_ceiling.js";

test("the ceiling orders pair distinct pickups with distinct drops and carry a parcel every rover can take",()=>{
  const point=(role,k)=>({role,name:role+k,x:k,y:0,z:k});
  const site={points:[...[1,2,3].map(k=>point("pickup",k)),...[1,2,3,4].map(k=>point("drop",k))]};
  const orders=ceilingOrders(site,4);
  assert.equal(orders.length,4);
  assert.equal(new Set(orders.map(o=>o.from.name+">"+o.to.name)).size,4);
  assert.ok(orders.every(o=>o.from.role==="pickup"&&o.to.role==="drop"&&o.parcel.name==="delivery_carton_small"&&o.payload===o.parcel.kg));
});

test("the spread of replayed seconds is measured from the median, and the floor pools every replay of every order",()=>{
  assert.deepEqual(spread([10,12,20]),{median:12,mean:14,absolute:(2+0+8)/3,deviation:Math.sqrt((16+4+36)/2),low:10,high:20});
  const out=mkdtempSync(join(tmpdir(),"ceiling-"));
  const runs=seconds=>seconds.map((s,k)=>({traffic:k+1,outcome:s===null?"unfinished":"delivered",seconds:s}));
  writeFileSync(join(out,"boston-1.json"),JSON.stringify({city:"boston",order:"C1",runs:runs([100,110,130])}));
  writeFileSync(join(out,"boston-2.json"),JSON.stringify({city:"boston",order:"C2",runs:runs([50,null,54])}));
  const summary=summarise(out);
  assert.equal(summary.orders,2);
  assert.equal(summary.replays,5);
  assert.equal(summary.floor,(10+0+20+2+2)/5);
});
