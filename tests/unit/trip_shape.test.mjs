import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite,drawnSolids,streetGraph,railPillars} from "../../scripts/city_layer.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds} from "../../scripts/delivery.js";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {groundObstacles,groundNetwork,createGroundFleet} from "../../scripts/ground.js";
import {kerbFinder} from "../../scripts/kerb.js";
import {teaches} from "../../scripts/policy.js";
import * as LW from "../../scripts/living_world.js";

const read=name=>JSON.parse(gunzipSync(readFileSync(new URL("../../assets/"+name,import.meta.url))));
const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8ClampedArray(160*96*4),frame=1/60;
const sourceOf=model=>JSON.parse(readFileSync(new URL("../../assets/models/"+model+".json",import.meta.url))).source;

function droneReport(){
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const rows=[],fleet=createFleet(space,formation(space,space.home,6).map(p=>({...p,yaw:0})),row=>rows.push(row),()=>{},{energy:createEnergy(space,6)}),trips=[];
  fleet.onTrip(trip=>trips.push(trip));
  fleet.send("survey");
  const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop");
  fleet.deliver({id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:parcelKinds[0].kg,due:3600,placed:"auto"});
  for(let n=0;n<600*60&&!trips.length;n++){fleet.tick(frame);if(fleet.scanning)fleet.observe(blank,160,96);}
  return {trips,rows};
}

function groundReports(){
  const site=placeDeliveryPoints(placeChargers(citySite(read("cities/chicago-downtown.json.gz"),{manifest})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const area=site.city,graph=area.streets?.()??streetGraph(area),{outlines,parts}=drawnSolids(area);
  const boxes=site.boxes.map(([x,z,w,d])=>[[[x-w/2,z-d/2],[x+w/2,z-d/2],[x+w/2,z+d/2],[x-w/2,z+d/2]]]);
  const obstacles=groundObstacles({buildings:[...outlines,...parts].map(b=>b.rings).concat(boxes),water:area.water.map(w=>w.rings),posts:railPillars(area)});
  const rows=[],fleet=createFleet(space,formation(space,space.home,6).map(p=>({...p,yaw:0})),row=>rows.push(row),()=>{},{energy:createEnergy(space,6),timer:(()=>{let calls=0;return ()=>calls++;})(),sliceMs:60}),trips=[];
  fleet.onTrip(trip=>trips.push(trip));
  const machines=["rover","walker"].map(kind=>{
    const net=groundNetwork(graph,{obstacles,scale:area.scale,kind});
    const ground=createGroundFleet(net,{home:site.start,count:1,seed:site.seed,source:sourceOf(net.spec.model)}),vehicle=ground.vehicles[0],kerb=kerbFinder(net,vehicle);
    assert.deepEqual(fleet.join(vehicle,kerb),{accepted:true});
    return {ground,vehicle,kerb};
  });
  const at=({kerb},place)=>({x:place.set.x,z:place.set.z,stop:kerb(place.set.x,place.set.z)});
  const nearest=machine=>site.points.filter(point=>point.role==="pickup").flatMap(from=>site.points.filter(point=>point.role==="drop").map(to=>{
    const there=machine.vehicle.routeTo(at(machine,from),machine.vehicle.pose()),on=there&&machine.vehicle.routeTo(at(machine,to),at(machine,from));
    return {from,to,seconds:there&&on?there.seconds+on.seconds:Infinity};
  })).sort((a,b)=>a.seconds-b.seconds)[0];
  const [rover,walker]=machines,heavy=nearest(rover),light=nearest(walker);
  const carried=machine=>parcelKinds.find(kind=>machine.vehicle.carries.includes(kind.name));
  assert.equal(fleet.deliver({id:"R1",kind:"deliver",from:heavy.from,to:heavy.to,parcel:carried(rover),payload:rover.vehicle.payload,due:6000,placed:"auto"}),null);
  assert.equal(fleet.deliver({id:"W1",kind:"deliver",from:light.from,to:light.to,parcel:carried(walker),payload:walker.vehicle.payload,due:6000,placed:"auto"}),null);
  for(let n=0;n<60*3000&&trips.filter(trip=>trip.outcome==="delivered").length<2;n++){for(const {ground} of machines)ground.step(frame);fleet.tick(frame);}
  return {trips,rows};
}

let ran=null;
function fleetReports(){
  ran??=[droneReport(),groundReports()].map(({trips,rows})=>trips.filter(trip=>trip.outcome==="delivered").map(trip=>({trip,sent:rows.filter(row=>row.event==="dispatch"&&row.id===trip.job.id&&row.vehicle===trip.id).at(-1)}))).flat();
  return ran;
}

test("a delivered trip report from the fleet carries held as a number for a drone, a rover and a walker, and the same report without held teaches nothing",()=>{
  const reports=fleetReports().map(({trip})=>trip);
  assert.deepEqual(reports.map(trip=>trip.kind).sort(),["drone","rover","walker"]);
  for(const trip of reports){
    assert.equal(typeof trip.held,"number",trip.kind+" report has held "+String(trip.held));
    assert.ok(Number.isFinite(trip.held),trip.kind+" report has held "+trip.held);
    const {held,...withoutHeld}=trip;
    assert.equal(teaches(trip),held===0,trip.kind+" report teaches "+teaches(trip)+" with held "+held);
    assert.equal(teaches(withoutHeld),false,trip.kind+" report without held teaches");
  }
});

test("an ordinary delivered trip from the fleet teaches, for a drone, a rover and a walker: every leg carries the seconds it waited for the wind and for charge, both 0, and the same report without them or with a second of either teaches nothing",()=>{
  const reports=fleetReports().map(({trip})=>trip);
  assert.deepEqual(reports.map(trip=>trip.kind).sort(),["drone","rover","walker"]);
  for(const trip of reports){
    assert.equal(teaches(trip),true,trip.kind+" report does not teach");
    for(const name of ["wind","charging"]){
      assert.deepEqual(trip.legs.map(leg=>leg.waits[name]),trip.legs.map(()=>0),trip.kind+" legs wait for "+name);
      const without={...trip,legs:trip.legs.map(({waits:{[name]:gone,...waits},...leg})=>({...leg,waits}))};
      assert.equal(teaches(without),false,trip.kind+" report without "+name+" teaches");
      const waited={...trip,legs:trip.legs.map((leg,k)=>k===trip.legs.length-1?{...leg,waits:{...leg.waits,[name]:1}}:leg)};
      assert.equal(teaches(waited),false,trip.kind+" report that waited 1 s for "+name+" teaches");
    }
  }
});

test("a ground machine's trip report quotes the bid it won, as a drone's does, and keeps its way home in its own field, which a drone's report leaves empty",()=>{
  const reports=fleetReports().sort((a,b)=>(a.trip.kind==="drone")-(b.trip.kind==="drone"));
  assert.deepEqual(reports.map(({trip})=>trip.kind).sort(),["drone","rover","walker"]);
  for(const {trip,sent} of reports){
    for(const key of ["seconds","energy"])assert.ok(Math.abs(trip.quoted[key]-sent.bid[key])<=.0005+1e-9,trip.kind+" report quoted "+key+" "+trip.quoted[key]+" against the bid's "+sent.bid[key]);
    if(trip.kind==="drone")assert.equal(trip.homeEnergy,null);
    else assert.ok(Number.isFinite(trip.homeEnergy)&&trip.homeEnergy>0,trip.kind+" report has its way home as "+trip.homeEnergy);
  }
});
