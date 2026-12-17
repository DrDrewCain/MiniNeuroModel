import {openGround} from "./city_layer.js";
import {createWindField} from "./wind_field.js";

export const chargerScale=1.15;
export const chargerKinds={
  deck:{name:"delivery_charge_deck",w:5.16,d:1.34,height:1.34,landing:.61,bays:[-1.3,-.2,.9,2],supply:"mains",
    parts:[[.35,0,4.4,1.3,.61,true],[-2.25,.005,.66,.67,1.34,false]]},
  nest:{name:"delivery_drone_nest",w:1.6,d:1.34,height:1.574,landing:.9,bays:[0],supply:"mains",
    parts:[[0,0,1.32,1.24,.9,true],[-.6804,0,.2409,1.24,1.574,false],[.6804,0,.2409,1.24,1.574,false],[-.3,-.64,.2,.12,1.574,false]]},
  swap:{name:"delivery_swap_cabinet",w:1.3,d:1.18,height:2.23,landing:2.23,bays:[0],supply:"swap",
    parts:[[0,.01,1.14,.76,2.12,true],[0,0,1.3,1.1,2.23,true],[0,-.488,.48,.276,2.2,true]]},
  mast:{name:"delivery_mast_charger",w:.92,d:.92,height:4.21,landing:4.202,bays:[0],supply:"lowMains",
    parts:[[0,0,.56,.56,1.03,false],[0,0,.2,.2,4,true],[0,0,.916,.916,4.202,true]]}
};
export const skids=.19;
const coverReach=150,clearOfStart=4,cabinetsPerSite=3,airGap=.5;
export const policy={reserve:12,rotateAt:34,fullAt:90,maxAway:1,every:.25};
export const ASSUMPTIONS=Object.freeze({
  swapSets:"ASSUMPTION: the cabinet model shows 15 battery slots (assets/MODELS.md) and the M350 flies on two TB65, so 7 sets; no published cabinet capacity.",
  fullAt:"ASSUMPTION: a charge stops at 90 percent, the top of DJI's published 20 to 90 percent fast window; above 90 the published times give a quarter of the rate.",
  reserve:"ASSUMPTION: 12 percent of the pack is kept after the return to the nearest charger, carried from the old policy.",
  rotateAt:"ASSUMPTION: a drone at 34 percent or less with a free charger may rotate out to charge, carried from the old policy: to any free swap bay it reaches above the reserve, and onto mains one at a time, counting only the drones on mains.",
  windLimit:"ASSUMPTION: DJI rates the Matrice 350 RTK for a maximum wind speed of 12 m/s (https://enterprise.dji.com/matrice-350-rtk/specs) without saying over what time it is averaged; it is read as the mean wind at the height the drone flies, as the wind field's profile gives it, not as a gust, and a drone is not sent out on a route where that mean is higher.",
  heldUntil:"ASSUMPTION: a drone sent to charge, at its reserve or rotating out, is offered no work until it has charged past the rotate level, so deliveries do not recall it on its way and keep it hovering just above the reserve."
});
export const GUST_QUADRATURE=Object.freeze({nodes:Object.freeze([Object.freeze([0,2/3]),Object.freeze([Math.sqrt(3),1/6]),Object.freeze([-Math.sqrt(3),1/6])]),
  source:"Three-point Gauss-Hermite rule for a normal variable, nodes 0 and plus or minus the square root of 3 standard deviations with weights 2/3 and 1/6 (Abramowitz and Stegun, Handbook of Mathematical Functions, 25.4.46, in the probabilists' scaling): the expected power over the wind field's along-wind gusts, whose standard deviation the field takes from EN 1991-1-4 section 4.4."});
export const CALM=Object.freeze({temperature:15,windSpeed:0,windGust:0,windToward:Object.freeze([1,0])});
export const FLIGHT_LIMITS=Object.freeze({cruise:15,climb:5,descent:4,speedUp:4,braking:5,clearance:1.2,detour:1.25,detourMetres:8,sampleMetres:12,leastHeadway:1,
  source:"Cruise, climb, descent, speeding up and braking in metres and seconds, as the fleet engineer sets them in flight.js. Clearance over the highest obstacle and the obstacle sampling step are planning allowances in metres, carried from the old leg cost at four metres per unit. The detour allowance (1.25 times the planned path plus 8 m) is kept on measurement: in one simulated hour the fleet flew up to 1.16 times its planned horizontal path in Chicago at the new limits and 1.08 at today's speeds, and at the camp, priced without it, a delivery spent up to 1.033 times its price."});
const curve=(fullMinutes,fastMinutes,from=20,knee=90)=>{
  const fast=(knee-from)/(fastMinutes*60);
  return Object.freeze({fast,slow:(100-knee)/(fullMinutes*60-fastMinutes*60-from/fast),knee});
};
export const CHARGING=Object.freeze({mains:curve(60,30),lowMains:curve(70,40),swapSeconds:45,swapSets:7,
  source:"Two TB65 batteries: about 60 min to full and 30 min from 20 to 90 percent at 220 V, 70 and 40 min at 110 V (https://enterprise.dji.com/matrice-350-rtk/faq); the rate below 20 percent is taken equal to the 20 to 90 percent rate and the rest of the published time goes to 90 to 100. Decks and nests use 220 V, masts 110 V. Battery swap: under 45 s from landing to take-off, DJI Dock 4 (https://enterprise-insights.dji.com/blog/dji-dock-4-battery-swapping-dock); the cabinet's 15 slots hold 7 sets of two."});
