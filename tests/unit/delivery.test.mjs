import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,regions,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy,dry} from "../../scripts/energy.js";
import {placeDeliveryPoints,hoverOver,createOrderStream,parcelKinds} from "../../scripts/delivery.js";
import {chooseVehicle,bid} from "../../scripts/dispatch.js";
import {createLedger} from "../../scripts/ledger.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8Array(160*96*4);

function world(kind,seed){
  const site=placeDeliveryPoints(placeChargers(expedition(kind,seed,"medium",LW.rng(seed),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(seed,"parcels"))));
  return {site,space,poses:formation(space,space.home,6).map(p=>({...p,yaw:0}))};
}

function memoryStore(){
  const values=new Map();
  return {get:key=>values.get(key)??null,set:(key,value)=>values.set(key,value)};
}

function courier(kind,seed,options={}){
  const {site,space,poses}=world(kind,seed);
  const ledger=createLedger({vehicles:poses.map((_,i)=>({id:"D"+(i+1),kind:"drone"})),store:memoryStore(),now:()=>0,place:kind});
  const books=[],refused=[],events=[],problems=[];
  const energy=createEnergy(space,6);
  let said="";
  const fleet=createFleet(space,poses,event=>events.push(event),(activity,detail)=>{said=activity+" | "+(detail??"");},{energy,...options,ledger:{record:event=>{books.push(event);const result=ledger.record(event);if(result?.accepted===false)refused.push(result.reason);return result;},enrol:vehicle=>ledger.enrol(vehicle)}});
  function run(seconds,stream){
    for(let n=0;n<seconds*60;n++){
      fleet.tick(1/60);
      const order=stream?.next(fleet.clock,fleet.openDeliveries);
      if(order)fleet.deliver(order);
      if(fleet.scanning)fleet.observe(blank,160,96);
      poses.forEach((p,i)=>{
        if(!space.safe(p.x,p.y,p.z))problems.push("D"+(i+1)+" unsafe at "+fleet.clock.toFixed(2));
        for(let j=i+1;j<poses.length;j++){
          const q=poses[j];
          if(Math.hypot(p.x-q.x,p.z-q.z)<1.2&&Math.abs(p.y-q.y)<1)problems.push("D"+(i+1)+" and D"+(j+1)+" too close at "+fleet.clock.toFixed(2));
        }
      });
    }
  }
  return {site,space,poses,fleet,ledger,books,refused,events,problems,run,get status(){fleet.status();return said;}};
}

test("every site kind gets drone pickup and drop points on dry open ground, with a safe hover above each",()=>{
  for(const kind of Object.keys(regions)){
    const {site,space}=world(kind,7);
    const roles=new Set(site.points.map(point=>point.role));
    assert.ok(roles.has("pickup")&&roles.has("drop"),kind+" lacks a pickup or a drop point");
    for(const point of site.points){
      const [x,z,w,d]=site.boxes[point.box];
      assert.match(site.models[point.box].name,/^delivery_(courtyard_mat|pole_mailbox)$/);
      assert.ok(dry(site,x,z),kind+" "+point.name+" is in water");
      site.boxes.forEach(([bx,bz,bw,bd],i)=>{
        if(i!==point.box)assert.ok(Math.abs(bx-x)>(bw+w)/2||Math.abs(bz-z)>(bd+d)/2,kind+" "+point.name+" overlaps "+site.tags[i]);
      });
      const hover=hoverOver(space,point.set);
      assert.ok(space.safe(hover.x,hover.y,hover.z),kind+" hover over "+point.name+" is unsafe");
      assert.ok(hover.y>point.set.y,kind+" hover is not above the set-down point");
    }
  }
});

