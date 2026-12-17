import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds,hoverOver} from "../../scripts/delivery.js";
import {chooseVehicle,bidRow} from "../../scripts/dispatch.js";
import {decisionRecord,compared} from "../../scripts/thoughts.js";
import {createDecisionKeeper} from "../../scripts/decision_keeper.js";
import {decisionView} from "../../scripts/decision_view.js";
import {createLiveModel,startLearner} from "../../scripts/live_model.js";
import {serveLearner} from "../../scripts/learner_service.js";
import {mapStore} from "./lesson_store.mjs";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8ClampedArray(160*96*4),frame=1/60;
const storm={temperature:5,windSpeed:16,windGust:25,windToward:[1,0]};
const calm={temperature:5,windSpeed:2,windGust:3,windToward:[1,0]};
const VISIT="0123456789abcdef0123456789abcdef";
const made=()=>({model:"06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357",lessons:0,learner:1,physics:1,planner:1,seed:null});
const settle=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};
const kerbAt=(x,z)=>({x:x+.5,z,d:.5,metres:2});

function learnerWorker(){
  const worker={onmessage:null,onerror:null,terminate(){}};
  const serve=serveLearner({post:message=>setImmediate(()=>worker.onmessage?.({data:structuredClone(message)})),store:mapStore()});
  worker.postMessage=message=>serve(structuredClone(message));
  return worker;
}

function readingModel(){
  const model={refusing:false,status:()=>({state:"ready"}),
    hidden:()=>Promise.resolve(model.refusing?{refused:"too long"}:{hidden:[Float32Array.from({length:8},(_,i)=>i+1)],tokens:[60],forwardMs:900})};
  return model;
}

function streetRover(id,{x,z}){
  return {id,kind:"rover",air:false,speed:2,payload:20,range:5000,busy:false,charge:90,pose:()=>({x,y:0,z,yaw:0}),
    routeTo:(point,from)=>{const length=Math.hypot(point.x-from.x,point.z-from.z);return {length,seconds:length/2,climb:0,energy:length*.01,spare:90-length*.02-12};},
    assign:()=>true};
}

function campWithRecord({minimac=null,levels=[60,60,60,60,60,60]}={}){
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const energy=createEnergy(space,6,{levels});
  const written=[],rows=[],trips=[],weather={now:calm},followers=[];
  const keeper=createDecisionKeeper({store:{add:record=>{written.push(record);return Promise.resolve("added");}},visit:VISIT,made,minimac:()=>minimac});
  const fleet=createFleet(space,poses,row=>{rows.push(row);if(row.event==="dispatch")for(const follower of followers)follower.dispatched(row);},()=>{},
    {energy,air:()=>weather.now,ledger:{record:event=>{for(const follower of followers)follower.booked(event);return {accepted:true};},enrol:()=>({accepted:true})}});
  const around={kindOf:id=>fleet.vehicles.find(vehicle=>vehicle.id===id)?.kind??null,air:()=>weather.now,scale:1};
  const follow=follower=>{followers.push(follower);follower.use("camp",around);follower.follow(fleet);};
  follow(keeper);
  async function run(seconds,done=()=>false){
    for(let n=0;n<seconds*60&&!done();n++){
      fleet.tick(frame);
      if(fleet.scanning)fleet.observe(blank,160,96);
      if(n%60===59)await settle();
    }
    await settle();
    return done();
  }
  const pickup=site.points.find(point=>point.role==="pickup"),drops=site.points.filter(point=>point.role==="drop");
  const order=(id,k)=>({id,kind:"deliver",from:pickup,to:drops[k%drops.length],parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:3600,placed:"auto"});
  fleet.onTrip(trip=>trips.push(trip));
  return {site,space,poses,energy,fleet,keeper,written,rows,trips,weather,follow,run,pickup,order};
}

