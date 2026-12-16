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
  const energy=createEnergy(space,6,options.levels?{levels:options.levels}:{});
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
  return {site,space,poses,fleet,ledger,books,refused,events,energy,problems,run,get status(){fleet.status();return said;}};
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

const flat=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const droneOf=vehicle=>Number(vehicle.slice(1))-1;

function clickedBy(flight,id){
  return flight.books.filter(book=>book.type==="assigned"&&book.id===id).at(-1)?.vehicle??null;
}

function lastOrderId(flight){
  return flight.books.filter(book=>book.type==="order").at(-1).id;
}

function runUntil(flight,seconds,done){
  for(let n=0;n<seconds*60;n++){
    flight.run(1/60);
    if(done())return true;
  }
  return false;
}

test("a clicked drone holds the place about six seconds, then the click ends and the drone takes the next click",()=>{
  const flight=courier("camp",11);
  assert.equal(flight.fleet.errand(20.23,19.39,"the south east field"),null);
  const first=lastOrderId(flight),taker=clickedBy(flight,first);
  assert.ok(taker,"nobody took the click");
  assert.ok(runUntil(flight,60,()=>flight.books.some(book=>book.type==="arrived"&&book.id===first)),"the drone never arrived");
  flight.run(3);
  assert.equal(flight.fleet.errands.find(errand=>errand.index===droneOf(taker))?.id,first,"the drone left the place within three seconds, or its errand does not carry the order");
  flight.run(6);
  assert.deepEqual(flight.fleet.errands.filter(errand=>errand.index===droneOf(taker)),[],"the click never ended");
  const here=flight.poses[droneOf(taker)];
  assert.equal(flight.fleet.errand(here.x+6,here.z,"just along the field"),null);
  assert.equal(clickedBy(flight,lastOrderId(flight)),taker,"the nearest drone was still tied to its finished click");
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.problems,[]);
});

const ringSpots=[[25,4.7],[20.23,19.39],[7.73,28.48],[-7.73,28.48],[-20.23,19.39],[-25,4.7],[-20.23,-9.99],[-7.73,-19.08],[7.73,-19.08],[20.23,-9.99]];

test("ten clicks twenty seconds apart are each taken by a drone",()=>{
  const flight=courier("camp",11);
  flight.fleet.send("survey");
  flight.run(5);
  const takers=[];
  for(const [k,[x,z]] of ringSpots.entries()){
    const answer=flight.fleet.errand(x,z,"spot "+(k+1));
    takers.push(answer??clickedBy(flight,lastOrderId(flight))??"none");
    flight.run(20);
  }
  assert.ok(takers.every(taker=>/^D\d$/.test(taker)),"takers: "+takers.join(" "));
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.problems,[]);
});

test("a second click near the drone flying to the first one turns that drone to the new place",()=>{
  const flight=courier("camp",11);
  assert.equal(flight.fleet.errand(40,4.7,"the far east field"),null);
  const first=lastOrderId(flight),taker=clickedBy(flight,first);
  flight.run(4);
  assert.equal(flight.fleet.errand(40,10,"beside the far east field"),null);
  const second=lastOrderId(flight);
  assert.equal(clickedBy(flight,second),taker,"the drone already on its way was passed over");
  assert.ok(runUntil(flight,60,()=>flight.books.some(book=>book.type==="arrived"&&book.id===second)),"the new place was never reached");
  assert.equal(flight.books.some(book=>book.type==="arrived"&&book.id===first),false);
  assert.equal(flight.ledger.orders(10).find(order=>order.id===first).status,"cancelled");
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.problems,[]);
});

test("when a later click goes to another drone, the first drone stops heading for the old place and is free",()=>{
  const flight=courier("camp",11);
  assert.equal(flight.fleet.errand(40,4.7,"the far east field"),null);
  const first=lastOrderId(flight),taker=clickedBy(flight,first),old={x:40,z:4.7};
  flight.run(4);
  assert.equal(flight.fleet.errand(-40,4.7,"the far west field"),null);
  const second=lastOrderId(flight),other=clickedBy(flight,second);
  assert.ok(other&&other!==taker,"the west click went to "+other);
  let closest=Infinity;
  for(let n=0;n<30*60;n++){flight.run(1/60);closest=Math.min(closest,flat(flight.poses[droneOf(taker)],old));}
  assert.ok(closest>5,"the released drone still reached the old place, "+closest.toFixed(2)+" away");
  assert.equal(flight.books.some(book=>book.type==="arrived"&&book.id===first),false);
  assert.equal(flight.fleet.vehicles.find(vehicle=>vehicle.id===taker).busy,false);
  assert.equal(flight.ledger.orders(10).find(order=>order.id===first).status,"cancelled");
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.problems,[]);
});

test("a click never takes a drone that is on a delivery, and later clicks do not cancel the delivery",()=>{
  const flight=courier("camp",11);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  flight.fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:600});
  const courierDrone=flight.books.find(book=>book.type==="assigned").vehicle;
  flight.run(5);
  for(const k of [1,2,3]){
    const near=flight.poses[droneOf(courierDrone)];
    assert.equal(flight.fleet.errand(near.x+1.5*k,near.z+1.5,"by the courier "+k),null);
    assert.notEqual(clickedBy(flight,lastOrderId(flight)),courierDrone);
    flight.run(3);
  }
  assert.ok(runUntil(flight,300,()=>flight.ledger.totals().delivered===1),"the delivery was dropped");
  assert.equal(flight.books.filter(book=>book.type==="assigned"&&book.id==="A1").length,1);
  assert.deepEqual(flight.refused,[]);
});