test("a delivery is picked up, carried and set down on the drop point, and the ledger accepts every record in order",()=>{
  const flight=courier("camp",11);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  assert.equal(flight.fleet.deliver({id:"T1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:200}),null);
  flight.run(90);
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.books.map(book=>book.type),["order","assigned","pickup","delivered"]);
  const [order,assigned,pickup,delivered]=flight.books;
  assert.deepEqual(order.to,{name:to.name,x:Math.round(to.x*1000)/1000,z:Math.round(to.z*1000)/1000});
  assert.ok(assigned.bid.value>0&&assigned.bid.features.seconds>0);
  assert.ok(pickup.at>assigned.at&&delivered.at>pickup.at);
  assert.ok(delivered.distance>0&&delivered.energy>0);
  const left=flight.fleet.dropped[0];
  assert.ok(left,"no parcel was set down");
  assert.ok(Math.hypot(left.at.x-to.set.x,left.at.z-to.set.z)<1e-9&&Math.abs(left.at.y-to.set.y)<1e-9,"the parcel is not on the drop point");
  assert.equal(flight.ledger.totals().delivered,1);
  assert.deepEqual(flight.problems,[]);
});

test("the seeded order stream keeps deliveries going alongside the survey without unsafe flight",()=>{
  const flight=courier("coast",5);
  flight.fleet.send("survey");
  flight.run(200,createOrderStream(flight.site,{seed:5}));
  assert.deepEqual(flight.refused,[]);
  assert.ok(flight.ledger.totals().delivered>=3,"only "+flight.ledger.totals().delivered+" delivered");
  assert.ok(flight.events.some(event=>event.event==="assignment"),"the survey stopped");
  assert.deepEqual(flight.problems,[]);
});

function surface(id,kind,{x,z,speed,payload,cost,charge,busy=false}){
  const asked=[];
  return {id,kind,air:kind==="drone",speed,payload,range:5000,charge,busy,asked,
    pose:()=>({x,y:2,z,yaw:0}),
    routeTo:(point,from={x,z})=>{asked.push(point);const length=Math.hypot(point.x-from.x,point.z-from.z)*cost;return {length,seconds:length/speed,climb:0,energy:length*.02,spare:charge===undefined?undefined:charge-length*.04-12};},
    assign:()=>({recalled:false})};
}

test("a parcel too heavy for a drone goes to a ground vehicle, and the bid compares time and energy, not distance",()=>{
  const drone=surface("D1","drone",{x:0,z:0,speed:5,payload:2.5,cost:1,charge:90});
  const far=surface("R1","rover",{x:-20,z:0,speed:2,payload:20,cost:1.4});
  const heavy={id:"H",to:{x:40,y:1,z:0},payload:6};
  assert.equal(chooseVehicle([drone,far],heavy).vehicle.id,"R1");
  assert.match(bid(drone,heavy).reason,/^D1 cannot carry 6 kg$/);
  assert.equal(chooseVehicle([drone,far],{...heavy,payload:1}).vehicle.id,"D1");
  const roundTheBlock=surface("R2","rover",{x:34,z:0,speed:2,payload:20,cost:1.4});
  assert.equal(chooseVehicle([drone,roundTheBlock],{...heavy,payload:1}).vehicle.id,"R2","a rover a few metres away should beat a drone 40 m out");
});

test("dispatch stops pricing vehicles once no farther one could beat the best bid",()=>{
  const fleet=[0,1,2,3,4,5].map(k=>surface("D"+(k+1),"drone",{x:k*40,z:0,speed:5,payload:2.5,cost:1.1,charge:90}));
  const pick=chooseVehicle(fleet,{id:"N",to:{x:3,y:2,z:0},payload:0});
  assert.equal(pick.vehicle.id,"D1");
  assert.ok(fleet.filter(vehicle=>vehicle.asked.length).length<3,"priced "+fleet.filter(vehicle=>vehicle.asked.length).length+" vehicles");
});

test("what the user asked for stays on the status line while the fleet's own orders come and go",()=>{
  const flight=courier("camp",11);
  flight.fleet.send("survey");
  flight.run(2);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  assert.equal(flight.fleet.send("D3 go recharge"),null);
  flight.run(1);
  flight.fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:300});
  for(const second of [1,3,6]){
    flight.run(second===1?1:second===3?2:3);
    assert.match(flight.status,/^(To charger|Charging) · D3/,"after "+second+" s the status read "+flight.status);
  }
  const spot=flight.site.points.find(point=>point.role==="drop"&&point!==to);
  assert.equal(flight.fleet.errand(spot.x+3,spot.z+3,"the far mailbox"),null);
  flight.fleet.deliver({id:"A2",kind:"deliver",from,to:spot,parcel:parcelKinds[1],payload:1.6,due:300});
  flight.run(4);
  assert.match(flight.status,/the far mailbox/,"the click was overwritten: "+flight.status);
  assert.deepEqual(flight.problems,[]);
});

