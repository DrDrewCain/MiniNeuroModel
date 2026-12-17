import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite} from "../../scripts/city_layer.js";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,createOrderStream,createStandardStream,parcelKinds} from "../../scripts/delivery.js";
import {createDrone} from "../../scripts/drone.js";
import {droneLimits} from "../../scripts/drone_limits.js";
import {createLedger} from "../../scripts/ledger.js";
import {createMachines,offStatus} from "../../scripts/machine_model.js";
import {teaches} from "../../scripts/policy.js";
import * as LW from "../../scripts/living_world.js";

const T=await import("../../data/robots-10/three.module.min.js");
const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8ClampedArray(160*96*4),frame=1/60;
const camp=()=>placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
const chicago=()=>placeDeliveryPoints(placeChargers(citySite(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),{manifest,label:"Chicago"})));

function brakingMetres({h,y}){
  const across=h+droneLimits.speedUp*frame,lift=y+droneLimits.liftUp*frame;
  return across*across/(2*droneLimits.braking)+lift*lift/(2*droneLimits.liftBraking);
}

function watched(site,{poses,velocities,tick,errands,energyStates,status,stopped}){
  const perMetre=site.city?.scale??1,last=poses.map(p=>({x:p.x,y:p.y,z:p.z})),path=poses.map(()=>0),speed=poses.map(()=>({h:0,y:0}));
  function step(){
    tick();
    const moving=velocities?.();
    poses.forEach((p,i)=>{
      path[i]+=Math.hypot(p.x-last[i].x,p.y-last[i].y,p.z-last[i].z)/perMetre;
      speed[i]=moving?{h:Math.hypot(moving[i].x,moving[i].z)/perMetre,y:Math.abs(moving[i].y)/perMetre}:{h:Math.hypot(p.x-last[i].x,p.z-last[i].z)/perMetre/frame,y:Math.abs(p.y-last[i].y)/perMetre/frame};
      last[i]={x:p.x,y:p.y,z:p.z};
    });
  }
  function holding(seconds,{rows,books,allowed=new Set(),until=()=>false,placing=false}){
    const bound=speed.map(brakingMetres),from=path.slice(),startRow=rows.length,startBook=books.length;
    const charging=energyStates().map((state,i)=>state==="to charger"||state==="queued"?i:-1).filter(i=>i>=0);
    const winching=errands().filter(e=>e.winch).map(e=>e.id);
    const problems=[],button=[],lines=[];
    for(let n=0;n<seconds*60&&!until();n++){
      step();
      if(!stopped())button.push(n*frame);
      const line=n%15===0?status():null;
      if(line&&line.activity!=="Holding position")lines.push(line.activity+" at "+(n*frame).toFixed(2)+" s");
    }
    if(button.length)problems.push("the button left Resume for "+button.length+" frames, first at "+button[0].toFixed(2)+" s");
    if(lines.length)problems.push("the line said "+lines[0]+" and "+(lines.length-1)+" more times");
    const during=rows.slice(startRow),booked=books.slice(startBook);
    const sent=new Set([...charging,...during.filter(row=>row.event==="charge"||row.event==="bay").map(row=>row.drone-1),...allowed]);
    path.forEach((metres,i)=>{
      const flown=metres-from[i];
      if(!sent.has(i)&&flown>bound[i]+1e-6)problems.push("D"+(i+1)+" flew "+flown.toFixed(2)+" m against a braking distance of "+bound[i].toFixed(2)+" m");
    });
    const handedOut=["dispatch","assigned","released","cancelled","failed"],banned=placing?handedOut:["order",...handedOut];
    for(const row of during)if(banned.includes(row.event))problems.push("the hold logged "+row.event+" "+(row.id??row.command??""));
    for(const book of booked)if(banned.includes(book.type))problems.push("the hold booked "+book.type+" "+book.id);
    for(const id of winching)if(!booked.some(book=>(book.type==="pickup"||book.type==="delivered")&&book.id===id))problems.push("the winch for "+id+" did not finish");
    return {problems:[...new Set(problems)].slice(0,12),sent,flown:path.map((metres,i)=>metres-from[i])};
  }
  return {step,holding,path};
}

function pageOf(site){
  const unit=new T.BoxGeometry(1,1,1);
  const paint=color=>color instanceof T.Material?color:new T.MeshBasicMaterial({color});
  const block=(parent,x,y,z,w,h,d,color)=>{const m=new T.Mesh(unit,paint(color));m.position.set(x,y,z);m.scale.set(w,h,d);parent.add(m);return m;};
  const cyl=(parent,x,y,z,r,h,color)=>{const m=new T.Mesh(new T.CylinderGeometry(r,r,h,8),paint(color));m.position.set(x,y,z);parent.add(m);return m;};
  const rows=[],books=[],refused=[],trips=[],taught=[],line={activity:"",detail:""};
  globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({fillStyle:"",fillRect(){}})})};
  const drone=createDrone({T,block,cyl,scene:new T.Scene(),site,pose:{x:site.start[0],y:0,z:site.start[1],yaw:0},random:LW.rng(LW.hash(site.seed,"parcels")),
    record:row=>rows.push(row),report:(activity,detail="")=>{line.activity=activity;line.detail=detail;},asset:null,chargerAsset:()=>null,count:6});
  delete globalThis.document;
  const values=new Map();
  const ledger=createLedger({place:"stop",vehicles:drone.poses.map((_,i)=>({id:"D"+(i+1),kind:"drone"})),store:{get:k=>values.get(k)??null,set:(k,v)=>values.set(k,v)},now:()=>0});
  drone.ledger={record:event=>{books.push(event);const result=ledger.record(event);if(result?.accepted===false)refused.push(event.type+" "+event.id+": "+result.reason);return result;},enrol:vehicle=>ledger.enrol(vehicle)};
  createMachines(()=>offStatus("test"),{learner:(id,trip)=>{taught.push(trip.order);return true;}}).follow(drone);
  drone.onTrip(trip=>trips.push(trip));
  const watch=watched(site,{poses:drone.poses,tick:()=>{drone.tick(frame);if(drone.scanning)drone.observe(blank,160,96);},errands:()=>drone.errands,energyStates:()=>drone.energy.drones,
    status:()=>{drone.status();return {...line};},stopped:()=>drone.stopped});
  const runUntil=(seconds,done)=>{for(let n=0;n<seconds*60&&!done();n++)watch.step();return done();};
  return {drone,rows,books,refused,trips,taught,line,watch,runUntil};
}