test("a drone the wind keeps from an order is kept in the record as ruled out by the wind and shown as too windy, from the fleet's own dispatch row",async()=>{
  const camp=campWithRecord(),{fleet,written,weather,pickup}=camp;
  fleet.send("survey");
  await camp.run(2);
  weather.now=storm;
  await camp.run(1);
  assert.deepEqual(fleet.join(streetRover("R1",pickup),kerbAt),{accepted:true});
  fleet.deliver(camp.order("A1",0));
  await settle();
  const [decision]=written;
  assert.equal(decision?.machine,"R1","the rover did not take the order the storm keeps the drones from");
  const drones=decision.steps.filter(step=>step.kind==="drone");
  assert.equal(drones.length,6,"not every drone was compared");
  assert.deepEqual(drones.map(step=>step.ruled),drones.map(()=>"wind"));
  const view=decisionView(decision,null),ruled=[...view.shown,...view.more].filter(row=>row.ruled);
  assert.deepEqual(ruled.map(row=>row.line),["cannot fly there: too windy"]);
  assert.deepEqual(ruled[0].name.split(/, | and /).sort(),["D1","D2","D3","D4","D5","D6"]);
});

test("the record and the learner say the same about every trip, from the trips themselves: a delivery after Home teaches, one across a Stop, one MiniMac never read, one that charged and waited for the wind and one that charged on the way do not",async()=>{
  const model=readingModel(),learner=startLearner({worker:learnerWorker}),clock={ms:0};
  const live=createLiveModel({model,learner,now:()=>clock.ms});
  const camp=campWithRecord({minimac:live}),{fleet,energy,poses,written,rows,trips,weather}=camp;
  camp.follow(live);
  const run=async(seconds,done)=>{const result=await camp.run(seconds,()=>{clock.ms=1000*fleet.clock;return done?.()??false;});return result;};
  const ended=id=>()=>trips.some(trip=>trip.job?.id===id);
  const carrier=id=>rows.find(row=>row.event==="dispatch"&&row.id===id)?.drone-1;
  const learned=[];
  async function deliver(id,k,during=async()=>{}){
    const before=learner.state().lessons;
    fleet.deliver(camp.order(id,k));
    await during();
    assert.ok(await run(1200,ended(id)),id+" never ended");
    await settle();
    learned.push([id,learner.state().lessons-before]);
  }
  await settle();
  fleet.send("survey");
  await run(2);
  fleet.send("home");
  assert.ok(await run(300,()=>rows.some(row=>row.event==="arrived"&&row.command==="Home")),"the fleet never got home");
  assert.deepEqual({stopped:fleet.stopped,holding:fleet.holding},{stopped:false,holding:true});
  await deliver("S1",0);
  model.refusing=true;
  await deliver("S2",1);
  model.refusing=false;
  await deliver("S3",2,async()=>{
    assert.ok(await run(300,()=>fleet.errands.some(errand=>errand.id==="S3"&&!errand.arrived)),"S3 never set off");
    await run(5);
    fleet.stop();
    await run(10);
    assert.equal(fleet.send("resume"),null);
  });
  const chargeOnTheWay=async(id,weatherThere)=>{
    const flyingToDrop=()=>{const job=fleet.errands.find(errand=>errand.id===id);return Boolean(job?.carrying&&!job.winch&&Math.hypot(...Object.values(fleet.velocities[job.index]))>1);};
    assert.ok(await run(600,flyingToDrop),"the parcel never left the pickup");
    weather.now=weatherThere;
    const due=energy.due,i=carrier(id),charged=rows.filter(row=>row.event==="charged"&&row.drone===i+1).length;
    energy.due=(at,dt,keep)=>{
      const result=due(at,dt,keep);
      if(!result.checked)return result;
      energy.due=due;
      return {...result,leave:[...result.leave,energy.request(i,at[i])]};
    };
    assert.ok(await run(900,()=>rows.filter(row=>row.event==="charged"&&row.drone===i+1).length>charged),"the carrier of "+id+" never finished charging");
    await run(30);
    weather.now=calm;
  };
  await deliver("S4",3,()=>chargeOnTheWay("S4",storm));
  await deliver("S5",4,()=>chargeOnTheWay("S5",calm));
  const tripOf=id=>trips.find(trip=>trip.job?.id===id);
  const waited=(id,key)=>tripOf(id).legs.reduce((sum,leg)=>sum+leg.waits[key],0);
  assert.ok(waited("S3","held")>0,"S3 was never held by the Stop");
  assert.ok(waited("S4","wind")>0,"S4 never waited for the wind");
  assert.equal(tripOf("S4").held,0,"the wait for the wind counted as a Stop");
  assert.ok(waited("S5","charging")>0,"S5 never charged on the way");
  assert.equal(waited("S5","wind"),0,"S5 waited for the wind in calm air");
  const outcomeOf=id=>written.find(record=>record.type==="outcome"&&record.id===written.find(decision=>decision.type==="decision"&&decision.order===id)?.id);
  const said=learned.map(([id,lessons])=>({order:id,taught:outcomeOf(id)?.taught,why:outcomeOf(id)?.why,learned:lessons}));
  assert.deepEqual(said,[
    {order:"S1",taught:true,why:null,learned:1},
    {order:"S2",taught:false,why:"not read",learned:0},
    {order:"S3",taught:false,why:"fleet stopped",learned:0},
    {order:"S4",taught:false,why:"waited for wind or charge",learned:0},
    {order:"S5",taught:false,why:"waited for wind or charge",learned:0}]);
  assert.deepEqual([outcomeOf("S1").seconds,outcomeOf("S1").energy],[tripOf("S1").seconds,tripOf("S1").energy]);
});

