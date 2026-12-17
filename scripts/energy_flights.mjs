import {readFileSync,writeFileSync} from "node:fs";
import {airDensity,flightPower,powerParts,pitchAngle,aircraft,quad,ROTOR,FLIGHT_DATA} from "./energy.js";

export const ASSUMED_TEMPERATURE=20;
export const PHASES=Object.freeze(["slow","fast","climbing","descending"]);
const DRAG_STEP=.002,DRAG_TOP=.3,DRAG_FINE=.0001,SHARE_STEP=.01,SHARE_TOP=2,SHARE_FINE=.0005,GROUP_SMALLEST=5,PHASE_SMALLEST=2000,FOLDS=5;

export function flightsOf(table){
  return table.flights.map(row=>Object.fromEntries(table.columns.map((name,i)=>[name,row[i]])));
}

const hashed=flight=>(Math.imul(flight,2654435761)>>>0)/2**32;
export const halfOf=flight=>Math.floor(hashed(flight)*2);
export const foldOf=flight=>Math.floor(hashed(flight)*FOLDS);

export function phaseParts(craft,flight,{airspeedBin,slowAirspeed}){
  const density=airDensity(ASSUMED_TEMPERATURE,flight.altitudeMetres),payload=flight.payloadGrams/1000;
  const phases=Object.fromEntries(PHASES.map(name=>[name,{rotor:0,profile:0}]));
  const add=(name,seconds,airspeed)=>{
    const {rotor,profileBase}=powerParts(craft,{density,payload,airspeed});
    phases[name].rotor+=seconds*rotor;
    phases[name].profile+=seconds*profileBase;
  };
  flight.levelSeconds.forEach((seconds,i)=>{
    const speed=(i+.5)*airspeedBin;
    if(seconds)add(speed<slowAirspeed?"slow":"fast",seconds,{x:speed});
  });
  for(const name of ["climbing","descending"]){
    const [seconds,climb,airspeed]=flight[name];
    if(seconds)add(name,seconds,{x:airspeed,y:climb});
  }
  return phases;
}

const electrical=(craft,{rotor,profile})=>(rotor+craft.profileShare*profile)/craft.motorEfficiency;

export function predictPhases(craft,flight,table){
  const parts=phaseParts(craft,flight,table);
  return Object.fromEntries(PHASES.map(name=>[name,electrical(craft,parts[name])]));
}

export function predictFlight(craft,flight,table){
  return Object.values(predictPhases(craft,flight,table)).reduce((sum,joules)=>sum+joules,0);
}

function measuredRows(craft,flights,table,dragArea){
  const shaped={...craft,dragArea};
  return flights.flatMap(flight=>{
    const parts=phaseParts(shaped,flight,table);
    return PHASES.flatMap((name,i)=>flight.phaseJoules[i]>=PHASE_SMALLEST?[{...parts[name],measured:flight.phaseJoules[i]}]:[]);
  });
}

function scoreShare(rows,profileShare){
  let weight=0,sum=0;
  const logs=rows.map(({rotor,profile,measured})=>Math.log((rotor+profileShare*profile)/measured));
  rows.forEach((row,i)=>{weight+=row.measured;sum+=row.measured*logs[i];});
  const shift=sum/weight;
  return {profileShare,motorEfficiency:Math.exp(shift),error:rows.reduce((total,row,i)=>total+row.measured*(logs[i]-shift)**2,0)};
}

function bestShare(rows,low,high,step){
  let best=null;
  for(let share=low;share<=high+1e-12;share+=step){
    const trial=scoreShare(rows,share);
    if(!best||trial.error<best.error)best=trial;
  }
  return best;
}

function scoreDrag(craft,flights,table,dragArea){
  const rows=measuredRows(craft,flights,table,dragArea),coarse=bestShare(rows,0,SHARE_TOP,SHARE_STEP);
  return {dragArea,...bestShare(rows,Math.max(0,coarse.profileShare-SHARE_STEP),coarse.profileShare+SHARE_STEP,SHARE_FINE)};
}

