import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {GRAVITY,ROTOR,FLIGHT_DATA,airDensity,rotorArea,flightPower,powerParts,pitchAngle,aircraft,quad} from "../../scripts/energy.js";
import {heldOut,fiveFold,flightMinutes} from "../../scripts/energy_flights.mjs";

const table=JSON.parse(readFileSync(new URL("../../assets/flights/cmu_m100_summary.json",import.meta.url)));
const sea=airDensity(15,0);
const close=(actual,expected,tolerance,label)=>assert.ok(Math.abs(actual-expected)<=tolerance,label+": "+actual+" is not within "+tolerance+" of "+expected);
const inducedHover=(craft,thrust,density)=>thrust*Math.sqrt(thrust/(2*density*rotorArea(craft)));
const report=heldOut(table);

test("air density follows the standard atmosphere at sea level and falls with heat and height",()=>{
  close(sea,1.2250,.0005,"15 degrees at sea level");
  assert.ok(airDensity(-10,0)>sea&&airDensity(35,0)<sea);
  close(airDensity(8.5,1000)/sea,.9075,.001,"1000 m in standard air");
  close(airDensity(15,1000)/sea,.8870,.001,"1000 m at sea-level temperature");
});

test("hover power is induced plus profile power over the motor efficiency, and grows with mass to the power 1.5",()=>{
  const thrust=quad.mass*GRAVITY,ideal=inducedHover(quad,thrust,sea);
  close(flightPower(quad,{density:sea}),(1+quad.profileShare)*ideal/quad.motorEfficiency,1e-9,"hover");
  const loaded=flightPower(quad,{density:sea,payload:2.7});
  close(loaded/flightPower(quad,{density:sea}),((quad.mass+2.7)/quad.mass)**1.5,1e-9,"payload ratio");
});

test("a vertical climb adds the classical climb power over the motor efficiency only",()=>{
  for(const climb of [1,3,6]){
    const thrust=quad.mass*GRAVITY+.5*sea*quad.dragArea*climb*climb,hover=Math.sqrt(thrust/(2*sea*rotorArea(quad)));
    const expected=(thrust*(climb/2+Math.sqrt(climb*climb/4+hover*hover))+quad.profileShare*thrust*hover)/quad.motorEfficiency;
    close(flightPower(quad,{density:sea,airspeed:{y:climb}}),expected,1e-6*expected,"climb "+climb);
  }
});

test("a descent earns no credit: it costs what level flight at the same horizontal airspeed costs",()=>{
  for(const [x,descent] of [[0,1],[0,4],[8,3],[15,4],[20,15]]){
    close(flightPower(quad,{density:sea,airspeed:{x,y:-descent}}),flightPower(quad,{density:sea,airspeed:{x}}),1e-9,"descent "+descent+" at "+x+" m/s");
  }
});

test("profile power grows with the square of edgewise speed over a tip speed set by the thrust coefficient",()=>{
  const bare={...quad,dragArea:0},thrust=bare.mass*GRAVITY;
  const tip=Math.sqrt(thrust/(sea*rotorArea(bare)*ROTOR.thrustCoefficient));
  for(const speed of [0,8,16]){
    const parts=powerParts(bare,{density:sea,airspeed:{x:speed}});
    close(parts.tip,tip,1e-9,"tip speed");
    close(parts.profileBase,inducedHover(bare,thrust,sea)*(1+ROTOR.advanceFactor*(speed/tip)**2),1e-6,"profile at "+speed);
  }
});

test("forward flight power falls from hover to a minimum and then climbs steeply",()=>{
  const at=speed=>flightPower(quad,{density:sea,airspeed:{x:speed}});
  const speeds=Array.from({length:24},(_,i)=>i);
  const powers=speeds.map(at),lowest=powers.indexOf(Math.min(...powers));
  assert.ok(lowest>2&&lowest<15,"minimum at "+speeds[lowest]+" m/s");
  assert.ok(powers[23]>powers[0],"23 m/s costs "+powers[23]+" against hover "+powers[0]);
  close(at(8),flightPower(quad,{density:sea,airspeed:{z:-8}}),1e-9,"direction does not matter in still air");
});