export const BATTERY_COLD=Object.freeze({estimate:true,points:Object.freeze([[-20,.7],[-10,.8],[0,.88],[10,.95],[20,1]]),
  source:"ESTIMATE, not a measured curve: the share of capacity usable at a temperature. Anchored on one datasheet figure, EVE ICR18650-26V at least 70 percent at -20 C at 0.5 A; no datasheet or measured curve at 1 to 2 C was found. DJI asks for TB65 batteries above 15 C before take-off."});
export function batteryFactor(temperature){
  const {points}=BATTERY_COLD;
  if(!(temperature>points[0][0]))return points[0][1];
  for(let k=1;k<points.length;k++){
    const [t1,f1]=points[k],[t0,f0]=points[k-1];
    if(temperature<=t1)return f0+(f1-f0)*(temperature-t0)/(t1-t0);
  }
  return 1;
}
export const chargeRate=(supply,level)=>{
  const {fast,slow,knee}=CHARGING[supply];
  return level<knee?fast:slow;
};
export const GRAVITY=9.80665;
export const ATMOSPHERE=Object.freeze({pressure:101325,gas:287.05,kelvin:273.15,lapse:2.25577e-5,exponent:5.25588,source:"ISO 2533:1975 standard atmosphere pressure with height; ideal gas at the air temperature"});
export const FLIGHT_DATA=Object.freeze({credit:"Rodrigues, T. A. et al. Data Collected with Package Delivery Quadcopter Drone. Carnegie Mellon University KiltHub (2020). doi:10.1184/R1/12683453. CC BY 4.0.",table:"assets/flights/cmu_m100_summary.json",calibration:"assets/flights/m100_calibration.json"});
export const ROTOR=Object.freeze({thrustCoefficient:.0111,advanceFactor:4.65,
  source:"Thrust coefficient: mean of the four quadcopters in Russell et al., Wind Tunnel and Hover Performance Test Results for Multicopter UAS Vehicles, NASA Ames (2016), Tables 1 and 2 (0.0098 to 0.0129). Profile power growth 1 + 4.65 mu squared: Hong Kong Polytechnic University rotorcraft forward-flight module, a secondary source for Leishman (2006) and Bramwell."});
export const aircraft=Object.freeze({
  m100:Object.freeze({name:"DJI Matrice 100",mass:3.68,rotors:4,diameter:.3302,wheelbase:.65,...ROTOR,motorEfficiency:.8532,profileShare:.66,dragArea:.1242,
    source:"Mass 3.68 kg as flown: Rodrigues et al., Scientific Data 8:155 (2021). 650 mm wheelbase from DJI's Matrice 100 support page; 1345 (13 x 4.5 inch) propellers. Drag area, profile share and motor efficiency fitted on half of the CMU flights: "+FLIGHT_DATA.credit}),
  m350:Object.freeze({name:"DJI Matrice 350 RTK",mass:6.47,maxTakeoff:9.2,rotors:4,diameter:.5334,wheelbase:.895,batteryWh:526.4,
    payloadLimit:2.7,enduranceMinutes:55,enduranceSpeed:8,climbSpeed:6,descentSpeed:5,topSpeed:23,maxPitch:30,windLimit:12,temperatures:Object.freeze([-20,50]),
    source:"https://enterprise.dji.com/matrice-350-rtk/specs; propeller diameter read from the 2110s name (21 inch), not printed there"})
});
const {m100,m350}=aircraft;
const publishedDrag=Math.tan(m350.maxPitch*Math.PI/180)*m350.mass*GRAVITY/(.5*airDensity(15,0)*m350.topSpeed**2);
export const quad=Object.freeze({...m350,thrustCoefficient:m100.thrustCoefficient,advanceFactor:m100.advanceFactor,motorEfficiency:m100.motorEfficiency,
  profileShare:m100.profileShare,dragArea:publishedDrag});

export function airDensity(temperature,altitude=0){
  const {pressure,gas,kelvin,lapse,exponent}=ATMOSPHERE;
  return pressure*(1-lapse*altitude)**exponent/(gas*(temperature+kelvin));
}

export function rotorArea({rotors,diameter}){
  return rotors*Math.PI*diameter*diameter/4;
}

function inflow(hoverSquared,axial,edgewise){
  if(axial<0&&-axial*edgewise>=hoverSquared)return 0;
  let total=Math.max(axial,0)+Math.sqrt(hoverSquared);
  for(let k=0;k<60;k++){
    const root=Math.hypot(edgewise,total),through=total-axial;
    const step=(through*root-hoverSquared)/(root+through*total/root);
    total-=step;
    if(step<1e-12*total)break;
  }
  return total;
}

