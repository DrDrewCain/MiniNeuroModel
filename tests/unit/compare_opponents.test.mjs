import test from "node:test";
import assert from "node:assert/strict";
import {verdict,reportLines,VERDICTS} from "../../scripts/compare_opponents.mjs";

const delivery=(place,i,joined,extra={})=>({key:place+"-1-o"+i+"-D1",kind:"drone",error:{quote:{seconds:1,energy:1},joined:{seconds:joined,energy:joined/10},...extra}});
function run(place,misses){
  return {place,seed:1,order:"recorded",facts:{},gates:{drone:{seconds:{first:12,open:true}}},scored:misses.map((m,i)=>delivery(place,i,m))};
}
const base=Array.from({length:30},(_,i)=>50+(i%5));
const shifted=(by)=>base.map((v,i)=>i<10?v-40:v+by[i%by.length]);
const pair=(tokyo,chicago)=>[run("camp",base),run("Tokyo",tokyo),run("Chicago",chicago)];
const minimac=pair(base,base);

test("the gain is the opponent's miss less MiniMac's, from the 11th delivery, and its 90% interval spreads over deliveries",()=>{
  const opponent=pair(shifted([1,3]),shifted([2]));
  const cell=verdict(minimac,[opponent],"drone","seconds");
  assert.equal(cell.cities.Chicago.deliveries,20);
  assert.equal(cell.cities.Chicago.meanGain,2);
  assert.deepEqual(cell.cities.Chicago.interval90,[2,2]);
  assert.equal(cell.cities.Tokyo.meanGain,2);
  const half=1.6449*Math.sqrt(20/19)/Math.sqrt(20);
  assert.deepEqual(cell.cities.Tokyo.interval90,[Number((2-half).toPrecision(4)),Number((2+half).toPrecision(4))]);
  assert.equal(cell.verdict,VERDICTS.helps);
});

test("the trained model helps only when it is ahead of every seed in both cities with the interval above zero",()=>{
  const ahead=pair(shifted([2]),shifted([2])),tokyoWide=pair(shifted([-20,22]),shifted([2]));
  assert.equal(verdict(minimac,[ahead,ahead,ahead],"drone","seconds").verdict,VERDICTS.helps);
  assert.equal(verdict(minimac,[ahead,ahead,tokyoWide],"drone","seconds").verdict,VERDICTS.none);
  assert.equal(verdict(minimac,[tokyoWide],"drone","seconds").verdict,VERDICTS.none);
});

test("the opponent is as good or better when it is ahead in a majority of seeds in both cities",()=>{
  const behind=pair(shifted([-1]),shifted([-1])),ahead=pair(shifted([2]),shifted([2]));
  assert.equal(verdict(minimac,[behind,behind,behind,ahead,ahead],"drone","seconds").verdict,VERDICTS.opponent);
  assert.equal(verdict(minimac,[behind,behind,ahead,ahead,ahead],"drone","seconds").verdict,VERDICTS.none);
  assert.equal(verdict(minimac,[behind],"drone","seconds").verdict,VERDICTS.opponent);
});

test("a delivery that one seed did not score is left out of the interval for all seeds",()=>{
  const full=pair(shifted([2]),shifted([2])),gap=pair(shifted([2]),shifted([2]));
  gap[2].scored=gap[2].scored.filter((_,i)=>i!==20);
  const cell=verdict(minimac,[full,gap],"drone","seconds");
  assert.equal(cell.cities.Chicago.deliveries,19);
  assert.equal(cell.cities.Tokyo.deliveries,20);
});

test("deliveries without a planner quote do not count, and a place needs eleven to be reported",()=>{
  const opponent=pair(shifted([2]),shifted([2]));
  const thin=[run("camp",base.slice(0,10)),run("Tokyo",base),run("Chicago",base)];
  thin[1].scored[15].error.quote=undefined;
  const lines=reportLines(thin,[[run("camp",base.slice(0,10)),opponent[1],opponent[2]]],[1],"recorded");
  assert.deepEqual(lines.map(l=>l.place+" "+l.target),["Tokyo seconds","Tokyo energy","Chicago seconds","Chicago energy"]);
  const tokyo=lines[0];
  assert.equal(tokyo.n,29);
  assert.equal(tokyo.maps[0].paired,19);
  assert.equal(tokyo.maps[0].gain,2);
  assert.equal(tokyo.ahead,1);
  assert.deepEqual(tokyo.minimac.page,{first:12,open:true});
});
