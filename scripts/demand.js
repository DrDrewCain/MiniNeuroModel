// @ts-check
import {createOrderStream,createStandardStream} from "./delivery.js";

export const DEMAND={reference:{population:2664452,perHour:120},exponent:1.17,floorPerHour:4,pause:[20,60]};

/** @param {unknown} population */
export function ordersPerHour(population){
  if(typeof population!=="number"||!Number.isFinite(population)||population<=0)return null;
  const {reference,exponent,floorPerHour}=DEMAND;
  return Math.max(floorPerHour,reference.perHour*(population/reference.population)**exponent);
}

/** @param {unknown} population @param {unknown} drones */
function paceFor(population,drones){
  const rate=ordersPerHour(population);
  if(rate===null)return {express:{},standard:{}};
  const slower=Math.max(1,DEMAND.reference.perHour/rate);
  const open=typeof drones==="number"&&Number.isInteger(drones)&&drones>0?{open:drones}:{};
  return {express:{every:3600/rate,...open},standard:{pause:DEMAND.pause.map(seconds=>seconds*slower)}};
}

/** @param {{seed?:unknown,population?:unknown}} site @param {{drones?:number}} fleet */
export function orderStreams(site,{drones}={}){
  const seed=typeof site.seed==="number"&&Number.isFinite(site.seed)?site.seed:1,pace=paceFor(site.population,drones);
  return {express:createOrderStream(site,{seed,...pace.express}),standard:createStandardStream(site,{seed,...pace.standard})};
}
