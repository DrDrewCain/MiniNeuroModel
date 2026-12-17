import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy,policy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds} from "../../scripts/delivery.js";
import {describeEvent} from "../../scripts/lab_controls.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8ClampedArray(160*96*4),frame=1/60;
const camp=()=>placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
const storm={temperature:5,windSpeed:16,windGust:25,windToward:[1,0]};
const calm={temperature:5,windSpeed:2,windGust:3,windToward:[1,0]};

function carrierRun({dropCost=()=>null}={}){
  let weather=null;
  const site=camp(),space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop"),parcel=parcelKinds[0];
  const real=createEnergy(space,6,{levels:[60,60,60,60,60,60]});
  const endsAtDrop=path=>Math.abs(path.at(-1).x-to.set.x)<1e-9&&Math.abs(path.at(-1).z-to.set.z)<1e-9;
  const priced=(at,path,options)=>endsAtDrop(path)?dropCost()??real.pathCost(at,path,options):real.pathCost(at,path,options);
  const energy=new Proxy(real,{get:(target,key)=>key==="pathCost"?priced:Reflect.get(target,key)});
  const rows=[],books=[],trips=[],line={activity:"",detail:""},clock={now:0};
  const fleet=createFleet(space,poses,row=>rows.push({...row,at:clock.now,usedNow:[...real.used],chargeNow:poses.map((_,i)=>real.charge(i))}),(activity,detail="")=>{line.activity=activity;line.detail=detail;},
    {energy,air:()=>weather,ledger:{record:event=>{books.push(event);return {accepted:true};}}});
  fleet.onTrip(trip=>trips.push(trip));
  fleet.send("survey");
  fleet.deliver({id:"W1",kind:"deliver",from,to,parcel,payload:parcel.kg,due:3600});
  const run=(seconds,done=()=>false)=>{
    for(let n=0;n<seconds*60&&!done();n++){
      fleet.tick(frame);
      clock.now=fleet.clock;
      if(fleet.scanning)fleet.observe(blank,160,96);
    }
    return done();
  };
  const errand=()=>fleet.errands.find(e=>e.id==="W1");
  const booked=type=>books.find(book=>book.type===type&&book.id==="W1");
  const carrier=()=>rows.find(row=>row.event==="dispatch"&&row.id==="W1")?.drone-1;
  const flyingToDrop=()=>{const job=errand();return Boolean(job?.carrying&&!job.winch&&job.set.x===to.set.x&&job.set.z===to.set.z&&Math.hypot(...Object.values(fleet.velocities[job.index]))>1);};
  const sentToCharge=()=>rows.some(row=>row.event==="charge"&&row.drone===carrier()+1);
  const setWeather=next=>{weather=next;};
  const sendCarrierToCharge=()=>{
    const due=real.due;
    real.due=(at,dt,keep)=>{
      const result=due(at,dt,keep);
      if(!result.checked)return result;
      real.due=due;
      return {...result,leave:[...result.leave,real.request(carrier(),at[carrier()])]};
    };
  };
  return {fleet,energy:real,poses,rows,books,trips,line,run,errand,booked,carrier,flyingToDrop,sentToCharge,sendCarrierToCharge,setWeather,to};
}

function stormOnTheWay(run){
  assert.ok(run.run(600,run.flyingToDrop),"the parcel never left the pickup");
  run.setWeather(storm);
  run.sendCarrierToCharge();
  assert.ok(run.run(10,run.sentToCharge),"the carrier was not sent to charge in the storm");
}

test("a carrier sent to charge in a storm keeps its parcel, charges, and delivers it after, and its trip report counts the energy the trip used and the seconds of the stop, and names the stop among its waits",()=>{
  const run=carrierRun();
  stormOnTheWay(run);
  run.setWeather(calm);
  const i=run.carrier(),charged=[];
  run.run(900,()=>{
    if(run.energy.snapshot(run.poses).drones[i]==="charging"&&run.errand()?.carrying&&!charged.length){run.fleet.status();charged.push(run.line.activity);}
    return Boolean(run.booked("delivered")||run.booked("failed"));
  });
  assert.equal(run.booked("failed"),undefined,"W1 was given up: "+run.booked("failed")?.reason);
  assert.equal(run.booked("delivered")?.vehicle,"D"+(i+1),"W1 was not delivered by its carrier");
  assert.ok(charged.length>0,"the carrier never charged with the parcel aboard");
  assert.match(charged[0],/^Charging/,"while it charged with the parcel aboard the line said: "+charged[0]);
  const sent=run.rows.find(row=>row.event==="dispatch"&&row.id==="W1"),done=run.rows.find(row=>row.event==="delivered"&&row.command===sent.command);
  const trip=run.trips.find(report=>report.job?.id==="W1");
  assert.equal(trip.outcome,"delivered");
  assert.ok(Math.abs(trip.seconds-(done.at-sent.at))<=2*frame,"the trip took "+trip.seconds.toFixed(2)+" s, the order "+(done.at-sent.at).toFixed(2)+" s from dispatch to delivery");
  const used=done.usedNow[i]-sent.usedNow[i],readings=sent.chargeNow[i]-done.chargeNow[i];
  assert.ok(Math.abs(trip.energy-used)<1e-6,"the trip says "+trip.energy.toFixed(3)+"% where the drone used "+used.toFixed(3)+"%");
  assert.ok(Math.abs(trip.energy-readings)>1,"the trip energy is the difference of two charge readings with a charge in between");
  const charging=trip.legs.reduce((sum,leg)=>sum+leg.waits.charging,0);
  assert.ok(charging>0,"the trip report names "+charging+" s of charging");
});

