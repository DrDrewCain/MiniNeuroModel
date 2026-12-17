import {airspace,packagesFor,parcels,labelCells,readLabel,createFleet,formation} from "./flight.js";
import {createEnergy} from "./energy.js";
import {createOrderStream,createStandardStream} from "./delivery.js";
export {valley,expedition,regions,worldRequest,vehicleCommand} from "./flight.js";
export {placeChargers} from "./energy.js";
export {placeName} from "./dispatch.js";
export {placeDeliveryPoints} from "./delivery.js";

function aircraft(T,block,cyl,asset,index) {
  const body=new T.Group(),rotors=[];
  if(asset){
    const mesh=new T.Mesh(asset.geometry,asset.materials);
    mesh.castShadow=mesh.receiveShadow=true;
    mesh.position.y=-.18;body.add(mesh);
    const light=new T.MeshBasicMaterial({color:[0x58ffcf,0xffb74e,0x51ceff,0xff7956,0xf8f09b,0xb39bff][index]});
    block(body,0,.096,0,.084,.01,.174,light);
    for(const sx of [-1,1])for(const sz of [-1,1]){
      const blade=block(body,.228*sx,.08,.228*sz,.317,.008,.031,0x192630);
      rotors.push([blade,sx*sz]);
    }
    return {body,rotors};
  }
  const black=0x13242f,white=0xe8f0ec;
  const lights=[0x00ffc6,0xff7c42].map(color=>new T.MeshBasicMaterial({color}));
  block(body,0,0,0,.36,.12,.215,black);
  block(body,-.02,.075,0,.31,.048,.195,white);
  block(body,.03,.102,0,.025,.008,.19,lights[0]);
  for(let i=0;i<5;i++)block(body,-.138+i*.024,.102,0,.012,.01,.132,black);
  cyl(body,.119,-.082,0,.069,.09,black);
  cyl(body,.119,-.133,0,.044,.016,lights[0]);
  for(const sx of [-1,1])for(const sz of [-1,1]){
    const x=.228*sx,z=.228*sz;
    block(body,x/2,0,z/2,.326,.049,.05,white).rotation.y=-sx*sz*Math.PI/4;
    cyl(body,x,.016,z,.05,.102,black);
    cyl(body,x,.035,z,.051,.014,lights[sx>0?0:1]);
    const guard=new T.Mesh(new T.TorusGeometry(.171,.009,6,40),new T.MeshStandardMaterial({color:black}));
    guard.rotation.x=Math.PI/2;guard.position.set(x,.08,z);body.add(guard);
    const blade=block(body,x,.08,z,.314,.009,.032,black);
    rotors.push([blade,sx*sz]);
    cyl(body,x,.09,z,.022,.015,white);
    block(body,.09*sx,-.11,.096*sz,.022,.16,.02,black);
  }
  for(const s of [-1,1])block(body,0,-.19,s*.096,.32,.02,.029,white);
  return {body,rotors};
}

function addParcel(T,root,block,{x,z,top,color:[,color,id]}) {
  block(root,x,top-.15,z,.54,.30,.5,color);
  block(root,x,top-.15,z,.07,.304,.504,0xf0e5cf);
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=96;
  const ctx=canvas.getContext("2d");
  labelCells(id).forEach((c,i)=>{
    ctx.fillStyle=c;
    ctx.fillRect((i%6)*16,Math.floor(i/6)*16,16,16);
  });
  const map=new T.CanvasTexture(canvas);
  map.colorSpace=T.SRGBColorSpace;map.magFilter=map.minFilter=T.NearestFilter;
  const label=new T.Mesh(new T.PlaneGeometry(.34,.34),new T.MeshBasicMaterial({map,fog:false,toneMapped:false}));
  label.rotation.x=-Math.PI/2;label.position.set(x,top+.006,z);
  root.add(label);
}

const lampColours={free:0x3dff8f,charging:0xffb74e,full:0x8fe3ff};
const chargerNames={delivery_charge_deck:"Charge deck",delivery_drone_nest:"Drone nest",delivery_swap_cabinet:"Battery swap cabinet",delivery_mast_charger:"Mast charger"};

