import {createHash} from "node:crypto";
import {expedition,airspace,packagesFor,formation,createFleet} from "./flight.js";
import {placeChargers,createEnergy} from "./energy.js";
import {placeDeliveryPoints,createOrderStream,hoverOver} from "./delivery.js";
import {citySite,streetGraph} from "./city_layer.js";
import {groundObstacles,groundNetwork,groundShapes,streetLife,streetFleet,dockApron} from "./ground.js";
import {PEOPLE_KINDS} from "./people.js";
import {chooseVehicle,bid} from "./dispatch.js";
import {skyState,TICK_SECONDS} from "./sky.js";
import * as LW from "./living_world.js";
import {createSensor,weatherRow,SENSE_FIELDS,SENSE_PRIVILEGED,WEATHER_FIELDS} from "./rover_sense.js";
import {moveExplorer} from "./move_explorer.js";

export {SENSE_FIELDS,SENSE_PRIVILEGED,SENSE_NEIGHBOURS,SENSE_RADIUS_M,SENSE_RAY_M} from "./rover_sense.js";

export const TRIP_SCHEMA="minimac.trips.v1";
export const DRONE_TRACK=["t","x","y","z","yaw","vx","vy","vz","charge","stage","tx","ty","tz"];
export const ROVER_TRACK=["t","x","z","yaw","charge","stage","along"];
export const STAGES=Object.freeze({free:0,toPickup:1,atPickup:2,toDrop:3,atDrop:4,charging:5,errand:6,home:7,stuck:8});

const LOOK_MS=.01,SLICE_MS=4,DRONE_DT=1/60,ROVER_DT=.1,SAMPLE_S=1,TRAFFIC_REACH_M=30,WEATHER_S=60;
const AIR_EPOCH=Date.UTC(2026,0,1),DAY_MS=86400000,HOUR_MS=3600000;
const blank=new Uint8Array(160*96*4);

const round=value=>Number.isFinite(value)?Math.round(value*1000)/1000:null;
const xyz=point=>[round(point.x),round(point.y??0),round(point.z)];
const digest=text=>createHash("sha256").update(text).digest("hex");

function airOf(state){
  const air=state.air;
  return {condition:state.condition,intensity:round(state.intensity),temperature:round(air.temperature),windSpeed:round(air.windSpeed),
    windGust:round(air.windGust),windToward:air.windToward.map(round),rain:round(air.rain),snow:round(air.snow),visibility:round(air.visibility),
    thunder:Boolean(air.thunder),freezing:Boolean(air.freezing),wet:round(air.wet),snowCover:round(air.snowCover),daylight:round(state.daylight)};
}

export function airClock({lat,lon},seed){
  const random=LW.rng(LW.hash(seed,"air"));
  const start=AIR_EPOCH+Math.floor(random()*365)*DAY_MS+Math.floor(random()*24)*HOUR_MS;
  let now=start;
  const sky={lat,lon,seed:LW.hash(seed,"weather"),start,glow:1,hours:"place",clock:{now:()=>now,zone:()=>0}};
  return seconds=>{
    now=start+seconds*1000;
    return airOf(skyState(sky,seconds/TICK_SECONDS));
  };
}

function seededLevels(seed,count){
  const random=LW.rng(LW.hash(seed,"levels"));
  return Array.from({length:count},()=>40+60*random());
}

export function droneWorld({kind,seed,manifest,layer=null,drones=6}){
  const ground=layer?citySite(layer,{manifest}):expedition(kind,seed,"medium",LW.rng(seed),manifest,{});
  const site=placeDeliveryPoints(placeChargers(ground));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(seed,"parcels"))));
  const poses=formation(space,space.home,drones).map(p=>({...p,yaw:0}));
  const energy=createEnergy(space,drones,{levels:seededLevels(seed,drones)});
  return {kind:layer?"city":kind,city:layer?.slug??null,site,space,poses,energy};
}

function siteOf(world,seed){
  const {site}=world;
  return {kind:world.kind,city:world.city,seed,scale:site.city?.scale??site.scale??1,extent:site.extent.map(round),
    ceiling:round(site.ceiling??null),chargers:(site.chargers??[]).map(c=>[round(c.x),round(c.z)])};
}

