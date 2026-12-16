import assert from "node:assert/strict";

export function smallStreets(scale=.25){
  const corners=[[0,0],[70,0],[90,0],[160,0],[160,100],[0,100]];
  const nodes=corners.map(([x,z],id)=>({id,x:x*scale,z:z*scale}));
  const way=(from,to,kind)=>({from,to,class:kind,kind:"path",width:3*scale,layer:0,points:[[nodes[from].x,nodes[from].z],[nodes[to].x,nodes[to].z]]});
  const edges=[way(0,1,"footway"),way(1,2,"crossing"),way(2,3,"footway"),way(3,4,"footway"),way(4,5,"footway"),way(5,0,"footway")];
  const point=(name,x,z)=>({name,x:x*scale,z:z*scale});
  return {
    scale,graph:{nodes,edges},home:[10*scale,100*scale],
    jobs:{
      two:{from:point("Pickup",130,100),to:point("Drop",40,0)},
      one:{to:point("Drop",40,0)},
      nowhere:point("Nowhere",5000,5000),
      kerb:{point:point("Door",120,112),metres:12}
    }
  };
}

function listener(log,clock,hooks={}){
  const note=(event,extra={})=>log.push({event,t:clock(),...extra});
  return {
    arrived(at){note("arrived:"+at);hooks.arrived?.(at);},
    pickup(){note("pickup");hooks.pickup?.();},
    delivered(done){note("delivered",{done});hooks.delivered?.(done);},
    failed(reason,done){note("failed",{reason,done});hooks.failed?.(reason);},
    released(done){note("released",{done});hooks.released?.(done);}
  };
}

function rig(made,dt){
  let clock=0;
  return {
    clock:()=>clock,
    run(done,seconds){
      for(let t=0;t<seconds;t+=dt){made.step(dt);clock+=dt;if(done())return true;}
      return false;
    }
  };
}

const events=log=>log.map(e=>e.event);
const near=(a,b,tolerance,what)=>assert.ok(Math.abs(a-b)<=tolerance,what+": "+a+" against "+b);
const TRIP_S=3600;