function chargerLamps(T,root,site,chargerAsset){
  return (site.chargers??[]).map(charger=>{
    const asset=chargerAsset?.(charger.model);
    if(!asset?.parts)return [];
    const hidden=new T.MeshBasicMaterial({visible:false});
    const keys=charger.bays.map((_,b)=>"#eef4f"+b);
    const lamps=keys.map(key=>asset.parts.findIndex(part=>part.name==="glow"&&String(part.emissive).toLowerCase()===key));
    const materials=asset.materials.map((material,i)=>{
      if(!lamps.includes(i))return hidden;
      const lamp=material.clone();
      lamp.polygonOffset=true;lamp.polygonOffsetFactor=-2;lamp.polygonOffsetUnits=-2;
      return lamp;
    });
    const mesh=new T.Mesh(asset.geometry,materials);
    mesh.userData.shared=true;
    const k=site.models[charger.box]?.k??1;
    mesh.position.set(charger.x,0,charger.z);mesh.rotation.y=charger.turn*Math.PI/2;mesh.scale.setScalar(k);
    root.add(mesh);
    return lamps.map(i=>i>=0?materials[i]:null);
  });
}

const droneColours=[0x58ffcf,0xffb74e,0x51ceff,0xff7956,0xf8f09b,0xb39bff];

function errandMarker(T,root,index){
  const colour=droneColours[index%droneColours.length];
  const marker=new T.Group();
  const ring=new T.Mesh(new T.RingGeometry(.55,.68,40),new T.MeshBasicMaterial({color:colour,side:T.DoubleSide,transparent:true,opacity:.9,depthWrite:false}));
  ring.rotation.x=-Math.PI/2;
  const beam=new T.Mesh(new T.CylinderGeometry(.035,.035,1,8),new T.MeshBasicMaterial({color:colour,transparent:true,opacity:.55,depthWrite:false}));
  marker.add(ring,beam);marker.visible=false;root.add(marker);
  return {marker,ring,beam};
}

function parcelMesh(T,root,chargerAsset,name){
  const asset=chargerAsset?.(name);
  const mesh=asset?new T.Mesh(asset.geometry,asset.materials):new T.Mesh(new T.BoxGeometry(.3,.3,.3),new T.MeshStandardMaterial({color:0xc8a165,roughness:.8}));
  mesh.userData.shared=Boolean(asset);mesh.castShadow=true;mesh.visible=false;root.add(mesh);
  return mesh;
}

function createParcels(T,root,chargerAsset,count){
  const meshes=new Map(),line=new T.Mesh(new T.CylinderGeometry(.008,.008,1,6),new T.MeshBasicMaterial({color:0x1d2a33}));
  const lines=Array.from({length:count},()=>{const l=line.clone();l.visible=false;root.add(l);return l;});
  const carried=Array.from({length:count},()=>new Map()),left=[];
  function meshFor(pool,name){
    if(!pool.has(name))pool.set(name,parcelMesh(T,root,chargerAsset,name));
    return pool.get(name);
  }
  function hang(i,pose,errand){
    const pool=carried[i];
    for(const mesh of pool.values())mesh.visible=false;
    lines[i].visible=false;
    if(errand?.kind!=="deliver"||!errand.parcel)return;
    const {name,h}=errand.parcel,mesh=meshFor(pool,name),under=pose.y-.2-h,winch=errand.winch,set=errand.set;
    let y=errand.carrying?under:null;
    if(winch){
      const down=Math.min(1,winch.t/winch.down),up=Math.min(1,Math.max(0,(winch.t-winch.down)/winch.up));
      if(winch.stage==="pickup")y=winch.t<winch.down?set.y:set.y+(under-set.y)*up;
      else y=winch.t<winch.down?under+(set.y-under)*down:null;
      const hook=winch.t<winch.down?(winch.stage==="pickup"?under+(set.y+h-under)*down:y+h):set.y+h+(under+h-set.y-h)*up;
      const length=Math.max(.05,pose.y-.2-hook);
      lines[i].visible=true;lines[i].scale.y=length;lines[i].position.set(pose.x,pose.y-.2-length/2,pose.z);
    }
    if(!errand.carrying&&!winch&&set){mesh.visible=true;mesh.position.set(set.x,set.y,set.z);return;}
    if(y===null)return;
    mesh.visible=true;mesh.position.set(pose.x,y,pose.z);mesh.rotation.y=-pose.yaw;
  }
  function settle(dropped,clock){
    left.forEach(mesh=>{mesh.visible=false;});
    dropped.filter(item=>clock-item.clock<40).forEach((item,k)=>{
      if(!left[k]||left[k].userData.parcel!==item.parcel){
        if(left[k])root.remove(left[k]);
        left[k]=parcelMesh(T,root,chargerAsset,item.parcel);left[k].userData.parcel=item.parcel;
      }
      left[k].visible=true;left[k].position.set(item.at.x,item.at.y,item.at.z);
    });
  }
  return {hang,settle};
}