function openOrders(books){
  const open=new Set();
  for(const book of books){
    if(book.type==="order"&&book.kind==="deliver")open.add(book.id);
    if(["delivered","failed","cancelled"].includes(book.type))open.delete(book.id);
  }
  return [...open];
}

const phases=[
  ["on its way to a pickup",errands=>errands.some(e=>e.kind==="deliver"&&!e.carrying&&!e.winch)],
  ["winching at a pickup",errands=>errands.some(e=>e.winch?.stage==="pickup")],
  ["carrying a parcel",errands=>errands.some(e=>e.carrying&&!e.winch)],
  ["winching at a drop",errands=>errands.some(e=>e.winch?.stage==="drop")],
  ["several drones busy at once",errands=>errands.filter(e=>e.kind==="deliver").length>=2]
];

function stopsInEveryPhase(site,name){
  const page=pageOf(site),{drone}=page;
  for(const [phase,reached] of phases){
    assert.ok(page.runUntil(900,()=>reached(drone.errands)),name+": no drone was ever "+phase);
    const flying=drone.errands.filter(e=>e.kind==="deliver").map(e=>e.id),open=openOrders(page.books);
    drone.stop();
    const hold=page.watch.holding(120,page);
    assert.deepEqual(hold.problems,[],name+", stopped while "+phase);
    assert.equal(drone.send("resume"),null);
    const delivered=()=>open.every(id=>page.books.some(book=>book.type==="delivered"&&book.id===id));
    assert.ok(page.runUntil(900,delivered),name+", stopped while "+phase+": open orders "+open.filter(id=>!page.books.some(book=>book.type==="delivered"&&book.id===id)).join(" ")+" were not delivered after Resume");
    for(const id of flying){
      const trip=page.trips.find(report=>report.job?.id===id&&report.outcome==="delivered");
      assert.ok(trip&&trip.held>0,name+": the trip for "+id+" does not say it was held ("+trip?.held+")");
      assert.equal(page.taught.includes(id),false,name+": the held trip for "+id+" taught the machine");
    }
  }
  assert.deepEqual(page.refused,[]);
}

test("Stop with real orders running on the camp site: in every phase each drone stands within its braking distance for 120 s, nothing is drawn, handed out or cancelled, a winch that is down finishes, the line says Holding position and the button Resume, and after Resume every open order is delivered by a trip that says it was held and teaches nothing",()=>{
  stopsInEveryPhase(camp(),"camp");
});

test("Stop with real orders running in Chicago holds the same way in every phase and delivers every open order after Resume",()=>{
  stopsInEveryPhase(chicago(),"Chicago");
});

test("time spent stopped makes no burst of orders: after Resume the page's orders come exactly the hold later than on a page that was never stopped",()=>{
  const site=camp(),plain=pageOf(site),stopped=pageOf(site);
  const orderTimes=page=>page.books.filter(book=>book.type==="order").map(book=>book.at);
  plain.runUntil(420,()=>false);
  stopped.runUntil(150,()=>false);
  stopped.drone.stop();
  stopped.watch.holding(120,stopped);
  stopped.drone.send("resume");
  stopped.runUntil(270,()=>false);
  const before=orderTimes(plain),after=orderTimes(stopped);
  const early=before.filter(at=>at<150),late=before.filter(at=>at>=150).slice(0,3);
  assert.equal(late.length,3,"the plain page placed only "+late.length+" orders after 150 s");
  assert.deepEqual(after.slice(0,early.length),early);
  assert.equal(after.filter(at=>at>=150&&at<270).length,0,"orders were placed while stopped");
  after.slice(early.length,early.length+3).forEach((at,k)=>assert.ok(Math.abs(at-120-late[k])<=2*frame+1e-9,"order "+(early.length+k+1)+" came at "+at+" s, the plain page's at "+late[k]+" s"));
});