test("a click or a typed visit the fleet cannot route yet is still sent: the call answers nothing, a row names the order and the drone, the status says so, and the drone goes once the way is clear",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  for(const how of ["click","typed"]){
    const {space,poses}=world("camp",11);
    let hazard=null;
    const guarded=new Proxy(space,{get:(target,key)=>key==="safe"?(x,y,z)=>!(hazard&&Math.hypot(x-hazard.x,y-hazard.y,z-hazard.z)<.05)&&target.safe(x,y,z):target[key]});
    const events=[];
    let said="";
    const fleet=createFleet(guarded,poses,event=>events.push(event),(activity,detail)=>{said=activity+" | "+(detail??"");},{energy:createEnergy(guarded,6)});
    const tick=seconds=>{for(let n=0;n<seconds*60;n++)fleet.tick(1/60);};
    tick(1);
    hazard={x:poses[3].x,y:poses[3].y,z:poses[3].z};
    const answer=how==="click"?fleet.errand(20.23,19.39,"the south east field"):fleet.sendTo([3],20.23,19.39,"the south east field");
    assert.equal(answer,null,how);
    const sent=events.find(event=>event.event==="dispatch");
    assert.match(sent?.id??"",/^O\d+$/,how+": the visit carries no order id");
    const start={...poses[droneOf(sent.vehicle)]};
    tick(5);
    assert.ok(flat(poses[droneOf(sent.vehicle)],start)<=1,how+": the set-up no longer blocks the route");
    const stuck=events.find(event=>event.event==="retrying"&&event.id===sent.id);
    assert.equal(stuck?.drone,droneOf(sent.vehicle)+1,how+": no row names the order and its drone");
    assert.match(describeEvent(stuck),new RegExp("^"+sent.vehicle+" has no safe route there yet, trying again · "));
    fleet.status();
    assert.match(said,/^No route yet · the south east field \| /,how);
    hazard=null;
    tick(40);
    assert.ok(events.some(event=>event.event==="arrived"&&event.command==="the south east field"),how+": the drone never went once the way was clear");
  }
});

test("the dispatch of a click names its order and every nearer machine that was passed over, and why",()=>{
  const {site,space,poses}=world("camp",11);
  const energy=createEnergy(space,6,{levels:[90,90,90,90,13,13]});
  const events=[];
  const fleet=createFleet(space,poses,event=>events.push(event),()=>{},{energy});
  const from=site.points.find(point=>point.role==="pickup"&&point.name.startsWith("North central")),to=site.points.find(point=>point.role==="drop");
  fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:600});
  for(let n=0;n<4*60;n++)fleet.tick(1/60);
  const click={x:from.x+2,z:from.z+6};
  assert.equal(fleet.errand(click.x,click.z,"by the north pass"),null);
  const sent=events.filter(event=>event.event==="dispatch").at(-1);
  assert.match(sent.id,/^O\d+$/);
  const takerAt=flat(poses[droneOf(sent.vehicle)],click);
  const nearer=fleet.vehicles.filter(vehicle=>vehicle.id!==sent.vehicle&&flat(vehicle.pose(),click)<takerAt).map(vehicle=>vehicle.id).sort();
  assert.ok(nearer.length>=2,"the setup left only "+nearer.join(" ")+" nearer than "+sent.vehicle);
  assert.deepEqual(sent.nearer.map(entry=>entry.vehicle).sort(),nearer);
  const why=Object.fromEntries(sent.nearer.map(entry=>[entry.vehicle,entry.why]));
  const courierDrone=events.find(event=>event.event==="dispatch"&&event.command.includes(to.name)).vehicle;
  assert.equal(why[courierDrone],"on a delivery");
  for(const low of ["D5","D6"])if(low in why)assert.match(why[low],/^charging, \d+%$/);
});

test("a click beside another drone's place is booked where the drone actually flies",()=>{
  const flight=courier("camp",11);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  flight.fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:600});
  const pin=flight.fleet.errands[0].point;
  assert.equal(flight.fleet.errand(pin.x+.4,pin.z,"on the pickup"),null);
  const id=lastOrderId(flight),booked=flight.books.find(book=>book.type==="order"&&book.id===id).to;
  const sent=flight.events.filter(event=>event.event==="dispatch").at(-1);
  assert.ok(runUntil(flight,120,()=>flight.books.some(book=>book.type==="arrived"&&book.id===id)),"the click was never reached");
  const there=flight.poses[droneOf(clickedBy(flight,id))];
  assert.ok(flat(there,booked)<.01,"booked at "+booked.x+","+booked.z+" but flew to "+there.x.toFixed(3)+","+there.z.toFixed(3));
  assert.ok(flat(booked,pin)>=1.3,"the booked place crowds the delivery");
  assert.ok(sent.requested&&flat({x:sent.requested[0],z:sent.requested[2]},{x:pin.x+.4,z:pin.z})<.01,"the page cannot see where the click was");
  assert.deepEqual(flight.refused,[]);
});

test("every event the fleet logs while clicks are replaced, finished and released reads as plain words in the Flight Record",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const held=courier("camp",11);
  const from=held.site.points.find(point=>point.role==="pickup"),to=held.site.points.find(point=>point.role==="drop");
  held.fleet.deliver({id:"H1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:600});
  held.fleet.stop();
  for(let n=0;n<400&&!held.ledger.totals().delivered;n++)held.run(1);
  const clicks=courier("camp",11);
  assert.equal(clicks.fleet.errand(40,4.7,"the far east field"),null);
  clicks.run(2);
  assert.equal(clicks.fleet.errand(-25,4.7,"the west field"),null);
  clicks.run(40);
  const kinds=new Map([...held.events,...clicks.events].map(event=>[event.event,event]));
  for(const wanted of ["released","superseded","finished","arrived","dispatch"])assert.ok(kinds.has(wanted),"the runs never logged "+wanted);
  for(const [name,event] of kinds){
    const line=describeEvent({...event,drone:event.drone??1});
    assert.notEqual(line,name,"the Flight Record shows the bare word "+name);
    assert.doesNotMatch(line,/undefined|NaN/,name+" reads "+line);
  }
});

function machine(id,{x,seconds,energy,climb=0,spare=50,busy=false}){
  return {id,kind:"drone",air:true,speed:5,payload:2.5,range:5000,charge:80,busy,
    pose:()=>({x,y:2,z:0,yaw:0}),
    routeTo:()=>({length:seconds*5,seconds,climb,energy,spare}),
    assign:()=>({recalled:false})};
}

test("a click goes to the machine that gets there soonest, even when a farther one costs less energy",()=>{
  const near=machine("D1",{x:30,seconds:8,energy:9}),far=machine("D2",{x:45,seconds:11,energy:2});
  const place={id:"O1",kind:"click",to:{x:0,y:2,z:0},payload:0};
  assert.equal(chooseVehicle([far,near],place).vehicle.id,"D1");
});

test("a delivery between the same two machines still goes by time and energy together",()=>{
  const near=machine("D1",{x:30,seconds:8,energy:9}),far=machine("D2",{x:45,seconds:11,energy:2});
  const parcel={id:"S1",kind:"deliver",from:{x:0,y:2,z:0},to:{x:5,y:2,z:0},payload:1};
  assert.equal(chooseVehicle([far,near],parcel).vehicle.id,"D2");
});

test("a nearer machine that would end below its reserve is still passed over for a click, with the reason",()=>{
  const near=machine("D1",{x:30,seconds:8,energy:9,spare:-3}),far=machine("D2",{x:45,seconds:11,energy:2});
  const pick=chooseVehicle([far,near],{id:"O1",kind:"click",to:{x:0,y:2,z:0},payload:0});
  assert.equal(pick.vehicle.id,"D2");
  assert.match(pick.passed[0].reason,/^D1 is nearer but at 80%$/);
});

test("for a click, pricing stops only once no farther machine could arrive sooner",()=>{
  const asked=[];
  const fleet=[0,1,2,3,4,5].map(k=>{
    const vehicle=machine("D"+(k+1),{x:10+k*40,seconds:(10+k*40)/5+1,energy:k===0?40:1});
    const routeTo=vehicle.routeTo;
    return {...vehicle,routeTo:(...args)=>{asked.push(vehicle.id);return routeTo(...args);}};
  });
  assert.equal(chooseVehicle(fleet,{id:"O1",kind:"click",to:{x:0,y:2,z:0},payload:0}).vehicle.id,"D1");
  assert.ok(new Set(asked).size<3,"priced "+[...new Set(asked)].join(" "));
});

const toCollecting=[
  ["recharge",n=>"d"+n+" go recharge","sent to charge by you"],
  ["home",n=>"send d"+n+" home","sent home by you"],
  ["survey",n=>"d"+n+" back to survey","sent back to survey by you"]
];

function oneOrder(flight){
  flight.fleet.send("survey");
  flight.run(2);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  flight.fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:300});
  return {from,to,first:clickedBy(flight,"A1")};
}