function orderOf(order,placedAt,open){
  return {from:[round(order.from.x),round(order.from.z)],to:[round(order.to.x),round(order.to.z)],parcel:order.parcel?.name??null,
    payload:round(order.payload??order.parcel?.kg??0),due:round(order.due??null),placedAt:round(placedAt),open,offer:1,placed:"auto"};
}

function droneFleet(fleet,energy,poses){
  const states=energy.snapshot(poses).drones,velocities=fleet.velocities,errands=new Map(fleet.errands.map(job=>[job.index,job.kind]));
  return fleet.vehicles.map(vehicle=>({id:vehicle.id,kind:vehicle.kind,pose:[...xyz(vehicle.pose()),round(vehicle.pose().yaw??0)],
    velocity:vehicle.kind==="drone"?xyz(velocities[vehicle.index]):[0,0,0],charge:round(vehicle.charge??null),
    state:vehicle.kind==="drone"?states[vehicle.index]:null,errand:errands.get(vehicle.index)??null}));
}

function droneLeg(leg){
  return {seconds:round(leg.seconds),energy:round(leg.energy),length:round(leg.length),climb:round(leg.climb),spare:round(leg.spare)};
}

function droneRoute(space,vehicle,order){
  const pickup=hoverOver(space,order.from.set),drop=hoverOver(space,order.to.set);
  const first=vehicle.routeTo(pickup,vehicle.pose(),{payload:0,handling:true}),second=first&&vehicle.routeTo(drop,pickup,{payload:order.payload??0,handling:true});
  if(!first||!second)return null;
  return {legs:[first,second],paths:[first,second].map(leg=>leg.path.map(xyz))};
}

function quoteOf(legs){
  const parts=legs.map(droneLeg);
  return {seconds:round(parts.reduce((t,l)=>t+l.seconds,0)),energy:round(parts.reduce((t,l)=>t+l.energy,0)),legs:parts};
}

function candidatesOf(event){
  const chosen={...event.bid};
  delete chosen.value;
  return event.bids.map(offer=>({vehicle:offer.vehicle,value:offer.value,reason:offer.reason,...(offer.vehicle===event.vehicle?{features:chosen}:{})}));
}

function droneOutcome(trip){
  const {stamps,used,waits,distance}=trip;
  const total=(stamps.at(-1)??stamps[0])-stamps[0];
  if(trip.failed)return {outcome:"failed",delivered:false,reason:trip.failed,stamps:stamps.map(round),seconds:round(trip.endedAt-stamps[0]),
    energy:round(trip.endedUsed-used[0]),distance:round(distance[0]+distance[1])};
  const leg=(a,b,k)=>({distance:round(distance[k]),energy:round(used[b]-used[a]),seconds:round(stamps[b]-stamps[a]),
    waits:{start:round(waits[k].start),hold:round(waits[k].hold),handling:round(stamps[b]-stamps[b-1])}});
  return {outcome:"delivered",delivered:true,reason:null,stamps:stamps.map(round),seconds:round(total),energy:round(used[4]-used[0]),
    distance:round(distance[0]+distance[1]),legs:[leg(0,2,0),leg(2,4,1)]};
}

function stageOf(trip){
  return [STAGES.toPickup,STAGES.atPickup,STAGES.toDrop,STAGES.atDrop][trip.stamps.length-1]??STAGES.free;
}

function droneTracker(fleet,energy,poses){
  const tracks=Object.fromEntries(fleet.vehicles.map(v=>[v.id,[]]));
  let next=0;
  return {
    tracks,
    sample(clock,active){
      if(clock+1e-9<next)return;
      next+=SAMPLE_S;
      const states=energy.snapshot(poses).drones,velocities=fleet.velocities,errands=new Map(fleet.errands.map(job=>[job.index,job]));
      fleet.vehicles.forEach(vehicle=>{
        const i=vehicle.index,p=poses[i],v=velocities[i],trip=active.get(i),job=errands.get(i);
        const stage=trip?stageOf(trip):states[i]!=="working"?STAGES.charging:job?STAGES.errand:STAGES.free;
        const target=job?.point??fleet.targets[i]??null;
        tracks[vehicle.id].push([round(clock),round(p.x),round(p.y),round(p.z),round(p.yaw??0),round(v.x),round(v.y),round(v.z),round(energy.charge(i)),stage,...(target?xyz(target):[null,null,null])]);
      });
    }
  };
}

