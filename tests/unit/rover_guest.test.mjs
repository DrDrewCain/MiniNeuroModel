import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite,drawnSolids,streetGraph,railPillars} from "../../scripts/city_layer.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds} from "../../scripts/delivery.js";
import {airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {groundObstacles,groundNetwork,createGroundFleet,nearestSpot} from "../../scripts/ground.js";
import {kerbFinder,KERB_M} from "../../scripts/kerb.js";
import {createLedger} from "../../scripts/ledger.js";
import {describeEvent} from "../../scripts/lab_controls.js";
import * as LW from "../../scripts/living_world.js";

const read=name=>JSON.parse(gunzipSync(readFileSync(new URL("../../assets/"+name,import.meta.url))));
const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const site=placeDeliveryPoints(placeChargers(citySite(read("cities/chicago-downtown.json.gz"),{manifest})));
const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
const area=site.city,graph=area.streets?.()??streetGraph(area);
const {outlines,parts}=drawnSolids(area);
const boxes=site.boxes.map(([x,z,w,d])=>[[[x-w/2,z-d/2],[x+w/2,z-d/2],[x+w/2,z+d/2],[x-w/2,z+d/2]]]);
const net=groundNetwork(graph,{obstacles:groundObstacles({buildings:[...outlines,...parts].map(b=>b.rings).concat(boxes),water:area.water.map(w=>w.rings),posts:railPillars(area)}),scale:area.scale});
const roverSource=JSON.parse(readFileSync(new URL("../../assets/models/"+net.spec.model+".json",import.meta.url))).source;
const memory=()=>({get:()=>null,set:()=>{}});

test("the kerb finder gives the nearest stop on the rover's own streets within 20 m of a point, and none when every street is farther",()=>{
  const rover=createGroundFleet(net,{home:site.start,count:1,seed:site.seed}).vehicles[0],kerb=kerbFinder(net,rover);
  const component=net.component[net.edges[rover.dock.edge].from],reach=KERB_M*net.scale;
  for(const point of site.points){
    const stop=kerb(point.set.x,point.set.z);
    assert.ok(stop&&stop.metres<=KERB_M,point.name+" has no kerb within "+KERB_M+" m");
    assert.ok(Math.abs(stop.metres*net.scale-Math.hypot(stop.x-point.set.x,stop.z-point.set.z))<1e-6);
    assert.equal(net.component[net.edges[stop.edge].from],component);
    if(nearestSpot(net,point.set.x,point.set.z,{reach,component,paths:true}))assert.ok(!net.edges[stop.edge].road,point.name+" stops on a road although a path is in reach");
  }
  const [hx,hz]=site.start;
  let beyond=null;
  for(let k=0;k<4000&&!beyond;k++){
    const x=hx+(k%80-40)*2,z=hz+(Math.floor(k/80)-25)*2;
    const near=nearestSpot(net,x,z,{reach:2*reach,component}),inside=nearestSpot(net,x,z,{reach,component});
    if(near&&!inside)beyond={x,z};
  }
  assert.ok(beyond,"no point lies between 20 and 40 m from every street");
  assert.equal(kerb(beyond.x,beyond.z),null);
});

test("a real rover joined to the Chicago fleet takes an order no drone can lift, stops at its kerb stops, collects and delivers it, and the ledger and Flight Record name it",()=>{
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const ledger=createLedger({vehicles:poses.map((_,i)=>({id:"D"+(i+1),kind:"drone"})),store:memory(),now:()=>0,place:"rover"});
  const books=[],refused=[],rows=[];
  let calls=0;
  const fleet=createFleet(space,poses,row=>rows.push(row),()=>{},{energy:createEnergy(space,6),timer:()=>calls++,sliceMs:60,
    ledger:{record:event=>{books.push(event);const result=ledger.record(event);if(!result.accepted)refused.push(result.reason);return result;},enrol:vehicle=>ledger.enrol(vehicle)}});
  const ground=createGroundFleet(net,{home:site.start,count:1,seed:site.seed,source:roverSource}),rover=ground.vehicles[0],kerb=kerbFinder(net,rover);
  assert.deepEqual(fleet.join(rover,kerb),{accepted:true});
  const at=place=>{const stop=kerb(place.set.x,place.set.z);return {x:place.set.x,z:place.set.z,stop};};
  const pickups=site.points.filter(point=>point.role==="pickup"),drops=site.points.filter(point=>point.role==="drop");
  const trips=pickups.flatMap(from=>drops.map(to=>{
    const there=rover.routeTo(at(from),rover.pose()),on=there&&rover.routeTo(at(to),at(from));
    return {from,to,seconds:there&&on?there.seconds+on.seconds:Infinity};
  })).sort((a,b)=>a.seconds-b.seconds);
  const {from,to}=trips[0];
  assert.equal(fleet.deliver({id:"C1",kind:"deliver",from,to,parcel:parcelKinds.find(kind=>kind.name==="delivery_pharmacy_tote"),payload:6,due:4000}),null);
  assert.deepEqual([rover.order.pickup,rover.order.stop],[at(from).stop,at(to).stop]);
  assert.deepEqual(fleet.standing.map(item=>item.at),[from.set]);
  for(let n=0;n<60*3000&&!books.some(book=>book.type==="delivered");n++){ground.step(1/60);fleet.tick(1/60);}
  const mine=books.filter(book=>book.id==="C1");
  assert.deepEqual(mine.map(book=>book.type+" "+(book.vehicle??"")),["order ","assigned R1","pickup R1","delivered R1"]);
  const [, , pickup,delivered]=mine;
  assert.equal(pickup.kerb,Math.round(at(from).stop.metres*1000)/1000);
  assert.equal(delivered.kerb,Math.round(at(to).stop.metres*1000)/1000);
  assert.ok(delivered.distance>0&&delivered.energy>0);
  assert.ok(Math.abs(delivered.wh-delivered.energy/100*6*25)<.002,"delivered "+delivered.wh+" Wh");
  assert.deepEqual(fleet.standing,[]);
  assert.deepEqual(fleet.dropped.at(-1).at,to.set);
  assert.deepEqual(rows.filter(row=>["dispatch","pickup","delivered"].includes(row.event)).map(row=>describeEvent(row).split(" · ")[0]),["R1 sent","R1 collected","R1 delivered"]);
  assert.deepEqual(refused,[]);
  assert.equal(ledger.standings().find(row=>row.id==="R1").delivered,1);
});

test("the kerb finder keeps to the rover's own streets even when another network's street is nearer, and finds no kerb beyond 20 m",()=>{
  const scale=.25,at=(x,z)=>[x*scale,z*scale];
  const nodes=[[0,0],[160,0],[0,24],[160,24]].map(([x,z],id)=>({id,x:x*scale,z:z*scale}));
  const way=(from,to)=>({from,to,class:"footway",kind:"path",width:3*scale,layer:0,points:[at(nodes[from].x/scale,nodes[from].z/scale),at(nodes[to].x/scale,nodes[to].z/scale)]});
  const streets=groundNetwork({nodes,edges:[way(0,1),way(2,3)]},{obstacles:groundObstacles(),scale});
  const own=streets.edges.findIndex(edge=>edge.points.every(([,z])=>Math.abs(z)<1e-9));
  const kerb=kerbFinder(streets,{dock:{edge:own}}),[x,z]=at(80,16);
  const stop=kerb(x,z),other=nearestSpot(streets,x,z,{reach:KERB_M*scale});
  assert.ok(Math.abs(other.d/scale-8)<1e-6,"the other street is "+other.d/scale+" m away");
  assert.equal(streets.component[streets.edges[stop.edge].from],streets.component[streets.edges[own].from]);
  assert.ok(Math.abs(stop.metres-16)<1e-6,"own street at "+stop.metres+" m");
  assert.equal(kerb(...at(80,-25)),null);
  assert.ok(Math.abs(kerb(...at(80,-19)).metres-19)<1e-6);
});
