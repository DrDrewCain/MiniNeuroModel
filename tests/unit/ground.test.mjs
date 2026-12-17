import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea,streetGraph,streetLevelOf,drawnSolids,insideRings,railPillars,mergePieces} from "../../scripts/city_layer.js";
import {readCity} from "./city_file.mjs";
import {groundObstacles,groundNetwork,groundShapes,groundRoute,nearestSpot,createGroundFleet,deliveryTargets,chaseView,CHASE,groundLayer,streetLife,streetFleet,dockApron,roverDispatch,cityGround,trainCrossings,GROUND_KINDS,GROUND_MODELS} from "../../scripts/ground.js";
import {kerbFinder} from "../../scripts/kerb.js";
import {chooseVehicle} from "../../scripts/dispatch.js";
import {cityLife,walkOpen} from "../../scripts/city_life.js";

const loop=cityArea(JSON.parse(gunzipSync(readFileSync(process.env.CHICAGO_LAYER ?? new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),0);
const graph=streetGraph(loop);
const {outlines,parts}=drawnSolids(loop);
const solids=[...outlines,...parts].map(b=>b.rings);
const posts=railPillars(loop);
const obstacles=groundObstacles({buildings:solids,water:loop.water.map(w=>w.rings),posts});
const net=groundNetwork(graph,{obstacles,scale:loop.scale});
const home=[-150,40],seed=7,roverHalf=.4*loop.scale;

function bucketOf(items,boundsOf){
  const cells=new Map(),cell=8;
  items.forEach(item=>{
    const [x0,x1,z0,z1]=boundsOf(item);
    for(let i=Math.floor(x0/cell);i<=Math.floor(x1/cell);i++)for(let j=Math.floor(z0/cell);j<=Math.floor(z1/cell);j++){
      const key=i+":"+j;
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(item);
    }
  });
  return (x,z,reach=0)=>{
    const found=new Set();
    for(let i=Math.floor((x-reach)/cell);i<=Math.floor((x+reach)/cell);i++)for(let j=Math.floor((z-reach)/cell);j<=Math.floor((z+reach)/cell);j++)for(const item of cells.get(i+":"+j)??[])found.add(item);
    return found;
  };
}
const ringBounds=rings=>{
  const xs=rings[0].map(p=>p[0]),zs=rings[0].map(p=>p[1]);
  return [Math.min(...xs),Math.max(...xs),Math.min(...zs),Math.max(...zs)];
};
const buildingsNear=bucketOf(solids,ringBounds);
const postsNear=bucketOf(posts,p=>[p.x-p.hx,p.x+p.hx,p.z-p.hz,p.z+p.hz]);
const waterNear=bucketOf(loop.water.map(w=>w.rings),ringBounds);
const lineBounds=e=>{
  const xs=e.points.map(p=>p[0]),zs=e.points.map(p=>p[1]),pad=Math.max(e.width??0,1)/2;
  return [Math.min(...xs)-pad,Math.max(...xs)+pad,Math.min(...zs)-pad,Math.max(...zs)+pad];
};
const streetsNear=bucketOf(graph.edges.filter(e=>!e.tunnel),lineBounds);

function gapTo(points,x,z){
  let best=Infinity;
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],dx=qx-px,dz=qz-pz,l2=dx*dx+dz*dz;
    const t=l2?Math.max(0,Math.min(1,((x-px)*dx+(z-pz)*dz)/l2)):0;
    best=Math.min(best,Math.hypot(px+dx*t-x,pz+dz*t-z));
  }
  return best;
}

function samples(points,step=.05){
  const out=[];
  for(let i=1;i<points.length;i++){
    const [px,pz]=points[i-1],[qx,qz]=points[i],l=Math.hypot(qx-px,qz-pz),n=Math.max(1,Math.ceil(l/step));
    for(let k=0;k<=n;k++){
      const nx=l?-(qz-pz)/l:0,nz=l?(qx-px)/l:0;
      out.push({x:px+(qx-px)*k/n,z:pz+(qz-pz)*k/n,nx,nz});
    }
  }
  return out;
}

function drive(fleet,until,dt=.25,limit=7200){
  const trails=fleet.vehicles.map(()=>[]);
  for(let t=0;t<limit;t+=dt){
    fleet.step(dt);
    fleet.vehicles.forEach((v,i)=>{const p=v.pose();trails[i].push([p.x,p.z,v.state]);});
    if(until(fleet))break;
  }
  return trails;
}

function sweep(){
  const fleet=createGroundFleet(net,{home,count:3,seed:11});
  const [rover]=fleet.vehicles;
  const routes=[];
  for(const target of deliveryTargets(net,loop.places,fleet,{seed:11,count:40})){
    const want=rover.charge-rover.quote({to:target}).spare;
    drive(fleet,()=>rover.charge>=want);
    assert.equal(rover.assign({to:target}),true);
    routes.push(rover.route.points);
    drive(fleet,()=>rover.state!=="out");
    drive(fleet,()=>rover.state==="back");
    routes.push(rover.route.points);
    drive(fleet,()=>!rover.busy);
  }
  assert.equal(routes.length,80);
  return routes;
}

function errands(){
  const fleet=createGroundFleet(net,{home,count:3,seed});
  const targets=deliveryTargets(net,loop.places,fleet,{seed,count:3});
  targets.forEach((target,i)=>assert.equal(fleet.vehicles[i].assign({to:target,name:target.name}),true));
  return {fleet,targets};
}

test("three rovers leave their docks for named addresses and come back to the docks",()=>{
  const {fleet,targets}=errands();
  assert.equal(targets.length,3);
  assert.ok(targets.every(t=>typeof t.name==="string"&&/\d/.test(t.name)),JSON.stringify(targets.map(t=>t.name)));
  const docks=fleet.vehicles.map(v=>({...v.pose()}));
  const trails=drive(fleet,f=>f.vehicles.every(v=>!v.busy));
  fleet.vehicles.forEach((v,i)=>{
    const stop=targets[i].stop;
    const closest=Math.min(...trails[i].map(([x,z])=>Math.hypot(x-stop.x,z-stop.z)));
    assert.ok(closest<.05,v.id+" came within "+closest.toFixed(3)+" of "+targets[i].name);
    const far=Math.max(...trails[i].map(([x,z])=>Math.hypot(x-docks[i].x,z-docks[i].z)));
    assert.ok(far>20,v.id+" only went "+far.toFixed(1)+" from its dock");
    const end=v.pose();
    assert.ok(Math.hypot(end.x-docks[i].x,end.z-docks[i].z)<.05,v.id+" ended away from its dock");
    assert.equal(v.busy,false);
  });
});

test("docks and stops snap to the main connected piece of the network, within 48 m of the address",()=>{
  const {fleet,targets}=errands();
  const inMain=spot=>net.component[net.edges[spot.edge].from]===net.main;
  assert.ok(fleet.docks.length===3&&fleet.docks.every(inMain));
  for(const t of targets){
    assert.ok(inMain(t.stop),t.name+" stop is off the main piece");
    assert.ok(loop.places.some(p=>p.a===t.name&&p.x===t.x&&p.z===t.z),t.name+" is not a mapped address at that point");
    const d=Math.hypot(t.stop.x-t.x,t.stop.z-t.z);
    assert.ok(d<=12,t.name+" stop is "+d.toFixed(2)+" away");
    let gap=Infinity;
    for(const e of streetsNear(t.stop.x,t.stop.z,1))gap=Math.min(gap,gapTo(e.points,t.stop.x,t.stop.z)-Math.max(e.width??0,1)/2);
    assert.ok(gap<=.35,t.name+" stop is "+gap.toFixed(2)+" off the street");
  }
});

test("every point a rover drives lies on a mapped street or footpath",()=>{
  const {fleet}=errands();
  const routes=sweep();
  fleet.vehicles.forEach(v=>routes.push(v.route.points));
  drive(fleet,f=>f.vehicles.every(v=>v.state!=="out"));
  fleet.vehicles.forEach(v=>routes.push(v.route.points));
  const off=[];
  for(const points of routes)for(const {x,z} of samples(points,.1)){
    let ok=false;
    for(const e of streetsNear(x,z,1))if(gapTo(e.points,x,z)<=Math.max(e.width??0,1)/2+.35){ok=true;break;}
    if(!ok)off.push([+x.toFixed(2),+z.toFixed(2)]);
  }
  assert.deepEqual({off:off.slice(0,5),count:off.length},{off:[],count:0});
});