function legOf(trip){
  return trip.stamps.length<=2?0:trip.stamps.length<=4?1:-1;
}

function travelling(trip){
  return trip.stamps.length===1||trip.stamps.length===3;
}

function motion(trip,pose,last,velocity,dt){
  const k=legOf(trip);
  if(k<0)return;
  trip.distance[k]+=Math.hypot(pose.x-last.x,pose.y-last.y,pose.z-last.z);
  if(!travelling(trip)||Math.hypot(velocity.x,velocity.y,velocity.z)>1e-9)return;
  trip.moved[k]?trip.waits[k].hold+=dt:trip.waits[k].start+=dt;
}

function moving(trip,velocity){
  const k=legOf(trip);
  if(k>=0&&travelling(trip)&&Math.hypot(velocity.x,velocity.y,velocity.z)>1e-9)trip.moved[k]=true;
}

function finishDecisions(decisions,excluded){
  for(const decision of decisions){
    if(decision.status!=="open")continue;
    decision.status="unfinished";
    excluded[decision.id]??="unfinished";
  }
}

export function recordDrones(world,{seed,seconds,place,every=30,capture=true,script=()=>{},simulator=null}){
  const {space,poses,energy}=world,air=airClock(place,seed);
  const events=[],decisions=[],byId=new Map(),active=new Map(),orders=new Map(),excluded={};
  let looks=0,fleet=null;
  const timer=()=>looks+=LOOK_MS;
  const usedOf=i=>energy.used[i];
  function note(trip,i){
    trip.stamps.push(fleet.clock);
    trip.used.push(usedOf(i));
  }
  function exclude(id,reason){
    excluded[id]??=reason;
    const decision=byId.get(id);
    if(decision&&decision.status==="open")decision.status=reason;
  }
  function closeTrip(i){
    const trip=active.get(i);
    active.delete(i);
    if(!trip)return;
    const decision=byId.get(trip.id);
    if(decision.status!=="open")return;
    decision.outcome=droneOutcome(trip);
    decision.status=decision.outcome.outcome;
  }
  function dispatched(event){
    if(!orders.has(event.id)){exclude(event.id??"unnamed",event.asked?"asked":"click");return;}
    if(byId.has(event.id)){byId.get(event.id).order.offer++;exclude(event.id,"re-offered");return;}
    const {order,placedAt}=orders.get(event.id),vehicle=fleet.vehicles.find(v=>v.id===event.vehicle);
    const route=droneRoute(space,vehicle,order);
    const decision={id:event.id,at:round(fleet.clock),site:siteOf(world,seed),
      machine:{id:vehicle.id,kind:vehicle.kind,index:vehicle.index,pose:[...xyz(vehicle.pose()),round(vehicle.pose().yaw??0)],charge:round(vehicle.charge),recalled:Boolean(event.recalled)},
      fleet:droneFleet(fleet,energy,poses),order:orderOf(order,placedAt,fleet.openDeliveries),air:air(fleet.clock),candidates:candidatesOf(event),
      choice:{p:0,explored:false},action:{vehicle:vehicle.id,route:route?.paths??[]},quote:route?quoteOf(route.legs):null,outcome:null,status:route?"open":"unrouted"};
    decisions.push(decision);
    byId.set(event.id,decision);
    if(!route){excluded[event.id]="unrouted";return;}
    const trip={id:event.id,stamps:[],used:[],distance:[0,0],moved:[false,false],waits:[{start:0,hold:0},{start:0,hold:0}]};
    note(trip,vehicle.index);
    active.set(vehicle.index,trip);
  }
  function progressed(event){
    const i=event.drone-1,trip=active.get(i);
    if(!trip)return;
    if(event.event==="released"){active.delete(i);exclude(trip.id,"released");return;}
    if(event.event==="failed"){trip.failed=event.reason;trip.endedAt=fleet.clock;trip.endedUsed=usedOf(i);closeTrip(i);return;}
    note(trip,i);
    if(event.event==="delivered")closeTrip(i);
  }
  function observe(event){
    if(event.event==="dispatch"){dispatched(event);return;}
    if(event.event==="cancelled"||event.event==="superseded"){if(event.id)exclude(event.id,event.event);return;}
    if(!Number.isInteger(event.drone))return;
    if(["arrived","pickup","delivered","released","failed"].includes(event.event))progressed(event);
  }
  const record=event=>{
    events.push(JSON.stringify({...event,at:round(fleet.clock)}));
    if(capture)observe(event);
  };
  fleet=createFleet(space,poses,record,()=>{},{energy,sliceMs:SLICE_MS,timer});
  const stream=createOrderStream(world.site,{seed,every});
  const tracker=droneTracker(fleet,energy,poses);
  const last=poses.map(p=>({x:p.x,y:p.y,z:p.z}));
  fleet.send("survey");
  for(let n=0;n<Math.round(seconds/DRONE_DT);n++){
    fleet.tick(DRONE_DT);
    const order=stream.next(fleet.clock,fleet.openDeliveries);
    if(order){
      orders.set(order.id,{order,placedAt:fleet.clock});
      const refused=fleet.deliver(order);
      if(refused)excluded[order.id]="refused";
    }
    if(fleet.scanning)fleet.observe(blank,160,96);
    script(fleet,fleet.clock);
    if(!capture)continue;
    const velocities=fleet.velocities;
    for(const [i,trip] of active){
      moving(trip,velocities[i]);
      motion(trip,poses[i],last[i],velocities[i],DRONE_DT);
    }
    poses.forEach((p,i)=>{last[i].x=p.x;last[i].y=p.y;last[i].z=p.z;});
    tracker.sample(fleet.clock,active);
  }
  finishDecisions(decisions,excluded);
  return {schema:TRIP_SCHEMA,
    meta:{machine:"drone",kind:world.kind,city:world.city,seed,seconds,machines:poses.length,dt:round(DRONE_DT),every,simulator,
      planning:{lookMs:LOOK_MS,sliceMs:SLICE_MS,timer:"counting: each look at the clock advances it by lookMs"},energyUnit:"percent of pack",
      events:events.length,eventsDigest:digest(events.join("\n")),trackFields:DRONE_TRACK,sample:SAMPLE_S},
    decisions,excluded,tracks:capture?tracker.tracks:{}};
}

