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

test("a click the fleet cannot plan a route for says why instead of naming a drone that stays put",()=>{
  const {space,poses}=world("camp",11);
  let hazard=null;
  const guarded=new Proxy(space,{get:(target,key)=>key==="safe"?(x,y,z)=>!(hazard&&Math.hypot(x-hazard.x,y-hazard.y,z-hazard.z)<.05)&&target.safe(x,y,z):target[key]});
  const events=[];
  let said="";
  const fleet=createFleet(guarded,poses,event=>events.push(event),(activity,detail)=>{said=activity+" | "+(detail??"");},{energy:createEnergy(guarded,6)});
  const tick=seconds=>{for(let n=0;n<seconds*60;n++)fleet.tick(1/60);};
  tick(1);
  hazard={x:poses[3].x,y:poses[3].y,z:poses[3].z};
  const answer=fleet.errand(20.23,19.39,"the south east field");
  const taker=events.find(event=>event.event==="dispatch")?.vehicle;
  assert.ok(taker,"nobody was named");
  const start={...poses[droneOf(taker)]};
  tick(5);
  fleet.status();
  const moved=flat(poses[droneOf(taker)],start)>1;
  assert.ok(moved||(typeof answer==="string"&&answer.includes(taker)&&!/ sent/.test(said)),"named "+taker+", which moved "+flat(poses[droneOf(taker)],start).toFixed(2)+"; answer "+answer+"; status "+said);
  hazard=null;
  tick(40);
  assert.ok(events.some(event=>event.event==="arrived"&&event.command==="the south east field"),"the drone never went once the way was clear");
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
  for(const low of ["D5","D6"])if(low in why)assert.equal(why[low],"short of charge");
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