function streetSet(ways,scale=.25){
  const nodes=[],edges=[];
  for(const [i,w] of ways.entries()){
    const points=(w.points??[[0,i*20],[100,i*20]]).map(([x,z])=>[x*scale,z*scale]);
    const from=w.from??nodes.push({id:nodes.length,x:points[0][0],z:points[0][1]})-1;
    const to=w.to??nodes.push({id:nodes.length,x:points.at(-1)[0],z:points.at(-1)[1]})-1;
    const kind=w.kind??(["footway","sidewalk","crossing","path","pedestrian","cycleway"].includes(w.class)?"path":"road");
    edges.push({edge:edges.length,from,to,class:w.class,kind,width:(w.width??8)*scale,layer:0,deck:0,oneway:Boolean(w.oneway),points,length:points.slice(1).reduce((t,q,k)=>t+Math.hypot(q[0]-points[k][0],q[1]-points[k][1]),0),...(w.foot?{foot:w.foot}:{})});
  }
  return {scale,graph:{nodes,edges}};
}

test("a walker may walk at the edge of a street as the map allows: small streets unless walking is forbidden, tertiary and secondary unless the map says there is no pavement, primary only where it says there is one, never where the pavement is its own way, never on cycleways or trunk roads, and rovers are unchanged",()=>{
  const feet=[undefined,"both","left","right","none","separate","no"];
  const classes=["living_street","residential","service","unclassified","tertiary","tertiary_link","secondary","secondary_link","primary","primary_link","cycleway","trunk","footway"];
  const ways=classes.flatMap(cls=>feet.map(foot=>({class:cls,foot})));
  const {scale,graph}=streetSet(ways),obstacles=groundObstacles();
  const walker=new Set(groundNetwork(graph,{obstacles,scale,kind:"walker"}).edges.map(e=>e.source));
  const rover=new Set(groundNetwork(graph,{obstacles,scale,kind:"rover"}).edges.map(e=>e.source));
  const expect=(cls,foot)=>{
    if(foot==="no")return false;
    if(["living_street","footway"].includes(cls))return true;
    if(foot==="separate")return false;
    if(["residential","service","unclassified"].includes(cls))return true;
    if(["tertiary","tertiary_link","secondary","secondary_link"].includes(cls))return foot!=="none";
    if(["primary","primary_link"].includes(cls))return ["both","left","right"].includes(foot);
    return false;
  };
  const wrong=ways.map((w,k)=>({...w,walker:walker.has(k),rover:rover.has(k)})).filter(w=>w.walker!==expect(w.class,w.foot)||w.rover!==(w.class!=="trunk"));
  assert.deepEqual(wrong,[]);
});

test("a walker at a street edge keeps to its own right in each direction, walks a one-way street only with the flow as a rover drives it, and prefers a mapped pavement to the street beside it",()=>{
  const {scale,graph}=streetSet([{class:"residential",foot:"left"},{class:"residential"},{class:"residential",oneway:true}]);
  const obstacles=groundObstacles(),net=groundNetwork(graph,{obstacles,scale,kind:"walker"}),rover=groundNetwork(graph,{obstacles,scale,kind:"rover"});
  const side=(n,source)=>{const e=n.edges.find(x=>x.source===source);return e.lanes.map(set=>Math.sign(set[0][Math.floor(set[0].length/2)][1]-e.points[0][1]));};
  assert.deepEqual(side(net,0),[1,-1],"a named pavement side does not move the walker inside the carriageway");
  assert.deepEqual(side(net,1),[1,-1],"each direction keeps to its own right");
  assert.deepEqual(side(net,1),side(rover,1));
  assert.deepEqual(net.edges.find(e=>e.source===2).valid,[true,false]);
  assert.deepEqual(rover.edges.find(e=>e.source===2).valid,[true,false]);
  const pair=streetSet([{class:"residential",points:[[0,0],[100,0]]},{class:"sidewalk",points:[[0,0],[50,1],[100,0]],from:0,to:1}]);
  const walkNet=groundNetwork(pair.graph,{obstacles,scale:pair.scale,kind:"walker"});
  const from=nearestSpot(walkNet,0,0),to=nearestSpot(walkNet,100*pair.scale,0);
  const route=groundRoute(walkNet,from,to),inner=route?route.points.filter(p=>p[0]>10*pair.scale&&p[0]<90*pair.scale):[];
  assert.ok(inner.length>0&&inner.every(p=>p[1]>=-1e-9&&p[1]<=pair.scale+1e-9),"walked at "+inner.map(p=>(p[1]/pair.scale).toFixed(1)).join(",")+" m off the street's line");
});

function busLoop(bottom,kind,seed){
  const scale=.25,nodes=[],edges=[];
  const node=(x,z)=>{const k=nodes.findIndex(n=>Math.abs(n.x-x*scale)<1e-9&&Math.abs(n.z-z*scale)<1e-9);return k>=0?k:nodes.push({id:nodes.length,x:x*scale,z:z*scale})-1;};
  const way=(cls,pts,{width=8,oneway=false}={})=>{
    const points=pts.map(([x,z])=>[x*scale,z*scale]);
    edges.push({edge:edges.length,from:node(...pts[0]),to:node(...pts.at(-1)),class:cls,kind:cls==="footway"?"path":"road",width:width*scale,layer:0,deck:0,oneway,points,length:points.slice(1).reduce((t,q,k)=>t+Math.hypot(q[0]-points[k][0],q[1]-points[k][1]),0)});
  };
  const xs=bottom.oneway?[300,220,20,0]:[0,20,220,300];
  for(let i=1;i<xs.length;i++)way("residential",[[xs[i-1],0],[xs[i],0]],bottom);
  way("residential",[[300,0],[300,60]]);way("residential",[[300,60],[0,60]]);way("residential",[[0,60],[0,0]]);
  way("footway",[[20,-30],[20,0]],{width:2});way("footway",[[220,0],[220,-30]],{width:2});
  const graph={nodes,edges},net=groundNetwork(graph,{obstacles:groundObstacles(),scale,kind});
  let life=null;
  const fleet=streetFleet(net,()=>life,{home:[20*scale,-25*scale],count:1,seed});
  life=cityLife(graph,{scale,seed,cars:[["bus",1,12,1.44]],people:0});
  const [guest]=fleet.vehicles;
  assert.equal(guest.assign({to:{name:"Drop",x:220*scale,z:-25*scale}}),true);
  let last=guest.pose(),standing=0,longest=0,carMoved=0,t=0;
  for(;t<1500&&guest.state!=="drop";t+=.1){
    life.focusOn([guest.pose()]);life.share(fleet.poses);
    const before=life.cars.filter(c=>c.way).map(c=>[c,c.pose.x,c.pose.z]);
    life.step(.1);fleet.step(.1);
    const p=guest.pose(),moved=Math.hypot(p.x-last.x,p.z-last.z)>1e-9;last=p;
    let held=false;
    for(const [c,x,z] of before){
      const step=Math.hypot(c.pose.x-x,c.pose.z-z);carMoved+=step;
      if(!c.way||step>1e-9)continue;
      const dx=p.x-c.pose.x,dz=p.z-c.pose.z,cs=Math.cos(c.pose.yaw),sn=Math.sin(c.pose.yaw),along=dx*cs+dz*sn;
      if(along>0&&Math.hypot(Math.max(0,along-c.length/2),Math.max(0,Math.abs(-dx*sn+dz*cs)-c.half))<scale)held=true;
    }
    standing=held&&!moved?standing+.1:0;
    longest=Math.max(longest,standing);
  }
  return {state:guest.state,longest:+longest.toFixed(1),seconds:+t.toFixed(0),carMetres:Math.round(carMoved/scale)};
}

test("a walker at a street edge never stands holding a car longer than a rover does on the same errand: a bus laps a loop while each walks its street, on two-way streets with the flow and on a one-way street it must walk around",()=>{
  const rows=[];
  for(const bottom of [{width:8},{width:6},{width:4,oneway:true}])for(const seed of [1,2]){
    const rover=busLoop(bottom,"rover",seed),walker=busLoop(bottom,"walker",seed);
    rows.push({bottom,seed,rover,walker});
  }
  const late=rows.filter(r=>r.rover.state!=="drop"||r.walker.state!=="drop");
  assert.deepEqual(late,[],"errands not done");
  const worse=rows.filter(r=>r.walker.longest>r.rover.longest+1e-9);
  assert.deepEqual(worse,[],JSON.stringify(rows));
});