test("while held a person may send one machine: a click and a recharge go, everyone else stands, the clicked drone stays where it arrived, and the line says Holding position at once even right after a heard click",()=>{
  const site=camp(),page=pageOf(site),{drone}=page,home=drone.space.home;
  assert.ok(page.runUntil(900,()=>drone.errands.filter(e=>e.kind==="deliver").length>=1),"no delivery started");
  assert.equal(drone.go(home.x+2,home.z+2,"the gate"),null);
  page.runUntil(2,()=>false);
  drone.stop();
  drone.status();
  assert.equal(page.line.activity,"Holding position");
  const first=page.watch.holding(20,page);
  assert.deepEqual(first.problems,[]);
  const id="O"+(page.books.filter(book=>book.type==="order"&&book.kind==="visit").length+1);
  assert.equal(drone.go(home.x-2,home.z+2,"the shed"),null);
  const taker=drone.errands.find(e=>e.id===id)?.index;
  assert.ok(taker!==undefined,"no drone took the click made while held");
  drone.status();
  assert.match(page.line.detail,/others holding/);
  const arrived=()=>page.books.some(book=>book.type==="arrived"&&book.id===id);
  const going=page.watch.holding(60,{...page,allowed:new Set([taker]),until:arrived});
  assert.ok(arrived(),"the clicked drone never arrived");
  assert.deepEqual(going.problems.filter(problem=>!problem.startsWith("the line said")),[]);
  const rest=page.watch.holding(30,page);
  assert.deepEqual(rest.problems.filter(problem=>!problem.startsWith("the line said")),[]);
  assert.ok(rest.flown[taker]<1e-6,"the clicked drone moved "+rest.flown[taker].toFixed(3)+" m after it arrived");
  drone.status();
  assert.equal(page.line.activity,"Holding position");
  const charger=drone.poses.map((_,i)=>i).find(i=>i!==taker&&!drone.errands.some(e=>e.index===i));
  assert.equal(drone.send("D"+(charger+1)+" go recharge"),null);
  const recharge=page.watch.holding(30,{...page,allowed:new Set([charger])});
  assert.deepEqual(recharge.problems.filter(problem=>!problem.startsWith("the line said")),[]);
  assert.ok(recharge.flown[charger]>1,"D"+(charger+1)+" did not go to charge");
});

test("an order stream that waits draws the same orders exactly that much later, express and standard alike",()=>{
  const site=camp();
  const draws=(make,ask,waited)=>{
    const stream=make(),placed=[];
    for(let n=0;n<2400;n++){
      const t=n*.25;
      if(t>=100&&t<100+waited){stream.wait(.25);continue;}
      const order=ask(stream,t);
      if(order)placed.push({id:order.id,t,due:order.due,from:order.from.name,to:order.to.name,parcel:order.parcel.name});
    }
    return placed;
  };
  const kinds=[["express",()=>createOrderStream(site,{seed:4}),(stream,t)=>stream.next(t,0)],["standard",()=>createStandardStream(site,{seed:4}),(stream,t)=>stream.next(t,1,()=>true)]];
  for(const [kind,make,ask] of kinds){
    const plain=draws(make,ask,0),held=draws(make,ask,120);
    const early=plain.filter(order=>order.t<100),late=plain.filter(order=>order.t>=100);
    assert.ok(early.length>=1&&late.length>=4,kind+": "+early.length+" orders before and "+late.length+" after");
    assert.deepEqual(held.slice(0,early.length),early,kind);
    assert.deepEqual(held.slice(early.length).filter(order=>order.t<600),late.filter(order=>order.t<480).map(order=>({...order,t:order.t+120,due:order.due+120})),kind);
  }
});

function steppedClock(){
  let spent=0;
  return {sliceMs:4,timer:()=>spent+=0.25};
}

function withChargers(site,count){
  return {...site,chargers:site.chargers.slice(0,count)};
}

function fleetOf(site,levels,seed,options={}){
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const rows=[],books=[],trips=[],line={activity:"",detail:""};
  const energy=createEnergy(space,6,{levels});
  const fleet=createFleet(space,poses,row=>rows.push(row),(activity,detail="")=>{line.activity=activity;line.detail=detail;},{energy,ledger:{record:event=>{books.push(event);return {accepted:true};}},...options});
  fleet.onTrip(trip=>trips.push(trip));
  const stream=createOrderStream(site,{seed});
  let feeding=true;
  const tick=()=>{
    fleet.tick(frame);
    if(fleet.scanning)fleet.observe(blank,160,96);
    const order=feeding?stream.next(fleet.clock,fleet.openDeliveries):null;
    if(order)fleet.deliver(order);
  };
  const watch=watched(site,{poses,velocities:()=>fleet.velocities,tick,errands:()=>fleet.errands,energyStates:()=>energy.snapshot(poses).drones,
    status:()=>{fleet.status();return {...line};},stopped:()=>fleet.stopped});
  fleet.send("survey");
  const runUntil=(seconds,done)=>{for(let n=0;n<seconds*60&&!done();n++)watch.step();return done();};
  return {fleet,energy,poses,rows,books,trips,line,watch,runUntil,perMetre:site.city?.scale??1,feed:on=>{feeding=on;}};
}

test("a drone that reaches its reserve during the hold with a parcel aboard goes to charge with it, everyone not sent to charge stands, and after Resume it delivers the parcel with a trip that teaches nothing",()=>{
  const flight=fleetOf(camp(),[46,46,46,46,46,46],3),{fleet}=flight;
  assert.ok(flight.runUntil(600,()=>fleet.errands.some(e=>e.carrying&&!e.winch)),"no drone picked up a parcel");
  const carried=fleet.errands.find(e=>e.carrying&&!e.winch),carrier=carried.index;
  flight.feed(false);
  fleet.stop();
  const sentToCharge=()=>flight.rows.some(row=>row.event==="charge"&&row.drone===carrier+1);
  const charged=()=>flight.rows.some(row=>row.event==="charged"&&row.drone===carrier+1);
  const handedOver=()=>flight.books.some(book=>book.type==="delivered"&&book.id===carried.id);
  const reserve=flight.watch.holding(3600,{...flight,until:()=>sentToCharge()||handedOver()});
  assert.deepEqual(reserve.problems,[]);
  assert.ok(sentToCharge(),"D"+(carrier+1)+" was never sent to charge");
  assert.ok(fleet.errands.some(e=>e.index===carrier&&e.id===carried.id&&e.carrying),"the parcel did not stay aboard D"+(carrier+1));
  const charging=flight.watch.holding(3600,{...flight,until:charged});
  assert.deepEqual(charging.problems,[]);
  assert.ok(charged(),"D"+(carrier+1)+" never finished charging");
  assert.ok(charging.sent.has(carrier));
  const after=flight.watch.holding(30,flight);
  assert.deepEqual(after.problems,[]);
  assert.ok(after.flown[carrier]<1e-6,"D"+(carrier+1)+" left its bay while held");
  assert.equal(flight.books.some(book=>book.type==="failed"),false);
  assert.equal(fleet.send("resume"),null);
  flight.feed(true);
  assert.ok(flight.runUntil(900,()=>flight.books.some(book=>book.type==="delivered"&&book.id===carried.id)),"the parcel was not delivered after Resume");
  const trip=flight.trips.find(report=>report.job?.id===carried.id);
  assert.equal(trip.outcome,"delivered");
  assert.ok(trip.held>0,"the trip does not say it was held");
  assert.equal(teaches(trip),false);
});

