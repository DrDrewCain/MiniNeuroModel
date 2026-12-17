export const TERRAIN=Object.freeze({
  open:Object.freeze({category:"II",roughness:.05,lowest:2}),
  city:Object.freeze({category:"IV",roughness:1,lowest:10})
});

export const WIND_SOURCES=Object.freeze({
  station:"Open-Meteo wind_speed_10m and wind_gusts_10m, read as the WMO-No. 8 standard exposure: 10 m above open, level ground (terrain category II).",
  profile:"EN 1991-1-4:2005 section 4.3.2 and Table 4.1: v_m(z) = k_r ln(max(z, z_min) / z0) v_b, k_r = 0.19 (z0 / 0.05)^0.07; category II for generated sites, IV for mapped cities. Read from secondary copies, not the standard itself.",
  turbulence:"EN 1991-1-4:2005 section 4.4: sigma_v = k_r v_b k_I, constant with height; k_I set so that the station gust equals the mean plus 3.5 sigma (section 4.5 peak factor), and 1 when no usable gust is reported.",
  gusts:"Shinozuka and Deodatis (1991) spectral representation with eight cosines drawn at equal energy from the EN 1991-1-4 Annex B spectrum S_L = 6.8 f / (1 + 10.2 f)^(5/3), whose cumulative energy is 1 - (1 + 10.2 f)^(-2/3), with L(z) = 300 (z / 200)^(0.67 + 0.05 ln z0) at 50 m; frozen (Taylor) turbulence carried downwind at a fixed 10 m/s so the field stays smooth when the reported wind changes.",
  shelter:"EN 1991-1-4:2005 Annex A.5 displacement height from the obstacles upwind: 0.8 h_ave within 2 h_ave of the nearest, falling as 1.2 h_ave - 0.2 x to nothing at 6 h_ave; first branch confirmed in A. Palmeri's Loughborough lecture slides on EN 1991-1-4, the falling branch from secondary copies.",
  notModelled:"Speed-up over roofs and along street canyons, lateral and vertical gust components, and roughness changes between districts."
});

const STATION_HEIGHT=10,PEAK_FACTOR=3.5,REFERENCE_ROUGHNESS=.05,REFERENCE_SPEED=10,GUST_HEIGHT=50,COMPONENTS=8,SPREAD=Math.PI/4;
const UPWIND=Object.freeze(Array.from({length:30},(_,k)=>5+10*k)),OBSTACLE=1,FACTOR_RANGE=[.25,3];

export const roughnessFactor=({roughness})=>.19*(roughness/REFERENCE_ROUGHNESS)**.07;
const profileFactor=(terrain,height)=>roughnessFactor(terrain)*Math.log(Math.max(height,terrain.lowest)/terrain.roughness);
const basicWind=air=>Math.max(0,air.windSpeed??0)/profileFactor(TERRAIN.open,STATION_HEIGHT);

export function turbulenceFactor(air){
  const speed=air.windSpeed??0,gust=air.windGust;
  if(!(speed>0)||!(gust>speed))return 1;
  const factor=(gust-speed)/PEAK_FACTOR/(roughnessFactor(TERRAIN.open)*basicWind(air));
  return Math.min(FACTOR_RANGE[1],Math.max(FACTOR_RANGE[0],factor));
}

export const terrainOf=site=>site.city?TERRAIN.city:TERRAIN.open;

function hashed(seed){
  let h=2166136261;
  for(const char of String(seed)){h^=char.charCodeAt(0);h=Math.imul(h,16777619);}
  return h>>>0;
}

function random(seed){
  let state=hashed(seed);
  return ()=>{
    state=state+0x6D2B79F5>>>0;
    let t=Math.imul(state^state>>>15,1|state);
    t^=t+Math.imul(t^t>>>7,61|t);
    return ((t^t>>>14)>>>0)/4294967296;
  };
}

function gustComponents(seed,terrain){
  const next=random(seed),scale=300*(GUST_HEIGHT/200)**(.67+.05*Math.log(terrain.roughness));
  return Array.from({length:COMPONENTS},(_,k)=>{
    const energy=(k+next())/COMPONENTS,reduced=((1-energy)**-1.5-1)/10.2;
    const angular=2*Math.PI*reduced*REFERENCE_SPEED/scale,turn=(2*next()-1)*SPREAD;
    const wavenumber=angular/(REFERENCE_SPEED*Math.cos(turn));
    return {angular,along:wavenumber*Math.cos(turn),across:wavenumber*Math.sin(turn),phase:2*Math.PI*next()};
  });
}

function heading(air){
  const [x,z]=air.windToward??[1,0],length=Math.hypot(x,z);
  return length>0?[x/length,z/length]:[1,0];
}

function displacement(heights){
  const tall=heights.map((height,i)=>[height,UPWIND[i]]).filter(([height])=>height>OBSTACLE);
  if(!tall.length)return 0;
  const average=tall.reduce((sum,[height])=>sum+height,0)/tall.length,nearest=tall[0][1];
  if(nearest<=2*average)return .8*average;
  return Math.max(0,1.2*average-.2*nearest);
}

export function createWindField({site,seed,heightAt=()=>0}){
  const terrain=terrainOf(site),perMetre=site.city?.scale??1,components=gustComponents(seed,terrain);
  const mean=(air,height)=>profileFactor(terrain,height)*basicWind(air);
  const sigma=air=>roughnessFactor(terrain)*basicWind(air)*turbulenceFactor(air);
  function shelterAt(air,x,z){
    const [dx,dz]=heading(air);
    return displacement(UPWIND.map(gap=>heightAt(x-dx*gap*perMetre,z-dz*gap*perMetre)/perMetre));
  }
  const meanAt=(air,x,y,z)=>mean(air,y/perMetre-shelterAt(air,x,z));
  function fluctuation(air,along,across,t){
    let sum=0;
    for(const c of components)sum+=Math.cos(c.along*along+c.across*across-c.angular*t+c.phase);
    return sigma(air)*Math.sqrt(2/COMPONENTS)*sum;
  }
  function at(air,x,y,z,t){
    if(!(basicWind(air)>0))return {x:0,y:0,z:0};
    const [dx,dz]=heading(air),mx=x/perMetre,mz=z/perMetre;
    const speed=Math.max(0,meanAt(air,x,y,z)+fluctuation(air,mx*dx+mz*dz,mz*dx-mx*dz,t));
    return {x:dx*speed,y:0,z:dz*speed};
  }
  const gust=(air,height)=>mean(air,height)+PEAK_FACTOR*sigma(air);
  return {at,mean,meanAt,sigma,gust,terrain};
}