const kyiv=readCity("kyiv"),kyivArea=kyiv.areas[0];
const [kx0,kz0,kx1,kz1]=kyivArea.box,kcx=Math.round((kx0+kx1)/2),kcz=Math.round((kz0+kz1)/2);
const kline=(...points)=>points.map(([x,z])=>[Math.round((kcx+x)*10),Math.round((kcz+z)*10)]).flatMap(([x,z],i,all)=>i?[x-all[i-1][0],z-all[i-1][1]]:[x,z]);
const railArea=parts=>cityArea({...kyiv,areas:[{...kyivArea,buildings:[],parts:[],roads:[],paths:[],rail:[],water:[],waterways:[],green:[],surfaces:[],land:[],rows:[],trees:[],landmarks:[],places:[],stations:[],...parts},...kyiv.areas.slice(1)]},0);
const raisedLine=c=>[{id:"w1",c,g:kline([-400,0],[-20,0])},{id:"w2",c,e:1,b:1,l:1,y:5,g:kline([-20,0],[20,0])},{id:"w3",c,g:kline([20,0],[400,0])}];
const underIt={id:"w10",c:"residential",w:10,g:kline([0,-60],[0,60])},overIt={id:"w12",c:"residential",w:8,b:1,l:2,g:kline([10,-60],[10,60])};

test("ground machines refuse a street where a running train line comes down to it at the same level, and keep streets that pass over or under it, or that cross a line no train runs on",()=>{
  const refusedIn=area=>{
    const graph=streetGraph(area),crossings=trainCrossings(area);
    return ["rover","walker"].map(kind=>{
      const kept=new Set(groundNetwork(graph,{obstacles:groundObstacles(),scale:area.scale,kind,crossings}).edges.map(e=>graph.edges.find(g=>g.edge===e.source).id));
      return [...new Set(graph.edges.map(e=>e.id))].filter(id=>!kept.has(id)).sort();
    });
  };
  const level=railArea({rail:raisedLine("subway"),roads:[underIt,overIt,{id:"w11",c:"residential",w:8,g:kline([40,-60],[40,60])}]});
  assert.deepEqual(trainCrossings(level).map(c=>[c.street,c.rail]),[["w10","w2"]]);
  assert.deepEqual(refusedIn(level),[["w10"],["w10"]]);
  const roomy=railArea({rail:raisedLine("subway"),roads:[underIt,overIt,{id:"w11",c:"residential",w:8,g:kline([70,-60],[70,60])}]});
  assert.deepEqual(trainCrossings(roomy),[]);
  assert.deepEqual(refusedIn(roomy),[[],[]]);
  const noTrains=railArea({rail:raisedLine("rail"),roads:[underIt,overIt,{id:"w11",c:"residential",w:8,g:kline([40,-60],[40,60])}]});
  assert.deepEqual(trainCrossings(noTrains),[]);
  assert.deepEqual(refusedIn(noTrains),[[],[]]);
});

test("a walker on a street with no pavement is drawn at the street's edge, never in the middle of the road",()=>{
  const {scale,graph}=streetSet([{class:"residential",points:[[0,0],[200,0]],width:8},{class:"footway",points:[[0,-30],[0,0]],to:0,width:2}]);
  const net=groundNetwork(graph,{obstacles:groundObstacles(),scale,kind:"walker"});
  const fleet=createGroundFleet(net,{home:[0,-20*scale],count:1,seed:1,charge:100}),[walker]=fleet.vehicles;
  assert.equal(walker.assign({to:{name:"End",x:190*scale,z:0}}),true);
  const edge=(8/2-GROUND_KINDS.walker.inset)*scale,middle=[];
  for(let t=0;t<600&&walker.state!=="drop";t+=.25){
    fleet.step(.25);
    const p=walker.pose();
    if(p.x>20*scale&&p.x<170*scale)middle.push(Math.abs(p.z));
  }
  assert.ok(middle.length>100,"walked "+middle.length+" steps along the street");
  assert.ok(middle.every(z=>Math.abs(z-edge)<1e-6),"off the edge by up to "+Math.max(...middle.map(z=>Math.abs(z-edge)))/scale+" m");
});

function riverBanks(scale=.25){
  const m=v=>v*scale,river=[[[m(0),m(-80)],[m(100),m(-80)],[m(100),m(80)],[m(0),m(80)]]];
  const points=[[-30,0],[-5,0],[95,0],[130,0],[-5,-30],[60,-30],[130,-30],[130,20],[80,20],[140,40],[105,40],[97,40],[-5,60],[90,60],[96,60],[-5,-60],[95,-60],[130,-60],[140,70],[101,70],[97,70],[140,75],[100.6,75],[100.6,79]];
  const nodes=points.map(([x,z],id)=>({id,x:m(x),z:m(z)}));
  const edges=[];
  const way=(from,to,cls,{bridge=false,kind="path",width=2,via=[]}={})=>{const edge={edge:edges.length,from,to,class:cls,kind,width:m(width),layer:bridge?1:0,deck:bridge?m(5):0,bridge,points:[[nodes[from].x,nodes[from].z],...via.map(([x,z])=>[m(x),m(z)]),[nodes[to].x,nodes[to].z]]};edge.length=edge.points.slice(1).reduce((t,q,i)=>t+Math.hypot(q[0]-edge.points[i][0],q[1]-edge.points[i][1]),0);edges.push(edge);return edge;};
  const named={
    approach:way(0,1,"footway"),footbridge:way(1,2,"footway",{bridge:true}),seam:way(2,3,"footway"),
    shortBridge:way(4,5,"footway",{bridge:true}),intoRiver:way(5,6,"footway"),
    noBridge:way(7,8,"footway"),
    landBridge:way(9,10,"footway",{bridge:true}),slipway:way(10,11,"footway"),
    deckEnd:way(12,13,"footway",{bridge:true}),stub:way(13,14,"footway"),
    roadBridge:way(15,16,"residential",{bridge:true,kind:"road",width:8}),roadSeam:way(16,17,"residential",{kind:"road",width:8}),
    landRoadBridge:way(18,19,"residential",{bridge:true,kind:"road",width:8}),slipRoad:way(19,20,"residential",{kind:"road",width:8}),
    dryBridge:way(21,22,"footway",{bridge:true}),notch:way(22,23,"footway",{via:[[99.4,75],[100.6,77]]})
  };
  return {scale,graph:{nodes,edges},water:river,named};
}

test("a way that leaves a bridge may cross the water beside it only up to the bridge's abutment and only where it then reaches the bank, for rovers, walkers and street people alike, and every other way into water is still refused",()=>{
  const {scale,graph,water,named}=riverBanks(),obstacles=groundObstacles({water:[water]});
  for(const kind of ["rover","walker"]){
    const net=groundNetwork(graph,{obstacles,scale,kind}),has=edge=>net.edges.some(e=>e.source===edge.edge);
    assert.ok(has(named.footbridge)&&has(named.approach),kind+" lost the bridge itself");
    assert.ok(has(named.seam),kind+" refuses the way off the bridge that crosses 5 m of water to the bank");
    for(const name of ["intoRiver","noBridge","slipway","stub","slipRoad","notch"])assert.ok(!has(named[name]),kind+" takes "+name);
    if(kind==="rover"){assert.ok(has(named.roadSeam),"the rover refuses the street off the road bridge");}
  }
  const life=streetLife(graph,obstacles,{scale,seed:1});
  const walked=new Set(life.paths.map(w=>w.edge));
  assert.ok(walked.has(named.seam),"street people refuse the way off the bridge");
  for(const name of ["intoRiver","noBridge","slipway","stub","notch"])assert.ok(!walked.has(named[name]),"street people take "+name);
});

