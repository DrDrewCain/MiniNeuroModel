import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {expedition,regions,airspace,packagesFor,formation,createFleet,vehicleCommand,destination} from "../../scripts/flight.js";
import {placeChargers,createEnergy,dry,CHARGING,policy} from "../../scripts/energy.js";
import {bid,placeName} from "../../scripts/dispatch.js";
import {citySite,cityLookup} from "../../scripts/city_layer.js";
import {parcelKinds} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8Array(160*96*4);

function world(kind,seed,size="medium"){
  const site=placeChargers(expedition(kind,seed,size,LW.rng(seed),manifest,{}));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  return {site,space,poses};
}

function pilot(kind,seed,levels){
  const {site,space,poses}=world(kind,seed);
  const energy=createEnergy(space,6,levels?{levels}:{});
  const events=[];
  let clock=0,status="";
  const fleet=createFleet(space,poses,event=>events.push({...event,at:clock}),(activity,detail)=>{status=activity+" | "+(detail??"");},{energy});
  const bays=site.chargers.flatMap(charger=>charger.bays);
  const atCharger=p=>bays.some(b=>Math.hypot(p.x-b.x,p.z-b.z)<3.5&&p.y<=b.y+.05);
  const problems=[];
  function tick(){
    fleet.tick(1/60);
    clock+=1/60;
    if(fleet.scanning)fleet.observe(blank,160,96);
    poses.forEach((p,i)=>{
      if(!space.safe(p.x,p.y,p.z))problems.push("D"+(i+1)+" unsafe at "+clock.toFixed(2));
      if(energy.charge(i)<=0&&!atCharger(p))problems.push("D"+(i+1)+" ran out of charge away from a charger at "+clock.toFixed(2));
      for(let j=i+1;j<poses.length;j++){
        const q=poses[j];
        if(Math.hypot(p.x-q.x,p.z-q.z)<1.2&&Math.abs(p.y-q.y)<1)problems.push("D"+(i+1)+" and D"+(j+1)+" too close at "+clock.toFixed(2));
      }
    });
  }
  const run=seconds=>{for(let n=0;n<seconds*60;n++)tick();};
  return {site,space,poses,energy,events,fleet,run,problems,bays,get clock(){return clock;},get status(){fleet.status();return status;}};
}

test("every generated site kind gets a charger on dry open ground with safe, separated bays",()=>{
  for(const kind of Object.keys(regions)){
    const {site,space}=world(kind,7,"small");
    assert.ok(site.chargers.length>=1,kind+" has no charger");
    for(const charger of site.chargers){
      const [x,z,w,d]=site.boxes[charger.box];
      assert.equal(site.tags[charger.box],"drone charger");
      assert.match(site.models[charger.box].name,/^delivery_(charge_deck|swap_cabinet)$/);
      site.boxes.forEach(([bx,bz,bw,bd],i)=>{
        if(i===charger.box)return;
        assert.ok(Math.abs(bx-x)>(bw+w)/2||Math.abs(bz-z)>(bd+d)/2,kind+" charger "+charger.id+" overlaps box "+i+" ("+site.tags[i]+")");
      });
      assert.ok(dry(site,x,z),kind+" charger "+charger.id+" is in water");
      for(const bay of charger.bays)assert.ok(space.safe(bay.x,bay.y,bay.z),kind+" bay unsafe");
    }
    const bays=site.chargers.flatMap(charger=>charger.bays);
    bays.forEach((a,i)=>bays.slice(i+1).forEach(b=>assert.ok(Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)>=1.2,kind+" bays too close")));
  }
});

test("the dry-land rule agrees with where the site generator put its trees and rocks",()=>{
  for(const [kind,seed] of [["camp",11],["valley",4],["canyon",7],["synevyr",7],["fields",7],["spider",7]]){
    const site=expedition(kind,seed,"medium",LW.rng(seed),manifest,{});
    const scatter=site.boxes.filter((_,i)=>/^(pine|aspen|stump|stone|field_|mesa|sandstone)/.test(site.tags[i]));
    const share=scatter.filter(([x,z])=>dry(site,x,z)).length/scatter.length;
    assert.ok(share>=.97,kind+" only "+share.toFixed(3)+" of scatter counts as dry");
  }
});

