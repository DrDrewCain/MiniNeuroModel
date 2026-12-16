import {nearestSpot} from "./ground.js";

export const KERB_M=20;

export function kerbFinder(net,machine){
  const reach=KERB_M*net.scale,component=net.component[net.edges[machine.dock.edge].from];
  return (x,z)=>{
    const stop=nearestSpot(net,x,z,{reach,component,paths:true})??nearestSpot(net,x,z,{reach,component});
    return stop&&{...stop,metres:stop.d/net.scale};
  };
}