test("London's Westminster Bridge reaches the Lambeth bank, so its rovers and walkers get from the docks to the shops, with both halves of the map loaded",()=>{
  const read=name=>JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/"+name+".json.gz",import.meta.url))));
  const base=read("london"),layer=mergePieces(base,base.pieces.map(read)),area=cityArea(layer,0),streets=streetLevelOf(streetGraph(area));
  const shapes=groundShapes(area),obstacles=groundObstacles(shapes),scale=area.scale;
  const off=streets.edges.filter(e=>!e.bridge&&!e.tunnel&&streets.edges.some(b=>b.bridge&&b.name==="Westminster Bridge"&&(b.to===e.from||b.from===e.to||b.to===e.to||b.from===e.from)));
  assert.ok(off.length>=2,"ways off Westminster Bridge: "+off.length);
  const west=[341*scale,290*scale],east=[700*scale,300*scale];
  for(const kind of ["rover","walker"]){
    const net=groundNetwork(streets,{obstacles,scale,kind});
    const at=([x,z])=>nearestSpot(net,x,z,{reach:48*scale});
    const a=at(west),b=at(east);
    assert.ok(a&&b,kind+" has no street near the bridge ends");
    assert.equal(net.component[net.edges[a.edge].from],net.component[net.edges[b.edge].from],kind+" cannot cross Westminster Bridge");
    assert.ok(groundRoute(net,a,b),kind+" finds no route across the bridge");
  }
});

test("no rover body ever enters a building footprint, an elevated rail pillar or open water",()=>{
  const {fleet}=errands();
  const routes=sweep();
  fleet.vehicles.forEach(v=>routes.push(v.route.points));
  drive(fleet,f=>f.vehicles.every(v=>v.state!=="out"));
  fleet.vehicles.forEach(v=>routes.push(v.route.points));
  const decks=graph.edges.filter(e=>e.bridge||e.class==="pier");
  const inside=[],wet=[];
  for(const points of routes)for(const {x,z,nx,nz} of samples(points)){
    for(const [px,pz] of [[x,z],[x+nx*roverHalf,z+nz*roverHalf],[x-nx*roverHalf,z-nz*roverHalf]]){
      for(const rings of buildingsNear(px,pz))if(insideRings(rings,px,pz))inside.push([+px.toFixed(2),+pz.toFixed(2)]);
      for(const post of postsNear(px,pz))if(Math.abs(post.x-px)<post.hx&&Math.abs(post.z-pz)<post.hz)inside.push(["post",+px.toFixed(2),+pz.toFixed(2)]);
    }
    for(const rings of waterNear(x,z)){
      if(!insideRings(rings,x,z))continue;
      if(!decks.some(e=>gapTo(e.points,x,z)<=Math.max(e.width??0,1)/2+.35))wet.push([+x.toFixed(2),+z.toFixed(2)]);
    }
  }
  assert.deepEqual({inside:inside.slice(0,5),count:inside.length},{inside:[],count:0});
  assert.deepEqual({wet:wet.slice(0,5),count:wet.length},{wet:[],count:0});
});

test("the same seed gives the same docks, addresses and journeys",()=>{
  const run=()=>{
    const {fleet,targets}=errands();
    drive(fleet,()=>false,.25,600);
    return {targets:targets.map(t=>t.name),poses:fleet.vehicles.map(v=>{const p=v.pose();return [p.x,p.z,p.yaw,v.state];})};
  };
  assert.deepEqual(run(),run());
  const other=createGroundFleet(net,{home,count:3,seed:8});
  assert.notDeepEqual(deliveryTargets(net,loop.places,other,{seed:8,count:3}).map(t=>t.name),run().targets);
});

test("every rover offers dispatch the same record, pose, route, assign and busy surface",()=>{
  const fleet=createGroundFleet(net,{home,count:3,seed});
  const [r1]=fleet.vehicles;
  assert.deepEqual(Object.keys(r1.record()).sort(),["air","id","kind","payload","range","speed"]);
  assert.deepEqual({id:r1.id,kind:r1.kind,air:r1.air},{id:"R1",kind:"rover",air:false});
  const pose=r1.pose();
  assert.deepEqual(Object.keys(pose).sort(),["x","y","yaw","z"]);
  const [target]=deliveryTargets(net,loop.places,fleet,{seed,count:1});
  const plan=r1.routeTo(target);
  assert.deepEqual(Object.keys(plan).sort(),["climb","energy","length","seconds","spare"]);
  assert.ok(plan.length>0&&plan.seconds>=plan.length/loop.scale/1.8&&plan.energy>0&&plan.climb===0);
  assert.equal(r1.routeTo({x:1e5,z:1e5}),null);
  const leg=r1.routeTo(target,{x:target.x+30,z:target.z+30});
  assert.ok(leg&&leg.length>0&&leg.length!==plan.length,"routeTo accepts a start for two-leg orders");
  assert.equal(r1.busy,false);
  assert.equal(r1.assign({to:target}),true);
  assert.equal(r1.busy,true);
});

test("the follow camera keeps each rover centred, at one size, above rover height and clear of walls for whole trips",()=>{
  const {fleet}=errands();
  const blocked=(x,z)=>obstacles.solid(x,z)||obstacles.post(x,z,0);
  const views=fleet.vehicles.map(()=>null),dt=1/20,worst={low:Infinity,size:0,swing:0,hidden:[]};
  const bodyAt=(x,z)=>{
    for(const rings of buildingsNear(x,z))if(insideRings(rings,x,z))return true;
    for(const post of postsNear(x,z))if(Math.abs(post.x-x)<post.hx&&Math.abs(post.z-z)<post.hz)return true;
    return false;
  };
  let frame=0;
  for(let t=0;t<7200&&fleet.vehicles.some(v=>v.busy);t+=dt,frame++){
    fleet.step(dt);
    fleet.vehicles.forEach((v,i)=>{
      const p=v.pose(),before=views[i],view=chaseView(before,p,blocked,dt);
      views[i]=view;
      const c=view.position;
      worst.low=Math.min(worst.low,c.y-p.y);
      worst.size=Math.max(worst.size,Math.abs(Math.hypot(c.x-p.x,c.y-p.y,c.z-p.z)-Math.hypot(CHASE.flat,CHASE.height)));
      if(before)worst.swing=Math.max(worst.swing,Math.abs(Math.atan2(Math.sin(view.aim-before.aim),Math.cos(view.aim-before.aim))));
      assert.deepEqual([view.target.x,view.target.z],[p.x,p.z]);
      if(frame%4)return;
      for(let k=1;k<=12;k++){
        const x=p.x+(c.x-p.x)*k/12,z=p.z+(c.z-p.z)*k/12;
        if(bodyAt(x,z)){worst.hidden.push([v.id,+t.toFixed(1),+x.toFixed(2),+z.toFixed(2)]);break;}
      }
    });
  }
  assert.ok(fleet.vehicles.every(v=>!v.busy),"trips did not finish");
  assert.ok(worst.low>=CHASE.height-1e-9,"camera dropped to "+worst.low.toFixed(3));
  assert.ok(worst.size<1e-9,"camera distance drifted by "+worst.size);
  assert.ok(worst.swing<.35,"camera swung "+worst.swing.toFixed(3)+" rad in one frame");
  assert.deepEqual(worst.hidden.slice(0,5),[]);
});

test("along a run of road edges a rover keeps to the kerb through each junction instead of returning to the centreline",()=>{
  const inset=.6*loop.scale,joints=[];
  for(const seed of [3,7,19,23])for(const target of deliveryTargets(net,loop.places,createGroundFleet(net,{home,count:1,seed}),{seed,count:40})){
    const [rover]=createGroundFleet(net,{home,count:1,seed}).vehicles;
    if(rover.quote({to:target}).spare<0)continue;
    assert.equal(rover.assign({to:target}),true);
    const {steps,points}=rover.route;
    for(let i=1;i<steps.length;i++){
      const a=net.edges[steps[i-1].edge],b=net.edges[steps[i].edge];
      if(!a.road||!b.road)continue;
      const node=net.nodes[steps[i].dir?b.to:b.from];
      const kerb=Math.min(a.width,b.width)/2-inset;
      if(kerb<.2)continue;
      const fine=samples(points,.02);
      const gap=Math.min(...fine.map(p=>Math.hypot(p.x-node.x,p.z-node.z)));
      joints.push({gap,kerb});
    }
  }
  assert.ok(joints.length>=5,"only "+joints.length+" road-to-road joints on these routes");
  const near=joints.filter(j=>j.gap<.5*j.kerb);
  assert.deepEqual({near:near.length,of:joints.length},{near:0,of:joints.length});
});