const obeyed={
  recharge:(flight,i)=>["charging","charged"].includes(flight.energy.snapshot(flight.poses).drones[i]),
  home:(flight,i,homes)=>flat(flight.poses[i],homes[i])<.3&&Math.abs(flight.poses[i].y-homes[i].y)<.3,
  survey:(flight,i)=>!flight.fleet.errands.some(errand=>errand.index===i)&&flat(flight.poses[i],flight.fleet.targets[i])<.3
};

test("telling the drone on its way to a pickup to recharge, to go home or back to survey hands the order to another machine, which delivers it, and the drone does what it was told",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const collected=[];
  for(const [action,typed,reason] of toCollecting){
    const flight=courier("camp",11),homes=flight.poses.map(({x,y,z})=>({x,y,z}));
    const {to,first}=oneOrder(flight),i=droneOf(first),words=typed(i+1);
    assert.equal(flight.fleet.send(words),null,words);
    const released=flight.events.find(event=>event.event==="released"&&event.drone===i+1);
    assert.equal(released?.reason,reason,words);
    assert.equal(describeEvent(released),first+" "+reason+" · Food bag to "+to.name+" offered to another machine",words);
    const second=clickedBy(flight,"A1");
    assert.ok(second&&second!==first,words+" left the order with "+second);
    assert.equal(flight.fleet.openDeliveries,1,words);
    const given=flight.fleet.clock;
    assert.ok(runUntil(flight,240,()=>flight.books.some(book=>book.type==="pickup"&&book.vehicle===second)),words+": never collected");
    collected.push(flight.fleet.clock-given);
    let done=false;
    assert.ok(runUntil(flight,240,()=>{done||=obeyed[action](flight,i,homes);return done&&flight.ledger.totals().delivered===1;}),words+": "+(done?"never delivered":"the drone did not do what it was told"));
    assert.equal(flight.books.find(book=>book.type==="delivered").vehicle,second,words);
    assert.deepEqual(flight.refused,[],words);
    assert.deepEqual(flight.problems,[],words);
  }
  assert.ok(Math.max(...collected)-Math.min(...collected)<=2,"the machine given the order did not set off at once for every command: collected after "+collected.map(s=>s.toFixed(1)).join(", ")+" s");
});

test("the same commands to a drone carrying the parcel are refused in words that say when it will set the parcel down, nothing changes, and it delivers about then",()=>{
  for(const [,typed] of toCollecting){
    const flight=courier("camp",11);
    const {to,first}=oneOrder(flight),i=droneOf(first),words=typed(i+1);
    assert.ok(runUntil(flight,120,()=>flight.books.some(book=>book.type==="pickup")),"never collected");
    flight.run(2);
    const marked=flight.events.length,answer=flight.fleet.send(words);
    const said=(answer??"").match(new RegExp("^"+first+" is carrying the food bag to "+to.name+" and will set it down first, in about (\\d+) s\\. Nothing was changed; ask again after the drop\\.$"));
    assert.ok(said,words+" answered "+answer);
    assert.deepEqual(flight.events.slice(marked),[],words+" changed something");
    const at=flight.fleet.clock;
    assert.ok(runUntil(flight,240,()=>flight.ledger.totals().delivered===1),words+": never delivered");
    const took=flight.fleet.clock-at;
    assert.ok(Math.abs(took-Number(said[1]))<=2,words+": said about "+said[1]+" s, took "+took.toFixed(1)+" s");
    assert.equal(flight.books.find(book=>book.type==="delivered").vehicle,first,words);
    assert.deepEqual(flight.refused,[],words);
  }
});

test("a command to the whole fleet leaves a carrier on its drop and says so, and a command naming a carrier among several drones changes nothing",()=>{
  const flight=courier("camp",11);
  const {to,first}=oneOrder(flight),i=droneOf(first),other=i===0?1:0;
  assert.ok(runUntil(flight,120,()=>flight.books.some(book=>book.type==="pickup")),"never collected");
  const sentence=new RegExp("^"+first+" is carrying the food bag to "+to.name+" and will set it down first, in about \\d+ s\\. ");
  const marked=flight.events.length,several=flight.fleet.sendTo([other,i],flight.poses[other].x+4,flight.poses[other].z,"the field");
  assert.match(several??"",new RegExp(sentence.source+"Nothing was changed; ask again after the drop, or leave "+first+" out\\.$"));
  assert.deepEqual(flight.events.slice(marked),[],"something changed");
  const everyone=flight.fleet.send("everyone go recharge");
  assert.match(everyone??"",new RegExp(sentence.source+"It was left out; ask again after the drop\\.$"));
  assert.ok(flight.events.some(event=>event.event==="charge"&&event.drone===other+1),"the other drones were not sent to charge");
  assert.ok(!flight.events.some(event=>event.event==="released"),"the carried order was released");
  assert.ok(runUntil(flight,120,()=>flight.ledger.totals().delivered===1),"never delivered");
  assert.equal(flight.books.find(book=>book.type==="delivered").vehicle,first);
});