test("Stop while a drone is on its way to charge and others carry orders: only the charging drone goes on once the fleet stands, and the line names it",()=>{
  const flight=fleetOf(camp(),[60,60,60,60,60,60],3),{fleet,energy,poses}=flight;
  assert.ok(flight.runUntil(600,()=>fleet.errands.some(e=>e.kind==="deliver")),"no delivery started");
  const charger=poses.map((_,i)=>i).find(i=>!fleet.errands.some(e=>e.index===i));
  assert.equal(fleet.send("D"+(charger+1)+" go recharge"),null);
  flight.runUntil(1,()=>false);
  assert.equal(energy.snapshot(poses).drones[charger],"to charger");
  assert.ok(fleet.errands.some(e=>e.kind==="deliver"),"the delivery ended before Stop");
  fleet.stop();
  const hold=flight.watch.holding(120,{...flight,placing:true});
  assert.deepEqual(hold.problems,[]);
  assert.ok(hold.flown[charger]>1,"D"+(charger+1)+" did not go on to its charger");
  fleet.status();
  assert.deepEqual(flight.line,{activity:"Holding position",detail:"D"+(charger+1)+" charging"});
});

function countingClock(){
  let spent=0,calls=0;
  return {sliceMs:4,timer:()=>{calls+=1;return spent+=0.25;},get calls(){return calls;}};
}

const stands=flight=>flight.fleet.velocities.every(v=>v.x===0&&v.y===0&&v.z===0);
const moved=(flight,from)=>flight.poses.map((p,i)=>Math.hypot(p.x-from[i].x,p.y-from[i].y,p.z-from[i].z)/(flight.perMetre??1));

test("a fleet that stands with orders open and nobody sent plans nothing more until Resume",()=>{
  const clock=countingClock(),flight=fleetOf(camp(),[100,100,100,100,100,100],3,clock),{fleet}=flight;
  assert.ok(flight.runUntil(600,()=>fleet.errands.some(e=>e.kind==="deliver"&&!e.winch)),"no delivery started");
  fleet.stop();
  assert.ok(flight.runUntil(30,()=>stands(flight)&&fleet.errands.every(e=>!e.winch)),"the fleet never stood");
  flight.runUntil(2,()=>false);
  const before=clock.calls;
  flight.runUntil(60,()=>false);
  assert.equal(clock.calls-before,0,"the standing fleet planned for "+(clock.calls-before)+" slices");
  assert.ok(fleet.errands.some(e=>e.kind==="deliver"),"the open delivery was dropped");
});

test("a recharge typed while the fleet still brakes waits until the fleet stands, then only that drone goes",()=>{
  const flight=fleetOf(camp(),[60,60,60,60,60,60],3),{fleet,poses}=flight;
  const fast=()=>fleet.errands.some(e=>e.kind==="deliver"&&!e.winch&&Math.hypot(fleet.velocities[e.index].x,fleet.velocities[e.index].z)>8);
  assert.ok(flight.runUntil(600,fast),"no carrier ever flew fast");
  const charger=poses.map((_,i)=>i).find(i=>!fleet.errands.some(e=>e.index===i));
  fleet.stop();
  flight.runUntil(0.3,()=>false);
  assert.ok(!stands(flight),"the fleet had already stood");
  assert.equal(fleet.send("D"+(charger+1)+" go recharge"),null);
  const hold=flight.watch.holding(120,{...flight,placing:true});
  assert.deepEqual(hold.problems.filter(problem=>!problem.startsWith("the line said")),[]);
  assert.ok(hold.flown[charger]>1,"D"+(charger+1)+" never went to charge");
});

test("a recharge typed during the hold is heard for a few seconds, then the line says Holding position and names the charging drone until Resume",()=>{
  const flight=fleetOf(camp(),[60,60,60,60,60,60],3),{fleet,energy,poses,line}=flight;
  assert.ok(flight.runUntil(600,()=>fleet.errands.some(e=>e.kind==="deliver"&&!e.winch)),"no delivery started");
  const charger=poses.map((_,i)=>i).find(i=>!fleet.errands.some(e=>e.index===i)),name="D"+(charger+1);
  fleet.stop();
  assert.ok(flight.runUntil(30,()=>stands(flight)),"the fleet never stood");
  assert.equal(fleet.send(name+" go recharge"),null);
  fleet.status();
  assert.equal(line.activity,"To charger · "+name);
  flight.runUntil(9,()=>false);
  fleet.status();
  assert.deepEqual({...line},{activity:"Holding position",detail:name+" charging"},"nine seconds after the recharge was typed");
  assert.ok(flight.runUntil(600,()=>energy.snapshot(poses).drones[charger]==="charging"),name+" never docked");
  fleet.status();
  assert.deepEqual({...line},{activity:"Holding position",detail:name+" charging"},"while "+name+" charges");
  assert.equal(fleet.stopped,true);
});