test("rovers step onto a signalled crossing only while its walk light is on",()=>{
  const life=cityLife(graph,{scale:loop.scale,seed:21});
  const fleet=createGroundFleet(net,{home,count:3,seed:21,crossing:(node,time)=>life.mayCross(node,time)});
  for(const target of deliveryTargets(net,loop.places,fleet,{seed:21,count:3}).map((t,i)=>[t,i]))assert.equal(fleet.vehicles[target[1]].assign({to:target[0]}),true);
  const passed=[],dt=1/10;
  let waited=0;
  for(let t=0;t<7200&&fleet.vehicles.some(v=>v.busy);t+=dt){
    const before=fleet.vehicles.map(v=>({route:v.route,along:v.along}));
    life.focusOn(fleet.vehicles.map(v=>v.pose()));
    life.step(dt);
    fleet.step(dt);
    fleet.vehicles.forEach((v,i)=>{
      const was=before[i];
      if(was.route!==v.route)return;
      if(Math.abs(v.along-was.along)<1e-12&&v.state!=="docked"&&v.state!=="drop")waited++;
      for(const hold of v.route.holds){
        if(!(was.along<=hold.s+1e-9&&v.along>hold.s+1e-9))continue;
        const crossing=life.crossings.get(hold.node);
        if(crossing?.signal)passed.push(walkOpen(crossing.signal,crossing.crossed,fleet.clock));
      }
    });
  }
  assert.ok(passed.length>=3,"only "+passed.length+" signalled crossings passed");
  assert.ok(waited>0,"no rover ever waited");
  assert.deepEqual(passed.filter(ok=>!ok),[]);
});

test("rover models without texture maps keep one plain material and mapped models draw with their own part materials",async()=>{
  const T=await import("../../data/robots-10/three.module.min.js");
  const part=()=>{
    const geometry=new T.BoxGeometry(1,1,1);
    geometry.clearGroups();
    geometry.addGroup(0,18,0);geometry.addGroup(18,18,1);
    return geometry;
  };
  const shared=[new T.MeshStandardMaterial({roughness:.3}),new T.MeshStandardMaterial({roughness:.8,emissive:0xff2200})];
  const assets=new Map([
    ["delivery_rover",{geometry:part(),materials:shared,maps:true}],
    ["delivery_rover_lid",{geometry:part(),materials:shared.slice(0,1)}],
    ["delivery_rover_dock",{geometry:part(),materials:shared}]
  ]);
  const fleet=createGroundFleet(net,{home,count:2,seed});
  const parent=new T.Group();
  const layer=groundLayer(T,{parent,fleet,assets,host:{clientWidth:800,clientHeight:600},camera:new T.PerspectiveCamera()});
  const meshes=new Map();
  parent.traverse(o=>{if(o.isInstancedMesh)meshes.set(o.userData.model,o);});
  const rover=meshes.get("delivery_rover"),lid=meshes.get("delivery_rover_lid"),dock=meshes.get("delivery_rover_dock");
  assert.deepEqual(rover.material,shared);
  assert.deepEqual(rover.geometry.groups.map(g=>[g.start,g.count,g.materialIndex]),[[0,18,0],[18,18,1]]);
  for(const plain of [lid,dock]){
    assert.equal(Array.isArray(plain.material),false);
    assert.equal(plain.material.isMeshStandardMaterial,true);
    assert.equal(plain.material.vertexColors,true);
    assert.equal(plain.geometry.groups.length,0);
  }
  let disposed=0;
  for(const m of shared)m.addEventListener("dispose",()=>disposed++);
  layer.dispose();
  assert.equal(disposed,0);
});

const bodyCorners=c=>{
  const h=c.length/2,cs=Math.cos(c.pose.yaw),sn=Math.sin(c.pose.yaw);
  return [[h,c.half],[h,-c.half],[-h,-c.half],[-h,c.half],[h,0],[-h,0],[0,c.half],[0,-c.half]].map(([a,b])=>[c.pose.x+a*cs-b*sn,c.pose.z+a*sn+b*cs]);
};
const rectGap=(c,x,z)=>{
  const dx=x-c.pose.x,dz=z-c.pose.z,cs=Math.cos(c.pose.yaw),sn=Math.sin(c.pose.yaw);
  return Math.hypot(Math.max(0,Math.abs(dx*cs+dz*sn)-c.length/2),Math.max(0,Math.abs(-dx*sn+dz*cs)-c.half));
};
const bodiesOverlap=(p,q)=>{
  for(const r of [p,q]){
    const cs=Math.cos(r.pose.yaw),sn=Math.sin(r.pose.yaw);
    for(const [ax,az] of [[cs,sn],[-sn,cs]]){
      const a=bodyCorners(p).map(([x,z])=>x*ax+z*az),b=bodyCorners(q).map(([x,z])=>x*ax+z*az);
      if(Math.max(...a)<Math.min(...b)||Math.max(...b)<Math.min(...a))return false;
    }
  }
  return true;
};
const deckOf=e=>(e.layer??0)+(e.bridge?1:0);

test("street cars and people stay out of buildings, elevated rail pillars and open water",()=>{
  const life=streetLife(graph,obstacles,{scale:loop.scale,seed:3});
  const decks=graph.edges.filter(e=>e.bridge||e.class==="pier");
  const inside=[],wet=[];
  let looked=0;
  const check=(x,z,label)=>{
    for(const rings of buildingsNear(x,z))if(insideRings(rings,x,z))inside.push([label,+x.toFixed(2),+z.toFixed(2)]);
    for(const post of postsNear(x,z))if(Math.abs(post.x-x)<post.hx&&Math.abs(post.z-z)<post.hz)inside.push(["post",label,+x.toFixed(2),+z.toFixed(2)]);
    for(const rings of waterNear(x,z))if(insideRings(rings,x,z)&&!decks.some(e=>gapTo(e.points,x,z)<=Math.max(e.width??0,1)/2+.35))wet.push([label,+x.toFixed(2),+z.toFixed(2)]);
  };
  for(const [x,z] of [[-150,40],[-60,-20],[0,0],[-302,-11]]){
    life.focusOn([{x,z}]);
    for(let frame=0;frame<300;frame++){
      life.step(1/10);
      if(frame%5)continue;
      for(const c of life.cars)if(c.way){looked++;for(const [px,pz] of bodyCorners(c))check(px,pz,c.kind);}
      for(const w of life.walkers)if(w.way){looked++;check(w.pose.x,w.pose.z,"person");}
    }
  }
  assert.ok(looked>5000,"only "+looked+" actor samples");
  assert.deepEqual({inside:inside.slice(0,5),count:inside.length},{inside:[],count:0});
  assert.deepEqual({wet:wet.slice(0,5),count:wet.length},{wet:[],count:0});
});

test("rovers, cars and people never touch one another for whole delivery trips, and every rover gets home",()=>{
  const seedHere=11,dt=1/10,s=loop.scale,rover=.39*s,person=.3*s;
  let life=null;
  const fleet=streetFleet(net,()=>life,{home,count:3,seed:seedHere});
  life=streetLife(graph,obstacles,{scale:s,seed:seedHere,keep:dockApron(fleet)});
  deliveryTargets(net,loop.places,fleet,{seed:seedHere,count:3}).forEach((t,i)=>assert.equal(fleet.vehicles[i].assign({to:t}),true));
  const touches={roverCar:[],personCar:[],carCar:[],roverPerson:[]};
  let t=0;
  for(;t<2400&&fleet.vehicles.some(v=>v.busy);t+=dt){
    life.focusOn(fleet.vehicles.map(v=>v.pose()));
    life.share(fleet.poses);
    life.step(dt);
    fleet.step(dt);
    const cars=life.cars.filter(c=>c.way),people=life.walkers.filter(w=>w.way);
    for(const v of fleet.vehicles){
      const p=v.pose();
      for(const c of cars)if(rectGap(c,p.x,p.z)<rover)touches.roverCar.push([v.id,c.kind,+t.toFixed(1)]);
      for(const w of people)if(Math.hypot(w.pose.x-p.x,w.pose.z-p.z)<rover+person)touches.roverPerson.push([v.id,+t.toFixed(1)]);
    }
    for(const [i,c] of cars.entries()){
      for(const w of people)if(rectGap(c,w.pose.x,w.pose.z)<person)touches.personCar.push([c.kind,+t.toFixed(1)]);
      for(const o of cars.slice(i+1)){
        if(deckOf(c.way.edge)!==deckOf(o.way.edge))continue;
        if(Math.hypot(c.pose.x-o.pose.x,c.pose.z-o.pose.z)>(c.length+o.length)/2+c.half+o.half)continue;
        if(bodiesOverlap(c,o))touches.carCar.push([c.kind,o.kind,+t.toFixed(1)]);
      }
    }
  }
  assert.deepEqual(fleet.vehicles.map(v=>v.state),["docked","docked","docked"],"rovers still out after "+t.toFixed(0)+" s");
  assert.deepEqual(Object.fromEntries(Object.entries(touches).map(([k,v])=>[k,v.length])),{roverCar:0,personCar:0,carCar:0,roverPerson:0},JSON.stringify(Object.fromEntries(Object.entries(touches).map(([k,v])=>[k,v.slice(0,3)]))));
});