function balance(craft,{airspeed:{x=0,y:rising=0,z=0}={},payload=0,density}){
  const y=Math.max(0,rising),speed=Math.hypot(x,y,z),drag=.5*density*craft.dragArea*speed;
  const tx=drag*x,ty=(craft.mass+payload)*GRAVITY+drag*y,tz=drag*z,thrust=Math.hypot(tx,ty,tz);
  const axial=(x*tx+y*ty+z*tz)/thrust;
  return {thrust,vertical:ty,axial,edgewise:Math.sqrt(Math.max(0,speed*speed-axial*axial))};
}

export function powerParts(craft,conditions){
  const {thrust,axial,edgewise}=balance(craft,conditions),area=rotorArea(craft),density=conditions.density;
  const hoverSquared=thrust/(2*density*area),tip=Math.sqrt(thrust/(density*area*craft.thrustCoefficient));
  return {thrust,tip,rotor:thrust*inflow(hoverSquared,axial,edgewise),
    profileBase:thrust*Math.sqrt(hoverSquared)*(1+craft.advanceFactor*(edgewise/tip)**2)};
}

export function flightPower(craft,conditions){
  const {rotor,profileBase}=powerParts(craft,conditions);
  return (rotor+craft.profileShare*profileBase)/craft.motorEfficiency;
}

export function pitchAngle(craft,conditions){
  const {thrust,vertical}=balance(craft,conditions);
  return Math.acos(Math.min(1,vertical/thrust))*180/Math.PI;
}

export function turned(x,z,turn){
  const a=turn*Math.PI/2,c=Math.round(Math.cos(a)),s=Math.round(Math.sin(a));
  return [x*c+z*s,-x*s+z*c];
}

export function footprint(spec,turn){
  const w=spec.w*chargerScale,d=spec.d*chargerScale;
  return turn%2?[d,w]:[w,d];
}

function river(u,v){
  return 1.65*Math.sin(-v*.39)+.8*Math.cos(v*.55);
}

function canyon(v){
  return -1.2*Math.sin(v*.43)+.56*Math.cos(v*.67)-2.45*Math.sin(v*.15);
}

export function dry(site,x,z){
  const scale=site.scale??1,u=x/scale,v=z/scale;
  if(site.kind==="camp"||site.kind==="valley")return Math.abs(u-river(u,v))>=3.7;
  if(site.kind==="coast")return (site.biome?.islands??[]).some(([cx,cz,rx,rz])=>Math.hypot((u-cx)/rx,(v-cz)/rz)<.7);
  if(site.kind==="synevyr")return Math.max(Math.abs(u),Math.abs(v))>=10.5;
  if(site.kind==="spider"||site.kind==="fields")return Math.abs(u)>=2.7;
  if(site.kind==="canyon")return Math.abs(u-canyon(v))>=2.3;
  return true;
}

function clearOfBoxes(site,x,z,w,d,margin){
  return site.boxes.every(([bx,bz,bw,bd])=>Math.abs(bx-x)>(bw+w)/2+margin||Math.abs(bz-z)>(bd+d)/2+margin);
}

function inside(site,x,z,w,d,margin){
  const [x0,x1,z0,z1]=site.extent;
  return x-w/2-margin>=x0&&x+w/2+margin<=x1&&z-d/2-margin>=z0&&z+d/2+margin<=z1;
}

function awayFromStart(site,x,z,w,d){
  const [sx,sz]=site.start;
  return Math.hypot(Math.max(0,Math.abs(sx-x)-w/2),Math.max(0,Math.abs(sz-z)-d/2))>=clearOfStart;
}

function fits(site,spec,x,z,turn){
  const [w,d]=footprint(spec,turn);
  if(!inside(site,x,z,w,d,2)||!awayFromStart(site,x,z,w,d)||!clearOfBoxes(site,x,z,w,d,.6))return false;
  const corners=[[0,0],[-1,-1],[-1,1],[1,-1],[1,1]].map(([a,b])=>[x+a*(w/2+.8),z+b*(d/2+.8)]);
  return corners.every(([cx,cz])=>dry(site,cx,cz));
}

export function spotNear(site,spec,[ax,az]){
  for(let r=2;r<=18;r+=.75){
    for(let k=0;k<24;k++){
      const a=k*Math.PI/12,x=ax+r*Math.cos(a),z=az+r*Math.sin(a);
      for(const turn of [0,1])if(fits(site,spec,x,z,turn))return {x,z,turn,spec};
    }
  }
  return null;
}

function placeGenerated(site){
  const anchors=[site.start,...(site.stations??[]).map(i=>site.boxes[i])];
  for(const spec of [chargerKinds.deck,chargerKinds.swap]){
    const wanted=spec===chargerKinds.deck?1:cabinetsPerSite;
    for(let n=0;n<wanted;n++){
      const spot=anchors.map(anchor=>spotNear(site,spec,anchor)).find(Boolean);
      if(!spot)break;
      addCharger(site,spot);
    }
    if(site.chargers.length)return;
  }
}

function cells([x0,x1,z0,z1]){
  const side=coverReach*Math.SQRT2,cols=Math.ceil((x1-x0)/side),rows=Math.ceil((z1-z0)/side),out=[];
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++)out.push([x0+(c+.5)*(x1-x0)/cols,z0+(r+.5)*(z1-z0)/rows]);
  return out;
}