test("Resume while a sent drone still flies sets the standing carriers going at once, not when the sent drone lands",()=>{
  const flight=fleetOf(camp(),[100,100,100,100,100,60],2,steppedClock()),{fleet,poses}=flight;
  assert.ok(flight.runUntil(600,()=>fleet.errands.some(e=>e.kind==="deliver"&&!e.winch)),"no delivery started");
  fleet.stop();
  assert.ok(flight.runUntil(30,()=>stands(flight)),"the fleet never stood");
  assert.equal(fleet.send("D6 go recharge"),null);
  flight.runUntil(2,()=>false);
  assert.ok(fleet.velocities[5].x!==0||fleet.velocities[5].z!==0||fleet.velocities[5].y!==0,"D6 was not flying");
  const carriers=fleet.errands.filter(e=>e.kind==="deliver"&&!e.winch&&e.index!==5).map(e=>e.index);
  assert.ok(carriers.length>0,"nobody carried an order");
  assert.equal(fleet.send("resume"),null);
  const from=poses.map(p=>({x:p.x,y:p.y,z:p.z}));
  flight.runUntil(2,()=>false);
  assert.ok(fleet.velocities[5].x!==0||fleet.velocities[5].z!==0||fleet.velocities[5].y!==0||flight.energy.snapshot(poses).drones[5]!=="to charger","D6 landed before the check");
  const flown=moved(flight,from);
  assert.ok(carriers.some(i=>flown[i]>0.5),"no carrier moved in the two seconds after Resume: "+carriers.map(i=>"D"+(i+1)+" "+flown[i].toFixed(2)+" m").join(", "));
});

test("a machine a person sent during one hold stands like everyone else at the next Stop",()=>{
  const site=camp(),flight=fleetOf(site,[60,60,60,60,60,60],3),{fleet,poses}=flight;
  flight.feed(false);
  flight.runUntil(20,()=>false);
  fleet.stop();
  flight.runUntil(5,()=>false);
  assert.equal(fleet.send("D2 come home"),null);
  flight.runUntil(1,()=>false);
  assert.equal(fleet.send("resume"),null);
  flight.runUntil(.5,()=>false);
  const home=fleet.errands.find(e=>e.index===1)?.point;
  assert.ok(home,"D2 has no way home");
  const away=Math.hypot(poses[1].x-home.x,poses[1].y-home.y,poses[1].z-home.z)/(site.city?.scale??1);
  fleet.stop();
  const hold=flight.watch.holding(30,flight);
  assert.deepEqual(hold.problems,[]);
  assert.ok(away>hold.flown[1]+1,"D2 was only "+away.toFixed(2)+" m from home");
});

test("a carrier the hold drained so far that it must charge soon after Resume keeps its parcel, charges with it aboard and then delivers it",()=>{
  const site=camp(),still={timer:()=>0};
  const stopWhileCarrying=()=>{
    const flight=fleetOf(site,[46,46,46,46,46,46],3,still);
    assert.ok(flight.runUntil(600,()=>flight.fleet.errands.some(e=>e.carrying&&!e.winch)),"no drone picked up a parcel");
    const carried=flight.fleet.errands.find(e=>e.carrying&&!e.winch);
    flight.feed(false);
    flight.fleet.stop();
    return {flight,carried,sentToCharge:()=>flight.rows.some(row=>row.event==="charge"&&row.drone===carried.index+1)};
  };
  const first=stopWhileCarrying();
  assert.ok(first.flight.runUntil(3600,first.sentToCharge),"the carrier never reached its reserve while held");
  const due=first.flight.fleet.clock;
  const twin=stopWhileCarrying(),{flight,carried}=twin;
  assert.equal(carried.id,first.carried.id);
  flight.runUntil(due-2-flight.fleet.clock,()=>false);
  assert.equal(twin.sentToCharge(),false,"the twin reached its reserve before Resume");
  assert.equal(flight.fleet.send("resume"),null);
  assert.ok(flight.runUntil(60,twin.sentToCharge),"the carrier did not have to charge after Resume");
  assert.ok(flight.fleet.errands.some(e=>e.index===carried.index&&e.id===carried.id&&e.carrying),"the parcel did not stay aboard");
  const charged=()=>flight.rows.some(row=>row.event==="charged"&&row.drone===carried.index+1);
  assert.ok(flight.runUntil(3600,charged),"the carrier never finished charging");
  const bay={...flight.poses[carried.index]};
  flight.runUntil(3,()=>false);
  const left=Math.hypot(flight.poses[carried.index].x-bay.x,flight.poses[carried.index].y-bay.y,flight.poses[carried.index].z-bay.z)/flight.perMetre;
  assert.ok(left>0.5,"D"+(carried.index+1)+" sat on its bay for three seconds after it was charged");
  assert.ok(flight.runUntil(900,()=>flight.books.some(book=>book.type==="delivered"&&book.id===carried.id)),"the parcel was not delivered");
  assert.equal(flight.books.some(book=>book.type==="failed"),false);
  const trip=flight.trips.find(report=>report.job?.id===carried.id);
  assert.ok(trip.held>0);
  assert.equal(teaches(trip),false);
});