test("a mapped city gets chargers on open ground from its own lookups, with every bay safe",()=>{
  const layer=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
  const site=placeChargers(citySite(layer,{manifest}));
  const space=airspace(site,[]);
  assert.ok(site.chargers.length>=10,"only "+site.chargers.length+" chargers on Chicago");
  assert.deepEqual([...new Set(site.chargers.map(c=>c.model))].sort(),["delivery_charge_deck","delivery_mast_charger","delivery_swap_cabinet"]);
  const home=site.chargers[0];
  assert.equal(home.model,"delivery_charge_deck");
  assert.ok(Math.hypot(home.x-site.start[0],home.z-site.start[1])<40,"no charge deck at the home pad");
  for(const charger of site.chargers)for(const bay of charger.bays)assert.ok(space.safe(bay.x,bay.y,bay.z));
  assert.equal(placeChargers(site).chargers.length,site.chargers.length);
});

test("a full cycle: a drone leaves to charge, charges, comes back and takes work again",()=>{
  const flight=pilot("camp",11,[100,93,86,78,71,36]);
  flight.fleet.send("survey");
  const charged=()=>flight.events.find(e=>e.event==="charged");
  for(let k=0;k<50&&!charged();k++)flight.run(60);
  const left=flight.events.find(e=>e.event==="charge");
  assert.ok(left,"no drone left to charge");
  const back=flight.events.find(e=>e.event==="charged"&&e.drone===left.drone);
  assert.ok(back,"D"+left.drone+" never finished charging");
  const charging=(policy.fullAt-left.charge)/CHARGING.mains.fast;
  assert.ok(back.at-left.at>charging&&back.at-left.at<charging+120,"charge took "+(back.at-left.at).toFixed(1)+" s against "+charging.toFixed(0)+" s at the published rate");
  assert.ok(back.charge>=policy.fullAt);
  flight.run(60);
  const after=flight.events.find(e=>e.event==="assignment"&&e.at>back.at);
  assert.ok(after,"no survey pass after the drone came back");
  const bay=flight.bays.find(b=>Math.hypot(b.x-after.targets[left.drone-1][0],b.z-after.targets[left.drone-1][2])<.01);
  assert.equal(bay,undefined,"D"+left.drone+" was not given survey work after charging");
  assert.deepEqual(flight.problems,[]);
});

test("charge never runs out away from a charger across seeded surveys, orders and redirects",()=>{
  const kinds=["camp","coast","city","valley","canyon","fields"];
  let scenarios=0,charges=0;
  for(let seed=1;seed<=18;seed++){
    const kind=kinds[seed%kinds.length],random=LW.rng(seed*7919);
    const levels=Array.from({length:6},()=>13+Math.round(random()*50));
    const flight=pilot(kind,seed,levels);
    const [x0,x1,z0,z1]=flight.site.extent;
    const somewhere=()=>[x0+8+random()*(x1-x0-16),z0+8+random()*(z1-z0-16)];
    flight.fleet.send("survey");
    flight.run(10+random()*20);
    flight.fleet.errand(...somewhere(),"errand");
    flight.run(5+random()*10);
    flight.fleet.go(...somewhere(),"order");
    flight.run(1+random()*3);
    flight.fleet.go(...somewhere(),"redirect");
    flight.run(30+random()*30);
    flight.fleet.send("survey");
    flight.run(40);
    assert.deepEqual(flight.problems.slice(0,3),[],kind+" seed "+seed);
    charges+=flight.events.filter(e=>e.event==="charge").length;
    scenarios++;
  }
  assert.equal(scenarios,18);
  assert.ok(charges>=18,"only "+charges+" charge trips across the scenarios");
});