export function fit(craft,flights,table){
  let best=null;
  for(let dragArea=0;dragArea<=DRAG_TOP+1e-12;dragArea+=DRAG_STEP){
    const trial=scoreDrag(craft,flights,table,dragArea);
    if(!best||trial.error<best.error)best=trial;
  }
  const centre=best.dragArea;
  for(let dragArea=Math.max(0,centre-DRAG_STEP);dragArea<=centre+DRAG_STEP;dragArea+=DRAG_FINE){
    const trial=scoreDrag(craft,flights,table,dragArea);
    if(trial.error<best.error)best=trial;
  }
  return {dragArea:best.dragArea,profileShare:best.profileShare,motorEfficiency:best.motorEfficiency,error:best.error};
}

export function shareValley(craft,flights,table,dragArea,shares){
  const rows=measuredRows(craft,flights,table,dragArea);
  return shares.map(share=>scoreShare(rows,share));
}

const quantile=(values,q)=>{
  const sorted=[...values].sort((a,b)=>a-b),at=(sorted.length-1)*q,low=Math.floor(at);
  return sorted[low]+(sorted[Math.ceil(at)]-sorted[low])*(at-low);
};

export function stats(ratios){
  return {count:ratios.length,median:quantile(ratios,.5),p10:quantile(ratios,.1),p90:quantile(ratios,.9),
    meanAbsolute:ratios.reduce((sum,ratio)=>sum+Math.abs(ratio-1),0)/ratios.length};
}

const windBand=wind=>wind===null?"wind unknown":wind<2?"wind under 2 m/s":wind<4?"wind 2 to 4 m/s":"wind 4 m/s and over";

function grouped(rows){
  const groups={};
  for(const {flight,ratio} of rows){
    for(const name of ["payload "+flight.payloadGrams+" g","speed "+flight.programmedSpeed+" m/s",windBand(flight.hoverAnemometer)])(groups[name]??=[]).push(ratio);
  }
  const large={},small={};
  for(const [name,ratios] of Object.entries(groups))(ratios.length>=GROUP_SMALLEST?large:small)[name]=stats(ratios);
  return {large,small};
}

function phaseRatios(craft,flights,table){
  const ratios=Object.fromEntries(PHASES.map(name=>[name,[]]));
  for(const flight of flights){
    const predicted=predictPhases(craft,flight,table);
    PHASES.forEach((name,i)=>{if(flight.phaseJoules[i]>=PHASE_SMALLEST)ratios[name].push(predicted[name]/flight.phaseJoules[i]);});
  }
  return ratios;
}

const phaseStats=ratios=>Object.fromEntries(Object.entries(ratios).map(([name,values])=>[name,stats(values)]));
const totalRatios=(craft,flights,table)=>flights.map(flight=>({flight,ratio:predictFlight(craft,flight,table)/flight.energyJoules}));

export function heldOut(table,craft=aircraft.m100){
  const flights=flightsOf(table);
  const train=flights.filter(flight=>halfOf(flight.flight)===0),test=flights.filter(flight=>halfOf(flight.flight)===1);
  const found=fit(craft,train,table),fitted={...craft,...found};
  const rows=totalRatios(fitted,test,table);
  const {large,small}=grouped(rows);
  return {fit:found,train:stats(totalRatios(fitted,train,table).map(row=>row.ratio)),test:stats(rows.map(row=>row.ratio)),
    groups:large,smallGroups:small,phases:phaseStats(phaseRatios(fitted,test,table))};
}

export function fiveFold(table,craft=aircraft.m100){
  const flights=flightsOf(table),fits=[],ratios=[],phases=Object.fromEntries(PHASES.map(name=>[name,[]]));
  for(let fold=0;fold<FOLDS;fold++){
    const test=flights.filter(flight=>foldOf(flight.flight)===fold);
    const found=fit(craft,flights.filter(flight=>foldOf(flight.flight)!==fold),table),fitted={...craft,...found};
    fits.push({...found,tested:test.length});
    ratios.push(...totalRatios(fitted,test,table).map(row=>row.ratio));
    for(const [name,values] of Object.entries(phaseRatios(fitted,test,table)))phases[name].push(...values);
  }
  return {fits,test:stats(ratios),phases:phaseStats(phases)};
}

export function flightMinutes(craft,speed,density,payload=0){
  return craft.batteryWh*60/flightPower(craft,{density,payload,airspeed:{x:speed}});
}

