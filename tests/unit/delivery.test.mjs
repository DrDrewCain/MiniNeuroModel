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

function courier(kind,seed){
  const {site,space,poses}=world(kind,seed);
  const ledger=createLedger({vehicles:poses.map((_,i)=>({id:"D"+(i+1),kind:"drone"})),store:memoryStore(),now:()=>0,place:kind});
  const books=[],refused=[],events=[],problems=[];
  const energy=createEnergy(space,6);
  let said="";
  const fleet=createFleet(space,poses,event=>events.push(event),(activity,detail)=>{said=activity+" | "+(detail??"");},{energy,ledger:{record:event=>{books.push(event);const result=ledger.record(event);if(result?.accepted===false)refused.push(result.reason);}}});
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