test("Resume after a long hold takes nobody off a bay: whoever is charging, queued or on the way to charge at Resume charges first, and for an hour after it no drone drops to 12%",()=>{
  const bayBound=new Set(["charging","queued","to charger"]);
  const moments=[
    {name:"every drone has docked once during the hold and the fleet stands",site:chicago(),ready:(now,docked,still)=>docked.size===now.length&&still},
    {name:"one charging, one on the way",site:chicago(),ready:now=>now.includes("charging")&&now.includes("to charger")},
    {name:"one charging, one queued",site:withChargers(chicago(),1),ready:now=>now.includes("charging")&&now.includes("queued")}
  ];
  for(const {name,site,ready} of moments){
    const flight=fleetOf(site,[35,40,40,40,40,40],1,steppedClock());
    flight.feed(false);
    const states=()=>flight.energy.snapshot(flight.poses).drones;
    assert.ok(flight.runUntil(600,()=>flight.rows.some(row=>row.event==="charge")),name+": nobody was sent to charge");
    const sent=flight.rows.find(row=>row.event==="charge"),bay=flight.energy.chargers.find(charger=>charger.id===sent.charger),pose=flight.poses[sent.drone-1];
    const toBay=()=>Math.hypot(pose.x-bay.x,pose.z-bay.z),start=toBay();
    assert.ok(flight.runUntil(600,()=>toBay()<=start/2),name+": the first drone sent to charge never got halfway");
    flight.fleet.stop();
    const docked=new Set();
    assert.ok(flight.runUntil(3600,()=>{
      states().forEach((state,i)=>{if(state==="charging")docked.add(i);});
      return ready(states(),docked,flight.fleet.velocities.every(v=>v.x===0&&v.y===0&&v.z===0));
    }),name+": the hold never came to that moment");
    const waiting=new Map(states().map((state,i)=>[i,state]).filter(([,state])=>bayBound.has(state)));
    assert.equal(flight.fleet.send("resume"),null);
    const lowest=flight.poses.map((_,i)=>flight.energy.charge(i)),leftFirst=new Map(),atResume=flight.poses.map(p=>({...p})),strayed=flight.poses.map(()=>0);
    flight.runUntil(3600,()=>{
      states().forEach((state,i)=>{
        lowest[i]=Math.min(lowest[i],flight.energy.charge(i));
        if(waiting.has(i)&&!leftFirst.has(i)&&!bayBound.has(state))leftFirst.set(i,state);
        if(waiting.get(i)==="charging"&&!leftFirst.has(i))strayed[i]=Math.max(strayed[i],Math.hypot(flight.poses[i].x-atResume[i].x,flight.poses[i].y-atResume[i].y,flight.poses[i].z-atResume[i].z)/(site.city?.scale??1));
      });
      return false;
    });
    strayed.forEach((metres,i)=>assert.ok(metres<=1,name+": D"+(i+1)+", charging at Resume, flew "+metres.toFixed(1)+" m off its bay before it was charged"));
    for(const [i,state] of waiting)assert.equal(leftFirst.get(i),"charged",name+": D"+(i+1)+", "+state+" at Resume, became "+leftFirst.get(i)+" before it was charged");
    lowest.forEach((charge,i)=>assert.ok(charge>12,name+": D"+(i+1)+" fell to "+charge.toFixed(2)+"% within the hour after Resume"));
  }
});

test("Resume pressed while the fleet brakes frees it by the time the braking ends, with orders streaming and with a drone clicked during the braking",()=>{
  const stood=flight=>flight.fleet.velocities.every(v=>v.x===0&&v.y===0&&v.z===0);
  const stopNear=(site,seed)=>{
    const twin=fleetOf(site,undefined,seed,steppedClock());
    twin.runUntil(60,()=>false);
    const dispatched=()=>twin.rows.filter(row=>row.event==="dispatch").length,before=dispatched();
    assert.ok(twin.runUntil(600,()=>dispatched()>before),"seed "+seed+": no order was dispatched");
    const flight=fleetOf(site,undefined,seed,steppedClock());
    flight.runUntil(twin.fleet.clock-1,()=>false);
    return flight;
  };
  const cases=[
    ...[1,2,3].map(seed=>({name:"Chicago seed "+seed+", Stop a second before an order goes out",site:chicago(),seed,act:()=>{}})),
    ...[[chicago(),1],[chicago(),2],[camp(),2]].map(([site,seed])=>({name:(site.city?"Chicago":"camp")+" seed "+seed+", a click half a second into the braking",site,seed,
      act:flight=>{flight.runUntil(0.5,()=>false);const reach=site.city?60:22;flight.fleet.errand(flight.poses[0].x+reach,flight.poses[0].z+reach/2,"click");}}))
  ];
  for(const {name,site,seed,act} of cases){
    const flight=stopNear(site,seed);
    flight.fleet.stop();
    act(flight);
    flight.runUntil(1,()=>false);
    assert.equal(flight.fleet.send("resume"),null);
    flight.runUntil(60,()=>!flight.fleet.holding||stood(flight));
    flight.runUntil(2*frame,()=>!flight.fleet.holding);
    assert.equal(flight.fleet.holding,false,name+": the fleet stood still held after Resume");
  }
});

test("Resume while a clicked drone and a charging drone fly during the hold frees the fleet at once, and both still reach where they were sent",()=>{
  const flight=fleetOf(camp(),[100,100,100,100,100,60],2,steppedClock());
  flight.runUntil(60,()=>false);
  flight.fleet.stop();
  flight.runUntil(30,()=>flight.fleet.velocities.every(v=>v.x===0&&v.y===0&&v.z===0));
  flight.fleet.errand(flight.poses[0].x+22,flight.poses[0].z+11,"click");
  assert.equal(flight.fleet.send("D6 go recharge"),null);
  flight.runUntil(2,()=>false);
  const clicked=flight.fleet.errands.find(e=>e.kind==="click");
  assert.ok(clicked&&!clicked.arrived,"the clicked drone was not on its way");
  assert.ok(flight.fleet.velocities.some(v=>v.x!==0||v.z!==0));
  assert.equal(flight.fleet.send("resume"),null);
  flight.runUntil(2*frame,()=>!flight.fleet.holding);
  assert.equal(flight.fleet.holding,false,"Resume did not free the fleet while drones flew");
  assert.ok(flight.runUntil(120,()=>flight.fleet.errands.some(e=>e.id===clicked.id&&e.arrived)||flight.rows.some(row=>row.event==="arrived"&&row.drone===clicked.index+1)),"the clicked drone never got there");
  assert.ok(flight.runUntil(300,()=>flight.energy.snapshot(flight.poses).drones[5]==="charging"),"D6 never reached its bay");
});