function openFootprint(site,spec,x,z,turn,roads){
  const long=spec.w*chargerScale,half=spec.d*chargerScale/2+.5,count=Math.max(1,Math.ceil((long+1)/(2*half)));
  for(let k=0;k<count;k++){
    const along=count===1?0:(k/(count-1)-.5)*(long+1-2*half);
    const [dx,dz]=turned(along,0,turn);
    if(!openGround(site.city,site.city.world,[x+dx,z+dz],half,0,{roads}))return false;
  }
  return true;
}

export function mappedSpot(site,spec,[cx,cz],reach){
  for(const roads of [true,false]){
    for(let r=0;r<=reach;r+=1.5){
      const steps=Math.max(1,Math.round(Math.PI*r));
      for(let k=0;k<steps;k++){
        const a=2*Math.PI*k/steps,x=cx+r*Math.cos(a),z=cz+r*Math.sin(a);
        for(const turn of [0,1]){
          const [w,d]=footprint(spec,turn);
          if(awayFromStart(site,x,z,w,d)&&clearOfBoxes(site,x,z,w,d,1)&&openFootprint(site,spec,x,z,turn,roads))return {x,z,turn,spec};
        }
      }
    }
  }
  return null;
}

function placeMapped(site){
  const home=mappedSpot(site,chargerKinds.deck,site.start,30);
  if(home)addCharger(site,home);
  const kinds=[chargerKinds.swap,chargerKinds.deck,chargerKinds.mast];
  cells(site.extent).forEach((centre,k)=>{
    const spot=mappedSpot(site,kinds[k%kinds.length],centre,40);
    if(spot&&site.chargers.every(c=>Math.hypot(c.x-spot.x,c.z-spot.z)>60))addCharger(site,spot);
  });
}

export function solidsOf(spec,x,z,turn){
  return spec.parts.map(([px,pz,pw,pd,top,landing])=>{
    const [dx,dz]=turned(px*chargerScale,pz*chargerScale,turn);
    const [w,d]=turn%2?[pd,pw]:[pw,pd];
    const h=landing?top*chargerScale+skids-airGap:top*chargerScale;
    return [x+dx,z+dz,w*chargerScale,d*chargerScale,h];
  });
}

function addCharger(site,{x,z,turn,spec}){
  const [w,d]=footprint(spec,turn),h=spec.height*chargerScale;
  const y=spec.landing*chargerScale+skids+.02;
  site.boxes.push([x,z,w,d,h]);
  site.tags.push("drone charger");
  site.models.push({name:spec.name,k:chargerScale,turn});
  const bays=spec.bays.map(offset=>{
    const [dx,dz]=turned(offset*chargerScale,0,turn);
    return {x:x+dx,y,z:z+dz};
  });
  site.chargers.push({id:"C"+(site.chargers.length+1),kind:"drone",model:spec.name,supply:spec.supply,x,z,turn,box:site.boxes.length-1,bays,solids:solidsOf(spec,x,z,turn)});
}

export function placeChargers(site){
  if(site.chargers)return site;
  site.models??=site.boxes.map(()=>null);
  site.chargers=[];
  if(site.city)placeMapped(site);
  else placeGenerated(site);
  return site;
}

export function startingLevels(count){
  return Array.from({length:count},(_,i)=>100-i*36/Math.max(1,count-1));
}

function baysOf(chargers){
  return chargers.flatMap((charger,c)=>charger.bays.map((bay,b)=>({...bay,charger:c,id:charger.id,supply:charger.supply??"mains",bay:b,holder:-1})));
}

function spotsOf(space,chargers){
  return chargers.flatMap((charger,c)=>{
    const [ax,az]=turned(1,0,charger.turn),reach=2.6;
    const sides=charger.bays.length>1?[[-az,ax],[az,-ax]]:[[1,0],[-1,0],[0,1],[0,-1]];
    return charger.bays.flatMap(bay=>sides.map(([px,pz])=>{
      const x=bay.x+px*reach,z=bay.z+pz*reach,ground=space.height(x,z);
      return {x,y:ground+.02,z,ground,charger:c,id:charger.id,holder:-1};
    })).filter(spot=>spot.ground<1&&space.safe(spot.x,spot.y,spot.z));
  });
}