export function cityGround({layer,manifest}){
  const site=placeDeliveryPoints(placeChargers(citySite(layer,{manifest})));
  const area=site.city,graph=area.streets?.()??streetGraph(area),shapes=groundShapes(area);
  const boxes=site.boxes.map(([x,z,w,d])=>[[[x-w/2,z-d/2],[x+w/2,z-d/2],[x+w/2,z+d/2],[x-w/2,z+d/2]]]);
  const obstacles=groundObstacles({...shapes,buildings:shapes.buildings.concat(boxes)});
  const net=groundNetwork(graph,{obstacles,scale:area.scale});
  return {city:layer.slug??null,site,area,graph,obstacles,net};
}

export const KERB_M=8,CROWD_PEOPLE=3;

function moveChooser(seed,moves){
  if(!(moves>0))return null;
  const explorer=moveExplorer({seed,p:moves}),seen=new Map(),ids=new Set();
  const kerb=id=>(seen.get(id)?.crossing_m??Infinity)<=KERB_M,crowd=id=>(seen.get(id)?.people_near??0)>=CROWD_PEOPLE;
  return {
    steer:question=>{ids.add(question.id);return explorer.steer({...question,kerb:kerb(question.id),crowd:crowd(question.id)});},
    routes:question=>{ids.add(question.id);return explorer.routes(question);},
    saw:(id,row)=>seen.set(id,{crossing_m:row[SENSE_FIELDS.indexOf("crossing_m")],people_near:row[SENSE_FIELDS.indexOf("people_near")]}),
    logs:()=>({holds:Object.fromEntries([...ids].sort().map(id=>[id,explorer.log(id)])),routes:Object.fromEntries([...ids].sort().map(id=>[id,explorer.routeLog(id)]))})
  };
}