test("pitch is the tilt of thrust needed to hold drag against weight",()=>{
  const drag=.5*sea*quad.dragArea*15*15;
  close(pitchAngle(quad,{density:sea,airspeed:{x:15}}),Math.atan(drag/(quad.mass*GRAVITY))*180/Math.PI,1e-9,"pitch at 15 m/s");
  close(pitchAngle(quad,{density:sea}),0,1e-12,"hover");
});

test("fitted on half the CMU flights, the M100 equations predict the other half within the bounds set before looking",()=>{
  assert.ok(report.test.count>80,"held-out flights: "+report.test.count);
  assert.ok(report.test.meanAbsolute<=.08,"mean absolute error "+report.test.meanAbsolute);
  assert.ok(report.test.median>=.95&&report.test.median<=1.05,"median ratio "+report.test.median);
  for(const [name,group] of Object.entries(report.groups))assert.ok(group.median>=.9&&group.median<=1.1,name+" median ratio "+group.median);
  for(const [name,phase] of Object.entries(report.phases))assert.ok(phase.median>=.9&&phase.median<=1.1,name+" phase median ratio "+phase.median);
  assert.ok(report.fit.motorEfficiency>=.65&&report.fit.motorEfficiency<=.9,"motor efficiency "+report.fit.motorEfficiency);
  close(report.fit.motorEfficiency,aircraft.m100.motorEfficiency,.005,"motor efficiency kept in the code");
  close(report.fit.profileShare,aircraft.m100.profileShare,.01,"profile share kept in the code");
  close(report.fit.dragArea,aircraft.m100.dragArea,.002,"drag area kept in the code");
});

test("five folds over all flights, split by flight, meet the same rule for totals",()=>{
  const folds=fiveFold(table);
  assert.equal(folds.fits.length,5);
  assert.equal(folds.test.count,table.flights.length);
  assert.ok(folds.test.meanAbsolute<=.08,"mean absolute error "+folds.test.meanAbsolute);
  assert.ok(folds.test.median>=.95&&folds.test.median<=1.05,"median ratio "+folds.test.median);
});

test("the quad is the Matrice 350 carrying the M100 rotor terms unrefit, with drag from its published pitch at top speed",()=>{
  for(const name of ["motorEfficiency","profileShare","thrustCoefficient","advanceFactor"])assert.equal(quad[name],aircraft.m100[name],name);
  assert.equal(quad.mass,aircraft.m350.mass);
  close(pitchAngle(quad,{density:sea,airspeed:{x:aircraft.m350.topSpeed}}),aircraft.m350.maxPitch,1e-9,"pitch at top speed");
  close(quad.dragArea,.113,.0005,"drag area");
  const minutes=flightMinutes(quad,aircraft.m350.enduranceSpeed,sea);
  assert.ok(Math.abs(minutes/aircraft.m350.enduranceMinutes-1)<=.07,"endurance at 8 m/s "+minutes+" min");
});

test("the committed calibration record holds the constants in the code and the quoted five-fold result",()=>{
  const record=JSON.parse(readFileSync(new URL("../../"+FLIGHT_DATA.calibration,import.meta.url)));
  assert.equal(record.credit,FLIGHT_DATA.credit);
  for(const name of ["dragArea","profileShare","motorEfficiency"])close(record.m100[name],aircraft.m100[name],6e-4*aircraft.m100[name],name);
  close(record.m350.dragArea,quad.dragArea,6e-4*quad.dragArea,"M350 drag area");
  const folds=fiveFold(table);
  close(record.quoted.fiveFold.totals.meanAbsolute,folds.test.meanAbsolute,1e-3*folds.test.meanAbsolute,"quoted five-fold error");
  assert.ok(record.record.some(line=>line.includes("failed its own pre-registered rule")));
});