test("no rover route doubles back on itself within a few metres",()=>{
  const turns=[];
  let corners=0;
  for(const points of sweep()){
    for(let i=1;i<points.length-1;i++){
      const [a,b,c]=[points[i-1],points[i],points[i+1]];
      const ux=b[0]-a[0],uz=b[1]-a[1],vx=c[0]-b[0],vz=c[1]-b[1],lu=Math.hypot(ux,uz),lv=Math.hypot(vx,vz);
      if(lu<1e-9||lv<1e-9)continue;
      corners++;
      if(Math.min(lu,lv)<=4*loop.scale&&(ux*vx+uz*vz)/(lu*lv)<-.5)turns.push([+b[0].toFixed(2),+b[1].toFixed(2)]);
    }
  }
  assert.ok(corners>1000,"only "+corners+" corners");
  assert.deepEqual({turns:turns.slice(0,5),count:turns.length},{turns:[],count:0});
});

function fakeFleet(){
  const guests=[],events=[];
  return {
    guests,events,
    join(vehicle){guests.push(vehicle);return {accepted:true};},
    offer(order){
      const pick=chooseVehicle(guests,order);
      if(!pick.vehicle)return {pick,taken:null};
      const v=pick.vehicle,note=(type,extra={})=>{const p=v.pose();events.push({type,id:order.id,vehicle:v.id,x:p.x,z:p.z,state:v.state,leg:v.route?.length,...extra});};
      const report={pickup:()=>note("pickup"),delivered:done=>note("delivered",done),failed:reason=>note("failed",{reason})};
      return {pick,taken:v.assign(order,report)?v:null};
    }
  };
}

function orderFor(id,from,to){
  return {id,kind:"deliver",from:from?{name:from.name,x:from.x,z:from.z}:null,to:{name:to.name,x:to.x,z:to.z},at:0,due:null};
}

test("a joined rover reports speed and range in world units and keeps metres in its record",()=>{
  const [rover]=createGroundFleet(net,{home,count:1,seed}).vehicles;
  assert.ok(Math.abs(rover.speed-1.8*loop.scale)<1e-12,"speed "+rover.speed);
  assert.ok(Math.abs(rover.range-6000*loop.scale)<1e-9,"range "+rover.range);
  assert.deepEqual({speed:rover.record().speed,range:rover.record().range},{speed:1.8,range:6000});
});

test("a rover a fleet picks carries a two-stop order: pickup at the first stop, delivered once at the second with its distance in metres and charge, then home",()=>{
  for(const seedHere of [3,11,19]){
    const fleet=createGroundFleet(net,{home,count:2,seed:seedHere,charge:100}),side=fakeFleet();
    for(const v of fleet.vehicles)assert.deepEqual(side.join(v),{accepted:true});
    const [from,to]=deliveryTargets(net,loop.places,fleet,{seed:seedHere,count:2});
    const {taken}=side.offer(orderFor("o"+seedHere,from,to));
    assert.ok(taken,"no rover took the order");
    const charge=taken.charge,pickupSpot=taken.order.pickup,dropSpot=taken.order.stop,first=taken.route.length;
    let dist=0,last=taken.pose();
    drive(fleet,()=>{const p=taken.pose();dist+=Math.hypot(p.x-last.x,p.z-last.z);last=p;return side.events.length===2;});
    assert.deepEqual(side.events.map(e=>[e.type,e.vehicle]),[["pickup",taken.id],["delivered",taken.id]]);
    const [up,down]=side.events;
    assert.ok(Math.hypot(up.x-pickupSpot.x,up.z-pickupSpot.z)<1e-6,"picked up "+Math.hypot(up.x-pickupSpot.x,up.z-pickupSpot.z)+" from the pickup");
    assert.ok(Math.hypot(down.x-dropSpot.x,down.z-dropSpot.z)<1e-6,"delivered "+Math.hypot(down.x-dropSpot.x,down.z-dropSpot.z)+" from the drop");
    const metres=units=>units/loop.scale;
    assert.ok(Math.abs(down.distance-metres(first+up.leg))<1e-6,"distance "+down.distance+" m against legs "+metres(first+up.leg));
    assert.ok(dist>0&&Math.abs(down.distance-metres(dist))<.01*metres(dist),"distance "+down.distance+" m against the path driven "+metres(dist));
    assert.ok(Math.abs(down.energy-(charge-taken.charge))<1e-9&&down.energy>0,"energy "+down.energy);
    assert.ok(Math.abs(down.energy-100*down.distance/6000)<1e-9,"energy "+down.energy+" for "+down.distance+" m");
    drive(fleet,()=>!taken.busy);
    assert.equal(taken.state,"docked");
    assert.equal(side.events.length,2);
  }
});

test("a quote counts the metres each leg drives on roads and on bridges along the ways it takes",()=>{
  const s=.25,nodes=[0,60,120,180].map((x,id)=>({id,x:x*s,z:0}));
  const way=(from,to,extra={})=>({from,to,kind:"path",class:"footway",width:3*s,layer:0,points:[[nodes[from].x,0],[nodes[to].x,0]],...extra});
  const line=groundNetwork({nodes,edges:[way(0,1),way(1,2,{kind:"road",class:"residential",width:8*s}),way(2,3,{bridge:true})]},{obstacles:groundObstacles(),scale:s});
  const [rover]=createGroundFleet(line,{home:[5*s,0],count:1,seed:1,charge:100}).vehicles;
  const [out,on]=rover.quote({from:{name:"Over the road",x:130*s,z:0},to:{name:"Far end",x:175*s,z:0}}).legs;
  assert.ok(Math.abs(out.roadMetres-60)<1e-6&&Math.abs(out.bridgeMetres-10)<1e-6,"first leg "+out.roadMetres+" on the road, "+out.bridgeMetres+" on the bridge");
  assert.ok(on.roadMetres===0&&Math.abs(on.bridgeMetres-45)<1e-6,"second leg "+on.roadMetres+" on the road, "+on.bridgeMetres+" on the bridge");
});

test("on Chicago's streets a quote counts the bridge metres and crossings its route drives",()=>{
  const fleet=createGroundFleet(net,{home,count:1,seed,charge:100}),[rover]=fleet.vehicles;
  const quotes=deliveryTargets(net,loop.places,fleet,{seed,count:12}).map(t=>rover.quote({to:{name:t.name,x:t.x,z:t.z}})).filter(Boolean);
  assert.ok(quotes.length>=8,"quotes "+quotes.length);
  const legs=quotes.flatMap(q=>q.legs),metres=l=>l.length/loop.scale;
  for(const l of legs)assert.ok(l.roadMetres>=0&&l.roadMetres<=metres(l)+1&&l.bridgeMetres>=0&&l.bridgeMetres<=metres(l)+1,JSON.stringify(l));
  assert.ok(legs.some(l=>l.crossings>0));
  const across=rover.quote({from:{name:"South of the river",x:-114,z:-205},to:{name:"North of the river",x:-108,z:-262}});
  assert.ok(across&&across.legs[1].bridgeMetres>10,"bridge metres "+across?.legs[1].bridgeMetres);
  assert.equal(across.legs[0].bridgeMetres,0);
});