const near=(a,b,units)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)<=units;

function chargedInStorm(run){
  stormOnTheWay(run);
  const i=run.carrier(),charged=()=>run.rows.find(row=>row.event==="charged"&&row.drone===i+1);
  assert.ok(run.run(900,()=>Boolean(charged())),"the carrier never finished charging in the storm");
  return {i,row:charged(),bay:{...run.poses[i]},stateOf:()=>run.energy.snapshot(run.poses).drones[i]};
}

test("in wind the craft cannot fly a carrier waits at a charger with its parcel, the record and the line say it waits for the wind, it sets off once the wind eases, and its trip report names that wait the wind's",()=>{
  const run=carrierRun(),{i,row,bay,stateOf}=chargedInStorm(run);
  assert.match(describeEvent(row),/wind/,"the record says: "+describeEvent(row));
  run.fleet.status();
  assert.match(run.line.detail,new RegExp("D"+(i+1)+"[^·]*wind"),"the line says: "+run.line.detail);
  run.fleet.stop();
  run.fleet.status();
  assert.match(run.line.detail,new RegExp("D"+(i+1)+" waiting[^·]*wind"),"during a Stop the line says: "+run.line.detail);
  assert.equal(run.fleet.send("resume"),null);
  const away=[];
  run.run(120,()=>{
    if(!run.errand()?.carrying)away.push("the parcel left the carrier");
    else if(!near(run.poses[i],bay,10)&&stateOf()==="working")away.push("D"+(i+1)+" flew off "+Math.hypot(run.poses[i].x-bay.x,run.poses[i].z-bay.z).toFixed(1)+" units from the charger");
    return away.length>0;
  });
  assert.deepEqual(away,[]);
  assert.equal(run.booked("failed"),undefined,"W1 was given up: "+run.booked("failed")?.reason);
  run.setWeather(calm);
  assert.ok(run.run(900,()=>Boolean(run.booked("delivered")||run.booked("failed"))),"W1 was neither delivered nor given up after the wind eased");
  assert.equal(run.booked("delivered")?.vehicle,"D"+(i+1),"W1 was not delivered by its carrier after the wind eased");
  run.fleet.status();
  assert.doesNotMatch(run.line.detail,/wind/,"the line still says: "+run.line.detail);
  const trip=run.trips.find(report=>report.job?.id==="W1"),wind=trip.legs.reduce((sum,leg)=>sum+leg.waits.wind,0);
  assert.ok(wind>=120,"the trip report names "+wind+" s of waiting for the wind");
});

test("a carrier charged and waiting for the wind gives its bay to a drone that queues for that charger, as any charged drone would",()=>{
  const run=carrierRun(),{i,bay}=chargedInStorm(run);
  const charger=run.rows.find(row=>row.event==="charge"&&row.drone===i+1).charger;
  const queuedThere=()=>run.rows.some(row=>row.event==="charge"&&row.drone!==i+1&&row.queued&&row.charger===charger);
  assert.ok(run.run(600,queuedThere),"no drone queued for "+charger+" while the carrier waited there");
  const states=()=>run.energy.snapshot(run.poses).drones;
  const takenBy=()=>run.poses.findIndex((pose,j)=>j!==i&&near(pose,bay,.05)&&states()[j]==="charging");
  assert.ok(run.run(120,()=>takenBy()>=0),"the carrier kept the bay while D"+(run.rows.find(row=>row.event==="charge"&&row.queued&&row.charger===charger&&row.drone!==i+1)?.drone)+" queued for it");
  assert.equal(run.errand()?.carrying,true,"the carrier lost its parcel while giving way");
  assert.equal(run.booked("failed"),undefined,"W1 was given up: "+run.booked("failed")?.reason);
});

for(const [name,price,outcome] of [["within reach of a charged battery but not of the charge it has",()=>policy.fullAt-policy.reserve-10,"delivered"],["beyond reach of even a full battery",()=>100-policy.reserve+1,"failed"]]){
  test("a parcel whose drop lies "+name+" is "+outcome,()=>{
    let dear=false;
    const run=carrierRun({dropCost:()=>dear?price():null});
    assert.ok(run.run(600,run.flyingToDrop),"the parcel never left the pickup");
    dear=true;
    run.setWeather(storm);
    run.sendCarrierToCharge();
    assert.ok(run.run(10,run.sentToCharge),"the carrier was not sent to charge in the storm");
    assert.ok(run.energy.charge(run.carrier())-price()<=policy.reserve,"the charge the carrier had would have reached the drop");
    run.setWeather(calm);
    run.run(900,()=>Boolean(run.booked("delivered")||run.booked("failed")));
    assert.equal(Boolean(run.booked(outcome)),true,"W1 was "+(run.booked("failed")?"given up: "+run.booked("failed").reason:run.booked("delivered")?"delivered":"neither delivered nor given up"));
    if(outcome==="failed")assert.match(run.booked("failed").reason,/reach/);
  });
}