for(const [way,stopNow] of [["typed",drone=>drone.send("stop")],["pressed",drone=>drone.stop()],["told to everyone",drone=>drone.send("everyone stop")]]){
  test("after Home a "+way+" Stop is the same Stop: everyone stands within braking distance, the line says Holding position, the button Resume, and the held trip does not teach",()=>{
    const page=pageOf(camp()),{drone}=page;
    assert.ok(page.runUntil(900,()=>drone.errands.some(e=>e.kind==="deliver")),"no delivery started");
    drone.send("home");
    assert.ok(page.runUntil(300,()=>page.rows.some(row=>row.event==="arrived"&&row.command==="Home")),"the fleet never got home");
    assert.ok(page.runUntil(900,()=>drone.errands.some(e=>e.kind==="deliver"&&!e.winch&&!e.arrived)),"no carrier was on its way after Home");
    page.runUntil(1,()=>false);
    const flying=drone.errands.filter(e=>e.kind==="deliver").map(e=>e.id),open=openOrders(page.books);
    stopNow(drone);
    const hold=page.watch.holding(60,page);
    assert.deepEqual(hold.problems,[],way+" Stop after Home");
    assert.equal(drone.send("resume"),null);
    const delivered=()=>open.every(id=>page.books.some(book=>book.type==="delivered"&&book.id===id));
    assert.ok(page.runUntil(900,delivered),"open orders were not delivered after Resume");
    for(const id of flying){
      const trip=page.trips.find(report=>report.job?.id===id&&report.outcome==="delivered");
      assert.ok(trip&&trip.held>0,"the trip for "+id+" does not say it was held ("+trip?.held+")");
      assert.equal(page.taught.includes(id),false,"the held trip for "+id+" taught the machine");
    }
  });
}

for(const [when,stopFirst] of [["in flight",false],["while the fleet brakes after Stop",true]]){
  test("a redirect refused "+when+" brakes every drone within its limits and never stops one in a single frame",()=>{
    const site=camp(),flight=fleetOf(site,[90,90,90,90,90,90],3),{fleet}=flight;
    assert.ok(flight.runUntil(120,()=>fleet.velocities.some(v=>Math.hypot(v.x,v.z)>6)),"no drone flew fast");
    if(stopFirst){fleet.stop();flight.runUntil(.3,()=>false);}
    const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
    const tooHigh=formation(space,{x:space.home.x+10,y:2.3,z:space.home.z+6},6).map(p=>({x:p.x,y:14,z:p.z}));
    const from=flight.rows.length;
    let before=fleet.velocities.map(v=>({...v})),across=0,lift=0;
    const measure=()=>{
      const now=fleet.velocities.map(v=>({...v}));
      now.forEach((v,i)=>{across=Math.max(across,Math.hypot(v.x-before[i].x,v.z-before[i].z)/frame);lift=Math.max(lift,Math.abs(v.y-before[i].y)/frame);});
      before=now;
      return false;
    };
    assert.equal(fleet.redirect(tooHigh),null);
    flight.runUntil(10,measure);
    assert.deepEqual(flight.rows.slice(from).filter(row=>row.event==="rejected").map(row=>row.message),["Not enough airspace for this formation"]);
    assert.ok(across<=droneLimits.braking+1e-6,"a drone changed speed across at "+across.toFixed(1)+" m/s2");
    assert.ok(lift<=Math.max(droneLimits.liftUp,droneLimits.liftBraking)+1e-6,"a drone changed speed in height at "+lift.toFixed(1)+" m/s2");
    assert.equal(fleet.stopped,stopFirst,stopFirst?"the refused redirect ended the Stop":"the refused redirect stopped the fleet");
  });
}

test("after Home a click and then a typed stop: the clicked drone stands within its braking distance under Holding position until Resume, then reaches the click",()=>{
  const page=pageOf(camp()),{drone}=page;
  page.runUntil(30,()=>false);
  drone.send("home");
  assert.ok(page.runUntil(300,()=>page.rows.some(row=>row.event==="arrived"&&row.command==="Home")),"the fleet never got home");
  const at=drone.poses[3];
  assert.equal(drone.go(at.x+30,at.z+10,"the far gate"),null);
  page.runUntil(3,()=>false);
  drone.send("stop");
  const hold=page.watch.holding(60,{...page,placing:true});
  assert.deepEqual(hold.problems,[]);
  assert.equal(drone.send("resume"),null);
  assert.ok(page.runUntil(120,()=>page.rows.some(row=>row.event==="arrived"&&row.command==="the far gate")),"the clicked drone never got there after Resume");
});

function sendToChargeNext(energy,index){
  const due=energy.due;
  energy.due=(poses,dt,keep)=>{
    const result=due(poses,dt,keep);
    if(!result.checked)return result;
    energy.due=due;
    return {...result,leave:[...result.leave,energy.request(index,poses[index])]};
  };
}