test("an order the closest drone cannot afford goes to the next closest that can",()=>{
  const probe=pilot("city",3,Array(6).fill(90));
  const target={x:100,y:2.3,z:80},to=destination(probe.space,target.x,target.z,"far corner").to;
  const gap=vehicle=>Math.hypot(vehicle.pose().x-to.x,vehicle.pose().z-to.z);
  const closest=probe.fleet.vehicles.reduce((a,b)=>gap(b)<gap(a)?b:a).index;
  const next=probe.fleet.vehicles.filter(vehicle=>vehicle.index!==closest).map(vehicle=>({index:vehicle.index,value:bid(vehicle,{to,payload:0}).value})).sort((a,b)=>a.value-b.value)[0].index;
  const levels=Array(6).fill(90);
  levels[closest]=10;
  const flight=pilot("city",3,levels);
  flight.fleet.errand(target.x,target.z,"far corner");
  const sent=flight.events.find(e=>e.event==="dispatch");
  assert.ok(sent,"order was not dispatched");
  assert.equal(sent.drone,next+1,"expected the best placed drone that can afford it");
  assert.match(sent.passed[0],new RegExp("^D"+(closest+1)+" is nearer but at 10%$"));
  assert.match(flight.status,new RegExp("D"+(next+1)+" sent · D"+(closest+1)+" is nearer but at 10%"));
  flight.run(60);
  assert.ok(flight.events.some(e=>e.event==="arrived"&&e.drone===sent.drone&&e.energy>0),"no arrival with an energy figure");
  assert.deepEqual(flight.problems,[]);
});

test("an order nobody can afford waits, says why, and is taken once a drone has charged",()=>{
  const levels=[13.6,13.5,13.4,13.3,13.2,13.1],flight=pilot("city",3,levels);
  flight.fleet.send("survey");
  flight.run(3);
  flight.fleet.errand(110,90,"far corner");
  const wait=flight.events.find(e=>e.event==="waiting");
  assert.ok(wait,"the order did not wait");
  assert.match(wait.message,/short of flying there and back to a charger/);
  assert.match(flight.status,/^Waiting · far corner/);
  const sentOut=()=>flight.events.find(e=>e.event==="dispatch");
  for(let k=0;k<50&&!sentOut();k++)flight.run(60);
  const sent=sentOut();
  assert.ok(sent,"no drone took the waiting order");
  assert.ok(sent.charge>levels[0]+1,"the order was taken by a drone that had not charged ("+sent.charge+"%)");
  assert.deepEqual(flight.problems,[]);
});

function twoNests(){
  const site={kind:"camp",extent:[-40,40,-40,40],start:[0,0,0],boxes:[],tags:[],zones:[],chargers:[
    {id:"C1",turn:0,bays:[{x:5,y:1.3,z:0}]},{id:"C2",turn:0,bays:[{x:-15,y:1.3,z:0}]}
  ]};
  const space={site,height:()=>.85,safe:(x,y,z)=>Math.abs(x)<39&&Math.abs(z)<39&&y>=.85&&y<=16};
  return space;
}

test("a full charger sends the next drone to the next nearest charger, then to wait beside one",()=>{
  const space=twoNests();
  const energy=createEnergy(space,3,{levels:[9,8,7]});
  const poses=[{x:6,y:3,z:3},{x:7,y:3,z:-3},{x:8,y:3,z:5}];
  energy.step(poses,0);
  const {leave}=energy.due(poses,.25);
  assert.deepEqual(leave.map(l=>[l.index,l.charger,l.queued]),[[2,"C1",false],[1,"C2",false],[0,"C1",true]]);
  assert.ok(leave[2].bay.y<1,"the waiting drone should park on the ground");
});

function safeNear(space,{x,z},offsets){
  for(const [dx,dz] of offsets){
    const y=Math.max(2.3,space.height(x+dx,z+dz)+.65);
    if(space.safe(x+dx,y,z+dz))return {x:x+dx,z:z+dz};
  }
  return null;
}