test("a rover refuses an order while it carries one or when it has no way there, and a refusal reports nothing",()=>{
  const fleet=createGroundFleet(net,{home,count:1,seed,charge:100}),[rover]=fleet.vehicles,events=[];
  const report={pickup:()=>events.push("pickup"),delivered:()=>events.push("delivered"),failed:()=>events.push("failed")};
  const [a,b,c]=deliveryTargets(net,loop.places,fleet,{seed,count:3});
  assert.equal(rover.assign(orderFor("far",null,{name:"Nowhere",x:1e5,z:1e5}),report),false);
  assert.equal(rover.assign(orderFor("far-pickup",{name:"Nowhere",x:1e5,z:1e5},a),report),false);
  assert.equal(rover.busy,false);
  assert.equal(rover.assign(orderFor("first",a,b)),true);
  drive(fleet,()=>rover.state==="load");
  assert.equal(rover.assign(orderFor("second",null,c),report),false);
  drive(fleet,()=>rover.state==="drop");
  assert.equal(rover.assign(orderFor("third",null,c),report),false);
  assert.equal(rover.order.id,"first");
  drive(fleet,()=>!rover.busy);
  assert.deepEqual(events,[]);
});

test("a rover blocked for 90 s gives its order up, reports failed once and turns for home",()=>{
  const fleet=createGroundFleet(net,{home,count:1,seed,charge:100,clear:()=>false}),[rover]=fleet.vehicles,events=[];
  const [to]=deliveryTargets(net,loop.places,fleet,{seed,count:1});
  assert.equal(rover.assign(orderFor("stuck",null,to),{pickup:()=>events.push(["pickup"]),delivered:()=>events.push(["delivered"]),failed:reason=>events.push(["failed",reason])}),true);
  drive(fleet,()=>false,.25,85);
  assert.deepEqual(events,[]);
  drive(fleet,()=>false,.25,30);
  assert.equal(events.length,1);
  assert.equal(events[0][0],"failed");
  assert.match(events[0][1],/blocked/);
  assert.ok(rover.state==="back"||rover.state==="stuck",rover.state);
  assert.equal(rover.order,null);
});

test("dispatch passes over a rover whose charge would not bring it home with the reserve, and picks it when charged",()=>{
  for(const charge of [100,14]){
    const fleet=createGroundFleet(net,{home,count:1,seed,charge}),side=fakeFleet();
    side.join(fleet.vehicles[0]);
    const [to]=deliveryTargets(net,loop.places,fleet,{seed,count:1});
    const leg=fleet.vehicles[0].routeTo(to);
    const {pick,taken}=side.offer(orderFor("c"+charge,null,to));
    if(charge===100){assert.ok(leg.spare>0,"spare "+leg.spare);assert.equal(taken?.id,fleet.vehicles[0].id);}
    else{assert.ok(leg.spare<0,"spare "+leg.spare);assert.equal(taken,null);assert.match(pick.reason,/charge/);}
  }
});

test("the demo loop stops giving errands to a rover once it has joined a fleet, and keeps one whose enrolment was refused",()=>{
  const fleet=createGroundFleet(net,{home,count:2,seed,charge:100});
  const targets=deliveryTargets(net,loop.places,fleet,{seed,count:4});
  const demo=roverDispatch(fleet,targets),seen=[];
  const side={join(v){seen.push(v);return {accepted:v.id!=="R2"};}};
  assert.deepEqual(demo.join(side),[{id:"R1",kind:"rover",accepted:true},{id:"R2",kind:"rover",accepted:false}]);
  assert.ok(seen.every(v=>typeof v.assign==="function"&&typeof v.routeTo==="function"&&typeof v.pose==="function"&&v.kind==="rover"));
  for(let k=0;k<40;k++){demo.step();fleet.step(.25);}
  assert.deepEqual(fleet.vehicles.map(v=>[v.id,v.busy]),[["R1",false],["R2",true]]);
});

async function groundModels(T,kinds=["rover","walker"]){
  const {geometry:buffers}=await import("../../scripts/model_loader.js");
  const file=path=>new URL("../../assets/models/"+path+".json",import.meta.url);
  const tier=data=>({geometry:buffers(T,data),materials:[],source:data.source??null});
  const names=GROUND_MODELS.filter(name=>kinds.some(kind=>{const spec=GROUND_KINDS[kind];return name===spec.model||name===spec.lid||name===spec.dock||name.startsWith(spec.model+"_")||(spec.parcels??[]).includes(name);}));
  return new Map(names.map(name=>{
    const room=tier(JSON.parse(readFileSync(file(name))));
    return [name,existsSync(file("far/"+name))?{...room,far:tier(JSON.parse(readFileSync(file("far/"+name))))}:room];
  }));
}

test("a ground fleet joined between construction and the first tick has every machine docked and free at that tick, and an un-joined one sends its demo trips from the first tick: no machines without models, three rovers with only the rover's models loaded, and three rovers and two G1 walker couriers once the walker's are",async()=>{
  const T=await import("../../data/robots-10/three.module.min.js");
  const roversOnly=await groundModels(T,["rover"]),both=await groundModels(T);
  for(const [assets,ids] of [[new Map(),[]],[roversOnly,["R1","R2","R3"]],[both,["R1","R2","R3","W1","W2"]]]){
    const parent=new T.Group();
    const build=()=>cityGround(T,{site:{city:loop,boxes:[],start:home,seed},parent,assets,host:{clientWidth:800,clientHeight:600},camera:new T.PerspectiveCamera()});
    const joined=build(),guests=[];
    assert.deepEqual(joined.join({join(v){guests.push(v);return {accepted:true};}}).map(r=>[r.id,r.accepted]),ids.map(id=>[id,true]));
    joined.tick(.25);
    assert.equal(guests.length,ids.length);
    const machines=g=>g.machines;
    assert.equal(joined.of("walker")===null,ids.length<5);
    assert.equal(joined.of("rover")===null,ids.length===0);
    assert.deepEqual(machines(joined).map(v=>[v.id,v.state,v.busy]),ids.map(id=>[id,"docked",false]));
    const alone=build();
    assert.deepEqual(machines(alone).map(v=>v.busy),ids.map(()=>false));
    alone.tick(.25);
    assert.deepEqual(machines(alone).map(v=>[v.id,v.state,v.busy]),ids.map(id=>[id,"out",true]));
    const couriers=[];
    parent.traverse(o=>{if(o.isInstancedMesh&&o.userData.model===GROUND_KINDS.walker.model)couriers.push(o.count);});
    assert.deepEqual(couriers.length?[Math.max(...couriers)]:[],ids.length===5?[2]:[],"walker couriers drawn whole");
    joined.dispose();alone.dispose();
  }
});

test("on a map with pickups and drops, each kind of ground machine is made only at docks from which it can reach a pickup, go on to a drop and come home on its own ways, and a map where none can reach a drop gets no machines and still runs",async()=>{
  const T=await import("../../data/robots-10/three.module.min.js");
  const assets=await groundModels(T);
  const build=points=>cityGround(T,{site:{city:loop,boxes:[],start:home,seed,points},parent:new T.Group(),assets,host:{clientWidth:800,clientHeight:600},camera:new T.PerspectiveCamera()});
  const plain=build(undefined),[a,b]=plain.of("walker").targets;
  plain.dispose();
  const served=build([{role:"pickup",x:a.x,z:a.z},{role:"drop",x:b.x,z:b.z}]);
  assert.deepEqual(served.machines.map(v=>v.id),["R1","R2","R3","W1","W2"]);
  for(const v of served.machines)assert.ok(v.quote({from:{x:a.x,z:a.z},to:{x:b.x,z:b.z}}),v.id+" cannot quote the trip");
  served.dispose();
  const far=10000*loop.scale,cut=build([{role:"pickup",x:a.x,z:a.z},{role:"drop",x:b.x+far,z:b.z}]);
  assert.deepEqual([cut.of("walker"),cut.of("rover"),cut.machines.length,cut.join({join:()=>({accepted:true})}).length],[null,null,0,0]);
  cut.tick(.25);
  cut.dispose();
});