export function roverWorld({layer=null,manifest=null,seed,rovers=3,source=null,trafficSeed=seed,ground=null,moves=0}){
  const {city,site,area,graph,obstacles,net}=ground??cityGround({layer,manifest});
  const holder={life:null},chooser=moveChooser(seed,moves);
  const fleet=streetFleet(net,()=>holder.life,{home:site.start,count:rovers,seed,source,steer:chooser?.steer??null,routes:chooser?.routes??null});
  holder.life=streetLife(graph,obstacles,{scale:area.scale,seed:trafficSeed,keep:dockApron(fleet),builds:PEOPLE_KINDS.map(p=>p.pace)});
  return {kind:"city",city,site,net,fleet,life:holder.life,moves,chooser};
}

function stepStreets(world,dt){
  const {life,fleet}=world;
  life.focusOn(fleet.vehicles.map(v=>v.pose()));
  life.share(fleet.poses);
  life.step(dt);
  fleet.step(dt);
}

export function replayTrip(world,{rover,order,warmup=60,limit=3600}){
  for(let t=0;t<warmup;t+=ROVER_DT)stepStreets(world,ROVER_DT);
  const vehicle=world.fleet.vehicles[rover],job=groundOrder(order,world.fleet.clock),quote=vehicle.quote(job);
  const traffic=quote?trafficOf(world.life,quote.path,world.net.scale):null;
  let done=null,reason=null;
  const told={arrived(){},pickup(){},delivered(report){done=report;},failed(why,report){reason=why;done=report;},released(report){done=report;}};
  if(!vehicle.assign(job,told))return {outcome:"refused",traffic,seconds:null,legs:[]};
  for(let t=0;t<limit&&!done;t+=ROVER_DT)stepStreets(world,ROVER_DT);
  if(!done)return {outcome:"unfinished",traffic,seconds:null,legs:[]};
  return {outcome:done.outcome,reason,traffic,quoted:round(quote.seconds),seconds:round(done.seconds),energy:round(done.energy),legs:done.legs.map(reportedLeg)};
}

function groundOrder(order,clock){
  const point=p=>({name:p.name,x:p.x,z:p.z});
  return {id:order.id,kind:"deliver",from:point(order.from),to:point(order.to),parcel:order.parcel,payload:order.payload,due:order.due,at:clock,offer:1,placed:"auto"};
}

function nearPath(path,x,z,reach){
  return path.some(p=>Math.hypot(p.x-x,p.z-z)<=reach);
}

function trafficOf(life,path,scale){
  const reach=TRAFFIC_REACH_M*scale,stops=path.filter((_,k)=>k%4===0);
  const people=life.walkers.filter(w=>w.way&&nearPath(stops,w.pose.x,w.pose.z,reach)).length;
  const cars=life.cars.filter(c=>c.way&&nearPath(stops,c.pose.x,c.pose.z,reach)).length;
  return {people,cars};
}

function metresPose(pose,scale){
  return [round(pose.x/scale),0,round(pose.z/scale),round(pose.yaw)];
}

function metresOrder(order,scale){
  return {...order,from:order.from.map(v=>round(v/scale)),to:order.to.map(v=>round(v/scale))};
}

function roverFleet(fleet){
  return fleet.vehicles.map(v=>({id:v.id,kind:v.kind,pose:metresPose(v.pose(),fleet.scale),velocity:null,charge:round(v.charge),state:v.state,errand:v.order?"deliver":null}));
}

function roverQuote(quote,scale){
  const stop=s=>s?[round(s.x/scale),round(s.z/scale),round(s.metres)]:null;
  return {seconds:round(quote.seconds),energy:round(quote.energy),length:round(quote.length),climb:round(quote.climb),spare:round(quote.spare),giveWay:round(quote.giveWay),charge:round(quote.charge),
    legs:quote.legs.map(leg=>({seconds:round(leg.seconds),energy:round(leg.energy),length:round(leg.length),crossings:leg.crossings,signalSeconds:round(leg.signalSeconds),
      roadMetres:round(leg.roadMetres),bridgeMetres:round(leg.bridgeMetres)})),stops:{pickup:stop(quote.stops.pickup),drop:stop(quote.stops.drop)}};
}