function bayState(holder,drones){
  if(holder<0)return "free";
  return drones[holder]==="charged"?"full":"charging";
}

export function createDrone({T,block,cyl,scene,site,pose,random,report,record,asset,chargerAsset,count=6,order="survey",air=()=>null}) {
  const root=new T.Group(),body=new T.Group(),ring=new T.Group();
  const packages=packagesFor(site,random);
  for(const parcel of packages)addParcel(T,root,block,parcel);
  root.add(body,ring);scene.add(root);
  const space=airspace(site,packages);
  const currentLines=[];
  const streamLength=site.biome?.depth;
  if(site.kind==="valley"||site.kind==="camp"){
    const foam=new T.MeshBasicMaterial({color:0xb0f2e8,transparent:true,opacity:.68,depthWrite:false});
    for(let i=0;i<36;i++){
      const line=block(root,0,-.079,0,.045,.004,.12+random()*.35,foam);
      line.castShadow=line.receiveShadow=false;
      currentLines.push({line,offset:random()*1.55-.775,phase:random()*streamLength,rate:.65+random()*.42});
    }
  }
  const inventory=parcels.slice(0,packages.length).map(([c])=>c+" parcel");
  const homes=formation(space,space.home,count);
  const agents=homes.map((p,index)=>{
    const actor=aircraft(T,block,cyl,asset,index);
    body.add(actor.body);
    const halo=new T.Mesh(new T.RingGeometry(.53,.57,48),new T.MeshBasicMaterial({color:0x6dffdf,side:T.DoubleSide}));
    halo.rotation.x=-Math.PI/2;halo.visible=false;ring.add(halo);
    const state=Object.assign(index===0?pose:{},p,{yaw:pose.yaw});
    return {...actor,pose:state,index,halo};
  });
  const poses=agents.map(a=>a.pose);
  const energy=createEnergy(space,count);
  let handle=null;
  const fleet=createFleet(space,poses,record,report,{energy,air,ledger:{record:event=>handle?.ledger?.record(event),enrol:vehicle=>handle?.ledger?.enrol(vehicle)}});
  const stream=createOrderStream(site,{seed:Number.isFinite(site.seed)?site.seed:1}),standard=createStandardStream(site,{seed:Number.isFinite(site.seed)?site.seed:1});
  const carriage=createParcels(T,root,chargerAsset,count);
  const lamps=chargerLamps(T,root,site,chargerAsset);
  const markers=homes.map((_,i)=>errandMarker(T,root,i));
  function showErrands(){
    const active=new Map(fleet.errands.map(e=>[e.index,e]));
    markers.forEach(({marker,ring,beam},i)=>{
      const errand=active.get(i);
      marker.visible=Boolean(errand&&!errand.arrived);
      if(!marker.visible)return;
      const {x,y,z}=errand.point;
      marker.position.set(x,0,z);ring.position.y=Math.max(.05,y-.35);
      beam.scale.y=Math.max(.1,y);beam.position.y=beam.scale.y/2;
    });
  }
  let lampClock=0;
  function showLamps(dt){
    lampClock-=dt;
    if(lampClock>0)return;
    lampClock=.25;
    const {chargers,drones}=energy.snapshot(poses);
    chargers.forEach((charger,c)=>charger.bays.forEach((holder,b)=>{
      const lamp=lamps[c]?.[b];
      if(!lamp)return;
      const colour=lampColours[bayState(holder,drones)];
      lamp.emissive.setHex(colour);lamp.color.setHex(colour);lamp.emissiveIntensity=1.4;
    }));
  }
  function describeCharger(box){
    const index=(site.chargers??[]).findIndex(charger=>site.boxes[charger.box]===box);
    if(index<0)return null;
    const charger=site.chargers[index],{chargers,drones}=energy.snapshot(poses),bays=chargers[index].bays;
    const taken=bays.map((holder,b)=>holder<0?null:"D"+(holder+1)+" "+(bayState(holder,drones)==="full"?"charged":"charging")).filter(Boolean);
    const free=bays.filter(holder=>holder<0).length;
    return [chargerNames[charger.model]??"Charger",bays.length+(bays.length===1?" bay":" bays"),...taken,free+" free"].join(" · ");
  }
  function drawOrders(dt){
    if(fleet.stopped){stream.wait(dt);standard.wait(dt);return;}
    const placed=stream.next(fleet.clock,fleet.openDeliveries);
    if(placed)fleet.deliver(placed);
    const slower=standard.next(fleet.clock,fleet.standardRoom,order=>fleet.ableFor(order));
    if(slower)fleet.deliver(slower);
  }
  function tick(dt){
    fleet.tick(dt);
    drawOrders(dt);
    showLamps(dt);
    showErrands();
    const jobs=new Map(fleet.errands.map(errand=>[errand.index,errand]));
    poses.forEach((pose,i)=>carriage.hang(i,pose,jobs.get(i)));
    carriage.settle([...fleet.dropped,...fleet.standing],fleet.clock);
    for(const current of currentLines){
      current.phase=(current.phase+dt*current.rate)%streamLength;
      const z=current.phase-streamLength/2,x=current.offset+1.65*Math.sin(-z*.39)+.8*Math.cos(z*.55);
      current.line.position.set(x*site.scale,-.079,z*site.scale);
      current.line.rotation.y=Math.atan(-.6435*Math.cos(z*.39)-.44*Math.sin(z*.55));
    }
    for(const a of agents){
      for(const [blade,direction] of a.rotors)blade.rotation.y+=dt*direction*51;
      const p=a.pose;
      a.body.position.set(p.x,p.y,p.z);a.body.rotation.y=-p.yaw;
      a.halo.visible=fleet.highlighted(a.index);a.halo.position.set(p.x,p.y-.33,p.z);
    }
  }
  function camera(cam,p=fleet.focus){
    cam.position.set(p.x,p.y-.12,p.z);
    cam.up.set(0,0,-1);cam.lookAt(p.x,0,p.z);cam.updateMatrixWorld();
  }
  function reset(){
    agents.forEach((a,i)=>Object.assign(a.pose,homes[i],{yaw:site.start[2]??0}));
    fleet.reset(order);tick(0);
  }
  function dispose(){
    for(const lamp of lamps.flat())lamp?.dispose();
    scene.remove(root);
    root.traverse(o=>{
      if(!o.isMesh||o.geometry===asset?.geometry||o.userData.shared)return;
      if(o.geometry.type!=="BoxGeometry")o.geometry.dispose();
      if(o.material.map||o.material.isMeshBasicMaterial||o.geometry.type==="TorusGeometry"){
        o.material.map?.dispose();o.material.dispose();
      }
    });
  }
  tick(0);fleet.send(order);fleet.status();
  handle={
    body,ring,inventory,space,tick,reset,dispose,camera,poses,
    send:fleet.send,go:fleet.errand,sendTo:fleet.sendTo,stop:fleet.stop,status:fleet.status,observe:fleet.observe,follow:fleet.follow,
    get focus(){return fleet.focus;},get targets(){return fleet.targets;},
    get stopped(){return fleet.stopped;},
    get scanning(){return fleet.scanning;},get cameraIndex(){return fleet.cameraIndex;},
    get energy(){return energy.snapshot(poses);},describeCharger,
    get errands(){return fleet.errands;},
    deliver:fleet.deliver,get dropped(){return fleet.dropped;},get vehicles(){return fleet.vehicles;},join:fleet.join,onTrip:fleet.onTrip,get tripFailures(){return fleet.tripFailures;}
  };
  return handle;
}
