import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite} from "../../scripts/city_layer.js";
import {expedition,regions,airspace,packagesFor,formation,createFleet,motionOf,destination} from "../../scripts/flight.js";
import {placeChargers,createEnergy,dry,CHARGING,policy} from "../../scripts/energy.js";
import {placeDeliveryPoints,hoverOver,createOrderStream,createStandardStream,parcelKinds} from "../../scripts/delivery.js";
import {chooseVehicle,bid,bidRow} from "../../scripts/dispatch.js";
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
  const {site,space,poses:formed}=world(kind,seed),poses=formed.slice(0,options.drones??formed.length);
  const ledger=createLedger({vehicles:poses.map((_,i)=>({id:"D"+(i+1),kind:"drone"})),store:memoryStore(),now:()=>0,place:kind});
  const books=[],refused=[],events=[],problems=[];
  const energy=createEnergy(space,poses.length,options.levels?{levels:options.levels}:{});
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
  const flight=courier("camp",11),trips=[];
  flight.fleet.onTrip(report=>trips.push(report));
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  assert.equal(flight.fleet.deliver({id:"T1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:200}),null);
  flight.run(90);
  assert.deepEqual(trips.map(trip=>[trip.outcome,trip.job.offer,trip.job.placed]),[["delivered",1,null]]);
  assert.deepEqual(flight.refused,[]);
  assert.deepEqual(flight.books.map(book=>book.type),["order","assigned","pickup","delivered"]);
  const [order,assigned,pickup,delivered]=flight.books;
  assert.deepEqual(order.to,{name:to.name,x:Math.round(to.x*1000)/1000,z:Math.round(to.z*1000)/1000});
  assert.ok(assigned.bid.value>0&&assigned.bid.features.seconds>0);
  assert.ok(pickup.at>assigned.at&&delivered.at>pickup.at);
  assert.ok(delivered.distance>0&&delivered.energy>0);
  assert.ok(Math.abs(delivered.wh-delivered.energy/100*flight.energy.batteryWh)<.002,"delivered "+delivered.wh+" Wh");
  assert.ok(Math.abs(assigned.wh-assigned.bid.features.energy/100*flight.energy.batteryWh)<.002,"assigned "+assigned.wh+" Wh");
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

function surface(id,kind,{x,z,speed,payload,cost,charge,busy=false,rangeKm=10,whPerKm}){
  const asked=[];
  return {id,kind,air:kind==="drone",speed,payload,range:5000,rangeKm,whPerKm,charge,busy,asked,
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

const todaysAssigned=[["S1","D6",16.802],["S2","D4",18.422],["S3","D1",16.2],["S4","D2",18.192],["S5","D6",16.088],["S6","D5",15.941],["S7","D2",14.325]];
const todaysBids=[["D6",[["D6",16.802],["D2",19.435],["D1",20.108],["D3",20.475],["D5",20.762],["D4",23.195]]],["D4",[["D4",18.422],["D5",20],["D3",18.832],["D6",19.354],["D1",21.436],["D2",23.932]]],["D1",[["D1",16.2],["D2",18.812],["D4",19.797],["D3",20.552],["D6",21.422],["D5",23.189]]],["D2",[["D2",18.192],["D4",18.706],["D3",19.111],["D6",19.568],["D5",22.052],["D1",20.7]]],["D6",[["D6",16.088],["D5",18.604],["D2",19.52],["D1",19.635],["D3",20.51],["D4",22.178]]],["D5",[["D2",16.452],["D5",15.941],["D6",19.68],["D4",19.622],["D1",19.749],["D3",21.529]]],["D2",[["D2",14.325],["D5",19.177],["D4",17.604],["D1",19.576],["D6",21.64],["D3",24.903]]]];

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
  assert.deepEqual(flight.fleet.join(rover,kerbAt),{accepted:true});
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

test("an order whose drone is stopped before it reaches the pickup stays with that drone through the Stop, and the same drone delivers it after Resume",()=>{
  const flight=courier("camp",11);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  flight.fleet.deliver({id:"H1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:600});
  const first=flight.books.find(book=>book.type==="assigned").vehicle;
  flight.fleet.stop();
  flight.run(400);
  assert.deepEqual(flight.books.filter(book=>book.id==="H1").map(book=>book.type),["order","assigned"]);
  assert.equal(flight.fleet.send("resume"),null);
  for(let n=0;n<400&&!flight.ledger.totals().delivered;n++)flight.run(1);
  assert.equal(flight.ledger.totals().delivered,1,"the held order was never delivered");
  assert.deepEqual(flight.books.filter(book=>book.type==="assigned").map(book=>book.vehicle),[first]);
  assert.equal(flight.events.some(event=>event.event==="released"),false);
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
  const sentToCharge=drone=>events.some(event=>event.at>stoppedAt&&event.event==="charge"&&event.drone===drone);
  for(let n=0;n<2*60*60*60&&!sentToCharge(4)&&lowest>12;n++){
    fleet.tick(1/60);
    for(let i=0;i<6;i++)lowest=Math.min(lowest,energy.charge(i));
  }
  const after=events.filter(event=>event.at>stoppedAt);
  assert.ok(lowest>12,"a held drone fell to "+lowest.toFixed(1)+"%");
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

function closingSpeed(flight,i,place){
  let gap=flat(flight.poses[i],place);
  return ()=>{
    const now=flat(flight.poses[i],place),speed=(gap-now)*60;
    gap=now;
    return speed;
  };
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
  const first=lastOrderId(flight),taker=clickedBy(flight,first),old={x:40,z:4.7},closing=closingSpeed(flight,droneOf(taker),old);
  assert.ok(runUntil(flight,30,()=>closing()>motionOf(flight.space).cruise/2),"the first drone never headed for the old place at half its cruise");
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

test("a drone flying away from a new click is quoted the time it takes to stop, turn back and get there, and arrives about then",()=>{
  const flight=courier("camp",11,{drones:1});
  assert.equal(flight.fleet.errand(40,4.7,"the far east field"),null);
  const closing=closingSpeed(flight,0,{x:40,z:4.7});
  assert.ok(runUntil(flight,30,()=>closing()>motionOf(flight.space).cruise/2),"the drone never headed east at half its cruise");
  assert.equal(flight.fleet.errand(-40,4.7,"the far west field"),null);
  const id=lastOrderId(flight),quoted=flight.books.find(book=>book.type==="assigned"&&book.id===id).bid.features.seconds,at=flight.fleet.clock;
  assert.ok(runUntil(flight,120,()=>flight.books.some(book=>book.type==="arrived"&&book.id===id)),"never arrived");
  const took=flight.fleet.clock-at;
  assert.ok(Math.abs(took-quoted)<=2,"quoted "+quoted.toFixed(1)+" s, took "+took.toFixed(1)+" s");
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
  held.fleet.send(held.books.find(book=>book.type==="assigned").vehicle+" hold");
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
  return {id,kind:"drone",air:true,speed:5,payload:2.5,range:5000,rangeKm:5,charge:80,busy,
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

test("an order no drone can fly in a storm waits with a row saying it is too windy, stays open, and is delivered once the wind falls",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  let weather={temperature:5,windSpeed:16,windGust:25,windToward:[1,0]};
  const flight=courier("camp",11,{air:()=>weather});
  flight.fleet.send("survey");
  flight.run(2);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  flight.fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:3600});
  const waited=flight.events.find(event=>event.event==="waiting"&&event.id==="A1");
  assert.ok(waited,"no row says the order is waiting");
  assert.match(describeEvent(waited)??"",/^Food bag to .+ waits · Too windy: .+ m\/s .+ the drone is rated for$/);
  flight.run(120);
  assert.equal(flight.fleet.openDeliveries,1);
  assert.ok(!flight.books.some(book=>["assigned","cancelled","failed"].includes(book.type)),"the order went out or was closed in the storm");
  weather={temperature:5,windSpeed:2,windGust:3,windToward:[1,0]};
  assert.ok(runUntil(flight,600,()=>flight.ledger.totals().delivered===1),"the order was not delivered after the wind fell");
});

test("an order says it is too windy only when no reachable machine has a finite price, and names the shortfall when one does",()=>{
  const order={kind:"deliver",from:{x:10,y:0,z:0},to:{x:20,y:0,z:0},payload:1};
  const quoting=(id,energy,spare)=>({id,kind:"drone",payload:2,busy:false,charge:50,pose:()=>({x:0,y:10,z:0}),routeTo:()=>({length:10,seconds:5,climb:0,energy,spare})});
  assert.equal(chooseVehicle([quoting("D1",Infinity,20),quoting("D2",Infinity,20)],order).reason,"Too windy to fly there now");
  assert.match(chooseVehicle([quoting("D1",Infinity,20),quoting("D2",30,20)],order).reason,/^Waiting for charge: the best placed drone, D2 at 50%, is /);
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

test("the dispatch row carries the offer's own quote leg by leg: metres to the pickup and to the drop, metres climbed and crossings, and the legs add up to the route",()=>{
  const flight=courier("camp",11);
  oneOrder(flight);
  const delivery=flight.events.find(event=>event.event==="dispatch"&&event.id==="A1");
  assert.ok(delivery.quote.pickup>0&&delivery.quote.drop>0,"a leg is missing");
  assert.ok(Math.abs(delivery.quote.pickup+delivery.quote.drop-delivery.route)<=0.001+1e-9,"the legs add up to "+(delivery.quote.pickup+delivery.quote.drop)+" m, the route is "+delivery.route+" m");
  assert.equal(delivery.quote.climb,delivery.bid.climb);
  assert.equal(delivery.quote.crossings,0);
  const spot=flight.site.points.find(point=>point.role==="drop");
  assert.equal(flight.fleet.errand(spot.x+4,spot.z+4,"a spot"),null);
  const click=flight.events.filter(event=>event.event==="dispatch").at(-1);
  assert.equal(click.command,"a spot");
  assert.equal(click.quote.pickup,null);
  assert.equal(click.quote.drop,click.route);
});

test("a ground machine's dispatch row gives its quoted legs and no crossings, because its quote names none",()=>{
  const flight=guestCourier(),{from,fleet}=flight;
  fleet.join(streetMachine("R1",{x:from.x+60,z:from.z,speed:1000,whPerKm:1e6}),kerbAt);
  fleet.deliver({...flight.heavy("T1"),payload:1.2,tier:"standard"});
  const sent=flight.rows("dispatch").at(-1);
  assert.equal(sent.vehicle,"R1");
  assert.ok(Math.abs(sent.quote.pickup+sent.quote.drop-sent.route)<=0.001+1e-9);
  assert.equal(sent.quote.crossings,null);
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
  const docked=flight.poses[5],charger=flight.site.chargers.reduce((best,c)=>flat(c,docked)<flat(best,docked)?c:best);
  const curve=CHARGING[charger.supply],chargingSeconds=charger.supply==="swap"?CHARGING.swapSeconds:(policy.fullAt-flight.energy.charge(5))/Math.min(curve.fast,curve.slow);
  assert.ok(runUntil(flight,chargingSeconds+1,()=>six()==="charged"),"D6 never finished charging within the "+Math.round(chargingSeconds)+" s its "+charger.supply+" charger needs");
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
  const old={x:8,z:4.7},far={x:45,z:4.7},hover=({x,z},space)=>destination(space,x,z,"").to;
  const rehearsal=courier("camp",11),start=rehearsal.poses[0];
  const needs=point=>{const leg=rehearsal.fleet.vehicles[0].routeTo(hover(point,rehearsal.space),start,{payload:0});return rehearsal.energy.charge(0)-leg.spare;};
  const enoughForTheNearFieldOnly=(needs(old)+needs(far))/2;
  const flight=courier("camp",11,{levels:[enoughForTheNearFieldOnly,policy.reserve,policy.reserve,policy.reserve,policy.reserve,policy.reserve]});
  assert.equal(flight.fleet.errand(old.x,old.z,"the near field"),null);
  const first=lastOrderId(flight);
  assert.equal(clickedBy(flight,first),"D1");
  flight.run(1);
  assert.equal(flight.fleet.errand(far.x,far.z,"the far field"),null);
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

function streetMachine(id,{x,z,speed=2,payload=20,charge=90,accepts=true,whPerKm,carries}){
  const jobs=[];
  let told=null,busy=false;
  return {id,kind:"rover",air:false,speed,payload,range:5000,whPerKm,carries,jobs,
    get busy(){return busy;},
    get charge(){return charge;},
    pose:()=>({x,y:0,z,yaw:0}),
    routeTo:(point,from)=>{const length=Math.hypot(point.x-from.x,point.z-from.z);return {length,seconds:length/speed,climb:0,energy:length*.01,spare:charge-length*.02-12};},
    assign(job,listener){if(!accepts||busy)return false;jobs.push(job);told=listener;busy=true;return true;},
    reach(stage){told.arrived(stage);},
    collect(){told.pickup();},
    deliver(done={distance:42,energy:3.5}){busy=false;told.delivered(done);},
    fail(reason,done){busy=false;told.failed(reason,done);},
    release(done){busy=false;told.released(done);}};
}

const kerbAt=(x,z)=>({x:x+.5,z,d:.5,metres:2});

function guestCourier(){
  const flight=courier("camp",11);
  const from=flight.site.points.find(point=>point.role==="pickup"),to=flight.site.points.find(point=>point.role==="drop");
  const heavy=id=>({id,kind:"deliver",from,to,parcel:parcelKinds[0],payload:6,due:900});
  const rows=type=>flight.events.filter(event=>event.event===type);
  return {...flight,from,to,heavy,rows};
}

test("a rover is handed the order as street points at its kerb stops, books collected and delivered under its own id, and the parcel stands at the pickup until collected and on the drop after",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const flight=guestCourier(),{from,to,fleet}=flight;
  const rover=streetMachine("R1",{x:from.x+1,z:from.z});
  assert.deepEqual(fleet.join(rover,kerbAt),{accepted:true});
  assert.equal(fleet.deliver(flight.heavy("K1")),null);
  assert.deepEqual(rover.jobs,[{id:"K1",kind:"deliver",payload:6,parcel:parcelKinds[0],at:fleet.clock,due:900,offer:1,placed:null,
    from:{name:from.name,x:from.set.x,z:from.set.z,stop:kerbAt(from.set.x,from.set.z)},to:{name:to.name,x:to.set.x,z:to.set.z,stop:kerbAt(to.set.x,to.set.z)}}]);
  assert.equal(describeEvent(flight.rows("dispatch").at(-1)),"R1 sent · Food bag to "+to.name);
  assert.equal(fleet.openDeliveries,1);
  flight.run(1);
  assert.deepEqual(fleet.standing,[{parcel:parcelKinds[0].name,h:parcelKinds[0].h,at:{...from.set},clock:fleet.clock}]);
  rover.reach("pickup");
  rover.collect();
  assert.deepEqual(fleet.standing,[]);
  assert.equal(describeEvent(flight.rows("pickup").at(-1)),"R1 collected · Food bag to "+to.name+" from "+from.name);
  flight.run(2);
  rover.reach("drop");
  rover.deliver();
  assert.deepEqual(fleet.dropped.at(-1),{parcel:parcelKinds[0].name,h:parcelKinds[0].h,at:{...to.set},clock:fleet.clock});
  assert.equal(describeEvent(flight.rows("delivered").at(-1)),"R1 delivered · Food bag to "+to.name+" in 3 s, 42 m, 3.5% charge");
  assert.deepEqual(flight.books.map(book=>[book.type,book.vehicle,book.kerb]),[["order",undefined,undefined],["assigned","R1",undefined],["pickup","R1",2],["delivered","R1",2]]);
  assert.deepEqual([flight.books.at(-1).distance,flight.books.at(-1).energy],[42,3.5]);
  assert.equal(fleet.openDeliveries,0);
  assert.equal(flight.ledger.totals().byKind.rover.delivered,1);
  assert.deepEqual(flight.refused,[]);
});

test("a machine that turns a job down is not booked for it, and the job goes to the next bidder or waits",()=>{
  const flight=guestCourier(),{from,fleet}=flight;
  fleet.join(streetMachine("R1",{x:from.x+1,z:from.z,accepts:false}),kerbAt);
  fleet.deliver(flight.heavy("N1"));
  assert.deepEqual(flight.books.map(book=>book.type),["order"]);
  assert.equal(flight.rows("waiting").at(-1)?.id,"N1");
  const second=streetMachine("R2",{x:from.x+9,z:from.z});
  fleet.join(second,kerbAt);
  fleet.deliver(flight.heavy("N2"));
  assert.deepEqual(flight.books.filter(book=>book.type==="assigned").map(book=>[book.id,book.vehicle]),[["N2","R2"]]);
  assert.deepEqual(second.jobs.map(job=>job.id),["N2"]);
  assert.deepEqual(flight.refused,[]);
});

test("ground machines bid only on deliveries, and a click's card does not list them",()=>{
  const flight=guestCourier(),{fleet}=flight;
  const rover=streetMachine("R1",{x:20,z:19,speed:60});
  fleet.join(rover,kerbAt);
  assert.equal(fleet.errand(20.23,19.39,"the south east field"),null);
  const sent=flight.rows("dispatch").at(-1);
  assert.match(sent.vehicle,/^D\d$/);
  assert.deepEqual(sent.nearer.filter(entry=>entry.vehicle==="R1"),[]);
  assert.deepEqual(rover.jobs,[]);
});

test("a rover bids only when a kerb stop lies within reach of both the pickup and the drop",()=>{
  for(const [kerbs,taker] of [["both","R1"],["pickup only","D"]]){
    const flight=guestCourier(),{from,fleet}=flight;
    const nearPickup=(x,z)=>Math.hypot(x-from.set.x,z-from.set.z)<1?kerbAt(x,z):null;
    fleet.join(streetMachine("R1",{x:from.x+1,z:from.z,speed:40}),kerbs==="both"?kerbAt:nearPickup);
    fleet.deliver({...flight.heavy("L1"),payload:1.2});
    const sent=flight.rows("dispatch").at(-1);
    assert.ok(sent.vehicle.startsWith(taker),kerbs+": "+sent.vehicle);
    if(taker==="D")assert.deepEqual(sent.bids.find(offer=>offer.vehicle==="R1"),{vehicle:"R1",kind:"rover",value:null,reason:"R1 has no way there",cause:"route",seconds:null,energy:null,wh:null,late:null});
  }
});

const thousandth=v=>Math.round(v*1000)/1000;

test("a dispatch row prices every machine it asked with the planner's seconds, energy, watt-hours and lateness, gives the time allowed, and counts the busy and the never asked",()=>{
  const flight=guestCourier(),{from,fleet}=flight;
  fleet.join(streetMachine("R1",{x:from.x+1,z:from.z}),kerbAt);
  const clock=fleet.clock;
  assert.equal(fleet.deliver(flight.heavy("K1")),null);
  const sent=flight.rows("dispatch").at(-1);
  assert.equal(sent.vehicle,"R1");
  assert.equal(sent.rule,"frugal");
  assert.equal(sent.allowed,thousandth(900-clock));
  assert.deepEqual([sent.busy,sent.unseen],[0,0]);
  assert.deepEqual(sent.bids.map(row=>row.vehicle).sort(),["D1","D2","D3","D4","D5","D6","R1"]);
  for(const row of sent.bids.filter(row=>row.kind==="drone"))assert.deepEqual([row.cause,row.value,row.seconds,row.energy,row.wh,row.late],["payload",null,null,null,null,null]);
  const rover=sent.bids.find(row=>row.vehicle==="R1");
  assert.equal(rover.kind,"rover");
  assert.equal(rover.cause,null);
  assert.equal(rover.late,false);
  for(const key of ["value","seconds","energy","wh"])assert.ok(Number.isFinite(rover[key])&&rover[key]===thousandth(rover[key]),key+" is "+rover[key]);
  assert.equal(rover.value,sent.bid.value);
  assert.equal(rover.seconds,sent.bid.seconds);
  assert.equal(rover.wh,sent.wh);
});

test("a standard order taken by a ground machine on time is ground first and asks no drone; a click goes to the soonest and has no time allowed",()=>{
  const flight=guestCourier(),{from,fleet}=flight;
  fleet.join(streetMachine("R1",{x:from.x+1,z:from.z,speed:40}),kerbAt);
  assert.equal(fleet.deliver({...flight.heavy("G1"),payload:1.2,tier:"standard"}),null);
  const ground=flight.rows("dispatch").at(-1);
  assert.deepEqual([ground.vehicle,ground.rule,ground.bids.map(row=>row.vehicle)],["R1","ground first",["R1"]]);
  const late=guestCourier();
  late.fleet.join(streetMachine("R1",{x:late.from.x+1,z:late.from.z,speed:.01}),kerbAt);
  assert.equal(late.fleet.deliver({...late.heavy("G2"),payload:1.2,tier:"standard",due:30}),null);
  const across=late.rows("dispatch").at(-1);
  assert.equal(across.rule,"frugal");
  assert.ok(across.bids.some(row=>row.kind==="drone")&&across.bids.some(row=>row.kind==="rover"));
  const clicked=courier("camp",11);
  const spot=clicked.site.points.find(point=>point.role==="drop").set;
  assert.equal(clicked.fleet.errand(spot.x+3,spot.z+3,"by the mailbox"),null);
  const click=clicked.events.filter(event=>event.event==="dispatch").at(-1);
  assert.deepEqual([click.rule,click.allowed],["soonest",null]);
  assert.equal(click.bids.length+click.busy+click.unseen,6);
});

test("a rover that fails before collecting gives the order back to anyone but itself, and only the machine that ends it is reported",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const flight=guestCourier(),{from,fleet}=flight,closes=[];
  flight.ledger.onClose(report=>closes.push(report));
  const near=streetMachine("R1",{x:from.x+1,z:from.z}),far=streetMachine("R2",{x:from.x+9,z:from.z}),last=streetMachine("R3",{x:from.x+20,z:from.z});
  for(const rover of [near,far])fleet.join(rover,kerbAt);
  fleet.deliver(flight.heavy("F1"));
  near.fail("R1 was blocked for 90 s");
  assert.equal(describeEvent(flight.rows("released").at(-1)),"R1 was blocked for 90 s · Food bag to "+flight.to.name+" offered to another machine");
  far.fail("R2 was blocked for 90 s");
  flight.run(30);
  assert.deepEqual([near.jobs.length,far.jobs.length],[1,1]);
  assert.equal(flight.rows("waiting").at(-1)?.id,"F1");
  fleet.join(last,kerbAt);
  flight.run(10);
  assert.deepEqual(last.jobs.map(job=>job.id),["F1"]);
  last.collect();
  last.deliver();
  assert.deepEqual(flight.books.filter(book=>book.id==="F1").map(book=>book.type+" "+(book.vehicle??"")),["order ","assigned R1","released R1","assigned R2","released R2","assigned R3","pickup R3","delivered R3"]);
  assert.deepEqual(closes.map(report=>[report.id,report.vehicle,report.status]),[["F1","R3","delivered"]]);
  assert.deepEqual(flight.refused,[]);
});

test("a rover that fails after collecting books the failure under its own id and the parcel is not offered again",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const flight=guestCourier(),{from,fleet}=flight;
  const near=streetMachine("R1",{x:from.x+1,z:from.z}),far=streetMachine("R2",{x:from.x+9,z:from.z});
  for(const rover of [near,far])fleet.join(rover,kerbAt);
  fleet.deliver(flight.heavy("G1"));
  near.collect();
  near.fail("R1 was blocked for 90 s");
  flight.run(10);
  assert.deepEqual(far.jobs,[]);
  assert.deepEqual(flight.books.at(-1),{type:"failed",id:"G1",vehicle:"R1",reason:"R1 was blocked for 90 s",at:flight.books.at(-1).at});
  assert.equal(describeEvent(flight.rows("failed").at(-1)),"R1 could not finish · Food bag to "+flight.to.name+" · R1 was blocked for 90 s");
  assert.equal(fleet.openDeliveries,0);
  assert.deepEqual(flight.refused,[]);
});

test("fleet-wide survey and home leave a rover its delivery and the reply says so",()=>{
  const flight=guestCourier(),{from,to,fleet}=flight;
  const rover=streetMachine("R1",{x:from.x+1,z:from.z});
  fleet.join(rover,kerbAt);
  fleet.deliver(flight.heavy("S1"));
  const keeps="R1 keeps its delivery of the food bag to "+to.name+".";
  assert.equal(fleet.send("survey"),keeps);
  assert.equal(fleet.send("home"),keeps);
  assert.equal(fleet.send("stop"),null);
  rover.collect();
  rover.deliver();
  assert.equal(flight.ledger.totals().delivered,1);
  assert.deepEqual(rover.jobs.map(job=>job.id),["S1"]);
});

test("a join the ledger cannot enrol is refused with a reason and the machine gets no work",()=>{
  const {space,poses,site}=world("camp",11);
  const books=[];
  const fleet=createFleet(space,poses,()=>{},()=>{},{energy:createEnergy(space,6),ledger:{record:event=>books.push(event)}});
  const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop");
  const rover=streetMachine("R1",{x:from.x+1,z:from.z});
  assert.deepEqual(fleet.join(rover,kerbAt),{accepted:false,reason:"The ledger did not enrol R1, so it cannot join the fleet"});
  fleet.deliver({id:"E1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:6,due:900});
  assert.deepEqual(rover.jobs,[]);
  assert.deepEqual(books.map(book=>book.type),["order"]);
});

test("a machine that gives no range is refused before the ledger enrols it, so no row carries an unpriced watt-hour figure",()=>{
  const {space,poses,site}=world("camp",11);
  const from=site.points.find(point=>point.role==="pickup"),enrolled=[];
  const fleet=createFleet(space,poses,()=>{},()=>{},{energy:createEnergy(space,6),ledger:{record:()=>({accepted:true}),enrol:vehicle=>{enrolled.push(vehicle.id);return {accepted:true};}}});
  for(const range of [undefined,0,Number.NaN]){
    const unpriced=streetMachine("R1",{x:from.x+1,z:from.z});
    unpriced.range=range;
    assert.deepEqual(fleet.join(unpriced,kerbAt),{accepted:false,reason:"R1 gives no range, so its watt-hours cannot be priced"});
  }
  assert.deepEqual([enrolled,fleet.standardRoom],[[],0]);
  assert.deepEqual(fleet.join(streetMachine("R2",{x:from.x+1,z:from.z}),kerbAt),{accepted:true});
  assert.deepEqual([enrolled,fleet.standardRoom],[["R2"],1]);
});

test("for a delivery each kind puts forward its best machine by the value rule, and among those meeting the due time the fewest watt-hours wins, else the soonest",()=>{
  const quick=surface("D1","drone",{x:0,z:0,speed:8,payload:2.5,cost:3,charge:90});
  const slowDrone=surface("D2","drone",{x:0,z:0,speed:2,payload:2.5,cost:1,charge:90});
  const thrifty=surface("R1","rover",{x:0,z:0,speed:2,payload:20,cost:1,charge:90});
  const thriftier=surface("R2","rover",{x:0,z:0,speed:1.5,payload:20,cost:.9,charge:90});
  const order={id:"Q",kind:"deliver",to:{x:40,y:1,z:0},payload:1,at:0,due:30};
  assert.ok(bid(slowDrone,order).wh<bid(quick,order).wh&&bid(thriftier,order).wh<bid(thrifty,order).wh);
  assert.equal(chooseVehicle([quick,thrifty],order).vehicle.id,"R1");
  assert.equal(chooseVehicle([quick,thrifty],order,"value").vehicle.id,"D1");
  assert.equal(chooseVehicle([quick,thrifty],{...order,due:16}).vehicle.id,"D1");
  assert.equal(chooseVehicle([thrifty,quick],{...order,due:16}).vehicle.id,"D1");
  assert.equal(chooseVehicle([quick,thrifty],{...order,due:20}).vehicle.id,"R1");
  assert.equal(chooseVehicle([quick,thrifty],{...order,due:19.9}).vehicle.id,"D1");
  assert.equal(chooseVehicle([quick,thrifty],{...order,due:5}).vehicle.id,"D1");
  assert.equal(chooseVehicle([quick,thrifty],{...order,due:null}).vehicle.id,"R1");
  assert.equal(chooseVehicle([quick,thrifty],{...order,kind:"click"}).vehicle.id,"D1");
  assert.equal(chooseVehicle([quick,slowDrone],order).vehicle.id,"D1");
  assert.equal(chooseVehicle([quick,slowDrone,thrifty,thriftier],order).vehicle.id,"R1");
  const farThrifty=surface("R3","rover",{x:-100,z:0,speed:2,payload:20,cost:1,charge:90});
  assert.equal(chooseVehicle([quick,farThrifty],{...order,due:null}).vehicle.id,"R3");
});

test("the climb counts once, in the seconds: a drone that climbs but arrives sooner on the same energy is chosen over one that does not climb",()=>{
  const flyer=(id,seconds,climb)=>({id,kind:"drone",air:true,speed:5,payload:2.5,range:5000,rangeKm:10,charge:90,busy:false,
    pose:()=>({x:0,y:2,z:0,yaw:0}),routeTo:()=>({length:60,seconds,climb,energy:1,spare:50}),assign:()=>({recalled:false})});
  const order={id:"C",kind:"deliver",to:{x:40,y:1,z:0},payload:1,at:0,due:100};
  assert.equal(chooseVehicle([flyer("D1",20,30),flyer("D2",21,0)],order).vehicle.id,"D1");
});

test("the chooser names the rule that chose, counts the busy machines, and counts those it never priced because none of them could win",()=>{
  const drones=()=>[0,1,2,3,4,5].map(k=>surface("D"+(k+1),"drone",{x:k*40,z:0,speed:5,payload:2.5,cost:1.1,charge:90,busy:k===1}));
  const order={id:"N",kind:"deliver",to:{x:3,y:2,z:0},payload:0,at:0,due:60};
  const pick=chooseVehicle(drones(),order);
  assert.deepEqual([pick.rule,pick.busy,pick.unseen],["frugal",1,5-pick.bids.length]);
  assert.ok(pick.unseen>0,"the search priced every free drone");
  const click=chooseVehicle(drones(),{...order,kind:"click"});
  assert.deepEqual([click.rule,click.busy,click.unseen],["soonest",1,5-click.bids.length]);
  const typed=chooseVehicle(drones(),{...order,kind:"typed"});
  assert.deepEqual([typed.rule,typed.busy,typed.unseen],["typed weights",1,5-typed.bids.length]);
  const quick=surface("D1","drone",{x:0,z:0,speed:8,payload:2.5,cost:3,charge:90});
  const slow=surface("D2","drone",{x:0,z:0,speed:2,payload:2.5,cost:1,charge:90,busy:true});
  const rover=surface("R1","rover",{x:0,z:0,speed:2,payload:20,cost:1,charge:90});
  const mixed=chooseVehicle([quick,slow,rover],{id:"Q",kind:"deliver",to:{x:40,y:1,z:0},payload:1,at:0,due:30});
  assert.deepEqual([mixed.vehicle.id,mixed.rule,mixed.busy,mixed.unseen,mixed.bids.length],["R1","frugal",1,0,2]);
});

test("a bid row holds the planner's quote, score, watt-hours, lateness and the limit that ruled a machine out, in thousandths as the Flight Record writes them",()=>{
  const quick=surface("D1","drone",{x:0,z:0,speed:7,payload:2.5,cost:3,charge:90});
  const order={id:"Q",kind:"deliver",to:{x:40,y:1,z:0},payload:1,at:0,due:30};
  const priced=bid(quick,order);
  assert.deepEqual(bidRow(priced),{vehicle:"D1",kind:"drone",value:thousandth(priced.value),reason:null,cause:null,
    seconds:thousandth(priced.features.seconds),energy:thousandth(priced.features.energy),wh:thousandth(priced.wh),late:false});
  assert.equal(bidRow(bid(quick,{...order,due:5})).late,true);
  assert.equal(bidRow(bid(quick,{...order,due:null})).late,false);
  assert.deepEqual(bidRow(bid(quick,{...order,payload:6})),{vehicle:"D1",kind:"drone",value:null,reason:"D1 cannot carry 6 kg",cause:"payload",seconds:null,energy:null,wh:null,late:null});
  const flat=surface("D2","drone",{x:0,z:0,speed:7,payload:2.5,cost:3,charge:13});
  const short=bid(flat,order);
  assert.equal(short.cause,"charge");
  assert.deepEqual(bidRow(short),{vehicle:"D2",kind:"drone",value:null,reason:short.reason,cause:"charge",
    seconds:thousandth(short.features.seconds),energy:thousandth(short.features.energy),wh:null,late:false});
});

test("with machines of one kind a delivery is chosen exactly as today, and the value rule still stops pricing once no farther machine could beat the best bid",()=>{
  const drones=()=>[0,1,2,3,4,5].map(k=>surface("D"+(k+1),"drone",{x:k*40,z:0,speed:5,payload:2.5,cost:1.1,charge:90}));
  const order={id:"N",kind:"deliver",to:{x:3,y:2,z:0},payload:0,at:0,due:60};
  const today=chooseVehicle(drones(),order,"value"),fleet=drones(),frugal=chooseVehicle(fleet,order);
  assert.deepEqual([frugal.vehicle.id,frugal.bid.value,frugal.bids.map(offer=>[offer.vehicle,offer.value]),frugal.passed],[today.vehicle.id,today.bid.value,today.bids.map(offer=>[offer.vehicle,offer.value]),today.passed]);
  assert.ok(fleet.filter(vehicle=>vehicle.asked.length).length<3,"priced "+fleet.filter(vehicle=>vehicle.asked.length).length+" vehicles");
  const stuck=drones().map(vehicle=>({...vehicle,busy:true}));
  assert.deepEqual(chooseVehicle(stuck,order),chooseVehicle(stuck,order,"value"));
});

test("energy is compared in watt-hours from each machine's range and consumption per km, read from the machine when it says",()=>{
  const drone=surface("D1","drone",{x:0,z:0,speed:8,payload:2.5,cost:1,charge:90,rangeKm:10});
  const rover=surface("R1","rover",{x:0,z:0,speed:8,payload:20,cost:2,charge:90,rangeKm:6});
  const order={id:"W",kind:"deliver",to:{x:40,y:1,z:0},payload:1,at:0,due:null};
  assert.equal(bid(drone,order).features.energy,.8);
  assert.equal(bid(rover,order).features.energy,1.6);
  assert.ok(Math.abs(bid(drone,order).wh-.8/100*10*60)<1e-9);
  assert.ok(Math.abs(bid(rover,order).wh-1.6/100*6*25)<1e-9);
  assert.equal(chooseVehicle([drone,rover],order).vehicle.id,"R1");
  const thirsty=surface("R2","rover",{x:0,z:0,speed:8,payload:20,cost:2,charge:90,rangeKm:6,whPerKm:200});
  assert.ok(Math.abs(bid(thirsty,order).wh-1.6/100*6*200)<1e-9);
  assert.equal(chooseVehicle([drone,thirsty],order).vehicle.id,"D1");
});

test("a standard order is drawn 20 to 60 s after a ground machine is free, placed only when one can meet it, is due at ground pace, and leans to cartons and totes",async()=>{
  const {createStandardStream,STANDARD_ALLOWANCE,STANDARD_PACE}=await import("../../scripts/delivery.js");
  const {site}=world("camp",11);
  const yes=()=>true,quiet=createStandardStream(site,{seed:3}),fresh=createStandardStream(site,{seed:3});
  for(let t=0;t<600;t++)assert.equal(quiet.next(t,0,yes),null);
  const after=(stream,start)=>{const found=[];for(let t=start;found.length<3&&t<start+600;t+=.5){const order=stream.next(t,1,yes);if(order)found.push([t-start,order.id,order.from.name,order.to.name,order.parcel.name]);}return found;};
  assert.deepEqual(after(quiet,600),after(fresh,0));
  const stream=createStandardStream(site,{seed:3}),placed=[];
  let room=2;
  for(let t=0;t<400;t+=.5){
    const order=stream.next(t,room,yes);
    if(order){placed.push({order,t});room--;}
  }
  assert.equal(placed.length,2);
  assert.ok(placed[0].t>=20&&placed[0].t<=60.5,"first at "+placed[0].t);
  assert.ok(placed[1].t-placed[0].t>=20&&placed[1].t-placed[0].t<=60.5,"second "+(placed[1].t-placed[0].t)+" s later");
  assert.deepEqual(placed.map(({order})=>[order.id,order.tier,order.kind]),[["T1","standard","deliver"],["T2","standard","deliver"]]);
  for(const {order,t} of placed){
    const metres=Math.hypot(order.to.x-order.from.x,order.to.z-order.from.z);
    assert.equal(order.due,Math.round(t+STANDARD_ALLOWANCE+metres/STANDARD_PACE));
    assert.equal(order.payload,order.parcel.kg);
  }
  const asked=[],picky=createStandardStream(site,{seed:3}),kept=[];
  for(let t=0;t<400&&kept.length<1;t+=.5){const order=picky.next(t,1,candidate=>{asked.push({t,id:candidate.id});return asked.length>2;});if(order)kept.push({order,t});}
  assert.deepEqual(asked.map(entry=>entry.id),["T1","T1","T1"]);
  assert.ok(asked[1].t-asked[0].t>=20&&asked[2].t-asked[1].t>=20,"a refused draw waits a fresh pause: "+asked.map(entry=>entry.t));
  assert.deepEqual([kept[0].order.id,kept[0].t,picky.placed,stream.placed],["T1",asked[2].t,1,2]);
  const counts={};
  const many=createStandardStream(site,{seed:9,pause:[0,0]});
  for(let n=0;n<4000;n++){const order=many.next(n,1,yes);counts[order.parcel.name]=(counts[order.parcel.name]??0)+1;}
  assert.deepEqual(Object.keys(counts).sort(),["delivery_carton_small","delivery_food_bag","delivery_pharmacy_tote","delivery_pizza_stack"]);
  for(const [name,share] of [["delivery_carton_small",.4],["delivery_pharmacy_tote",.4],["delivery_food_bag",.1],["delivery_pizza_stack",.1]])assert.ok(Math.abs(counts[name]/4000-share)<.03,name+" "+counts[name]);
  const mapped={points:[{role:"pickup",name:"A",x:0,z:0},{role:"drop",name:"B",x:30,z:40}],city:{scale:.25}};
  const city=createStandardStream(mapped,{seed:1,pause:[0,0]}).next(10,1,yes);
  assert.equal(city.due,Math.round(10+STANDARD_ALLOWANCE+50/.25/STANDARD_PACE));
});

test("a standard order is booked and shown with its tier, counted apart from the express cap, and its watt-hours are booked when assigned and delivered",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const flight=guestCourier(),{from,to,fleet}=flight;
  const rover=streetMachine("R1",{x:from.x+1,z:from.z});
  fleet.join(rover,kerbAt);
  assert.equal(fleet.standardRoom,1);
  fleet.deliver({...flight.heavy("T1"),tier:"standard"});
  assert.equal(flight.books[0].tier,"standard");
  assert.equal(flight.ledger.orders(1)[0].tier,"standard");
  assert.equal(describeEvent(flight.rows("order").at(-1)),"New order · standard · Food bag to "+to.name+" from "+from.name);
  assert.deepEqual([fleet.openDeliveries,fleet.standardRoom],[0,0]);
  const assigned=flight.books.find(book=>book.type==="assigned");
  assert.ok(Math.abs(assigned.wh-assigned.bid.features.energy/100*5*25)<.002,"assigned "+assigned.wh);
  rover.collect();
  rover.deliver();
  assert.equal(flight.books.at(-1).wh,Math.round(3.5/100*5*25*1000)/1000);
  fleet.deliver(flight.heavy("X1"));
  assert.equal(flight.books.find(book=>book.id==="X1").tier,"express");
  assert.equal(describeEvent(flight.rows("order").at(-1)),"New order · Food bag to "+to.name+" from "+from.name);
  assert.deepEqual([fleet.openDeliveries,fleet.standardRoom],[1,0]);
});

test("a nearer machine that loses a delivery is named for its energy or for missing the due time",()=>{
  for(const [due,why] of [[900,"uses more energy"],[5,"would miss the due time"]]){
    const flight=guestCourier(),{from,fleet}=flight;
    fleet.join(streetMachine("R1",{x:from.x+60,z:from.z,speed:1000}),kerbAt);
    fleet.deliver({...flight.heavy("P1"),payload:1.2,due});
    const sent=flight.rows("dispatch").at(-1);
    assert.equal(sent.vehicle,"R1");
    assert.ok(sent.nearer.length>0,"no drone was nearer");
    assert.deepEqual([...new Set(sent.nearer.map(entry=>entry.why))],[why]);
  }
});

test("a nearer machine is named for a slower trip when it lost within its own kind on time, when every machine is late, or when it would have used fewer watt-hours than the taker, and for its energy when it lost within its own kind though faster",()=>{
  const whyOf=(sent,id)=>sent.nearer.find(entry=>entry.vehicle===id)?.why;
  const hungry=machine=>{const flat=machine.routeTo;machine.routeTo=(point,from)=>{const leg=flat(point,from);return {...leg,energy:leg.energy*50};};return machine;};
  const sameKind=guestCourier();
  sameKind.fleet.join(streetMachine("R0",{x:sameKind.from.x+2,z:sameKind.from.z}),kerbAt);
  sameKind.fleet.join(streetMachine("R1",{x:sameKind.from.x+60,z:sameKind.from.z,speed:1000}),kerbAt);
  sameKind.fleet.deliver({...sameKind.heavy("P1"),payload:1.2});
  const first=sameKind.rows("dispatch").at(-1);
  assert.equal(first.vehicle,"R1");
  assert.equal(whyOf(first,"R0"),"slower trip");
  const hungrier=guestCourier();
  hungrier.fleet.join(hungry(streetMachine("R0",{x:hungrier.from.x+2,z:hungrier.from.z,speed:1000})),kerbAt);
  hungrier.fleet.join(streetMachine("R1",{x:hungrier.from.x+60,z:hungrier.from.z,speed:1000}),kerbAt);
  hungrier.fleet.deliver({...hungrier.heavy("P1"),payload:1.2});
  const faster=hungrier.rows("dispatch").at(-1);
  assert.equal(faster.vehicle,"R1");
  assert.equal(whyOf(faster,"R0"),"uses more energy");
  const allLate=guestCourier();
  allLate.fleet.join(streetMachine("R1",{x:allLate.from.x+60,z:allLate.from.z,speed:1000}),kerbAt);
  allLate.fleet.deliver({...allLate.heavy("P1"),payload:1.2,due:allLate.fleet.clock});
  const second=allLate.rows("dispatch").at(-1);
  assert.equal(second.vehicle,"R1");
  assert.ok(second.nearer.length>0,"no drone was nearer");
  assert.deepEqual([...new Set(second.nearer.map(entry=>entry.why))],["slower trip"]);
  const thrifty=guestCourier();
  thrifty.fleet.join(streetMachine("R0",{x:thrifty.from.x+1,z:thrifty.from.z,whPerKm:1e-6}),kerbAt);
  thrifty.fleet.join(streetMachine("R1",{x:thrifty.from.x+60,z:thrifty.from.z,speed:1000,whPerKm:1e6}),kerbAt);
  thrifty.fleet.deliver({...thrifty.heavy("P1"),payload:1.2});
  const third=thrifty.rows("dispatch").at(-1);
  assert.match(third.vehicle,/^D\d$/);
  assert.equal(whyOf(third,"R0"),"slower trip");
});

test("a standard order goes to a ground machine that can meet it even when a nearer drone would use fewer watt-hours, and the drone is named as kept for ground machines",()=>{
  const flight=guestCourier(),{from,fleet}=flight;
  fleet.join(streetMachine("R1",{x:from.x+60,z:from.z,speed:1000,whPerKm:1e6}),kerbAt);
  const order={...flight.heavy("T1"),payload:1.2,tier:"standard"};
  assert.equal(fleet.ableFor(order),true);
  fleet.deliver(order);
  const sent=flight.rows("dispatch").at(-1);
  assert.equal(sent.vehicle,"R1");
  assert.ok(sent.nearer.length>0,"no drone was nearer");
  assert.deepEqual([...new Set(sent.nearer.map(entry=>entry.why))],["kept for ground machines"]);
  const express=guestCourier();
  express.fleet.join(streetMachine("R1",{x:express.from.x+60,z:express.from.z,speed:1000,whPerKm:1e6}),kerbAt);
  express.fleet.deliver({...express.heavy("S1"),payload:1.2});
  assert.match(express.rows("dispatch").at(-1).vehicle,/^D\d$/);
});

test("a free ground machine is able to take a standard order only while its own quote meets the due time with its charge and a kerb at both ends, and a standard order waiting for one takes its room",()=>{
  const able=(machine,order,kerb=kerbAt)=>{const flight=guestCourier();flight.fleet.join(machine(flight.from),kerb);return flight.fleet.ableFor({...flight.heavy("T1"),tier:"standard",...order});};
  assert.equal(able(from=>streetMachine("R1",{x:from.x+1,z:from.z}),{}),true);
  assert.equal(able(from=>streetMachine("R1",{x:from.x+1,z:from.z}),{due:1}),false);
  assert.equal(able(from=>streetMachine("R1",{x:from.x+1,z:from.z,charge:12}),{}),false);
  assert.equal(able(from=>streetMachine("R1",{x:from.x+1,z:from.z}),{},()=>null),false);
  assert.equal(able(from=>streetMachine("R1",{x:from.x+1,z:from.z,payload:2}),{}),false);
  const flight=guestCourier(),{from,fleet}=flight,busy=streetMachine("R1",{x:from.x+1,z:from.z});
  fleet.join(busy,kerbAt);
  fleet.deliver(flight.heavy("S1"));
  assert.deepEqual([fleet.ableFor({...flight.heavy("T1"),tier:"standard"}),fleet.standardRoom],[false,0]);
  const held=guestCourier(),stubborn=streetMachine("R1",{x:held.from.x+1,z:held.from.z,accepts:false});
  held.fleet.join(stubborn,kerbAt);
  assert.equal(held.fleet.standardRoom,1);
  held.fleet.deliver({...held.heavy("T1"),tier:"standard"});
  assert.equal(held.rows("waiting").at(-1).id,"T1");
  assert.equal(held.fleet.standardRoom,0);
});

test("a standard order no ground machine can meet any longer goes to a drone as the last resort instead of waiting",()=>{
  const flight=guestCourier(),{from,fleet}=flight;
  const quick=streetMachine("R1",{x:from.x+1,z:from.z,speed:1000}),slow=streetMachine("R2",{x:from.x+60,z:from.z,speed:.01});
  for(const rover of [quick,slow])fleet.join(rover,kerbAt);
  fleet.deliver({...flight.heavy("T1"),payload:1.2,due:120,tier:"standard"});
  assert.deepEqual(quick.jobs.map(job=>job.id),["T1"]);
  quick.fail("R1 was blocked for 90 s");
  const taker=flight.books.filter(book=>book.id==="T1"&&book.type==="assigned").map(book=>book.vehicle);
  assert.equal(taker.length,2);
  assert.equal(taker[0],"R1");
  assert.match(taker[1],/^D\d$/);
  assert.deepEqual(slow.jobs,[]);
  assert.equal(flight.rows("waiting").filter(row=>row.id==="T1").length,0);
  const late=guestCourier();
  late.fleet.join(streetMachine("R1",{x:late.from.x+60,z:late.from.z,speed:.01}),kerbAt);
  late.fleet.deliver({...late.heavy("T2"),payload:1.2,due:120,tier:"standard"});
  assert.match(late.rows("dispatch").at(-1).vehicle,/^D\d$/);
});

test("a machine that names the parcels it carries is not offered any other, says why, and is not able to take a standard order for one",()=>{
  const flight=guestCourier(),{from,fleet}=flight;
  const choosy=streetMachine("R1",{x:from.x+1,z:from.z,carries:["delivery_carton_small"]});
  fleet.join(choosy,kerbAt);
  const food={...flight.heavy("T1"),payload:1.2,tier:"standard"};
  assert.equal(food.parcel.name,"delivery_food_bag");
  assert.equal(fleet.ableFor(food),false);
  assert.equal(fleet.ableFor({...food,parcel:parcelKinds.find(kind=>kind.name==="delivery_carton_small")}),true);
  fleet.deliver({...food,id:"S1",tier:"express"});
  const sent=flight.rows("dispatch").at(-1);
  assert.match(sent.vehicle,/^D\d$/);
  assert.deepEqual(choosy.jobs,[]);
  assert.deepEqual(sent.bids.find(entry=>entry.vehicle==="R1"),{vehicle:"R1",kind:"rover",value:null,reason:"R1 does not carry the food bag",cause:"parcel",seconds:null,energy:null,wh:null,late:null});
  assert.equal(sent.nearer.find(entry=>entry.vehicle==="R1").why,"does not carry it");
  assert.deepEqual(flight.refused,[]);
});

const pickupAndDrop=flight=>({from:flight.site.points.find(point=>point.role==="pickup"),to:flight.site.points.find(point=>point.role==="drop")});
const capitalFirstOf=text=>text.charAt(0).toUpperCase()+text.slice(1);

function timedRun(flight,seconds,until=()=>false){
  const at=[];
  for(let n=0;n<seconds*60&&!until();n++){
    flight.run(1/60);
    while(at.length<flight.events.length)at.push(flight.fleet.clock);
  }
  return at;
}

test("a drone's finished delivery reaches the trip listeners leg by leg in the shared trip shape, with the time it waited to start, its winch time, the quote it won with, and the order's offer and placing",()=>{
  const flight=courier("camp",11),trips=[],{from,to}=pickupAndDrop(flight);
  flight.fleet.onTrip(report=>trips.push(report));
  assert.equal(flight.fleet.deliver({id:"T1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:200,placed:"auto"}),null);
  const holder=Number(flight.books.find(book=>book.type==="assigned").vehicle.slice(1))-1,still={...flight.poses[holder]};
  let firstMove=null;
  const at=timedRun(flight,90,()=>{
    const p=flight.poses[holder];
    if(firstMove===null&&(p.x!==still.x||p.y!==still.y||p.z!==still.z))firstMove=flight.fleet.clock;
    return trips.length>0;
  });
  const [order,assigned,pickup,delivered]=flight.books;
  assert.deepEqual(flight.books.map(book=>book.type),["order","assigned","pickup","delivered"]);
  assert.equal(trips.length,1);
  const [trip]=trips,[out,on]=trip.legs;
  assert.deepEqual(Object.keys(trip).sort(),["distance","energy","held","homeEnergy","id","job","kind","legs","outcome","quoted","seconds"]);
  assert.equal(trip.homeEnergy,null);
  assert.equal(trip.held,0);
  assert.deepEqual([trip.id,trip.kind,trip.outcome,trip.legs.length],[assigned.vehicle,"drone","delivered",2]);
  assert.deepEqual(trip.job,{id:"T1",kind:"deliver",at:order.at,due:200,offer:1,placed:"auto"});
  const near=(a,b,what,within=.002)=>assert.ok(Math.abs(a-b)<=within,what+" "+a+" against "+b);
  const arrivedAt=at.filter((_,k)=>flight.events[k].event==="arrived");
  near(out.seconds,pickup.at-assigned.at,"seconds to the pickup");
  near(on.seconds,delivered.at-pickup.at,"seconds to the drop");
  near(trip.seconds,out.seconds+on.seconds,"seconds",1e-9);
  near(out.waits.start,firstMove-assigned.at-1/60,"seconds before it moved");
  near(out.waits.handling,pickup.at-arrivedAt[0],"winch seconds at the pickup");
  near(on.waits.handling,delivered.at-arrivedAt[1],"winch seconds at the drop");
  assert.ok(out.waits.handling>0&&on.waits.handling>0);
  for(const leg of trip.legs){
    assert.deepEqual(Object.keys(leg).sort(),["distance","energy","seconds","waits"]);
    assert.deepEqual(Object.keys(leg.waits).sort(),["charging","giveWay","handling","held","planner","pointTaken","signal","start","wind"]);
    assert.deepEqual([leg.waits.signal,leg.waits.giveWay,leg.waits.held],[0,0,0]);
    assert.ok(leg.distance>0&&leg.energy>0);
  }
  assert.equal(on.waits.start,0);
  near(trip.distance,delivered.distance,"distance");
  near(trip.energy,delivered.energy,"energy");
  near(out.distance+on.distance,trip.distance,"distance by leg",1e-9);
  near(out.energy+on.energy,trip.energy,"energy by leg",1e-9);
  near(trip.quoted.seconds,assigned.bid.features.seconds,"quoted seconds");
  near(trip.quoted.energy,assigned.bid.features.energy,"quoted energy");
  near(trip.quoted.length,assigned.bid.features.length,"quoted length");
  assert.equal(trip.quoted.legs.length,2);
  near(trip.quoted.legs[0].seconds+trip.quoted.legs[1].seconds,trip.quoted.seconds,"quoted seconds by leg",1e-9);
  assert.deepEqual(flight.refused,[]);
});

test("with a fleet of one, a drone that must charge before collecting gives the order back in the ledger and the Flight Record, reports that trip as released, and wins the same order back as its second offer",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const flight=courier("camp",11,{drones:1}),trips=[],{from,to}=pickupAndDrop(flight);
  flight.fleet.onTrip(report=>trips.push(report));
  flight.fleet.deliver({id:"T1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:900,placed:"auto"});
  assert.equal(flight.books.find(book=>book.type==="assigned")?.vehicle,"D1");
  flight.run(1);
  const forced=forceCharge(flight,0);
  flight.run(1);
  assert.ok(forced(),"D1 was not sent to charge");
  assert.deepEqual(flight.books.map(book=>[book.type,book.vehicle??null]),[["order",null],["assigned","D1"],["released","D1"],["assigned","D1"]]);
  assert.equal(flight.books[2].reason,"had to charge");
  assert.equal(describeEvent(flight.events.find(event=>event.event==="released")),"D1 had to charge · "+capitalFirstOf(parcelKinds[0].label)+" to "+to.name+" offered to another machine");
  assert.deepEqual(trips.map(trip=>[trip.outcome,trip.id,trip.job.offer,trip.legs.length]),[["released","D1",1,1]]);
  timedRun(flight,600,()=>trips.length>1);
  assert.deepEqual(flight.books.map(book=>[book.type,book.vehicle??null]),[["order",null],["assigned","D1"],["released","D1"],["assigned","D1"],["pickup","D1"],["delivered","D1"]]);
  assert.deepEqual(trips.map(trip=>[trip.outcome,trip.job.offer,trip.job.placed]),[["released",1,"auto"],["delivered",2,"auto"]]);
  assert.ok(Math.abs(trips[1].distance-flight.books.at(-1).distance)<.002,"the delivered distance counts only the trip that delivered");
  assert.deepEqual(flight.refused,[]);
});

test("a drone that must charge on its way to a clicked place gives the visit back in the ledger and the Flight Record before another drone takes it, and reports no trip",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const flight=courier("camp",11),trips=[];
  flight.fleet.onTrip(report=>trips.push(report));
  assert.equal(flight.fleet.errand(20.23,19.39,"the south east field"),null);
  const id=lastOrderId(flight),first=clickedBy(flight,id);
  flight.run(.5);
  const forced=forceCharge(flight,droneOf(first));
  flight.run(1);
  assert.ok(forced());
  const books=flight.books.filter(book=>book.id===id).map(book=>[book.type,book.vehicle??null]);
  assert.deepEqual(books.slice(0,3),[["order",null],["assigned",first],["released",first]]);
  assert.equal(books[3]?.[0],"assigned");
  assert.notEqual(books[3][1],first);
  assert.equal(describeEvent(flight.events.find(event=>event.event==="released")),first+" had to charge · the south east field offered to another machine");
  assert.deepEqual(trips,[]);
  assert.deepEqual(flight.refused,[]);
});

test("an order reaches a ground machine with how many times it has been offered and how it was placed, a refusal counts as an offer, and an unknown placing arrives as null",()=>{
  const flight=guestCourier(),{from,fleet}=flight;
  const refuser=streetMachine("R1",{x:from.x+1,z:from.z,accepts:false}),near=streetMachine("R2",{x:from.x+2,z:from.z}),far=streetMachine("R3",{x:from.x+3,z:from.z});
  for(const machine of [refuser,near,far])fleet.join(machine,kerbAt);
  fleet.deliver({...flight.heavy("K1"),placed:"auto"});
  assert.deepEqual([near.jobs[0].offer,near.jobs[0].placed],[2,"auto"]);
  near.fail("R2 is blocked",null);
  assert.deepEqual([far.jobs[0].offer,far.jobs[0].placed],[4,"auto"]);
  for(const [placed,expected] of [[undefined,null],["Auto",null],["demo","demo"],["click","click"]]){
    const other=guestCourier(),machine=streetMachine("R1",{x:other.from.x+1,z:other.from.z});
    other.fleet.join(machine,kerbAt);
    other.fleet.deliver({...other.heavy("K2"),placed});
    assert.deepEqual([machine.jobs[0].offer,machine.jobs[0].placed],[1,expected],String(placed));
  }
});

test("a ground machine's trip reports reach the trip listeners as measured, quoted with the bid it won, and an order it gives back before collecting is booked released and offered to another machine",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const flight=guestCourier(),{from,fleet}=flight,trips=[];
  fleet.onTrip(report=>trips.push(report));
  const done=(id,outcome)=>({id,kind:"rover",outcome,distance:1,energy:1,seconds:1,legs:[],quoted:null,job:null});
  const one=streetMachine("R1",{x:from.x+1,z:from.z}),two=streetMachine("R2",{x:from.x+3,z:from.z});
  fleet.join(one,kerbAt);fleet.join(two,kerbAt);
  fleet.deliver(flight.heavy("K1"));
  const delivered=done("R1","delivered");
  one.reach("pickup");one.collect();one.deliver(delivered);
  fleet.deliver(flight.heavy("K2"));
  const released=done("R1","released");
  one.release(released);
  assert.equal(two.jobs.at(-1)?.id,"K2");
  assert.equal(two.jobs.at(-1).offer,2);
  const failed=done("R2","failed");
  two.fail("R2 is blocked",failed);
  assert.deepEqual(trips.map(({quoted,...trip})=>trip),[delivered,released,failed].map(({quoted,...done})=>({...done,homeEnergy:null,held:0})));
  const sent=flight.rows("dispatch");
  trips.forEach((trip,k)=>{
    assert.equal(sent[k].vehicle,trip.id);
    for(const key of ["seconds","energy"])assert.ok(Math.abs(trip.quoted[key]-sent[k].bid[key])<=.0005+1e-9,trip.outcome+" report quoted "+key+" "+trip.quoted[key]+" against the bid's "+sent[k].bid[key]);
  });
  assert.deepEqual(flight.books.filter(book=>book.id==="K2").map(book=>[book.type,book.vehicle??null]),[["order",null],["assigned","R1"],["released","R1"],["assigned","R2"],["released","R2"],["assigned","R1"]]);
  assert.equal(one.jobs.at(-1).offer,3);
  assert.deepEqual(flight.rows("released").map(describeEvent),["R1 gave the order back · Food bag to "+flight.to.name+" offered to another machine","R2 is blocked · Food bag to "+flight.to.name+" offered to another machine"]);
  assert.deepEqual(flight.refused,[]);
});

test("both order streams mark what they place as placed automatically",()=>{
  const {site}=courier("camp",11);
  const express=createOrderStream(site,{seed:3}),standard=createStandardStream(site,{seed:3});
  let fast=null,slow=null;
  for(let t=0;t<600&&!(fast&&slow);t+=.5){
    fast??=express.next(t,0);
    slow??=standard.next(t,1,()=>true);
  }
  assert.deepEqual([fast?.placed,slow?.placed],["auto","auto"]);
});

test("a drone that must charge while carrying keeps the parcel, charges and delivers it, and reports one delivered trip with the leg to the pickup and the leg on through the charger to the drop",()=>{
  const flight=courier("camp",11),trips=[],{from,to}=pickupAndDrop(flight);
  flight.fleet.onTrip(report=>trips.push(report));
  flight.fleet.deliver({id:"T1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:600,placed:"auto"});
  assert.ok(runUntil(flight,90,()=>flight.books.some(book=>book.type==="pickup")),"never collected");
  const pickup=flight.books.find(book=>book.type==="pickup");
  flight.run(1);
  const forced=forceCharge(flight,droneOf(pickup.vehicle));
  flight.run(1);
  assert.ok(forced());
  assert.ok(runUntil(flight,600,()=>trips.length>0),"the carried order never ended");
  assert.deepEqual(flight.books.filter(book=>book.id==="T1").map(book=>[book.type,book.vehicle??null]),[["order",null],["assigned",pickup.vehicle],["pickup",pickup.vehicle],["delivered",pickup.vehicle]]);
  assert.deepEqual(trips.map(trip=>[trip.outcome,trip.id,trip.legs.length,trip.job.offer]),[["delivered",pickup.vehicle,2,1]]);
  assert.ok(trips[0].legs[1].waits.charging>0,"the leg through the charger names no charging");
  assert.deepEqual(flight.refused,[]);
});

test("with a fleet of one, a click whose drone must charge before arriving waits unheld, and a later click calls it off in the ledger with no machine named",()=>{
  const flight=courier("camp",11,{drones:1});
  assert.equal(flight.fleet.errand(20.23,19.39,"the south east field"),null);
  const first=lastOrderId(flight);
  flight.run(.5);
  const forced=forceCharge(flight,0);
  flight.run(1);
  assert.ok(forced());
  assert.deepEqual(flight.books.filter(book=>book.id===first).map(book=>[book.type,book.vehicle??null]),[["order",null],["assigned","D1"],["released","D1"]]);
  assert.equal(flight.fleet.errand(-20,-19,"the north west field"),null);
  const cancelled=flight.books.filter(book=>book.id===first).at(-1);
  assert.deepEqual([cancelled.type,cancelled.vehicle],["cancelled",null]);
  assert.equal(flight.ledger.orders(5).find(order=>order.id===first).status,"cancelled");
  assert.deepEqual(flight.refused,[]);
});

test("the express stream's deadline allows for the distance in metres, so the same streets give the same due time at any map scale",()=>{
  const point=(role,name,x,z)=>({role,name,x,z,set:{x,y:0,z}});
  const plain={points:[point("pickup","A",0,0),point("drop","B",120,160)]};
  const mapped={points:[point("pickup","A",0,0),point("drop","B",30,40)],city:{scale:.25}};
  const [onPlain,onMapped]=[plain,mapped].map(site=>createOrderStream(site,{seed:4}).next(10,0));
  assert.equal(onPlain.due,onMapped.due);
});

test("a trip listener that throws loses only its own report: the next listener still gets it, the failure is counted, and the fleet keeps delivering",()=>{
  const flight=courier("camp",11),outcomes=[],{from,to}=pickupAndDrop(flight);
  flight.fleet.onTrip(()=>{throw Error("listener broke");});
  flight.fleet.onTrip(report=>outcomes.push(report.outcome));
  for(const id of ["T1","T2"]){
    flight.fleet.deliver({id,kind:"deliver",from,to,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:flight.fleet.clock+300,placed:"auto"});
    assert.ok(runUntil(flight,120,()=>flight.books.some(book=>book.type==="delivered"&&book.id===id)),id+" was never delivered");
  }
  assert.deepEqual(outcomes,["delivered","delivered"]);
  assert.equal(flight.fleet.tripFailures,2);
  assert.deepEqual(flight.refused,[]);
});

const chicagoLayer=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));

test("in a mapped city a drone's route, its booked distance, its Flight Record row and its trip report are in metres, not scene units",async()=>{
  const {describeEvent}=await import("../../scripts/lab_controls.js");
  const site=placeDeliveryPoints(placeChargers(citySite(chicagoLayer,{manifest})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels")))),scale=site.city.scale;
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0})),events=[],books=[],trips=[];
  const ledger=createLedger({vehicles:poses.map((_,i)=>({id:"D"+(i+1),kind:"drone"})),store:memoryStore(),now:()=>0,place:"city"});
  const fleet=createFleet(space,poses,event=>events.push(event),()=>{},{energy:createEnergy(space,6),ledger:{record:event=>{books.push(event);return ledger.record(event);},enrol:vehicle=>ledger.enrol(vehicle)}});
  fleet.onTrip(report=>trips.push(report));
  const near=point=>Math.hypot(point.x-space.home.x,point.z-space.home.z);
  const pickups=site.points.filter(point=>point.role==="pickup").sort((a,b)=>near(a)-near(b)),drops=site.points.filter(point=>point.role==="drop").sort((a,b)=>near(a)-near(b));
  const [from,to]=[pickups[0],drops[0]];
  fleet.deliver({id:"M1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:900,placed:"auto"});
  const taker=events.find(event=>event.event==="dispatch"),[startX,,startZ]=taker.from,start={x:startX,z:startZ},pick=hoverOver(space,from.set),drop=hoverOver(space,to.set);
  for(let n=0;n<600*60&&!trips.length;n++)fleet.tick(1/60);
  const delivered=books.find(book=>book.type==="delivered"),assigned=books.find(book=>book.type==="assigned");
  assert.ok(delivered,"never delivered");
  const straight=(Math.hypot(pick.x-start.x,pick.z-start.z)+Math.hypot(drop.x-pick.x,drop.z-pick.z))/scale;
  assert.ok(taker.route>=straight-.002,"route "+taker.route+" against at least "+straight+" m");
  assert.equal(assigned.bid.features.length,taker.route);
  assert.ok(delivered.distance>=Math.hypot(drop.x-pick.x,drop.z-pick.z)/scale,"delivered "+delivered.distance+" m");
  assert.ok(describeEvent(events.find(event=>event.event==="delivered")).includes(", "+Math.round(delivered.distance)+" m, "));
  assert.ok(Math.abs(trips[0].distance-delivered.distance)<.002);
  assert.ok(Math.abs(trips[0].quoted.length-taker.route)<.002);
  assert.ok(Math.abs(trips[0].quoted.legs[0].length+trips[0].quoted.legs[1].length-trips[0].quoted.length)<1e-6);
});

test("a nearer machine the wind keeps from an order is passed over for the wind, not for its battery",()=>{
  const order={kind:"deliver",from:{x:10,y:0,z:0},to:{x:20,y:0,z:0},payload:1};
  const quotingAt=(id,x,energy)=>({id,kind:"drone",payload:2,busy:false,charge:100,pose:()=>({x,y:10,z:0}),routeTo:()=>({length:10,seconds:5,climb:0,energy,spare:20})});
  const pick=chooseVehicle([quotingAt("D1",9,Infinity),quotingAt("D2",0,5)],order);
  assert.equal(pick.vehicle.id,"D2");
  assert.deepEqual(pick.passed,[{vehicle:"D1",reason:"D1 is nearer but cannot make it there in this wind"}]);
  assert.equal(pick.bids.find(offer=>offer.vehicle==="D1").cause,"wind");
});

test("a drone sent somewhere in a storm says the wind keeps it back, not its battery",()=>{
  const weather={temperature:5,windSpeed:16,windGust:25,windToward:[1,0]};
  const flight=courier("camp",11,{air:()=>weather});
  flight.fleet.send("survey");
  flight.run(2);
  const to=flight.site.points.find(point=>point.role==="drop");
  assert.match(flight.fleet.send("D2 go to "+to.x.toFixed(1)+" "+to.z.toFixed(1))??"",/^D2 cannot make it to .+, too windy: .+ m\/s .+ the drone is rated for$/);
});