test("a drone refused for charge by the cautious price is shown by its limit alone, so no expected-price figure stands beside a refusal it does not explain",()=>{
  const flat=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  const priced=levels=>{
    const camp=campWithRecord({levels}),{site,space,poses,fleet}=camp;
    const from=site.points.reduce((far,point)=>flat(point,poses[0])>flat(far,poses[0])?point:far);
    const to=site.points.filter(point=>point!==from).reduce((near,point)=>flat(point,from)<flat(near,from)?point:near);
    const order={id:"P1",kind:"deliver",from:hoverOver(space,from.set),to:hoverOver(space,to.set),parcel:parcelKinds[0],payload:1.2,due:3600,at:fleet.clock};
    return chooseVehicle(fleet.vehicles.filter(vehicle=>vehicle.id==="D1"||vehicle.id==="D2"),order);
  };
  const [toPickup,toDrop]=priced([100,100,100,100,100,100]).bids.find(offer=>offer.vehicle==="D1").legs;
  const pick=priced([100-toDrop.spare+toPickup.energy+(toPickup.price-toPickup.energy)/10,100,100,100,100,100]);
  const refused=pick.bids.find(offer=>offer.vehicle==="D1");
  assert.equal(pick.vehicle?.id,"D2");
  assert.equal(refused?.cause,"charge","D1 was not refused for its charge");
  const [pickupLeg,dropLeg]=refused.legs;
  assert.ok(dropLeg.spare-pickupLeg.energy>0,"the expected price would not have refused D1 either");
  const row={vehicle:"D2",bids:pick.bids.map(bidRow),rule:pick.rule,busy:pick.busy,unseen:pick.unseen,allowed:3600};
  const decision=decisionRecord({visit:VISIT,order:"P1",offer:1,place:"camp",from:null,to:null,machine:"D2",kind:"drone",t:0,text:null,template:1,
    ...compared(row,()=>undefined),by:"planner",why:"not earned yet",made:made()});
  const view=decisionView(decision,null);
  const said=[view.title,view.places,view.note,view.who,view.why,view.lately,view.reason,...view.result,view.legend,...[...view.shown,...view.more].map(item=>item.name+" "+item.line),view.moreLabel,view.counts];
  assert.deepEqual(said.filter(line=>typeof line==="string"&&/\bD1\b/.test(line)),["D1 has too little charge"]);
});