test("a drone on its way to charge below the rotate level is passed over for a click and a delivery next door, and a delivery recalls it once it has charged past that level",()=>{
  const flight=pilot("city",3,[90,90,90,90,90,27]);
  flight.fleet.send("survey");
  flight.run(1);
  assert.ok(flight.events.some(e=>e.event==="charge"&&e.drone===6),"D6 should be heading to charge");
  const spot=safeNear(flight.space,flight.poses[5],[[0,0],[.8,0],[0,.8],[-.8,0],[0,-.8]]);
  flight.fleet.errand(spot.x,spot.z,"next door");
  const clicked=flight.events.find(e=>e.event==="dispatch");
  assert.notEqual(clicked.drone,6,"the click took D6 off its way to charge");
  assert.match(clicked.nearer.find(entry=>entry.vehicle==="D6")?.why??"",/^charging, \d+%$/);
  const away=safeNear(flight.space,flight.poses[5],[[6,0],[0,6],[-6,0],[0,-6]]);
  const pickup={name:"next door",x:spot.x,z:spot.z,set:{x:spot.x,y:flight.space.height(spot.x,spot.z),z:spot.z}};
  const drop={name:"a little way off",x:away.x,z:away.z,set:{x:away.x,y:flight.space.height(away.x,away.z),z:away.z}};
  flight.fleet.deliver({id:"N1",kind:"deliver",from:pickup,to:drop,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:300});
  assert.notEqual(flight.events.find(e=>e.event==="dispatch"&&e.id==="N1")?.drone,6,"a delivery recalled D6 below "+policy.rotateAt+"%");
  for(let k=0;k<60&&flight.energy.charge(5)<=policy.rotateAt+1;k++)flight.run(10);
  assert.ok(flight.energy.charge(5)>policy.rotateAt+1,"D6 charged past "+policy.rotateAt+"%");
  flight.fleet.deliver({id:"N2",kind:"deliver",from:pickup,to:drop,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:300});
  const sent=flight.events.find(e=>e.event==="dispatch"&&e.id==="N2");
  assert.equal(sent?.drone,6,"the nearest drone was passed over once charged");
  assert.equal(sent.recalled,true);
  flight.run(30);
  assert.deepEqual(flight.problems,[]);
});

test("a click on open ground names the spot and produces an order",()=>{
  const flight=pilot("camp",11);
  const spot=safeNear(flight.space,flight.poses[0],[[9,7],[-9,7],[9,-7],[-9,-7]]);
  const {name,line}=placeName(flight.site,spot.x,spot.z);
  assert.equal(line,"Open ground");
  assert.match(name,/^X -?\d+\.\d · Z -?\d+\.\d$/);
  assert.equal(flight.fleet.errand(spot.x,spot.z,name),null);
  assert.ok(flight.events.some(e=>e.event==="dispatch"&&e.command===name),"no order for the ground click");
  const layer=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
  let lookup=null;
  const site=citySite(layer,{manifest,attach:{at:(x,z)=>(lookup??=cityLookup(site.city)).at(x,z)}});
  const named=[];
  for(let k=0;k<400&&!named.length;k++){
    const x=site.start[0]+(k%20-10)*6,z=site.start[1]+(Math.floor(k/20)-10)*6,here=site.city.at(x,z);
    if(here&&here.kind!=="ground"&&here.kind!=="building"&&here.name)named.push(placeName(site,x,z));
  }
  assert.ok(named.length,"no named street, river or park near the Chicago home");
  assert.doesNotMatch(named[0].name,/^X /);
  const ground=[];
  for(let k=0;k<400&&!ground.length;k++){
    const x=site.start[0]+(k%20-10)*6,z=site.start[1]+(Math.floor(k/20)-10)*6;
    if(site.city.at(x,z).kind==="ground")ground.push(placeName(site,x,z));
  }
  assert.ok(ground.length,"no open ground near the Chicago home");
  assert.doesNotMatch(ground[0].name+ground[0].line,/\d+\.\d/,"raw coordinates in a city card");
  assert.match(ground[0].name,/^(Beside|By|Next to) /);
});