const rounded=value=>typeof value==="number"?+value.toPrecision(4):Array.isArray(value)?value.map(rounded):value&&typeof value==="object"?Object.fromEntries(Object.entries(value).map(([key,inner])=>[key,rounded(inner)])):value;

export const RECORD=Object.freeze([
  "The first form, with momentum theory in descent, failed its own pre-registered rule: motor efficiency fitted at 1.005, outside 0.65 to 0.90, although totals and phases passed.",
  "Refitting on subsets showed the cause: level and climb alone give 0.863, level and descent 1.66. The data's descents run at 1 to 2 m/s, a fifth to a third of the hover inflow, where momentum theory is known to fail (vortex ring and turbulent wake states).",
  "The descent rule was changed after seeing why: a descent earns no credit and costs what level flight at the same horizontal airspeed costs. This is also the pessimistic side for the reserve.",
  "The held-out half had been looked at several times before this form was settled, so the number to quote is the five-fold result over all flights, split by flight.",
  "The M100 drag area did not carry over: scaled by wheelbase squared it gives 0.236 m2 and 50 degrees of pitch at the M350's 23 m/s, against a published 30. The CMU airframe carried an anemometer pole, a payload carrier and a 1.1 kg computer and sensor stack. The M350 drag area is set from its published 30 degrees at 23 m/s instead.",
  "K = 4.65 is from a secondary source; refitting with 4.5 or 4.7 moves no fitted value by more than 0.003.",
  "Climb power for fixed-pitch rotors that speed up in a climb is not modelled. A blade-element estimate puts it at 18 to 30 percent of climb power at 5 m/s, but the same estimate over-predicts the measured 2.6 m/s climbs by 7 to 11 points, and DJI publishes no blade pitch, solidity or lift slope, so it is left out and the model may be optimistic in fast climbs.",
  "DJI publishes no Matrice 350 endurance with a payload; the 55 min is at about 8 m/s, without payload, in still air, to 0 percent."
]);

export function calibration(table){
  const train=flightsOf(table).filter(flight=>halfOf(flight.flight)===0),half=heldOut(table),folds=fiveFold(table);
  const sensitivity=[["thrustCoefficient",.0098],["thrustCoefficient",.0129],["advanceFactor",4.5],["advanceFactor",4.7]]
    .map(([name,value])=>({[name]:value,...fit({...aircraft.m100,[name]:value},train,table)}));
  const sea=airDensity(15,0);
  return rounded({credit:FLIGHT_DATA.credit,
    form:"electrical power = (thrust x total inflow + profileShare x thrust^1.5 / sqrt(2 rho A) x (1 + K (edgewise airspeed / tip speed)^2)) / motorEfficiency; tip speed = sqrt(thrust / (rho A C_T)); a descent is costed as level flight at the same horizontal airspeed",
    rotor:{thrustCoefficient:ROTOR.thrustCoefficient,advanceFactor:ROTOR.advanceFactor,source:ROTOR.source},
    m100:{dragArea:aircraft.m100.dragArea,profileShare:aircraft.m100.profileShare,motorEfficiency:aircraft.m100.motorEfficiency,fittedOn:"training half, hash of flight number"},
    m350:{dragArea:quad.dragArea,rule:"tan(30 degrees) x weight / (0.5 rho 23^2), sea level 15 C",enduranceAt8:flightMinutes(quad,8,sea),pitchAt23:pitchAngle(quad,{density:sea,airspeed:{x:23}})},
    quoted:{fiveFold:{totals:folds.test,phases:folds.phases,fits:folds.fits.map(({error,...kept})=>kept)}},
    heldOutHalf:{fit:half.fit,totals:half.test,phases:half.phases,groups:half.groups},
    sensitivity:sensitivity.map(({error,...kept})=>kept),
    record:RECORD});
}

if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].split("/").pop())){
  const table=JSON.parse(readFileSync(new URL("../assets/flights/cmu_m100_summary.json",import.meta.url)));
  const target=process.argv[2]??new URL("../assets/flights/m100_calibration.json",import.meta.url);
  writeFileSync(target,JSON.stringify(calibration(table),null,1)+"\n");
}