export function guestClauses(make,{jobs,scale,carries,stall=90,dt=.25}){
  const {two,one,nowhere,kerb}=jobs;
  return [
    {name:"quote covers both legs with load and unload in the seconds, energy for both legs and the way home, spare after the reserve, the path, and the street spot of each stop with its distance in metres",run(){
      const {guest}=make();
      const q=guest.quote(two);
      assert.ok(q,"no quote for a drivable job");
      assert.deepEqual(["climb","energy","legs","length","path","seconds","spare","stops"].filter(k=>!(k in q)),[]);
      assert.equal(q.climb,0);
      assert.equal(q.legs.length,2);
      near(q.length,q.legs[0].length+q.legs[1].length,1e-9,"length against the legs");
      near(q.seconds,q.legs[0].seconds+q.legs[1].seconds,1e-9,"seconds against the legs");
      assert.ok(q.seconds>=q.length*scale/guest.speed+guest.loadSeconds+guest.unloadSeconds-1e-9,"seconds "+q.seconds+" leave out driving, loading or unloading");
      assert.ok(q.energy>q.legs[0].energy+q.legs[1].energy+1e-9,"energy "+q.energy+" leaves out the way home");
      assert.ok(guest.reserve>0&&guest.reserve<100,"reserve "+guest.reserve);
      assert.ok(guest.whPerKm>0&&guest.range>0,"consumption "+guest.whPerKm+" Wh/km over a range of "+guest.range);
      near(q.spare,guest.charge-q.energy-guest.reserve,1e-9,"spare");
      assert.ok(q.path.length>=2&&q.path.every(p=>[p.x,p.y,p.z].every(Number.isFinite)),"path");
      const start=guest.pose(),end=q.path.at(-1);
      near(Math.hypot(q.path[0].x-start.x,q.path[0].z-start.z),0,1e-6,"path start against the pose");
      near(Math.hypot(end.x-q.stops.drop.x,end.z-q.stops.drop.z),0,scale,"path end against the drop spot");
      for(const [spot,asked] of [[q.stops.pickup,two.from],[q.stops.drop,two.to]])near(spot.metres*scale,Math.hypot(spot.x-asked.x,spot.z-asked.z),1e-6,"stop distance");
      near(guest.quote({to:kerb.point}).stops.drop.metres,kerb.metres,.01,"kerb distance in metres");
    }},
    {name:"quote is null when the pickup or the drop cannot be reached, and a job with no pickup quotes one leg with no pickup spot",run(){
      const {guest}=make();
      assert.equal(guest.quote({from:nowhere,to:two.to}),null);
      assert.equal(guest.quote({from:two.from,to:nowhere}),null);
      assert.equal(guest.quote({to:nowhere}),null);
      const q=guest.quote(one);
      assert.equal(q.legs.length,1);
      assert.equal(q.stops.pickup,null);
      assert.ok(q.seconds>=q.length*scale/guest.speed+guest.unloadSeconds-1e-9);
    }},
    {name:"assign refuses a job over its payload, a parcel it does not carry, a job with no route and a job whose charge for both legs, the way home and the reserve is more than it has; a refusal reports nothing and leaves it free",run(){
      const need=100-make({charge:100}).guest.quote(two).spare,log=[];
      const low=make({charge:need-.5}),enough=make({charge:need+.5}),full=make();
      const told=listener(log,()=>0);
      assert.ok(low.guest.quote(two).spare<0);
      assert.equal(low.guest.assign({...two},told),false);
      assert.equal(full.guest.assign({...two,payload:full.guest.payload+1},told),false);
      assert.equal(full.guest.assign({...two,parcel:{name:"not_a_parcel",label:"Not a parcel",kg:1,h:.1}},told),false);
      assert.equal(full.guest.assign({from:nowhere,to:two.to},told),false);
      assert.equal(full.guest.assign({from:two.from,to:nowhere},told),false);
      assert.deepEqual([low.guest.busy,full.guest.busy],[false,false]);
      rig(low,dt).run(()=>false,30);
      assert.deepEqual(log,[]);
      assert.deepEqual([...full.guest.carries],[...carries]);
      assert.equal(enough.guest.assign({...two,payload:enough.guest.payload,parcel:{name:carries[0],label:carries[0],kg:enough.guest.payload,h:.1}},told),true);
      assert.equal(enough.guest.busy,true);
    }},
    {name:"quote refuses outright the jobs assign refuses for weight or parcel, a job over its payload and a parcel it does not carry, and quotes the same job at its payload with each parcel it carries",run(){
      const {guest}=make(),fits=carries.map(name=>({...two,payload:guest.payload,parcel:{name,label:name,kg:guest.payload,h:.1}}));
      assert.ok(carries.length>0);
      assert.equal(guest.quote({...two,payload:guest.payload+.01}),null);
      assert.equal(guest.quote({...two,parcel:{name:"not_a_parcel",label:"Not a parcel",kg:1,h:.1}}),null);
      assert.equal(guest.quote({...fits[0],payload:guest.payload+.01}),null);
      for(const job of fits)assert.deepEqual(guest.quote(job),guest.quote(two));
      assert.equal(guest.busy,false);
    }},
    {name:"events come in order, each once: arrived pickup, pickup, arrived drop, delivered with distance and energy, then nothing; loading and unloading take the kind's seconds and busy lasts until it docks",run(){
      for(const [job,want] of [[two,["arrived:pickup","pickup","arrived:drop","delivered"]],[one,["arrived:drop","delivered"]]]){
        const made=make(),{guest}=made,log=[],r=rig(made,dt);
        assert.equal(guest.assign({...job},listener(log,r.clock)),true);
        assert.equal(guest.busy,true);
        assert.ok(r.run(()=>!guest.busy,TRIP_S),"never docked: "+events(log));
        assert.deepEqual(events(log),want);
        const at=name=>log.find(e=>e.event===name).t;
        if(job===two)near(at("pickup")-at("arrived:pickup"),guest.loadSeconds,dt+1e-9,"loading seconds");
        near(at("delivered")-at("arrived:drop"),guest.unloadSeconds,dt+1e-9,"unloading seconds");
        const {done}=log.at(-1);
        assert.ok(done.distance>0&&done.energy>0,JSON.stringify(done));
        r.run(()=>false,60);
        assert.deepEqual(events(log),want);
      }
    }},
    {name:"stall counts only while driving: blocked on the way out it reports failed once after the stall time in plain words naming itself, and the seconds spent loading do not count",run(){
      let blocked=true;
      const first=make({blocked:()=>blocked}),log=[],r=rig(first,dt);
      assert.equal(first.guest.assign({...two},listener(log,r.clock)),true);
      assert.ok(r.run(()=>log.length>0,stall+30));
      assert.deepEqual(events(log),["failed"]);
      assert.ok(log[0].t>=stall&&log[0].t<=stall+1,"failed at "+log[0].t);
      assert.ok(log[0].reason.includes(first.guest.id)&&/blocked/.test(log[0].reason),log[0].reason);
      blocked=false;
      assert.ok(r.run(()=>!first.guest.busy,TRIP_S));
      assert.deepEqual(events(log),["failed"]);
      const second=make({blocked:()=>blocked}),later=[],s=rig(second,dt);
      assert.equal(second.guest.assign({...two},listener(later,s.clock,{arrived:()=>{blocked=true;}})),true);
      assert.ok(s.run(()=>later.some(e=>e.event==="failed"),TRIP_S));
      assert.deepEqual(events(later),["arrived:pickup","pickup","failed"]);
      const [arrived,loaded,failed]=later.map(e=>e.t);
      assert.ok(failed-loaded>=stall&&failed-arrived>=stall+second.guest.loadSeconds,"failed "+(failed-loaded)+" s after loading");
    }},
    {name:"release before the parcel is aboard returns true, reports released once and nothing else, and the machine gives the job up and docks free",run(){
      const made=make(),{guest}=made,log=[],r=rig(made,dt);
      assert.equal(guest.assign({...two},listener(log,r.clock)),true);
      r.run(()=>false,10);
      assert.deepEqual(log,[]);
      assert.equal(guest.release(),true);
      assert.deepEqual(events(log),["released"]);
      assert.ok(r.run(()=>!guest.busy,TRIP_S));
      assert.deepEqual(events(log),["released"]);
      assert.ok(guest.quote(two));
    }},
    {name:"release returns false once the parcel is aboard, from the start of loading and from the start of a job with no pickup, and the machine finishes the drop",run(){
      for(const job of [two,one]){
        const made=make(),{guest}=made,log=[],r=rig(made,dt);
        assert.equal(guest.assign({...job},listener(log,r.clock)),true);
        if(job===two)assert.ok(r.run(()=>log.length>0,TRIP_S));
        assert.equal(guest.release(),false);
        assert.ok(r.run(()=>!guest.busy,TRIP_S));
        assert.equal(events(log).at(-1),"delivered");
      }
    }},
    {name:"blocked on its way home it turns stuck with a plain reason naming itself, stays busy, quotes nothing and accepts nothing, reports no failed for the finished job, and keeps retrying until it docks",run(){
      let blocked=false;
      const made=make({blocked:()=>blocked}),{guest}=made,log=[],r=rig(made,dt);
      assert.equal(guest.assign({...one},listener(log,r.clock,{delivered:()=>{blocked=true;}})),true);
      assert.ok(r.run(()=>guest.state==="stuck",TRIP_S),"state "+guest.state);
      assert.ok(typeof guest.stuckReason==="string"&&guest.stuckReason.includes(guest.id),String(guest.stuckReason));
      assert.equal(guest.busy,true);
      assert.equal(guest.quote(two),null);
      assert.equal(guest.assign({...two}),false);
      assert.deepEqual(events(log),["arrived:drop","delivered"]);
      blocked=false;
      assert.ok(r.run(()=>!guest.busy,TRIP_S));
      assert.equal(guest.stuckReason,null);
      assert.deepEqual(events(log),["arrived:drop","delivered"]);
    }},
    {name:"charge falling below what finishing the job and reaching the dock with the reserve needs ends the job with failed in plain words before the stall time",run(){
      const drain=.1,margin=drain*stall/3;
      const spare=make({charge:100,drain}).guest.quote(two).spare;
      let blocked=true;
      const made=make({charge:100-spare+margin,drain,blocked:()=>blocked}),{guest}=made,log=[],r=rig(made,dt);
      const q=guest.quote(two);
      assert.ok(q.spare>=0&&q.spare<=margin+1e-6,"spare "+q.spare);
      assert.equal(guest.assign({...two},listener(log,r.clock)),true);
      assert.ok(r.run(()=>log.length>0,stall));
      assert.deepEqual(events(log),["failed"]);
      assert.ok(log[0].reason.includes(guest.id)&&/charge/.test(log[0].reason),log[0].reason);
      blocked=false;
      r.run(()=>!guest.busy,TRIP_S);
      assert.deepEqual(events(log),["failed"]);
    }},
    {name:"quote names for each leg its crossings, expected signal seconds and the metres it drives on roads and on bridges, and the machine's give-way loss and charge when it quotes",run(){
      const {guest}=make(),q=guest.quote(two);
      assert.deepEqual([q.giveWay,q.charge],[guest.giveWay,guest.charge]);
      assert.deepEqual(q.legs.map(l=>l.crossings),[0,1]);
      for(const leg of q.legs){
        assert.ok(leg.signalSeconds>=0&&(leg.crossings>0)===(leg.signalSeconds>0),"signal seconds "+leg.signalSeconds+" for "+leg.crossings+" crossings");
        assert.ok(leg.seconds>=leg.length*scale/guest.speed+leg.signalSeconds-1e-9,"leg seconds "+leg.seconds+" leave out its signal waits");
        assert.deepEqual([leg.roadMetres,leg.bridgeMetres],[0,0]);
      }
    }},
    {name:"delivered reports what the simulation measured, not the quote: the machine's id and kind, seconds equal to the simulated time from assign to delivered, each leg's distance, energy and seconds adding up to the job's, its loading or unloading as handling, and the quote it accepted beside them",run(){
      for(const job of [two,one]){
        const made=make(),{guest}=made,log=[],r=rig(made,dt);
        const {path,stops,...accepted}=guest.quote(job),from=r.clock();
        assert.equal(guest.assign({...job},listener(log,r.clock)),true);
        assert.ok(r.run(()=>log.some(e=>e.event==="delivered"),TRIP_S));
        const {done,t}=log.find(e=>e.event==="delivered");
        assert.deepEqual([done.id,done.kind,done.outcome],[guest.id,guest.kind,"delivered"]);
        near(done.seconds,t-from+dt,1e-9,"seconds against the simulated clock");
        assert.equal(done.legs.length,accepted.legs.length);
        near(done.legs.reduce((s,l)=>s+l.distance,0),done.distance,1e-9,"leg distances");
        near(done.legs.reduce((s,l)=>s+l.energy,0),done.energy,1e-9,"leg energy");
        near(done.legs.reduce((s,l)=>s+l.seconds,0),done.seconds,1e-9,"leg seconds");
        if(job===two)near(done.legs[0].waits.handling,guest.loadSeconds,dt+1e-9,"loading");
        near(done.legs.at(-1).waits.handling,guest.unloadSeconds,dt+1e-9,"unloading");
        for(const leg of done.legs)near(leg.seconds-Object.values(leg.waits).reduce((s,w)=>s+w,0),leg.distance*scale/guest.speed,3*dt,"driving seconds against the distance driven");
        const {alternatives,...quoted}=done.quoted;
        assert.deepEqual(quoted,accepted);
        assert.ok(Array.isArray(alternatives)&&done.chosen===0,"alternatives "+JSON.stringify(alternatives)+", chosen "+done.chosen);
      }
    }},
    {name:"waits are measured by cause: time held at a closed crossing counts as signal, time blocked by people or traffic as give-way, and neither counts as driving",run(){
      let r=null,shut=Math.round(30/dt);
      const made=make({blocked:()=>r.clock()>=5&&r.clock()<25,crossing:()=>shut--<=0}),{guest}=made,log=[];
      r=rig(made,dt);
      assert.equal(guest.assign({...two},listener(log,r.clock)),true);
      assert.ok(r.run(()=>log.some(e=>e.event==="delivered"),TRIP_S));
      const {done}=log.find(e=>e.event==="delivered"),[out,on]=done.legs;
      near(out.waits.giveWay,20,dt+1e-9,"seconds blocked on the way out");
      near(on.waits.signal,30,dt+1e-9,"seconds held at the closed crossing");
      assert.deepEqual([out.waits.signal,on.waits.giveWay,out.waits.start,on.waits.start],[0,0,0,0]);
      for(const leg of done.legs)near(leg.seconds-Object.values(leg.waits).reduce((s,w)=>s+w,0),leg.distance*scale/guest.speed,3*dt,"driving seconds against the distance driven");
    }},
    {name:"a job that ends early still reports what was measured, marked as such: release reports released and a give-up reports failed with its reason, each with the seconds, distance and energy so far, and the job's id, kind, placing time, due, offer and placing ride along so a learner can leave such jobs out",run(){
      const made=make(),{guest}=made,log=[],r=rig(made,dt);
      assert.equal(guest.assign({...two,id:"j7",kind:"deliver",at:12,due:900,offer:2,placed:"click"},listener(log,r.clock)),true);
      r.run(()=>false,10);
      assert.equal(guest.release(),true);
      const [{done}]=log;
      assert.deepEqual([events(log),done.outcome,done.legs.length],[["released"],"released",1]);
      near(done.seconds,10,1e-9,"seconds before the release");
      assert.ok(done.distance>0&&done.legs[0].distance===done.distance&&done.energy>=0,JSON.stringify(done));
      assert.deepEqual(done.job,{id:"j7",kind:"deliver",at:12,due:900,offer:2,placed:"click"});
      const stuck=make({blocked:()=>true}),later=[],s=rig(stuck,dt);
      assert.equal(stuck.guest.assign({...two},listener(later,s.clock)),true);
      assert.ok(s.run(()=>later.length>0,stall+30));
      const [failed]=later;
      assert.deepEqual([events(later),failed.done.outcome],[["failed"],"failed"]);
      near(failed.done.seconds,failed.t+dt,1e-9,"seconds before the give-up");
      assert.ok(failed.done.legs[0].waits.giveWay>=stall-dt,"blocked "+failed.done.legs[0].waits.giveWay);
      assert.deepEqual(failed.done.job,{id:null,kind:null,at:null,due:null,offer:null,placed:null});
    }},
    {name:"a listener may quote, release or assign from inside any event: during the job it gets null, false and false, and from inside delivered the next job is taken and runs to delivered",run(){
      const made=make(),{guest}=made,log=[],r=rig(made,dt),asked=[];
      const check=name=>()=>asked.push([name,guest.quote(one),guest.release(),guest.assign({...one})]);
      let chained=null;
      const next=[];
      const told=listener(log,r.clock,{arrived:at=>check("arrived:"+at)(),pickup:check("pickup"),delivered:()=>{chained=guest.assign({...one},listener(next,r.clock));}});
      assert.equal(guest.assign({...two},told),true);
      assert.ok(r.run(()=>next.some(e=>e.event==="delivered"),2*TRIP_S));
      assert.deepEqual(asked,[["arrived:pickup",null,false,false],["pickup",null,false,false],["arrived:drop",null,false,false]]);
      assert.equal(chained,true);
      assert.deepEqual(events(log),["arrived:pickup","pickup","arrived:drop","delivered"]);
      assert.deepEqual(events(next),["arrived:drop","delivered"]);
    }}
  ];
}