test("a recharge no charger can take is refused and leaves the drone on its delivery",()=>{
  const flight=courier("camp",11);
  const {first}=oneOrder(flight),i=droneOf(first);
  flight.energy.request=()=>null;
  assert.equal(flight.fleet.send("d"+(i+1)+" go recharge"),"Every charger bay and waiting spot is taken");
  assert.ok(!flight.events.some(event=>event.event==="released"),"the order was released");
  assert.equal(clickedBy(flight,"A1"),first);
  assert.ok(runUntil(flight,240,()=>flight.ledger.totals().delivered===1),"never delivered");
  assert.equal(flight.books.find(book=>book.type==="delivered").vehicle,first);
});

test("a released order that no other machine can take waits as an open order with a row saying why, and is delivered once a drone has charged",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const flight=courier("camp",11,{levels:[90,13,13,13,13,13]});
  const {first}=oneOrder(flight),i=droneOf(first);
  assert.equal(first,"D1");
  assert.equal(flight.fleet.send("d"+(i+1)+" go recharge"),null);
  const waited=flight.events.find(event=>event.event==="waiting");
  assert.ok(waited,"no row says the order is waiting");
  assert.match(describeEvent(waited)??"",/^Food bag to .+ waits · Waiting for charge: /);
  assert.equal(flight.fleet.openDeliveries,1);
  assert.ok(!flight.books.some(book=>["cancelled","failed"].includes(book.type)),"the order was closed");
  let charging=false;
  assert.ok(runUntil(flight,400,()=>{
    charging||=obeyed.recharge(flight,i);
    assert.ok(charging||!flight.books.some(book=>book.type==="pickup"&&book.vehicle===first),first+" was taken off the charge it was sent to");
    return flight.ledger.totals().delivered===1;
  }),"never delivered: "+JSON.stringify(flight.ledger.orders(1)[0]));
  assert.deepEqual(flight.refused,[]);
});

test("a recharge typed while the line is down at the pickup hands the parcel to one other machine, which collects it at the pickup; once the parcel has left the pad the drone refuses like a carrier",()=>{
  for(const moment of [.5,1.5,2.5]){
    const flight=courier("camp",11);
    const {from,first}=oneOrder(flight),i=droneOf(first);
    const winch=()=>flight.fleet.errands.find(errand=>errand.index===i)?.winch;
    assert.ok(runUntil(flight,120,()=>winch()?.stage==="pickup"&&winch().t>=moment),"never winched at "+moment);
    const answer=flight.fleet.send("d"+(i+1)+" go recharge"),hover=hoverOver(flight.space,from.set);
    const collected=[];
    assert.ok(runUntil(flight,240,()=>{
      for(const book of flight.books.filter(book=>book.type==="pickup"&&!collected.includes(book))){
        collected.push(book);
        const at=flight.poses[droneOf(book.vehicle)];
        assert.ok(flat(at,hover)<.5&&Math.abs(at.y-hover.y)<.5,moment+": "+book.vehicle+" collected "+flat(at,hover).toFixed(1)+" from the pickup");
      }
      return flight.ledger.totals().delivered===1;
    }),moment+": never delivered");
    assert.equal(collected.length,1,moment+": collected by "+collected.map(book=>book.vehicle).join(" "));
    const carried=moment>1.6;
    assert.equal(answer===null,!carried,moment+" answered "+answer);
    assert.equal(collected[0].vehicle===first,carried,moment+": collected by "+collected[0].vehicle);
    assert.equal(flight.books.find(book=>book.type==="delivered").vehicle,carried?first:collected[0].vehicle);
  }
});

const openVisits=flight=>flight.ledger.orders(Infinity).filter(order=>order.kind==="visit"&&["waiting","assigned"].includes(order.status));
const firstOrderId=flight=>flight.books.find(book=>book.type==="order")?.id??null;

test("a drone sent by name to a pickup holds there six seconds and goes back to the survey, and the order from that pickup is delivered",()=>{
  const flight=courier("camp",11);
  flight.fleet.send("survey");
  flight.run(2);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  assert.equal(flight.fleet.sendTo([1],from.x,from.z,from.name),null);
  const id=firstOrderId(flight);
  assert.ok(id,"the typed visit booked no order");
  assert.deepEqual(flight.books.filter(book=>book.id===id).map(book=>[book.type,book.vehicle??null]),[["order",null],["assigned","D2"]]);
  flight.fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:600});
  assert.ok(runUntil(flight,120,()=>flight.books.some(book=>book.type==="arrived"&&book.id===id)),"D2 never arrived");
  const arrivedAt=flight.fleet.clock;
  assert.ok(runUntil(flight,10,()=>!flight.fleet.errands.some(errand=>errand.index===1&&errand.id===id)),"D2 stayed on the visit");
  assert.ok(Math.abs(flight.fleet.clock-arrivedAt-6)<.05,"held "+(flight.fleet.clock-arrivedAt).toFixed(2)+" s");
  assert.equal(flight.events.find(event=>event.event==="finished"&&event.id===id)?.then,"survey");
  assert.ok(runUntil(flight,240,()=>flight.ledger.totals().delivered===1),"the order from the pickup D2 was sent to was never delivered");
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.problems,[]);
});