export function createEnergy(space,count,{levels=startingLevels(count),air:startingAir=CALM,seed}={}){
  const site=space.site,perMetre=site.city?.scale??1,elevation=site.elevation??0,craft=quad;
  const capacity=craft.batteryWh*3600,limits=FLIGHT_LIMITS;
  const chargers=site.chargers??[];
  const bays=baysOf(chargers),spots=spotsOf(space,chargers);
  const stores=chargers.map(charger=>charger.supply==="swap"?Array(CHARGING.swapSets).fill(100):null);
  const charge=Float64Array.from(levels),used=new Float64Array(count),waiting=new Float64Array(count),swaps=new Uint32Array(count),carried=new Float64Array(count);
  const holding=new Map(),wind=createWindField({site,seed:seed??site.seed??site.kind??"site",heightAt:space.height});
  let last=null,since=0,clock=0,air=startingAir;
  const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
  const metres=units=>units/perMetre;
  const temperature=()=>air.temperature??CALM.temperature;
  const densityAt=y=>airDensity(temperature(),elevation+Math.max(0,metres(y)));
  const percentOf=joules=>100*joules/(capacity*batteryFactor(temperature()));
  const loadOf=i=>({payload:carried[i]});
  const docked=(i,pose)=>Boolean(holding.get(i)?.bay)&&gap(pose,holding.get(i).bay)<.02;
  const parked=(i,pose)=>Boolean(holding.get(i)?.spot)&&gap(pose,holding.get(i).spot)<.02;
  function highest(from,to){
    const length=metres(Math.hypot(to.x-from.x,to.z-from.z)),n=Math.min(48,Math.ceil(length/limits.sampleMetres)+1);
    let top=0;
    for(let k=0;k<=n;k++)top=Math.max(top,space.height(from.x+(to.x-from.x)*k/n,from.z+(to.z-from.z)*k/n));
    return top;
  }
  function towardOf(from,to,headwind){
    const dx=to.x-from.x,dz=to.z-from.z,length=Math.hypot(dx,dz),[wx,wz]=air.windToward??CALM.windToward,blowing=Math.hypot(wx,wz);
    if(headwind||!(length>0)||!(blowing>0))return -1;
    return (wx*dx+wz*dz)/(blowing*length);
  }
  function gustNodes(height){
    const sigma=wind.sigma(air);
    return sigma>0?GUST_QUADRATURE.nodes.map(([node,weight])=>[Math.max(0,wind.mean(air,height)+node*sigma),weight]):[[wind.mean(air,height),1]];
  }
  function nodeJoules(speed,toward,{ground,climbed,descended,payload,density}){
    const along=speed*toward,across=speed*Math.sqrt(Math.max(0,1-toward*toward)),room=along*along-speed*speed+craft.topSpeed**2;
    if(room<0)return Infinity;
    const headway=Math.min(limits.cruise,along+Math.sqrt(room));
    if(headway<limits.leastHeadway)return Infinity;
    const power=airspeed=>flightPower(craft,{airspeed,payload,density}),cruising=power({x:headway-along,z:across});
    const ramp=headway*(1/(2*limits.speedUp)+1/(2*limits.braking)),kinetic=(craft.mass+payload)*headway*headway/2/craft.motorEfficiency;
    return cruising*ground/headway+Math.max(cruising,power({x:speed}))*ramp+kinetic
      +power({x:speed,y:limits.climb})*climbed/limits.climb+power({x:speed,y:-limits.descent})*descended/limits.descent;
  }
  function legJoules(from,to,payload,headwind){
    const level=Math.max(from.y,to.y,highest(from,to)+limits.clearance*perMetre);
    const leg={ground:metres(Math.hypot(to.x-from.x,to.z-from.z))*limits.detour+limits.detourMetres,climbed:metres(level-from.y),descended:metres(level-to.y),payload,density:densityAt(level)};
    const toward=towardOf(from,to,headwind);
    return gustNodes(metres(level)).reduce((sum,[speed,weight])=>sum+weight*nodeJoules(speed,toward,leg),0);
  }
  function groundSpeed(speed,toward){
    const along=speed*toward,room=along*along-speed*speed+craft.topSpeed**2;
    return room<0?0:Math.min(limits.cruise,along+Math.sqrt(room));
  }
  function airOf(speed,toward,ground,rising=0){
    return {x:ground-speed*toward,y:rising,z:speed*Math.sqrt(Math.max(0,1-toward*toward))};
  }
  function expectedPower(height,toward,payload,ground,rising=0){
    const density=densityAt(height*perMetre);
    return gustNodes(height).reduce((sum,[speed,weight])=>sum+weight*flightPower(craft,{airspeed:airOf(speed,toward,ground,rising),payload,density}),0);
  }
  function cruiseJoules(leg,payload){
    if(!(leg.flat>0))return 0;
    const density=densityAt(leg.height*perMetre);
    return gustNodes(leg.height).reduce((sum,[speed,weight])=>{
      const ground=groundSpeed(speed,leg.toward);
      if(ground<limits.leastHeadway)return Infinity;
      return sum+weight*flightPower(craft,{airspeed:airOf(speed,leg.toward,ground),payload,density})*leg.flat/ground;
    },0);
  }
  function flownLegs(from,path){
    const legs=[];
    let at=from;
    for(const point of path){
      legs.push({flat:metres(Math.hypot(point.x-at.x,point.z-at.z)),rise:metres(point.y-at.y),toward:towardOf(at,point,false),height:metres(Math.max(at.y,point.y))});
      at=point;
    }
    return legs;
  }
  function crossingOf(legs,route,payload){
    const {flat,cruise,toward,height}=route,brakes=1/(2*limits.speedUp)+1/(2*limits.braking);
    if(flat<cruise*cruise*brakes){
      const peak=Math.sqrt(flat/brakes),seconds=peak/limits.speedUp+peak/limits.braking;
      return {seconds,joules:expectedPower(height,toward,payload,peak/2)*seconds};
    }
    const ramp=cruise*brakes,cruising=legs.reduce((sum,leg)=>sum+cruiseJoules(leg,payload),0);
    return {seconds:flat/cruise+ramp,joules:cruising+expectedPower(height,toward,payload,cruise/2)*2*ramp-expectedPower(height,toward,payload,cruise)*ramp};
  }
  function expectedJoules(from,path,payload,hover){
    const legs=flownLegs(from,path),end=path.at(-1)??from,height=metres(Math.max(from.y,...path.map(point=>point.y))),toward=towardOf(from,end,false);
    const cruise=groundSpeed(wind.mean(air,height),toward);
    if(cruise<limits.leastHeadway)return Infinity;
    const flat=legs.reduce((sum,leg)=>sum+leg.flat,0),up=legs.reduce((sum,leg)=>sum+Math.max(0,leg.rise),0),down=legs.reduce((sum,leg)=>sum-Math.min(0,leg.rise),0);
    const crossing=crossingOf(legs,{flat,cruise,toward,height},payload),rising=up/limits.climb+down/limits.descent;
    const climbing=(expectedPower(height,toward,payload,cruise,limits.climb)-expectedPower(height,toward,payload,cruise))*up/limits.climb;
    const hovering=expectedPower(height,toward,payload,0)*Math.max(0,rising-crossing.seconds)+expectedPower(metres(end.y),toward,payload,0)*hover;
    return crossing.joules+climbing+hovering;
  }
  function payloadOf(options){
    if(!Number.isFinite(options?.payload))throw new TypeError("energy route prices need {payload} in kg, 0 when empty");
    return options.payload;
  }
  const legCost=(from,to,options)=>percentOf(legJoules(from,to,payloadOf(options),options.headwind===true));
  const homeCost=(from,to,options)=>legCost(from,to,{...options,headwind:true});
  const expectedCost=(from,path,options)=>percentOf(expectedJoules(from,path,payloadOf(options),options.hover??0));
  function pathCost(from,path,options){
    payloadOf(options);
    let cost=0,at=from;
    for(const point of path){cost+=legCost(at,point,options);at=point;}
    return cost;
  }
  function nearest(pose,usable){
    let best=null;
    for(const bay of bays)if(usable(bay)&&(!best||gap(pose,bay)<gap(pose,best)))best=bay;
    return best;
  }
  const nearestFree=pose=>nearest(pose,bay=>bay.holder<0);
  const hops=new Map();
  let hoppedIn=null;
  function longestHop(charger,options){
    if(hoppedIn!==air){hops.clear();hoppedIn=air;}
    const key=charger+":"+options.payload;
    if(!hops.has(key)){
      let hop=0;
      for(const spot of spots)if(spot.charger===charger)for(const bay of bays)if(bay.charger===charger)hop=Math.max(hop,homeCost(spot,bay,options));
      hops.set(key,hop);
    }
    return hops.get(key);
  }
  const queueAllowance=(charger,options)=>2*longestHop(charger,options);
  const toCharger=(from,bay,options)=>homeCost(from,bay,options)+queueAllowance(bay.charger,options);
  const wayFor=charger=>(from,bay,options)=>bay.charger===charger?homeCost(from,bay,options):toCharger(from,bay,options);
  function returnCost(point,options){
    const bay=nearest(point,()=>true);
    return bay?toCharger(point,bay,options):Infinity;
  }
  function serviceSeconds(bay,level){
    if(bay.supply==="swap")return CHARGING.swapSeconds;
    const {fast,slow,knee}=CHARGING[bay.supply];
    return Math.max(0,Math.min(knee,policy.fullAt)-level)/fast+Math.max(0,policy.fullAt-Math.max(level,knee))/slow;
  }
  const arriving=(i,pose,bay,way=toCharger)=>charge[i]-way(pose,bay,loadOf(i));
  function soonestFree(i,pose,usable=()=>true){
    let best=null,soonest=Infinity;
    for(const bay of bays){
      if(bay.holder>=0||!usable(bay)||arriving(i,pose,bay)<=policy.reserve)continue;
      const seconds=metres(gap(pose,bay))/limits.cruise+serviceSeconds(bay,charge[i]);
      if(seconds<soonest){soonest=seconds;best=bay;}
    }
    return best;
  }
  function cheapestFree(i,pose,way){
    let best=null,most=-Infinity;
    for(const bay of bays){
      if(bay.holder>=0)continue;
      const left=arriving(i,pose,bay,way);
      if(left>=0&&left>most){most=left;best=bay;}
    }
    return best;
  }
  function nearestSpot(pose,usable=()=>true){
    let best=null;
    for(const spot of spots)if(spot.holder<0&&usable(spot)&&(!best||gap(pose,spot)<gap(pose,best)))best=spot;
    return best;
  }
  const queueSpot=pose=>nearestSpot(nearest(pose,()=>true)??pose);
  function freeAt(bay){
    const entry=holding.get(bay.holder);
    if(bay.holder<0||!entry||entry.done)return 0;
    const at=last?.[bay.holder],flying=at&&!docked(bay.holder,at)?metres(gap(at,bay))/limits.cruise:0;
    return flying+serviceSeconds(bay,charge[bay.holder]);
  }
  function servedAt(charger){
    const turns=bays.filter(bay=>bay.charger===charger).map(bay=>({bay,at:freeAt(bay)}));
    const first=()=>turns.reduce((a,b)=>b.at<a.at?b:a);
    for(const spot of spots)if(spot.charger===charger&&spot.holder>=0){const turn=first();turn.at+=serviceSeconds(turn.bay,charge[spot.holder]);}
    return first();
  }
  const queueLeft=(i,pose,spot)=>charge[i]-homeCost(pose,spot,loadOf(i))-longestHop(spot.charger,loadOf(i));
  function soonestQueue(i,pose){
    let best=null,soonest=Infinity;
    for(let charger=0;charger<chargers.length;charger++){
      const spot=nearestSpot(pose,place=>place.charger===charger);
      if(!spot||bays.some(bay=>bay.charger===charger&&bay.holder<0))continue;
      if(queueLeft(i,pose,spot)<=policy.reserve)continue;
      const {bay,at}=servedAt(charger),seconds=Math.max(metres(gap(pose,spot))/limits.cruise,at)+serviceSeconds(bay,charge[i]);
      if(seconds<soonest){soonest=seconds;best=spot;}
    }
    return best;
  }
  const asBay=bay=>bay&&{bay},asSpot=spot=>spot&&{spot};
  const placeFor=(i,pose)=>asBay(soonestFree(i,pose))??asSpot(soonestQueue(i,pose))??asBay(cheapestFree(i,pose)??nearestFree(pose))??asSpot(queueSpot(pose));
  function landingBay(i,spot,here){
    const way=wayFor(spot.charger),fits=bay=>arriving(i,here,bay,way)>policy.reserve,staying=queueLeft(i,here,spot);
    const fitting=nearest(here,bay=>bay.holder<0&&fits(bay));
    if(fitting||staying>policy.reserve||bays.some(fits))return fitting;
    const cheapest=cheapestFree(i,here,way);
    if(cheapest)return arriving(i,here,cheapest,way)>=staying?cheapest:null;
    return nearest(here,bay=>bay.holder<0&&bay.charger===spot.charger);
  }
  const pose=({x,y,z})=>({x,y,z});
  function groundVelocity(from,to,dt){
    const v={x:metres(to.x-from.x)/dt,y:metres(to.y-from.y)/dt,z:metres(to.z-from.z)/dt},speed=Math.hypot(v.x,v.y,v.z);
    const k=speed>craft.topSpeed?craft.topSpeed/speed:1;
    return {x:v.x*k,y:v.y*k,z:v.z*k};
  }
  function windFor(i,at,options){
    const given=Array.isArray(options.wind)?options.wind[i]??{}:options.wind;
    if(given)return {x:given.x??0,y:given.y??0,z:given.z??0};
    return wind.at(air,at.x,at.y,at.z,clock);
  }
  function spend(i,from,to,dt,payload,blowing){
    const v=groundVelocity(from,to,dt);
    const airspeed={x:v.x-blowing.x,y:v.y-blowing.y,z:v.z-blowing.z};
    const cost=percentOf(flightPower(craft,{airspeed,payload,density:densityAt(to.y)})*dt);
    charge[i]=Math.max(0,charge[i]-cost);
    used[i]+=cost;
  }
  function chargeStores(dt){
    for(const store of stores)if(store)store.forEach((level,k)=>{store[k]=Math.min(100,level+chargeRate("mains",level)*dt);});
  }
  function swap(i,entry,dt){
    const store=stores[entry.bay.charger],best=Math.max(...store);
    if(entry.swapping===undefined&&best<policy.fullAt){waiting[i]+=dt;return;}
    entry.swapping=(entry.swapping??0)+dt;
    if(entry.swapping<CHARGING.swapSeconds)return;
    const k=store.indexOf(best);
    store[k]=charge[i];
    charge[i]=best;
    swaps[i]++;
    entry.swapping=undefined;
  }
  function service(i,entry,dt){
    if(charge[i]>=policy.fullAt&&entry.swapping===undefined)return;
    if(entry.bay.supply==="swap")return swap(i,entry,dt);
    charge[i]=Math.min(100,charge[i]+chargeRate(entry.bay.supply,charge[i])*dt);
  }
  function step(poses,dt,options={}){
    if(options.air)air=options.air;
    poses.forEach((_,i)=>{carried[i]=options.payload?.[i]??0;});
    if(!last){last=poses.map(({x,y,z})=>({x,y,z}));return;}
    if(!(dt>0))return;
    clock+=dt;
    chargeStores(dt);
    poses.forEach((at,i)=>{
      const from=last[i],entry=holding.get(i);
      const still=gap(at,from)<1e-9;
      if(docked(i,at)&&still)service(i,entry,dt);
      else if(parked(i,at)&&still)waiting[i]+=dt;
      else spend(i,from,at,dt,options.payload?.[i]??0,windFor(i,at,options));
      if(entry?.done&&gap(at,entry.bay)>.6){entry.bay.holder=-1;holding.delete(i);}
      from.x=at.x;from.y=at.y;from.z=at.z;
    });
  }
  function finished(poses){
    const back=[];
    for(const [i,entry] of holding){
      if(entry.done||charge[i]<policy.fullAt||entry.swapping!==undefined||!docked(i,poses[i]))continue;
      entry.done=true;
      back.push(i);
    }
    return back;
  }
  const swapping=place=>chargers[place.charger].supply==="swap";
  const onMains=()=>[...holding.values()].filter(entry=>!entry.done&&!swapping(entry.bay??entry.spot)).length;
  const rotation=(i,pose)=>soonestFree(i,pose,swapping)??(onMains()<policy.maxAway?soonestFree(i,pose,bay=>!swapping(bay)):null);
  function leaving(poses,keep){
    const leave=[];
    const order=poses.map((_,i)=>i).filter(i=>!holding.has(i)).sort((a,b)=>charge[a]-charge[b]||a-b);
    for(const i of order){
      const critical=charge[i]<=returnCost(poses[i],loadOf(i))+policy.reserve;
      const rotate=!critical&&!keep(i)&&charge[i]<=policy.rotateAt;
      if(!critical&&!rotate)continue;
      const choice=critical?placeFor(i,poses[i]):asBay(rotation(i,poses[i]));
      if(!choice)continue;
      const place=choice.bay??choice.spot;
      place.holder=i;
      holding.set(i,{bay:null,...choice,done:false,critical});
      leave.push({index:i,bay:pose(place),charger:place.id,charge:charge[i],critical,queued:!choice.bay});
      if(!critical)break;
    }
    return leave;
  }
  function landing(poses){
    const moves=[];
    for(const [i,entry] of holding){
      if(entry.bay)continue;
      const bay=landingBay(i,entry.spot,poses[i]);
      if(!bay)continue;
      entry.spot.holder=-1;
      bay.holder=i;
      holding.set(i,{bay,done:false,critical:entry.critical});
      moves.push({index:i,bay:pose(bay),charger:bay.id});
    }
    return moves;
  }
  function due(poses,dt,keep=()=>false){
    since+=dt;
    if(since<policy.every||!bays.length)return {leave:[],back:[],moves:[],checked:false};
    since=0;
    const back=finished(poses);
    return {back,moves:landing(poses),leave:leaving(poses,keep),checked:true};
  }
  const held=i=>{
    const entry=holding.get(i);
    return Boolean(entry)&&!entry.done&&charge[i]<policy.rotateAt;
  };
  function windiest(from,path){
    let worst={wind:0,height:0},at=from;
    for(const point of path){
      const height=metres(Math.max(at.y,point.y,highest(at,point)+limits.clearance*perMetre)),blowing=wind.mean(air,height);
      if(blowing>worst.wind)worst={wind:blowing,height};
      at=point;
    }
    return worst;
  }
  function tooWindy(from,path){
    const {wind:blowing,height}=windiest(from,path);
    if(!(blowing>craft.windLimit))return null;
    return {wind:blowing,height,limit:craft.windLimit,reason:"too windy: "+blowing.toFixed(1)+" m/s at "+Math.round(height)+" m, above the "+craft.windLimit+" m/s the drone is rated for"};
  }
  function margin(i,from,path,options){
    payloadOf(options);
    if(!bays.length||tooWindy(from,path))return -Infinity;
    return charge[i]-pathCost(from,path,options)-returnCost(path.at(-1),options)-policy.reserve;
  }
  function request(i,at){
    if(holding.has(i)&&!holding.get(i).done)return null;
    if(holding.has(i))release(i);
    const choice=placeFor(i,at);
    if(!choice)return null;
    const place=choice.bay??choice.spot;
    place.holder=i;
    holding.set(i,{bay:null,...choice,done:false});
    return {index:i,bay:{x:place.x,y:place.y,z:place.z},charger:place.id,charge:charge[i],critical:false,queued:!choice.bay};
  }
  function release(i){
    const entry=holding.get(i);
    if(!entry)return false;
    if(entry.bay)entry.bay.holder=-1;
    if(entry.spot)entry.spot.holder=-1;
    holding.delete(i);
    return true;
  }
  function snapshot(poses){
    return {
      charge:[...charge],used:[...used],waiting:[...waiting],swaps:[...swaps],
      drones:[...charge].map((_,i)=>!holding.has(i)?"working":holding.get(i).done?"charged":!holding.get(i).bay?"queued":docked(i,poses[i])?"charging":"to charger"),
      chargers:chargers.map((c,k)=>({id:c.id,supply:c.supply,bays:bays.filter(b=>b.charger===k).map(b=>b.holder),sets:stores[k]?[...stores[k]]:null}))
    };
  }
  const cruisePower=flightPower(craft,{airspeed:{x:limits.cruise},density:airDensity(CALM.temperature,elevation)});
  const rangeMetres=capacity/cruisePower*limits.cruise;
  const recharging=i=>holding.has(i)&&!holding.get(i).done;
  return {step,due,margin,tooWindy,held,request,release,recharging,snapshot,legCost,pathCost,expectedCost,returnCost,
    range:rangeMetres*perMetre,batteryWh:craft.batteryWh,whPerKm:craft.batteryWh/(rangeMetres/1000),
    windAt:(i,at)=>windFor(i,at,{}),weather:next=>{air=next;},get air(){return air;},
    charge:i=>charge[i],get used(){return [...used];},get chargers(){return chargers;}};
}
