import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {groundObstacles,groundNetwork,createGroundFleet,crossingOpen,GROUND_KINDS} from "../../scripts/ground.js";
import {smallStreets,guestClauses} from "./guest_contract.mjs";

const streets=smallStreets();
const sourceOf=model=>JSON.parse(readFileSync(new URL("../../assets/models/"+model+".json",import.meta.url))).source;

function groundGuests(kind){
  const net=groundNetwork(streets.graph,{obstacles:groundObstacles(),scale:streets.scale,kind});
  const source=sourceOf(net.spec.model);
  const make=({charge=100,drain=0,blocked=()=>false,crossing=(node,time)=>crossingOpen(net,node,time)}={})=>{
    const fleet=createGroundFleet(net,{home:streets.home,count:1,seed:1,charge,drain,source,crossing,clear:()=>!blocked()});
    return {guest:fleet.vehicles[0],step:dt=>fleet.step(dt)};
  };
  return {net,source,make};
}

for(const kind of ["rover"]){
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
    const told={arrived(){},pickup(){picked=true;},failed(reason){assert.fail(reason);},delivered(done){learned=guest.giveWay;metres=done.distance/streets.scale;}};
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
    near(after.seconds-before.seconds,guest.giveWay*after.length/streets.scale/1000,1e-6,"learned seconds in the quote");
    near(after.legs[0].seconds-before.legs[0].seconds,after.seconds-before.seconds,1e-9,"learned seconds in the leg");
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

function near(a,b,tolerance,what){
  assert.ok(Math.abs(a-b)<=tolerance,what+": "+a+" against "+b);
}