test("a visit closes in the ledger when the drone reaches the clicked place",()=>{
  const flight=courier("camp",11);
  const spot=flight.site.points.find(point=>point.role==="drop");
  assert.equal(flight.fleet.errand(spot.x+3,spot.z+3,"by the mailbox"),null);
  flight.run(40);
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.books.map(book=>book.type),["order","assigned","arrived"]);
  assert.equal(flight.ledger.orders(5)[0].status,"arrived");
  assert.equal(flight.ledger.totals().delivered,0);
});

const todaysAssigned=[["S1","D6",29.257],["S2","D4",30.099],["S3","D2",26.026],["S4","D1",28.675],["S5","D6",21.668],["S6","D6",27.389],["S7","D1",20.636]];
const todaysBids=[["D6",[["D6",29.257],["D2",31.494],["D1",33.018],["D3",35.234],["D5",35.154],["D4",38.946]]],["D4",[["D4",30.099],["D5",31.263],["D1",33.442],["D3",36.513],["D2",37.764]]],
  ["D2",[["D2",26.026],["D1",27.97],["D4",31.865],["D3",36.931],["D6",37.807],["D5",43.482]]],["D1",[["D1",28.675],["D4",33.018],["D3",35.234],["D6",35.154],["D5",38.946]]],
  ["D6",[["D6",21.668],["D5",23.604],["D1",29.557],["D2",32.169],["D4",36.875],["D3",39.118]]],["D6",[["D6",27.389],["D1",28.332],["D2",30.29],["D5",31.887],["D3",32.718],["D4",34.012]]],
  ["D1",[["D1",20.636],["D6",27.509],["D2",30.918],["D4",34.206],["D5",38.505],["D3",42.613]]]];

test("the bids, the choice and the ledger's assigned events stay as they were, with slack added to the recorded features",()=>{
  const flight=courier("coast",5);
  flight.fleet.send("survey");
  flight.run(200,createOrderStream(flight.site,{seed:5}));
  const assigned=flight.books.filter(book=>book.type==="assigned");
  assert.deepEqual(assigned.map(book=>[book.id,book.vehicle,book.bid.value]),todaysAssigned);
  assert.deepEqual(flight.events.filter(event=>event.event==="dispatch").map(event=>[event.vehicle,event.bids.map(offer=>[offer.vehicle,offer.value])]),todaysBids);
  for(const book of assigned){
    assert.equal("baseline" in book.bid,false);
    assert.deepEqual(Object.keys(book.bid.features),["seconds","length","energy","climb","wind","load","payload","capacity","charge","slack"]);
  }
  const order=flight.books.find(book=>book.type==="order"&&book.id===assigned[0].id);
  assert.ok(Math.abs(assigned[0].bid.features.slack-(order.due-assigned[0].at-assigned[0].bid.features.seconds))<=.002,"slack "+assigned[0].bid.features.slack);
});

test("a click on a place is booked as the user's order and a stream order is not",()=>{
  const flight=courier("camp",11);
  const spot=flight.site.points.find(point=>point.role==="drop");
  assert.equal(flight.fleet.errand(spot.x+3,spot.z+3,"by the mailbox"),null);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop"&&point!==spot);
  flight.fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:300});
  const orders=flight.books.filter(book=>book.type==="order");
  assert.deepEqual(orders.map(book=>[book.kind,book.by]),[["visit","user"],["deliver",undefined]]);
  assert.deepEqual(flight.refused,[]);
});