test("the errands list says what each job is, a delivery, a click, a typed visit, home or hold, and books only the visits",()=>{
  const flight=courier("camp",11);
  flight.fleet.send("survey");
  flight.run(2);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  flight.fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:600});
  const courierDrone=droneOf(clickedBy(flight,"A1"));
  const [typed,home,hold]=[0,1,2,3,4,5].filter(i=>i!==courierDrone);
  assert.equal(flight.fleet.sendTo([typed],flight.space.home.x+14,flight.space.home.z+9,"the depot"),null);
  assert.equal(flight.fleet.send("d"+(home+1)+" home"),null);
  assert.equal(flight.fleet.send("d"+(hold+1)+" hold"),null);
  assert.equal(flight.fleet.errand(flight.space.home.x-20,flight.space.home.z+15,"the far field"),null);
  const jobs=Object.fromEntries(flight.fleet.errands.map(errand=>[errand.index,[errand.kind,errand.id]]));
  const visits=flight.books.filter(book=>book.type==="order"&&book.kind==="visit").map(book=>book.id);
  assert.deepEqual(jobs[courierDrone],["deliver","A1"]);
  assert.deepEqual(jobs[typed],["typed",visits[0]]);
  assert.deepEqual(jobs[home],["home",null]);
  assert.deepEqual(jobs[hold],["hold",null]);
  assert.deepEqual(flight.fleet.errands.filter(errand=>errand.label==="the far field").map(errand=>[errand.kind,errand.id]),[["click",visits[1]]]);
  assert.equal(visits.length,2);
  assert.deepEqual(flight.refused,[]);
});

test("a click leaves a drone's typed visit alone and goes to another machine, and a second typed visit for that drone replaces the first, booked cancelled",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const flight=courier("camp",11);
  assert.equal(flight.fleet.sendTo([1],40,4.7,"the far east field"),null);
  const first=firstOrderId(flight);
  assert.ok(first,"the typed visit booked no order");
  flight.run(2);
  const near=flight.poses[1];
  assert.equal(flight.fleet.errand(near.x+2,near.z,"beside D2"),null);
  const click=lastOrderId(flight);
  assert.ok(clickedBy(flight,click)&&clickedBy(flight,click)!=="D2","the click went to "+clickedBy(flight,click));
  assert.equal(flight.fleet.errands.find(errand=>errand.index===1)?.id,first);
  assert.equal(flight.ledger.orders(10).find(order=>order.id===first).status,"assigned");
  assert.equal(flight.fleet.sendTo([1],-40,4.7,"the far west field"),null);
  const second=lastOrderId(flight),closed=flight.ledger.orders(10).find(order=>order.id===first);
  assert.deepEqual([closed.status,closed.reason],["cancelled","by the command: D2 to the far west field"]);
  const row=flight.events.find(event=>event.event==="cancelled"&&event.id===first);
  assert.equal(describeEvent(row),"Called off · the far east field · by the command: D2 to the far west field");
  assert.equal(flight.fleet.errands.find(errand=>errand.index===1)?.id,second);
  assert.ok(runUntil(flight,60,()=>flight.books.some(book=>book.type==="arrived"&&book.id===second)),"the second place was never reached");
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.problems,[]);
});

test("a drone sent home or told to hold keeps that job until it must charge, and the job is never handed to another drone",()=>{
  for(const words of ["home","hold"]){
    const flight=courier("camp",11,{levels:[100,100,25,100,100,100]});
    flight.fleet.send("survey");
    flight.run(2);
    assert.equal(flight.fleet.send("d3 "+words),null,words);
    const label=words==="home"?"Home":"Holding",marked=flight.events.length;
    assert.ok(runUntil(flight,900,()=>flight.events.slice(marked).some(event=>event.event==="charge"&&event.drone===3)),words+": D3 never went to charge");
    assert.deepEqual(flight.events.filter(event=>event.event==="dispatch"&&event.command===label).map(event=>event.drone),[3],words);
    assert.deepEqual(flight.fleet.errands.filter(errand=>errand.label===label),[],words+" was passed to another drone");
    assert.deepEqual(flight.books.filter(book=>book.type==="order"),[],words);
  }
});

test("survey, home or go for the whole fleet closes every visit that is waiting or flying in the same tick, with the command as the reason, and ends one being held",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const words={survey:"Survey",home:"Home",go:"the station"},after={survey:"survey",home:"home",go:"place"};
  for(const command of ["survey","home","go"]){
    const flight=courier("camp",11);
    const {home}=flight.space;
    flight.fleet.send("survey");
    flight.run(2);
    const here=flight.poses[0];
    assert.equal(flight.fleet.sendTo([0],here.x+.5,here.z,"right here"),null);
    const held=firstOrderId(flight);
    assert.ok(held,command+": the typed visit booked no order");
    [[-20,-15],[-20,15],[20,-15],[5,25],[-5,-22]].forEach(([dx,dz],k)=>assert.equal(flight.fleet.sendTo([k+1],home.x+dx,home.z+dz,"post "+(k+2)),null));
    assert.ok(runUntil(flight,20,()=>flight.books.some(book=>book.type==="arrived"&&book.id===held)),"D1 never reached its spot");
    assert.equal(flight.fleet.errand(home.x+14,home.z+9,"the depot"),null);
    const waiting=lastOrderId(flight);
    assert.ok(flight.events.some(event=>event.event==="waiting"&&event.id===waiting),"the click did not wait");
    const marked=flight.events.length;
    assert.equal(command==="go"?flight.fleet.go(home.x-10,home.z+6,"the station"):flight.fleet.send(command),null);
    assert.deepEqual(openVisits(flight),[],command);
    assert.deepEqual(flight.refused,[],command);
    const cancelled=flight.ledger.orders(20).filter(order=>order.kind==="visit"&&order.status==="cancelled");
    assert.equal(cancelled.length,6,command);
    for(const order of cancelled)assert.equal(order.reason,"by the command: "+words[command]);
    const rows=flight.events.slice(marked);
    assert.deepEqual(rows.filter(row=>row.event==="cancelled").map(row=>row.id).sort(),cancelled.map(order=>order.id).sort());
    assert.equal(describeEvent(rows.find(row=>row.event==="cancelled"&&row.id===waiting)),"Called off · the depot · by the command: "+words[command]);
    const done=rows.find(row=>row.event==="finished"&&row.id===held);
    assert.equal(done?.then,after[command],command);
    assert.deepEqual(flight.fleet.errands.filter(errand=>["click","typed"].includes(errand.kind)),[]);
    flight.run(30);
    assert.equal(flight.ledger.totals().open,0,command);
  }
});