test("a carrier waiting for the wind, asked to go home, says it waits for the wind with the parcel aboard and flies it there once the wind eases, not when it will set it down",()=>{
  const run=carrierRun(),{i}=chargedInStorm(run);
  const said=run.fleet.send("D"+(i+1)+" home")??"";
  assert.match(said,new RegExp("^D"+(i+1)+" is carrying the food bag to .+, and waits for the wind with it aboard: it flies it there once the wind eases\\. Nothing was changed; ask again after the drop\\.$"),said);
  assert.equal(run.errand()?.carrying,true,"the carrier lost its parcel");
});

test("while a carrier waits for the wind on a bay, the drones queued for its charger still get to charge, and no drone's charge falls while it waits",()=>{
  const air={now:{temperature:-2,windSpeed:3,windGust:4.5,windToward:[.6,.8]}};
  const site=camp(),space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const energy=createEnergy(space,6,{levels:[85,86,87,88,89,89.5]}),rows=[],planner={ms:0};
  const fleet=createFleet(space,poses,row=>rows.push(row),()=>{},{energy,air:()=>air.now,sliceMs:4,timer:()=>planner.ms+=.25,ledger:{record:()=>({accepted:true})}});
  const run=(seconds,done=()=>false)=>{
    for(let n=0;n<seconds*60;n++){
      fleet.tick(frame);
      if(fleet.scanning)fleet.observe(blank,160,96);
      if(done())return true;
    }
    return false;
  };
  fleet.send("survey");
  run(1);
  const picks=site.points.filter(point=>point.role==="pickup"),drops=site.points.filter(point=>point.role==="drop"),parcel=parcelKinds[0];
  for(let k=0;k<5;k++)fleet.deliver({id:"W"+k,kind:"deliver",from:picks[k%picks.length],to:drops[k%drops.length],parcel,payload:2,due:900,placed:"auto"});
  assert.ok(run(300,()=>fleet.errands.some(errand=>errand.carrying&&!errand.winch)),"no parcel left its pickup");
  air.now={temperature:-2,windSpeed:24,windGust:36,windToward:[.6,.8]};
  assert.ok(run(900,()=>rows.some(row=>row.event==="charged"&&row.waiting)),"no carrier charged and then waited for the wind on its bay");
  const waitedAt=fleet.clock,span=300,samples=[],queuedAt=new Map(),flown=new Map(),charged=new Set();
  let last=poses.map(p=>({x:p.x,y:p.y,z:p.z})),before=energy.snapshot(poses).drones;
  run(3*span,()=>{
    const at=fleet.clock-waitedAt,states=energy.snapshot(poses).drones;
    states.forEach((state,i)=>{
      if(state==="queued"&&before[i]!=="queued"&&at>=span&&at<2*span){queuedAt.set(i,at);flown.set(i,0);charged.delete(i);}
      if(!queuedAt.has(i))return;
      flown.set(i,(flown.get(i)??0)+Math.hypot(poses[i].x-last[i].x,poses[i].y-last[i].y,poses[i].z-last[i].z));
      if(state==="charging")charged.add(i);
    });
    last=poses.map(p=>({x:p.x,y:p.y,z:p.z}));
    before=states;
    samples.push({at,charges:poses.map((_,i)=>energy.charge(i))});
    return false;
  });
  const queued=[...queuedAt.keys()],named=indices=>indices.map(i=>"D"+(i+1));
  assert.ok(queued.length>0,"no drone queued for a charger between "+span+" and "+2*span+" s after the carrier began to wait");
  assert.deepEqual(named(queued.filter(i=>!(flown.get(i)>0))),[],"drones that queued for a charger and did not move again");
  assert.deepEqual(named(queued.filter(i=>!charged.has(i))),[],"drones that queued for a charger and did not charge after");
  const early=samples.filter(sample=>sample.at<=span),late=samples.filter(sample=>sample.at>=2*span);
  const lowestEarly=i=>Math.min(...early.map(sample=>sample.charges[i])),highestLate=i=>Math.max(...late.map(sample=>sample.charges[i]));
  const fell=poses.map((_,i)=>highestLate(i)<lowestEarly(i)?"D"+(i+1)+" at least "+lowestEarly(i).toFixed(1)+"% in the first "+span+" s of the wait, at most "+highestLate(i).toFixed(1)+"% in its last "+span+" s":null);
  assert.deepEqual(fell.filter(Boolean),[]);
});