function reportedLeg(leg){
  const w=leg.waits;
  return {distance:round(leg.distance),energy:round(leg.energy),seconds:round(leg.seconds),
    waits:{start:round(w.start),signal:round(w.signal),giveWay:round(w.giveWay),handling:round(w.handling),chosen:round(w.chosen??0)}};
}

function routeChoice(done){
  const alternatives=done?.quoted?.alternatives??[];
  return {chosen:done?.chosen??0,alternatives:alternatives.map(a=>({length:round(a.length),crossings:a.crossings,seconds:round(a.seconds),energy:round(a.energy),spare:round(a.spare)}))};
}

function roverOutcome(trip,done,packWh){
  const delivered=done.outcome==="delivered";
  return {outcome:done.outcome,delivered,reason:trip.reason??null,stamps:trip.stamps.map(round),seconds:round(done.seconds),energy:round(done.energy),
    energyWh:round(done.energy*packWh/100),distance:round(done.distance),legs:done.legs.map(reportedLeg),job:done.job};
}

function roverStage(vehicle,trip){
  if(vehicle.state==="stuck")return STAGES.stuck;
  if(trip)return [STAGES.toPickup,STAGES.atPickup,STAGES.toDrop,STAGES.atDrop][trip.stamps.length-1]??STAGES.free;
  return vehicle.state==="back"?STAGES.home:STAGES.free;
}

function roundedFeatures(offer){
  return Object.fromEntries(Object.entries(offer.features).map(([k,v])=>[k,round(v)]));
}

function offerRow(offer,chosen){
  return {vehicle:offer.vehicle,value:Number.isFinite(offer.value)?round(offer.value):null,reason:offer.reason??null,...(offer.vehicle===chosen.id?{features:roundedFeatures(offer)}:{})};
}

function explorer(seed,p){
  const random=LW.rng(LW.hash(seed,"explore"));
  return (offered,job,pick)=>{
    const all=offered.filter(v=>!v.busy).map(v=>({vehicle:v,offer:bid(v,job)}));
    const bids=all.map(entry=>entry.offer);
    if(!(p>0)||random()>=p)return {vehicle:pick.vehicle,bids,explored:false};
    const priced=all.filter(entry=>Number.isFinite(entry.offer.value));
    const taken=priced[Math.floor(random()*priced.length)];
    return {vehicle:taken.vehicle,bids,explored:true};
  };
}