test("survey, go or home for the whole fleet while a drone carries a parcel says it sets the parcel down first, it is delivered, and after a home order it comes home",()=>{
  for(const command of ["survey","go","home"]){
    const flight=courier("camp",11),homes=flight.poses.map(({x,y,z})=>({x,y,z}));
    const {to,first}=oneOrder(flight),i=droneOf(first),{home}=flight.space;
    assert.ok(runUntil(flight,120,()=>flight.books.some(book=>book.type==="pickup")),"never collected");
    flight.run(1);
    const answer=command==="go"?flight.fleet.go(home.x-10,home.z+6,"the station"):flight.fleet.send(command);
    assert.match(answer??"",new RegExp("^"+first+" is carrying the food bag to "+to.name+" and will set it down first, in about \\d+ s\\.$"),command);
    assert.ok(runUntil(flight,240,()=>flight.ledger.totals().delivered===1),command+": never delivered");
    assert.equal(flight.books.find(book=>book.type==="delivered").vehicle,first,command);
    if(command==="home")assert.ok(runUntil(flight,120,()=>obeyed.home(flight,i,homes)),"the carrier stayed at the drop after the fleet went home");
    assert.deepEqual(flight.refused,[],command);
  }
});

test("when a visit ends the drone is given the fleet's standing work at once, and the Flight Record says which",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const words={survey:", back to survey",place:", rejoining the fleet at the station",home:", heading home with the fleet",held:", holding with the fleet",none:", holding with the fleet"};
  for(const state of Object.keys(words)){
    const flight=courier("camp",11),{home}=flight.space,homes=flight.poses.map(({x,y,z})=>({x,y,z}));
    if(state==="survey"){flight.fleet.send("survey");flight.run(20);}
    if(state==="place"){flight.fleet.go(home.x-10,home.z+6,"the station");flight.run(40);}
    if(state==="home"){flight.fleet.send("survey");flight.run(10);flight.fleet.send("home");flight.run(40);}
    if(state==="held"){flight.fleet.send("survey");flight.run(10);flight.fleet.send("stop");flight.run(2);}
    assert.equal(flight.fleet.errand(home.x+14,home.z+9,"the depot"),null,state);
    const id=lastOrderId(flight),i=droneOf(clickedBy(flight,id));
    const ended=()=>flight.events.find(event=>event.event==="finished"&&event.command==="the depot");
    assert.ok(runUntil(flight,120,()=>ended()),state+": the visit never ended");
    assert.equal(describeEvent(ended()),"D"+(i+1)+" done at the depot"+words[state]);
    const at={...flight.poses[i]};
    flight.run(.25);
    if(state==="held"||state==="none"){
      flight.run(30);
      assert.ok(flat(flight.poses[i],at)<.01,state+": a drone with nothing to do moved");
      continue;
    }
    assert.ok(flat(flight.fleet.targets[i]??at,at)>1,state+": the drone was given nothing to do");
    assert.ok(runUntil(flight,20,()=>flat(flight.poses[i],at)>1),state+": the drone did not set off");
    if(state==="home")assert.ok(runUntil(flight,60,()=>flat(flight.poses[i],homes[i])<.3),"the drone did not go home");
    assert.deepEqual(flight.refused,[],state);
  }
});

test("a waiting click taken later beside another drone's place says where it was asked for",()=>{
  const flight=courier("camp",11);
  const {home}=flight.space;
  [[-20,-15],[-20,15],[20,-15],[5,25],[-5,-22],[24,3]].forEach(([dx,dz],i)=>assert.equal(flight.fleet.sendTo([i],home.x+dx,home.z+dz,"post "+(i+1)),null));
  const target={x:home.x+15,z:home.z+10};
  assert.equal(flight.fleet.errand(target.x,target.z,"the target"),null);
  const id=lastOrderId(flight);
  assert.ok(flight.events.some(event=>event.event==="waiting"&&event.id===id),"the click did not wait");
  assert.equal(flight.fleet.sendTo([0],target.x+.5,target.z,"beside the target"),null);
  assert.equal(flight.fleet.send("d2 back to survey"),null);
  assert.ok(runUntil(flight,5,()=>clickedBy(flight,id)),"the waiting click was never taken");
  const sent=flight.events.find(event=>event.event==="dispatch"&&event.id===id);
  assert.ok(flat({x:sent.to[0],z:sent.to[2]},target)>=1,"the click was not moved off the other drone's place");
  assert.ok(sent.requested&&flat({x:sent.requested[0],z:sent.requested[2]},target)<.01,"the dispatch row does not say where the click was");
});

test("a drone on its way to a charger or charging is offered a click only once it has charged enough to leave by itself, and says why when passed over",()=>{
  const flight=courier("camp",11,{levels:[100,100,100,100,100,30]});
  flight.fleet.send("survey");
  const six=()=>flight.energy.snapshot(flight.poses).drones[5];
  for(const stage of ["to charger","charging"]){
    assert.ok(runUntil(flight,120,()=>six()===stage),"D6 never reached "+stage);
    const p=flight.poses[5];
    assert.equal(flight.fleet.errand(p.x+2,p.z+1.5,"beside D6 "+stage),null);
    const sent=flight.events.find(event=>event.event==="dispatch"&&event.id===lastOrderId(flight));
    assert.ok(sent&&sent.vehicle!=="D6",stage+": the click took "+sent?.vehicle);
    const passed=sent.nearer.find(entry=>entry.vehicle==="D6");
    assert.ok(!passed||/^charging, \d+%$/.test(passed.why),stage+": "+passed?.why);
    assert.equal(six(),stage);
  }
  assert.ok(runUntil(flight,120,()=>six()==="charged"),"D6 never finished charging");
  const q=flight.poses[5];
  assert.equal(flight.fleet.errand(q.x-2,q.z-1.5,"beside D6 charged"),null);
  assert.equal(clickedBy(flight,lastOrderId(flight)),"D6");
  assert.deepEqual(flight.refused,[]);
});

test("the six-second hold is counted in seconds of world time at any tick length",()=>{
  for(const dt of [.25,1/60]){
    const flight=courier("camp",11);
    assert.equal(flight.fleet.errand(20.23,19.39,"the south east field"),null);
    const id=lastOrderId(flight);
    let arrivedAt=null,endedAt=null;
    for(let n=0;n<240/dt&&endedAt===null;n++){
      flight.fleet.tick(dt);
      if(arrivedAt===null&&flight.books.some(book=>book.type==="arrived"&&book.id===id))arrivedAt=flight.fleet.clock;
      if(arrivedAt!==null&&flight.events.some(event=>event.event==="finished"&&event.command==="the south east field"))endedAt=flight.fleet.clock;
    }
    assert.ok(arrivedAt!==null&&endedAt!==null,"no arrival or end at ticks of "+dt);
    assert.ok(endedAt-arrivedAt>=6-1e-9&&endedAt-arrivedAt<=6+dt+1e-9,"held "+(endedAt-arrivedAt).toFixed(2)+" s at ticks of "+dt);
  }
});