test("a rover joining the fleet is enrolled in the ledger, so its assigned events are refused before and accepted after",()=>{
  const flight=courier("camp",11);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  const rover=surface("R1","rover",{x:from.x+2,z:from.z,speed:2,payload:20,cost:1.2});
  const heavy={id:"H1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:6,due:300};
  assert.equal(flight.ledger.record({type:"order",id:"H0",kind:"deliver",from:{name:from.name,x:from.x,z:from.z},to:{name:to.name,x:to.x,z:to.z},at:0}).accepted,true);
  assert.deepEqual(flight.ledger.record({type:"assigned",id:"H0",vehicle:"R1",at:0,bid:{value:1,features:{}}}),{accepted:false,reason:"Unknown vehicle R1"});
  assert.deepEqual(flight.fleet.join(rover),{accepted:true});
  assert.equal(flight.fleet.deliver(heavy),null);
  const assigned=flight.books.filter(book=>book.type==="assigned").at(-1);
  assert.equal(assigned.vehicle,"R1");
  assert.deepEqual(flight.refused,[]);
});

test("two orders from one pickup are both delivered, the second drone waiting its turn instead of stopping the fleet",()=>{
  const flight=courier("camp",11);
  flight.fleet.send("survey");
  flight.run(2);
  const from=flight.site.points.find(point=>point.role==="pickup"),drops=flight.site.points.filter(point=>point.role==="drop");
  flight.fleet.deliver({id:"A1",kind:"deliver",from,to:drops[0],parcel:parcelKinds[0],payload:1.2,due:300});
  flight.fleet.deliver({id:"A2",kind:"deliver",from,to:drops[1],parcel:parcelKinds[0],payload:1.2,due:300});
  for(let n=0;n<150&&flight.ledger.totals().delivered<2;n++)flight.run(1);
  assert.deepEqual(flight.events.filter(event=>["rejected","hold","retrying"].includes(event.event)).map(event=>event.event+" "+(event.message??"")),[]);
  assert.equal(flight.ledger.totals().delivered,2);
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.problems,[]);
});

test("an order whose drone is held and never reaches the pickup goes back to dispatch and another drone delivers it",()=>{
  const flight=courier("camp",11);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  flight.fleet.deliver({id:"H1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:600});
  const first=flight.books.find(book=>book.type==="assigned").vehicle;
  flight.fleet.stop();
  for(let n=0;n<400&&!flight.ledger.totals().delivered;n++)flight.run(1);
  const assigned=flight.books.filter(book=>book.type==="assigned").map(book=>book.vehicle);
  assert.equal(flight.ledger.totals().delivered,1,"the held order was never delivered");
  assert.equal(assigned[0],first);
  assert.notEqual(assigned.at(-1),first);
  assert.ok(flight.events.some(event=>event.event==="released"&&event.drone===Number(first.slice(1))));
  assert.deepEqual(flight.refused,[]);
});

test("a held fleet still sends each drone to charge as it nears its reserve, none runs flat, and it stays held until told to resume",()=>{
  const {space,poses}=world("camp",11);
  const energy=createEnergy(space,6,{levels:[24,26,28,60,70,80]});
  const events=[];
  const fleet=createFleet(space,poses,event=>events.push({...event,at:fleet.clock}),()=>{},{energy});
  fleet.send("survey");
  for(let n=0;n<5*60;n++){fleet.tick(1/60);if(fleet.scanning)fleet.observe(blank,160,96);}
  fleet.stop();
  const stoppedAt=fleet.clock;
  let lowest=100;
  for(let n=0;n<10*60*60;n++){
    fleet.tick(1/60);
    for(let i=0;i<6;i++)lowest=Math.min(lowest,energy.charge(i));
  }
  const after=events.filter(event=>event.at>stoppedAt);
  assert.ok(lowest>8,"a held drone fell to "+lowest.toFixed(1)+"%");
  assert.deepEqual([...new Set(after.filter(event=>event.event==="charge").map(event=>event.drone))].sort(),[2,3,4]);
  assert.deepEqual(after.filter(event=>["assignment","scan","redirect"].includes(event.event)).map(event=>event.event),[]);
  assert.equal(fleet.send("resume"),null);
  const resumedAt=fleet.clock;
  for(let n=0;n<20*60;n++){fleet.tick(1/60);if(fleet.scanning)fleet.observe(blank,160,96);}
  assert.ok(events.some(event=>event.at>=resumedAt&&["assignment","scan","redirect"].includes(event.event)),"the survey did not resume");
});