export function recordRovers(world,{seed,seconds,place,every=30,explore=0,sense=false,drain=0,simulator=null}){
  const {fleet,life,net}=world,air=airClock(place,seed),vehicles=fleet.vehicles;
  const sensor=sense?createSensor({fleet,life,obstacles:net.obstacles,scale:net.scale,stages:STAGES}):null;
  const motion=Object.fromEntries(vehicles.map(v=>[v.id,[]])),weather=[];
  let nextWeather=0;
  const packWh=vehicles[0].whPerKm*(vehicles[0].range/net.scale)/1000;
  const decisions=[],byId=new Map(),active=new Map(),pending=[],excluded={};
  const tracks=Object.fromEntries(vehicles.map(v=>[v.id,[]]));
  const stream=createOrderStream(world.site,{seed,every,open:vehicles.length});
  const note=trip=>trip.stamps.push(fleet.clock);
  function close(vehicle,trip,done){
    active.delete(vehicle.id);
    const decision=byId.get(trip.id);
    decision.outcome=roverOutcome(trip,done,packWh);
    decision.route=routeChoice(done);
    decision.status=done.outcome;
    if(done.outcome!=="delivered"&&done.outcome!=="failed")excluded[trip.id]??=done.outcome;
  }
  function reporter(vehicle,trip){
    return {
      arrived(){note(trip);},
      pickup(){note(trip);},
      delivered(done){note(trip);close(vehicle,trip,done);},
      failed(reason,done){trip.reason=reason;close(vehicle,trip,done);},
      released(done){close(vehicle,trip,done);}
    };
  }
  const carries=(vehicle,order)=>!order.parcel||vehicle.carries.includes(order.parcel.name);
  const choose=explorer(seed,explore);
  function offer(order){
    const job=groundOrder(order,fleet.clock),offered=vehicles.filter(v=>carries(v,order));
    if(!offered.length){excluded[order.id]="no rover carries it";return true;}
    const pick=chooseVehicle(offered,job);
    if(!pick.vehicle)return false;
    const choice=choose(offered,job,pick),vehicle=choice.vehicle,quote=vehicle.quote(job);
    if(!quote){excluded[order.id]="unquoted";return true;}
    const decision={id:order.id,at:round(fleet.clock),site:{...siteOf(world,seed),scale:net.scale},
      machine:{id:vehicle.id,kind:vehicle.kind,index:vehicles.indexOf(vehicle),pose:metresPose(vehicle.pose(),net.scale),charge:round(vehicle.charge),recalled:false},
      fleet:roverFleet(fleet),order:metresOrder(orderOf(order,order.placedAt,pending.length+active.size),net.scale),air:air(fleet.clock),traffic:trafficOf(life,quote.path,net.scale),
      candidates:choice.bids.map(offer=>offerRow(offer,vehicle)),choice:{p:explore,explored:choice.explored},action:{vehicle:vehicle.id,route:[quote.path.map(p=>xyz({x:p.x/net.scale,y:p.y,z:p.z/net.scale}))]},quote:roverQuote(quote,net.scale),outcome:null,route:null,status:"open"};
    const trip={id:order.id,stamps:[fleet.clock]};
    if(!vehicle.assign(job,reporter(vehicle,trip))){excluded[order.id]="refused";return true;}
    decisions.push(decision);
    byId.set(order.id,decision);
    active.set(vehicle.id,trip);
    return true;
  }
  const ticksPerSample=Math.round(SAMPLE_S/ROVER_DT);
  let ticks=0;
  function sample(){
    ticks++;
    if(ticks%ticksPerSample)return;
    for(const v of vehicles){
      const p=v.pose();
      tracks[v.id].push([round(fleet.clock),round(p.x/net.scale),round(p.z/net.scale),round(p.yaw),round(v.charge),roverStage(v,active.get(v.id)),round(v.along/net.scale)]);
      if(sensor){
        const row=sensor.sense(v,roverStage(v,active.get(v.id)),fleet.clock);
        motion[v.id].push(row);
        world.chooser?.saw(v.id,row);
      }
    }
    sensor?.remember(fleet.clock);
    if(sensor&&fleet.clock+1e-9>=nextWeather){weather.push(weatherRow(fleet.clock,air(fleet.clock)));nextWeather+=WEATHER_S;}
  }
  for(let n=0;n<Math.round(seconds/ROVER_DT);n++){
    stepStreets(world,ROVER_DT);
    const order=stream.next(fleet.clock,pending.length+active.size);
    if(order)pending.push({...order,placedAt:fleet.clock});
    for(const waiting of [...pending])if(offer(waiting))pending.splice(pending.indexOf(waiting),1);
    sample();
  }
  let drained=0;
  while(drain>0&&active.size&&drained<drain-1e-9){
    stepStreets(world,ROVER_DT);
    drained+=ROVER_DT;
    sample();
  }
  finishDecisions(decisions,excluded);
  for(const order of pending)excluded[order.id]??="never dispatched";
  return {schema:TRIP_SCHEMA,
    meta:{machine:"rover",kind:world.kind,city:world.city,seed,scale:net.scale,units:"metres",seconds,drain,drained:round(drained),machines:vehicles.length,openOrders:vehicles.length,dt:ROVER_DT,every,explore,moves:world.moves??0,kerbM:KERB_M,crowdPeople:CROWD_PEOPLE,simulator,packWh:round(packWh),
      energyUnit:"percent of pack",whPerKm:vehicles[0].whPerKm,trackFields:ROVER_TRACK,sample:SAMPLE_S,
      ...(sensor?{senseFields:SENSE_FIELDS,sensePrivileged:SENSE_PRIVILEGED,weatherFields:WEATHER_FIELDS,weather}:{})},
    decisions,excluded,tracks,moves:world.chooser?.logs()??{holds:{},routes:{}},...(sensor?{motion}:{})};
}

export function trainingRows(episode){
  return episode.decisions.filter(d=>d.status==="delivered"&&d.outcome?.delivered&&d.order.offer===1&&d.order.placed==="auto");
}

export function episodeDigest(episode){
  return digest(JSON.stringify(episode));
}