function forceCharge(flight,i){
  const due=flight.energy.due;
  let forced=false;
  flight.energy.due=(poses,dt,keep)=>{
    const result=due(poses,dt,keep);
    if(forced||!result.checked)return result;
    forced=true;
    return {...result,leave:[...result.leave,flight.energy.request(i,poses[i])]};
  };
  return ()=>forced;
}

test("a drone that must charge after reaching a clicked place finishes the visit there and nobody is sent in its place",()=>{
  const flight=courier("camp",11);
  assert.equal(flight.fleet.errand(20.23,19.39,"the south east field"),null);
  const id=lastOrderId(flight),i=droneOf(clickedBy(flight,id));
  assert.ok(runUntil(flight,60,()=>flight.books.some(book=>book.type==="arrived"&&book.id===id)),"never arrived");
  const forced=forceCharge(flight,i);
  flight.run(1);
  assert.ok(forced()&&flight.events.some(event=>event.event==="charge"&&event.drone===i+1),"the drone was not sent to charge");
  assert.equal(flight.events.filter(event=>event.event==="dispatch"&&event.id===id).length,1,"the visit was handed on");
  assert.equal(flight.ledger.orders(5).find(order=>order.id===id).status,"arrived");
  assert.ok(flight.events.some(event=>event.event==="finished"&&event.command==="the south east field"));
  assert.deepEqual(flight.refused,[]);
});

test("a drone that must charge on its way to a place it was sent by name calls the visit off, booked cancelled, and nobody is sent in its place",()=>{
  const flight=courier("camp",11);
  assert.equal(flight.fleet.sendTo([2],40,4.7,"the far east field"),null);
  const id=firstOrderId(flight);
  assert.ok(id,"the typed visit booked no order");
  flight.run(1);
  const forced=forceCharge(flight,2);
  flight.run(1);
  assert.ok(forced()&&flight.events.some(event=>event.event==="charge"&&event.drone===3),"D3 was not sent to charge");
  assert.equal(flight.events.filter(event=>event.event==="dispatch"&&event.command==="the far east field").length,1,"the visit was handed on");
  const order=flight.ledger.orders(5).find(order=>order.id===id);
  assert.deepEqual([order.status,order.reason],["cancelled","D3 had to charge"]);
  assert.deepEqual(flight.refused,[]);
});

test("a click that waits for a machine is replaced by the next click and booked cancelled",()=>{
  const flight=courier("camp",11,{levels:[12.5,12.5,12.5,12.5,12.5,12.5]});
  const {home}=flight.space;
  assert.equal(flight.fleet.errand(home.x+20,home.z,"the far field"),null);
  const first=lastOrderId(flight);
  assert.ok(flight.events.some(event=>event.event==="waiting"&&event.id===first),"the click did not wait");
  assert.equal(flight.fleet.errand(home.x-20,home.z,"the other field"),null);
  const order=flight.ledger.orders(5).find(order=>order.id===first);
  assert.deepEqual([order.status,order.reason],["cancelled","Replaced by a later click"]);
  assert.ok(flight.events.some(event=>event.event==="superseded"&&event.command==="the far field"&&event.drone===null),"no row says the waiting click was replaced");
  assert.equal(openVisits(flight).length,1);
  assert.deepEqual(flight.refused,[]);
});

test("a click that arrives and is replaced during its hold is finished there, not cancelled",()=>{
  const flight=courier("camp",11);
  assert.equal(flight.fleet.errand(20.23,19.39,"the south east field"),null);
  const first=lastOrderId(flight);
  assert.ok(runUntil(flight,60,()=>flight.books.some(book=>book.type==="arrived"&&book.id===first)),"never arrived");
  flight.run(2);
  assert.equal(flight.fleet.errand(-20.23,19.39,"the south west field"),null);
  assert.ok(flight.events.some(event=>event.event==="finished"&&event.command==="the south east field"));
  assert.ok(!flight.events.some(event=>event.event==="superseded"&&event.command==="the south east field"));
  assert.equal(flight.ledger.orders(5).find(order=>order.id===first).status,"arrived");
  assert.deepEqual(flight.refused,[]);
});

test("a click no machine can take still stops the drone that was flying the click it replaced",()=>{
  const flight=courier("camp",11,{levels:[14.5,12.5,12.5,12.5,12.5,12.5]});
  const old={x:8,z:4.7};
  assert.equal(flight.fleet.errand(old.x,old.z,"the near field"),null);
  const first=lastOrderId(flight);
  assert.equal(clickedBy(flight,first),"D1");
  flight.run(1);
  assert.equal(flight.fleet.errand(45,4.7,"the far field"),null);
  assert.ok(flight.events.some(event=>event.event==="waiting"&&event.id===lastOrderId(flight)),"the far click was taken");
  let closest=Infinity;
  for(let n=0;n<20*60;n++){flight.run(1/60);closest=Math.min(closest,flat(flight.poses[0],old));}
  assert.ok(closest>1,"D1 still flew to the replaced click, "+closest.toFixed(2)+" away");
  assert.deepEqual(flight.refused,[]);
});

test("for a click, a machine nearer in a straight line but slower by its route is priced and beaten by a farther one that arrives sooner",()=>{
  const near=machine("D1",{x:10,seconds:30,energy:1}),far=machine("D2",{x:20,seconds:5,energy:1});
  assert.equal(chooseVehicle([near,far],{id:"O1",kind:"click",to:{x:0,y:2,z:0},payload:0}).vehicle.id,"D2");
});

function unaccountedVisits(flight){
  const held=new Set(flight.fleet.errands.map(errand=>errand.id).filter(Boolean));
  const latest=new Map(flight.events.filter(event=>event.id&&["waiting","dispatch","cancelled","superseded"].includes(event.event)).map(event=>[event.id,event.event]));
  return openVisits(flight).filter(order=>order.status==="assigned"?!held.has(order.id):latest.get(order.id)!=="waiting");
}

