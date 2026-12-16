import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {groundObstacles,groundNetwork,createGroundFleet,crossingOpen,GROUND_KINDS,GROUND_WALKERS} from "../../scripts/ground.js";
import {smallStreets,guestClauses} from "./guest_contract.mjs";

const defaultStreets=smallStreets(),streets=defaultStreets;
const sourceOf=model=>JSON.parse(readFileSync(new URL("../../assets/models/"+model+".json",import.meta.url))).source;

function groundGuests(kind,streets=defaultStreets){
  const net=groundNetwork(streets.graph,{obstacles:groundObstacles(),scale:streets.scale,kind});
  const source=sourceOf(net.spec.model);
  const make=({charge=100,drain=0,blocked=()=>false,crossing=(node,time)=>crossingOpen(net,node,time)}={})=>{
    const fleet=createGroundFleet(net,{home:streets.home,count:1,seed:1,charge,drain,source,crossing,clear:()=>!blocked()});
    return {guest:fleet.vehicles[0],step:dt=>fleet.step(dt)};
  };
  return {net,source,make};
}

for(const kind of ["rover","walker"]){
  const {net,source,make}=groundGuests(kind);
  for(const clause of guestClauses(make,{jobs:streets.jobs,scale:streets.scale,carries:source.carries}))test(kind+": "+clause.name,clause.run);
  test(kind+": reserve, consumption per km, load and unload seconds come from the kind and carries from the model's manifest source",()=>{
    const {guest}=make(),spec=GROUND_KINDS[kind];
    assert.equal(net.spec,spec);
    assert.deepEqual({reserve:guest.reserve,whPerKm:guest.whPerKm,load:guest.loadSeconds,unload:guest.unloadSeconds,carries:[...guest.carries]},{reserve:spec.reserve,whPerKm:spec.whPerKm,load:spec.load,unload:spec.unload,carries:source.carries});
  });
  test(kind+": a machine starts knowing no time lost to giving way, learns the seconds per km it stood aside for people and traffic on its own drive but not its crossing waits or loading, and quotes them on the next job",()=>{
    let held=false,heldFor=0,atCrossing=0,learned=null,metres=null,picked=false,shut=40;
    const learner=make({blocked:()=>held,crossing:()=>shut--<=0}),fresh=make(),{guest}=learner,dt=.25;
    assert.equal(guest.giveWay,0);
    const told={arrived(){},pickup(){picked=true;},failed(reason){assert.fail(reason);},delivered(done){learned=guest.giveWay;metres=done.distance;}};
    assert.equal(guest.assign(streets.jobs.two,told),true);
    for(let t=0;t<3600&&guest.busy;t+=dt){
      held=guest.state==="out"&&!picked&&guest.along>0&&heldFor<20;
      const was=guest.along,state=guest.state;
      learner.step(dt);
      if(held)heldFor+=dt;
      else if(state==="out"&&guest.state==="out"&&guest.along===was&&was>0)atCrossing+=dt;
    }
    assert.equal(guest.state,"docked");
    assert.equal(heldFor,20);
    assert.ok(atCrossing>=9.5,"the job waited "+atCrossing+" s at its crossing, well short of the 10 s it was shut");
    near(learned,1000*20/metres,.1*1000*20/metres,"seconds lost per km");
    const before=fresh.guest.quote(streets.jobs.one),after=guest.quote(streets.jobs.one);
    near(after.seconds-before.seconds,guest.giveWay*after.length/1000,1e-6,"learned seconds in the quote");
    near(after.legs[0].seconds-before.legs[0].seconds,after.seconds-before.seconds,1e-9,"learned seconds in the leg");
  });
  test(kind+": the trip report and the quote are in metres: the same streets at scale 1 and at 0.25 give the same distances, leg distances, quoted lengths, seconds and energy",()=>{
    const tripAt=scale=>{
      const at=smallStreets(scale),{guest,step}=groundGuests(kind,at).make(),dt=.25;
      let done=null;
      const quote=guest.quote(at.jobs.two);
      assert.equal(guest.assign(at.jobs.two,{arrived(){},pickup(){},failed(reason){assert.fail(reason);},delivered(report){done=report;}}),true);
      for(let t=0;t<3600&&!done;t+=dt)step(dt);
      assert.ok(done,"delivered at scale "+scale);
      return {quote,done};
    };
    const full=tripAt(1),quarter=tripAt(.25);
    const lengths=({quote,done})=>[quote.length,...quote.legs.map(l=>l.length),done.distance,...done.legs.map(l=>l.distance),done.quoted.length,...done.quoted.legs.map(l=>l.length)];
    const timing=({quote,done})=>[quote.seconds,quote.energy,done.seconds,done.energy,...done.legs.flatMap(l=>[l.seconds,l.energy])];
    assert.ok(full.done.distance>100,"drove "+full.done.distance+" m");
    lengths(full).forEach((m,i)=>near(lengths(quarter)[i],m,1e-6*m,"length "+i));
    timing(full).forEach((v,i)=>near(timing(quarter)[i],v,Math.max(.25,1e-6*Math.abs(v)),"seconds or energy "+i));
  });
  test(kind+": a jam that lasts until the machine gives the job up is reported as a failure and not learnt as time lost giving way, on the job or on the way home",()=>{
    let jammed=false,failed=null;
    const {guest,step}=make({blocked:()=>jammed}),dt=.25;
    const told={arrived(){},pickup(){},delivered(){assert.fail("delivered through a jam");},failed(reason){failed=reason;}};
    assert.equal(guest.assign(streets.jobs.one,told),true);
    for(let t=0;t<3600&&!failed;t+=dt){jammed=guest.along>0;step(dt);}
    assert.match(failed??"",/blocked/);
    assert.equal(guest.giveWay,0);
    for(let t=0;t<3600&&guest.state!=="stuck";t+=dt)step(dt);
    assert.equal(guest.state,"stuck");
    assert.equal(guest.giveWay,0);
    jammed=false;
    for(let t=0;t<3600&&guest.busy;t+=dt)step(dt);
    assert.equal(guest.state,"docked");
    assert.equal(guest.giveWay,0);
  });
}

test("the walker courier is the G1 courier and the plain G1 its sibling: the parcels it is drawn and quoted for, its rated parcel, its walking pace, and each gait row's hip, shoulder, arm swing and pace are the model's own",()=>{
  const spec=GROUND_KINDS.walker,pivotY=name=>Number(sourceOf(name).pivot.split(",")[1]);
  assert.equal(spec.model,"g1_courier");
  assert.equal(spec.person,GROUND_WALKERS.g1_courier);
  const source=sourceOf(spec.model);
  assert.deepEqual([...spec.parcels],source.carries);
  assert.equal(spec.payload,Number(source.rated_parcel_kg_inferred));
  assert.equal(spec.speed,Number(source.walk_pace_inferred));
  for(const row of Object.values(GROUND_WALKERS)){
    const own=sourceOf(row.model);
    assert.deepEqual([row.hip,row.walk[1],row.B,row.pace],[pivotY(row.model+"_body"),Number(pivotY(row.model+"_arm_l").toFixed(3)),Number(own.arm_swing_deg_inferred),Number(own.walk_pace_inferred)],row.model);
  }
});

function near(a,b,tolerance,what){
  assert.ok(Math.abs(a-b)<=tolerance,what+": "+a+" against "+b);
}
