import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {groundObstacles,groundNetwork,createGroundFleet,streetFleet,crossingOpen,GROUND_KINDS,GROUND_WALKERS} from "../../scripts/ground.js";
import {smallStreets,guestClauses} from "./guest_contract.mjs";

const defaultStreets=smallStreets(),streets=defaultStreets;
const sourceOf=model=>JSON.parse(readFileSync(new URL("../../assets/models/"+model+".json",import.meta.url))).source;

function groundGuests(kind,streets=defaultStreets){
  const net=groundNetwork(streets.graph,{obstacles:groundObstacles(),scale:streets.scale,kind});
  const source=sourceOf(net.spec.model);
  const make=({charge=100,drain=0,blocked=()=>false,crossing=(node,time)=>crossingOpen(net,node,time),steer=null,routes=null}={})=>{
    const fleet=createGroundFleet(net,{home:streets.home,count:1,seed:1,charge,drain,source,crossing,clear:()=>!blocked(),steer,routes});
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
  const trip=(made,{job=streets.jobs.two,until=null,seconds=3600,dt=.25,watch=()=>{}}={})=>{
    const {guest,step}=made,log=[];
    let clock=0;
    const note=(event,extra={})=>log.push({event,t:clock,...extra});
    const told={arrived(at){note("arrived:"+at);},pickup(){note("pickup");},delivered(done){note("delivered",{done});},failed(reason,done){note("failed",{reason,done});},released(done){note("released",{done});}};
    assert.equal(guest.assign(job,told),true);
    for(;clock<seconds&&!(until?until(log):guest.state==="docked");clock+=dt){
      step(dt);
      log.push({t:clock,x:guest.live.x,z:guest.live.z,state:guest.state,pace:guest.pace,waiting:guest.waiting,charge:guest.charge});
      watch(guest,clock);
    }
    return log;
  };
  test(kind+": a steer and a route chooser that answer nothing, or throw, leave every step, event and report byte for byte as with no chooser; steer is asked about once a second while out or back, and routes once per assign with the shortest first, never by quote",()=>{
    const asked={steer:[],routes:[]};
    const plain=JSON.stringify(trip(make()));
    const quiet=make({steer:ask=>{asked.steer.push(ask);return null;},routes:ask=>{asked.routes.push(ask);return null;}});
    const shortest=quiet.guest.quote(streets.jobs.two);
    assert.deepEqual(asked.routes,[]);
    assert.equal(JSON.stringify(trip(quiet)),plain);
    assert.equal(JSON.stringify(trip(make({steer:()=>{throw Error("no answer");},routes:()=>{throw Error("no answer");}}))),plain);
    assert.equal(JSON.stringify(trip(make({steer:()=>1.5,routes:()=>-1}))),plain);
    const life={mayCross:(node,time)=>crossingOpen(net,node,time),crossingWait:()=>0,bodyAt:()=>false,personNearer:()=>false};
    const street=extra=>{const fleet=streetFleet(net,()=>life,{home:streets.home,count:1,seed:1,source,...extra});return {guest:fleet.vehicles[0],step:dt=>fleet.step(dt)};};
    const heard={steer:0,routes:0},streetPlain=JSON.stringify(trip(street({})));
    assert.equal(JSON.stringify(trip(street({steer:()=>{heard.steer++;return null;},routes:()=>{heard.routes++;return null;}}))),streetPlain);
    assert.ok(heard.steer>0&&heard.routes===1,"the street fleet passed on "+JSON.stringify(heard));
    assert.equal(asked.routes.length,1);
    const [offer]=asked.routes;
    assert.equal(offer.id,quiet.guest.id);
    near(offer.options[0].length,shortest.length,1e-9,"the shortest first, in metres");
    assert.equal(offer.options[0].crossings,shortest.legs.reduce((t,l)=>t+l.crossings,0));
    assert.ok(offer.options.length>1&&offer.options.slice(1).every(o=>o.length>shortest.length-1e-9),"alternatives "+JSON.stringify(offer.options.map(o=>o.length)));
    const driving=JSON.parse(plain).filter(row=>row.state==="out"||row.state==="back").length*.25;
    assert.ok(asked.steer.length>=.6*driving&&asked.steer.length<=driving+2,asked.steer.length+" asks in "+driving+" s out or back");
    for(const ask of asked.steer){
      assert.ok(["out","back"].includes(ask.mode)&&ask.id===quiet.guest.id&&Number.isFinite(ask.clock)&&Number.isFinite(ask.along));
      assert.deepEqual(ask.options.filter(o=>![1,.5,0].includes(o)),[]);
      assert.equal(ask.options.at(-1),0);
    }
  });
  test(kind+": steer is not asked while a machine waits out its start, only once it can move",()=>{
    const asks=[];
    const fleet=createGroundFleet(net,{home:streets.home,count:2,seed:1,charge:100,source,steer:ask=>{asks.push(ask);return null;}}),second=fleet.vehicles[1];
    assert.equal(second.assign(streets.jobs.one,{arrived(){},pickup(){},delivered(){},failed(){}}),true);
    let first=null;
    for(let t=0;t<10&&first===null;t+=.25){const was=second.along;fleet.step(.25);if(second.along>was)first=t+.25;}
    assert.ok(first!==null&&first>2,"moved at "+first);
    assert.ok(asks.length>0&&asks.every(ask=>ask.clock>=first-1e-9),"asked at "+asks.map(ask=>ask.clock)+" before moving at "+first);
  });
  test(kind+": a chosen pace of one half drives at half speed off the crossings and at full speed across them, and a chosen stop is a chosen wait, not traffic, until the machine has stood too long and gives its order back",()=>{
    const half=trip(make({steer:({options})=>options.indexOf(.5)<0?null:options.indexOf(.5)}));
    const done=half.find(row=>row.event==="delivered").done,speed=GROUND_KINDS[kind].speed;
    const crossingM=streets.graph.edges.filter(e=>e.class==="crossing").map(e=>Math.hypot(e.points[1][0]-e.points[0][0],e.points[1][1]-e.points[0][1])/streets.scale);
    assert.equal(crossingM.length,1);
    done.legs.forEach((leg,i)=>near(leg.seconds-Object.values(leg.waits).reduce((s,w)=>s+w,0),(2*leg.distance-done.quoted.legs[i].crossings*crossingM[0])/speed,4*.25,"half-pace driving seconds on leg "+i));
    assert.ok(done.quoted.legs.some(l=>l.crossings>0),"no leg crosses");
    assert.equal(done.legs.reduce((t,l)=>t+l.waits.chosen,0),0);
    const stopped=make({steer:({options})=>options.length-1});
    const log=trip(stopped,{until:rows=>rows.some(row=>row.event==="failed")});
    const failed=log.find(row=>row.event==="failed");
    assert.ok(failed,"never gave its order back");
    assert.match(failed.reason,/by choice/);
    assert.ok(failed.done.legs[0].waits.chosen>=90-.25&&failed.done.legs[0].waits.giveWay===0,JSON.stringify(failed.done.legs[0].waits));
    assert.equal(stopped.guest.giveWay,0);
    assert.ok(log.filter(row=>row.state).every(row=>row.pace!==0||row.waiting==="chosen"||row.state!=="out"),"a stop it chose shows as chosen");
  });
  test(kind+": a chooser cannot cross at red, drive into anyone or run below its reserve, whatever it answers: going as fast as allowed is exactly no chooser, and no answer ever moves a machine onto a red crossing or into a blocked path",()=>{
    const scene=(log=null,offset=0)=>{
      let held=false,heldFor=0,picked=false,last=null,moved=0;
      const red=time=>(time+offset)%120>61&&(time+offset)%120<119;
      return {
        blocked:()=>held,crossing:(node,time)=>(time+offset)%120<60,
        watch:(guest,clock)=>{
          if(log&&last&&held&&Math.hypot(guest.live.x-last.x,guest.live.z-last.z)>1e-12)moved++;
          if(log&&last&&last.route===guest.route&&red(clock)&&guest.route.holds.some(h=>last.along<=h.s+1e-9&&guest.along>h.s+1e-9))log.push({red:clock});
          if(log&&last&&last.route===guest.route&&guest.route?.holds.some(h=>last.along<=h.s+1e-9&&guest.along>h.s+1e-9))log.crossed=(log.crossed??0)+1;
          last={x:guest.live.x,z:guest.live.z,along:guest.along,route:guest.route};
          if(guest.state==="load")picked=true;
          held=guest.state==="out"&&!picked&&guest.along>0&&heldFor<20;
          if(held)heldFor+=.25;
          if(log)log.moved=moved;
        }};
    };
    const run=(extra,log=null,offset=0)=>{const s=scene(log,offset);return JSON.stringify(trip(make({blocked:s.blocked,crossing:s.crossing,...extra}),{watch:s.watch}));};
    for(const offset of [0,40,80])assert.equal(run({steer:()=>0,routes:()=>0},null,offset),run({},null,offset));
    let seed=7;
    const roll=n=>{seed=(seed*16807)%2147483647;return seed%n;};
    const slow=({options})=>options.indexOf(.5)<0?0:options.indexOf(.5);
    for(const offset of [0,40,80])for(const [steer,routes] of [[({options})=>options.length-1,({options})=>roll(options.length)],[({options})=>roll(options.length),({options})=>roll(options.length)],[slow,()=>0]]){
      const log=[];
      run({steer,routes},log,offset);
      assert.deepEqual(log.filter(row=>row.red!==undefined),[],"stepped onto a red crossing");
      assert.equal(log.moved,0,"moved while its path was blocked");
      if(steer===slow)assert.ok(log.crossed>=1,"the slow chooser never crossed with the light at offset "+offset);
    }
    let offered=null,low=Infinity;
    const longest=make({routes:({options})=>{offered=options;return options.reduce((k,o,i)=>o.length>options[k].length?i:k,0);}});
    const done=trip(longest,{watch:guest=>{low=Math.min(low,guest.charge);}}).find(row=>row.event==="delivered").done;
    assert.ok(offered.length>1,"offered "+offered.length+" routes");
    assert.equal(done.chosen,offered.reduce((k,o,i)=>o.length>offered[k].length?i:k,0));
    assert.deepEqual(done.quoted.alternatives.map(a=>a.length),offered.slice(1).map(o=>o.length));
    near(done.distance,offered[done.chosen].length,10,"drove the chosen route");
    assert.ok(low>=GROUND_KINDS[kind].reserve,"charge fell to "+low);
    const need=100-make().guest.quote(streets.jobs.two).spare;
    let tight=null;
    const scarce=make({charge:need+.1,routes:({options})=>{tight=options;return options.length-1;}});
    assert.equal(scarce.guest.assign(streets.jobs.two,{arrived(){},pickup(){},delivered(){},failed(){}}),true);
    assert.equal(tight.length,1,"offered "+tight.length+" routes with charge for only the shortest");
    const drain=.05,thin=make({drain,crossing:()=>true}),margin=100-thin.guest.quote(streets.jobs.two).spare+3;
    let lowest=Infinity,stood=0;
    const lean=make({drain,charge:margin,crossing:()=>true,steer:({options})=>options.length-1});
    const rows=trip(lean,{watch:guest=>{lowest=Math.min(lowest,guest.charge);if(guest.waiting==="chosen")stood++;}});
    assert.ok(stood>0,"never chose to stop");
    assert.ok(rows.some(row=>row.event==="delivered"),"did not deliver: "+JSON.stringify(rows.filter(row=>row.event).map(row=>row.reason??row.event)));
    assert.ok(lowest>=GROUND_KINDS[kind].reserve-2*drain*.25,"a chooser that keeps stopping ran it down to "+lowest+" against a reserve of "+GROUND_KINDS[kind].reserve);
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