test("plain commands addressed to one drone or to all of them are understood, and place names are left alone",()=>{
  const read=text=>{const order=vehicleCommand(text);return order&&[order.drones,order.action,order.place];};
  assert.deepEqual(read("D3 go recharge"),[[2],"charge",null]);
  assert.deepEqual(read("D3 charge"),[[2],"charge",null]);
  assert.deepEqual(read("send D2 to Willis Tower"),[[1],"go","willis tower"]);
  assert.deepEqual(read("D4 go to Cloud Gate"),[[3],"go","cloud gate"]);
  assert.deepEqual(read("D5 come home"),[[4],"home",null]);
  assert.deepEqual(read("all drones recharge"),["all","charge",null]);
  assert.deepEqual(read("everyone back to survey"),["all","survey",null]);
  for(const place of ["fly to A1 Diner","D4 Diner","B2 tower","go to d4 lounge","d4"])assert.equal(vehicleCommand(place),null,place);
});

test("D3 go recharge sends D3 to a charger, and send D2 to a zone sends only D2",()=>{
  const flight=pilot("camp",11,[90,90,90,90,90,90]);
  flight.fleet.send("survey");
  flight.run(2);
  assert.equal(flight.fleet.send("D3 go recharge"),null);
  assert.ok(flight.events.some(e=>e.event==="charge"&&e.drone===3&&e.asked),"D3 did not head to charge");
  assert.match(flight.status,/^To charger · D3|^Charging · D3/);
  const zone=flight.site.zones.find(z=>flight.fleet.send("send D2 to "+z.name.replaceAll("_"," "))===null);
  assert.ok(zone,"no zone could be ordered");
  const sent=flight.events.find(e=>e.event==="dispatch"&&e.asked);
  assert.equal(sent.drone,2);
  assert.match(flight.fleet.send("D9 come home"),/There is no D9/);
  flight.run(40);
  assert.deepEqual(flight.problems,[]);
  assert.ok(flight.events.some(e=>e.event==="arrived"&&e.drone===2),"D2 never arrived");
});

test("a charging drone rests on the pad of the drawn model, and the deck's cabinet end is solid",()=>{
  const {site,space}=world("camp",11);
  const deck=site.chargers.find(charger=>charger.model==="delivery_charge_deck");
  assert.ok(deck,"camp 11 has no deck");
  const padTop=.61*1.15,cabinetTop=1.34*1.15;
  for(const bay of deck.bays){
    assert.ok(bay.y-.18>=padTop&&bay.y-.18<=padTop+.05,"skids "+(bay.y-.18).toFixed(3)+" are not on the pad at "+padTop.toFixed(3));
    assert.ok(space.safe(bay.x,bay.y,bay.z));
  }
  const along=deck.turn%2?[0,1]:[1,0];
  const cabinet={x:deck.x-2.25*1.15*along[0],z:deck.z+2.25*1.15*along[1]};
  assert.ok(space.height(cabinet.x,cabinet.z)>=cabinetTop+.5,"a drone could fly through the cabinet at "+space.height(cabinet.x,cabinet.z).toFixed(2));
});

test("a fleet starting from its usual levels sends at most one drone to charge at a time for the first four minutes",()=>{
  const flight=pilot("camp",11);
  flight.fleet.send("survey");
  let most=0;
  for(let second=0;second<240;second++){
    flight.run(1);
    most=Math.max(most,flight.energy.snapshot(flight.poses).drones.filter(state=>state!=="working").length);
  }
  assert.ok(most<=1,most+" drones were away at once");
  assert.ok(Math.min(...flight.poses.map((_,i)=>flight.energy.charge(i)))>=20);
  assert.deepEqual(flight.problems,[]);
});