test("given its own unseen test and focus points, what the ground machines, cars, people and trains do no longer depends on where the camera looks, while without them it still does",async()=>{
  const T=await import("../../data/robots-10/three.module.min.js");
  const assets=await groundModels(T),{createHash}=await import("node:crypto");
  const trace=(offset,hooks)=>{
    const camera=new T.PerspectiveCamera(50,4/3,.1,4000);
    camera.position.set(home[0]+offset[0],offset[1],home[1]+offset[2]);camera.lookAt(home[0],0,home[1]);camera.updateMatrixWorld();
    let ground=null;
    const extra=hooks?{unseen:()=>true,focus:()=>ground.poses.map(p=>({x:p.x,z:p.z}))}:{};
    ground=cityGround(T,{site:{city:loop,boxes:[],start:home,seed},parent:new T.Group(),assets,host:{clientWidth:800,clientHeight:600},camera,motion:true,...extra});
    const hash=createHash("sha256"),r=v=>Math.round(v*1e6);
    for(let i=0;i<900;i++){
      ground.tick(1/60);
      hash.update(JSON.stringify([ground.machines.map(v=>{const p=v.pose();return [v.state,r(p.x),r(p.z),r(p.yaw)];}),ground.life.cars.map(c=>c.way?[r(c.pose.x),r(c.pose.z)]:0),
        ground.life.walkers.map(w=>w.way?[r(w.pose.x),r(w.pose.z)]:0),ground.motion.fleets.flatMap(f=>f.vehicles.map(v=>v.active?[r(v.poses[0].x),r(v.poses[0].z)]:0))]));
    }
    const cars=ground.life.cars.filter(c=>c.way).length;
    ground.dispose();
    return {hash:hash.digest("hex"),cars};
  };
  const near=[0,60*loop.scale,120*loop.scale],far=[900,300,-700].map(v=>v*loop.scale);
  const free=[trace(near,true),trace(far,true)];
  assert.ok(free[0].cars>0,"no street life around the machines");
  assert.equal(free[0].hash,free[1].hash);
  assert.notEqual(trace(near,false).hash,trace(far,false).hash);
});

test("a made-up third kind of ground machine is made, joined with a kerb finder on its own network, counted and followed by its id through the calls the page makes, and the index form of follow still works",async()=>{
  const T=await import("../../data/robots-10/three.module.min.js");
  const trike=Object.freeze({...GROUND_KINDS.rover,kind:"trike",title:"Cargo trike",noun:"cargo trike",prefix:"T",speed:1.4});
  const ground=cityGround(T,{site:{city:loop,boxes:[],start:home,seed},parent:new T.Group(),assets:await groundModels(T),host:{clientWidth:800,clientHeight:600},camera:new T.PerspectiveCamera(),
    kinds:[[GROUND_KINDS.rover,3],[GROUND_KINDS.walker,2],[trike,1]]});
  const stops=[];
  const joined=ground.join({join:vehicle=>{
    const kerb=kerbFinder(vehicle.net,vehicle),target=ground.of(vehicle.kind).targets[0];
    stops.push({vehicle,target,stop:kerb(target.stop.x,target.stop.z)});
    return {accepted:true};
  }}).filter(entry=>entry.accepted);
  assert.deepEqual(joined.map(entry=>entry.id),["R1","R2","R3","W1","W2","T1"]);
  assert.equal(ground.tally(joined),"3 rovers · 2 walker couriers · 1 cargo trike");
  assert.deepEqual(ground.kinds.map(k=>k.net.spec.kind),["rover","walker","trike"]);
  for(const {vehicle,target,stop} of stops){
    assert.equal(vehicle.net,ground.of(vehicle.kind).net);
    assert.ok(stop,vehicle.id+" has no kerb");
    const quoted=vehicle.quote({from:null,to:{name:target.name,x:target.x,z:target.z,stop}});
    assert.ok(quoted,vehicle.id+" cannot quote to its kerb");
    const end=quoted.path.at(-1);
    assert.ok(Math.hypot(end.x-stop.x,end.z-stop.z)<1e-6,vehicle.id+" ends "+Math.hypot(end.x-stop.x,end.z-stop.z)+" from its kerb");
  }
  for(const id of ["T1","W2","R1"]){
    assert.equal(ground.has(id),true);
    assert.equal(ground.follow(id),true);
    assert.equal(ground.followed().id,id);
    assert.equal(ground.focus,ground.machines.find(v=>v.id===id).live);
  }
  assert.deepEqual([ground.has("T2"),ground.has(0),ground.follow("T2"),ground.followed()],[false,false,false,null]);
  assert.equal(ground.follow(5),true);
  assert.equal(ground.followed().id,"T1");
  assert.equal(ground.follow(-1),false);
  assert.equal(ground.focus,null);
  ground.dispose();
});

test("a G1 courier shows its parcel in its tote at the model's seat while it carries it, sets it on the ground in front of it while it stands at the doorstep without bending, and leaves it there when it walks home",async()=>{
  const T=await import("../../data/robots-10/three.module.min.js");
  const near=(a,b,tolerance,what)=>assert.ok(Math.abs(a-b)<=tolerance,what+": "+a+" against "+b);
  const assets=await groundModels(T),parent=new T.Group();
  const ground=cityGround(T,{site:{city:loop,boxes:[],start:home,seed},parent,assets,host:{clientWidth:800,clientHeight:600},camera:new T.PerspectiveCamera()});
  const spec=GROUND_KINDS.walker,v=ground.of("walker").fleet.vehicles[0],s=loop.scale,count=ground.of("walker").fleet.vehicles.length;
  const seat=assets.get(spec.model).source.seat.split(",").map(Number);
  const parcels=()=>{const found=[];parent.traverse(o=>{if(o.isInstancedMesh&&spec.parcels.includes(o.userData.model))found.push(o);});return found;};
  const shown=slot=>parcels().flatMap(mesh=>{
    const m=new T.Matrix4().fromArray(mesh.instanceMatrix.array,slot*16),at=new T.Vector3(),turn=new T.Quaternion(),size=new T.Vector3();
    m.decompose(at,turn,size);
    return size.x>0?[{model:mesh.userData.model,at,size:size.x}]:[];
  });
  const drawn=()=>{let found=0;parent.traverse(o=>{if(o.isInstancedMesh&&(o.userData.model===spec.model||o.userData.model.startsWith(spec.model+"_")))found+=o.count;});return found;};
  assert.equal(parcels().length,spec.parcels.length);
  let carried=0,set=null,still=null,frames=0;
  for(let t=0;t<5400&&!(set&&v.state!=="drop"&&Math.hypot(v.live.x-set.x,v.live.z-set.z)>2*s);t+=.25){
    ground.tick(.25);
    const name=v.order?.parcel?.name;
    if(v.state==="out"&&v.aboard){
      const [held]=shown(0),c=Math.cos(v.live.yaw),n=Math.sin(v.live.yaw);
      assert.equal(shown(0).length,1);
      assert.equal(held.model,name);
      near(held.at.x,v.live.x+c*seat[0]*s,1e-4,"tote x");near(held.at.z,v.live.z+n*seat[0]*s,1e-4,"tote z");near(held.at.y,v.live.y+seat[1]*s,1e-4,"tote height");
      assert.deepEqual(shown(count),[]);
      carried++;
    }
    if(v.state==="drop"){
      assert.deepEqual(shown(0),[]);
      const [down]=shown(count),c=Math.cos(v.live.yaw),n=Math.sin(v.live.yaw);
      assert.equal(down.model,name);
      near(down.at.y,v.live.y,1e-4,"on the ground");
      const ahead=(down.at.x-v.live.x)*c+(down.at.z-v.live.z)*n,aside=-(down.at.x-v.live.x)*n+(down.at.z-v.live.z)*c;
      assert.ok(ahead>seat[0]*s&&ahead<1.2*s&&Math.abs(aside)<1e-4,"set down "+ahead/s+" m ahead");
      if(still)assert.deepEqual([v.live.x,v.live.z],still,"the courier stands still at the doorstep");
      still??=[v.live.x,v.live.z];
      set??={x:down.at.x,z:down.at.z,model:name};
      frames++;
    }
    if(set&&v.state!=="drop"){
      const [left]=shown(count);
      assert.deepEqual([left.model,left.at.x,left.at.z],[set.model,set.x,set.z]);
    }
  }
  assert.ok(carried>0&&frames>=spec.unload/.25-1,"carried "+carried+" frames, stood "+frames);
  assert.ok(set,"reached a doorstep");
  assert.ok(drawn()>=count,"couriers drawn");
  ground.dispose();
});