test("after any command every visit is flown, waiting for a machine, finished or called off with the command named, in the same tick",()=>{
  const depot=flight=>[flight.space.home.x+14,flight.space.home.z+9];
  const commands=[
    ["survey",flight=>flight.fleet.send("survey"),"Survey",true],
    ["home",flight=>flight.fleet.send("home"),"Home",true],
    ["go",flight=>flight.fleet.go(flight.space.home.x-10,flight.space.home.z+6,"the station"),"the station",true],
    ["stop",flight=>flight.fleet.send("stop"),null,false],
    ["resume",flight=>{flight.fleet.send("stop");return flight.fleet.send("resume");},null,false],
    ["d1 back to survey",flight=>flight.fleet.send("d1 back to survey"),"D1 back to survey",false],
    ["d1 go recharge",flight=>flight.fleet.send("d1 go recharge"),"D1 to charge",false],
    ["d1 home",flight=>flight.fleet.send("d1 home"),"D1 to Home",false],
    ["d1 hold",flight=>flight.fleet.send("d1 hold"),"D1 to Holding",false],
    ["d1 and d2 to the depot",flight=>flight.fleet.sendTo([0,1],...depot(flight),"the depot"),"D1 to the depot",false],
    ["d2 go recharge",flight=>flight.fleet.send("d2 go recharge"),null,false]
  ];
  for(const [name,command,flyingReason,clickCalledOff] of commands){
    const flight=courier("camp",11),{home}=flight.space;
    flight.fleet.send("survey");
    flight.run(2);
    const here=flight.poses[1];
    assert.equal(flight.fleet.sendTo([0],40,4.7,"the far east field"),null);
    assert.equal(flight.fleet.sendTo([1],here.x+.5,here.z,"beside D2"),null);
    const [flying,reached]=flight.books.filter(book=>book.type==="order").map(book=>book.id);
    assert.ok(flying&&reached,name+": the typed visits booked no orders");
    assert.ok(runUntil(flight,20,()=>flight.books.some(book=>book.type==="arrived"&&book.id===reached)),name+": D2 never reached its spot");
    assert.equal(flight.fleet.errand(home.x-20,home.z+15,"the far field"),null);
    const clicked=lastOrderId(flight),marked=flight.events.length;
    assert.equal(command(flight),null,name);
    assert.deepEqual(unaccountedVisits(flight),[],name);
    assert.deepEqual(flight.refused,[],name);
    const status=id=>flight.ledger.orders(10).find(order=>order.id===id);
    assert.deepEqual([status(flying).status,status(flying).reason??null],flyingReason?["cancelled","by the command: "+flyingReason]:["assigned",null],name);
    assert.equal(status(clicked).status==="cancelled",clickCalledOff,name);
    assert.equal(status(reached).status,"arrived",name);
    const reachedEnded=flight.events.slice(marked).some(event=>event.event==="finished"&&event.id===reached);
    assert.equal(reachedEnded,!flight.fleet.errands.some(errand=>errand.id===reached),name+": D2's visit ended without a row, or a row without ending");
    flight.run(30);
    assert.deepEqual(unaccountedVisits(flight),[],name+" after 30 s");
    assert.deepEqual(flight.refused,[],name+" after 30 s");
  }
});

test("a send to several drones where one cannot go changes nothing, books nothing and says which drone",()=>{
  const flight=courier("camp",11,{levels:[100,100,100,100,100,13]});
  flight.fleet.send("survey");
  flight.run(2);
  const marked=flight.events.length;
  assert.match(flight.fleet.sendTo([0,5],45,-40,"the far corner")??"",/^D6 is at \d+% and could not reach the far corner/);
  assert.deepEqual(flight.books.filter(book=>book.type==="order"),[]);
  assert.deepEqual(flight.events.slice(marked).filter(event=>event.event==="dispatch"),[]);
  assert.deepEqual(flight.fleet.errands,[]);
});

test("two drones sent by name to one place stand apart, and the second one's dispatch and order say where it was asked to go and where it flies",()=>{
  const flight=courier("camp",11),{home}=flight.space;
  const asked={x:home.x+14,z:home.z+9};
  assert.equal(flight.fleet.sendTo([0,1],asked.x,asked.z,"the depot"),null);
  const rows=flight.events.filter(event=>event.event==="dispatch"&&event.command==="the depot");
  assert.deepEqual(rows.map(row=>row.drone),[1,2]);
  assert.equal(rows[0].requested,undefined);
  const flown={x:rows[1].to[0],z:rows[1].to[2]};
  assert.ok(flat(flown,asked)>=1,"the second drone was sent onto the first one's spot");
  assert.ok(rows[1].requested&&flat({x:rows[1].requested[0],z:rows[1].requested[2]},asked)<.01,"the dispatch row does not say where the drone was asked to go");
  const order=flight.books.find(book=>book.type==="order"&&book.id===rows[1].id);
  assert.ok(flat(order.to,flown)<.01,"the order is booked where nobody flies");
});

test("stop and resume while a drone carries a parcel answer nothing, and the same drone still delivers it",()=>{
  const flight=courier("camp",11);
  const {first}=oneOrder(flight);
  assert.ok(runUntil(flight,120,()=>flight.books.some(book=>book.type==="pickup")),"never collected");
  assert.equal(flight.fleet.send("stop"),null);
  flight.run(3);
  assert.equal(flight.fleet.send("resume"),null);
  assert.ok(runUntil(flight,240,()=>flight.ledger.totals().delivered===1),"never delivered");
  assert.equal(flight.books.find(book=>book.type==="delivered").vehicle,first);
  assert.deepEqual(flight.refused,[]);
});

test("a drone sent home that must charge before it gets there goes to charge and nobody is sent home in its place",()=>{
  const flight=courier("camp",11);
  flight.fleet.send("survey");
  flight.run(20);
  assert.equal(flight.fleet.send("d3 home"),null);
  flight.run(.5);
  assert.equal(flight.fleet.errands.find(errand=>errand.index===2)?.arrived,false,"D3 was already home");
  const forced=forceCharge(flight,2);
  flight.run(1);
  assert.ok(forced()&&flight.events.some(event=>event.event==="charge"&&event.drone===3),"D3 was not sent to charge");
  assert.deepEqual(flight.events.filter(event=>event.event==="dispatch"&&event.command==="Home").map(event=>event.drone),[3]);
  assert.deepEqual(flight.fleet.errands.filter(errand=>errand.label==="Home"),[]);
});