test("a parcel handed on while its winch is down at the pickup is collected only by a drone that has come to the pickup, with nothing aboard until then",()=>{
  const site=camp(),flight=fleetOf(site,[40,40,40,40,40,40],1),{fleet}=flight;
  flight.feed(false);
  const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop"),parcel=parcelKinds[0];
  fleet.deliver({id:"W1",kind:"deliver",from,to,parcel,payload:parcel.kg,due:3600});
  const errand=()=>fleet.errands.find(e=>e.id==="W1"),collected=()=>flight.books.some(book=>book.type==="pickup"&&book.id==="W1");
  assert.ok(flight.runUntil(300,()=>errand()?.winch?.stage==="pickup"&&errand().carrying),"the parcel was never hooked at the pickup");
  sendToChargeNext(flight.energy,errand().index);
  assert.ok(flight.runUntil(5,()=>flight.rows.some(row=>row.event==="released")),"the carrier was not sent to charge");
  const problems=[];
  flight.runUntil(600,()=>{
    const job=errand(),atPickup=Boolean(job)&&job.set.x===from.set.x&&job.set.z===from.set.z;
    if(atPickup&&job.winch&&!job.arrived)problems.push("D"+(job.index+1)+" winched before it reached the pickup");
    if(atPickup&&job.carrying&&!(job.winch&&job.winch.t>=job.winch.down))problems.push("D"+(job.index+1)+" had the parcel aboard before collecting it");
    return collected();
  });
  assert.deepEqual([...new Set(problems)],[]);
  assert.ok(collected(),"the parcel was never collected");
});

const pageText=readFileSync(new URL("../../scripts/world_lab.html",import.meta.url),"utf8");
function pageReads(){
  const read=pattern=>pageText.match(pattern)?.[1]??null;
  return {button:read(/put\("halt",drone\?\.(\w+)\?/),press:read(/\$\("halt"\)\.onclick = \(\) => \{\s*if\(drone\?\.(\w+)\)/),halted:read(/if\(drone\?\.(\w+)\)\{live\?\.halted\(\);decisions\.keeper\.halted\(\);\}/)};
}

function homeWithCarrierOut(){
  const page=pageOf(camp()),{drone}=page;
  assert.ok(page.runUntil(900,()=>drone.errands.some(e=>e.kind==="deliver")),"no delivery started");
  drone.send("home");
  assert.ok(page.runUntil(300,()=>page.rows.some(row=>row.event==="arrived"&&row.command==="Home")),"the fleet never got home");
  assert.ok(page.runUntil(900,()=>drone.errands.some(e=>e.kind==="deliver"&&!e.winch&&!e.arrived)),"no carrier was on its way after Home");
  return page;
}

test("after Home, while carriers deliver, the page's button reads Stop, and pressing it is the same Stop as anywhere",()=>{
  const reads=pageReads();
  assert.ok(reads.button&&reads.button===reads.press,"the button's label and its press read different things: "+JSON.stringify(reads));
  const page=homeWithCarrierOut(),{drone}=page;
  let survey=0;
  page.runUntil(30,()=>{if(drone[reads.button])survey++;return false;});
  assert.equal(survey,0,"the button read Survey for "+survey+" frames while drones delivered after Home");
  if(drone[reads.press])drone.send("resume");
  else drone.stop("Holding position");
  const hold=page.watch.holding(20,page);
  assert.deepEqual(hold.problems,[],"pressing the button after Home");
});

test("a delivery placed after Home teaches: the page marks no open order stopped, for the learner or for the decision record, while drones deliver after Home",()=>{
  const reads=pageReads();
  assert.ok(reads.halted,"the page no longer tells the learner and the decision record about a Stop in one statement");
  assert.equal(reads.halted,reads.press,"the page tells the learner and the record about a Stop on drone."+reads.halted+", but its button resumes on drone."+reads.press);
  const page=homeWithCarrierOut(),{drone}=page,homeAt=page.books.length,markedStopped=new Set();
  const placedAfterHome=()=>new Set(page.books.slice(homeAt).filter(book=>book.type==="order").map(book=>book.id));
  const taughtAfterHome=()=>page.taught.some(id=>placedAfterHome().has(id)&&!markedStopped.has(id));
  page.runUntil(1800,()=>{
    if(drone[reads.halted])openOrders(page.books).forEach(id=>markedStopped.add(id));
    return taughtAfterHome();
  });
  assert.equal(markedStopped.size,0,"the page marked "+markedStopped.size+" open orders as stopped after Home");
  assert.ok(taughtAfterHome(),"no delivery placed after Home taught");
});

for(const way of ["just before","just after"])
  test("an order handed out in the same tick as Stop, "+way+" it, moves nobody beyond braking, keeps the button on Resume and the line on Holding position, and is delivered after Resume",()=>{
    const flight=fleetOf(camp(),[100,100,100,100,100,100],3),{fleet}=flight;
    flight.feed(false);
    assert.ok(flight.runUntil(60,()=>!stands(flight)),"the survey never set off");
    const order=createOrderStream(camp(),{seed:5}).next(Infinity,0);
    if(way==="just before"){fleet.deliver(order);fleet.stop();}
    else{fleet.stop();fleet.deliver(order);}
    assert.equal(fleet.stopped,true,"the button read Stop in the same tick");
    const hold=flight.watch.holding(60,{...flight,placing:true});
    assert.deepEqual(hold.problems,[]);
    const handed=flight.rows.filter(row=>row.event==="dispatch"&&row.id===order.id).length;
    assert.equal(handed,way==="just before"?1:0,order.id+" was handed out "+handed+" times before Resume");
    assert.equal(fleet.send("resume"),null);
    assert.ok(flight.runUntil(900,()=>flight.books.some(book=>book.type==="delivered"&&book.id===order.id)),order.id+" was not delivered after Resume");
  });
