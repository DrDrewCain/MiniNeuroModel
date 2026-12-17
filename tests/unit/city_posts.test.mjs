import test from "node:test";
import assert from "node:assert/strict";
import * as layer from "../../scripts/city_layer.js";
import {groundShapes,groundObstacles,groundNetwork,nearestSpot,groundRoute} from "../../scripts/ground.js";
import {readCity} from "./city_file.mjs";

const base=readCity("kyiv"),first=base.areas[0];
const [bx0,bz0,bx1,bz1]=first.box,cx=Math.round((bx0+bx1)/2),cz=Math.round((bz0+bz1)/2);
const dm=v=>Math.round(v*10);
const line=(...points)=>points.map(([x,z])=>[dm(cx+x),dm(cz+z)]).flatMap(([x,z],i,all)=>i?[x-all[i-1][0],z-all[i-1][1]]:[x,z]);
const empty={buildings:[],parts:[],roads:[],paths:[],rail:[],water:[],waterways:[],green:[],surfaces:[],land:[],rows:[],trees:[],landmarks:[],places:[],stations:[]};
const areaOf=parts=>layer.cityArea({...base,areas:[{...first,...empty,...parts},...base.areas.slice(1)]},0);
const track=[
  {id:"w1",c:"rail",g:line([-400,0],[-20,0])},
  {id:"w2",c:"rail",e:1,b:1,l:1,y:5,g:line([-20,0],[20,0])},
  {id:"w3",c:"rail",g:line([20,0],[400,0])}];
const under={id:"w10",c:"residential",w:10,g:line([0,-60],[0,60])};
const beside={id:"w16",c:"residential",w:6,g:line([25,4],[95,4])};
const area=areaOf({rail:track,roads:[under,beside]}),s=area.scale,cxW=cx*s,czW=cz*s;

test("railPillars returns every post standing on the ground, open-span bents included, each with its kind",()=>{
  const posts=layer.railPillars(area),spans=posts.filter(p=>p.kind==="span"),decks=posts.filter(p=>p.kind==="deck");
  assert.ok(spans.length>=2,"span posts "+spans.length);
  assert.ok(decks.length>=2,"deck posts "+decks.length);
  assert.equal(posts.length,spans.length+decks.length);
  assert.ok(spans.every(p=>p.x>cxW+20*s&&p.x<cxW+100*s));
});

const hugged=areaOf({rail:track,roads:[under,
  {id:"w16",c:"residential",w:4,g:line([20,6.4],[100,6.4])},
  {id:"w18",c:"residential",w:6,g:line([20,30],[100,30])},
  {id:"w19",c:"residential",w:6,g:line([20,6.4],[20,30])},
  {id:"w20",c:"residential",w:6,g:line([100,6.4],[100,30])}],
  paths:[{id:"w17",c:"footway",w:1,g:line([25,-2],[95,-2])}]});

function gapTo(route,posts){
  let least=Infinity;
  for(let i=1;i<route.points.length;i++){
    const [ax,az]=Array.isArray(route.points[i-1])?route.points[i-1]:[route.points[i-1].x,route.points[i-1].z];
    const [bx,bz]=Array.isArray(route.points[i])?route.points[i]:[route.points[i].x,route.points[i].z];
    const steps=Math.max(1,Math.ceil(Math.hypot(bx-ax,bz-az)/(.1*s)));
    for(let k=0;k<=steps;k++){
      const x=ax+(bx-ax)*k/steps,z=az+(bz-az)*k/steps;
      for(const p of posts)least=Math.min(least,Math.hypot(Math.max(0,Math.abs(x-p.x)-p.hx),Math.max(0,Math.abs(z-p.z)-p.hz)));
    }
  }
  return least/s;
}

function routeWith(posts){
  const shapes={...groundShapes(hugged),posts},obstacles=groundObstacles(shapes),net=groundNetwork(layer.streetGraph(hugged),{obstacles,scale:s});
  return groundRoute(net,nearestSpot(net,cxW+90*s,czW+6.4*s),nearestSpot(net,cxW+30*s,czW+6.4*s));
}

test("a rover heading down the street beside an open span detours round the span bents at the kerb",()=>{
  const posts=layer.railPillars(hugged),bents=posts.filter(p=>p.kind==="span"&&Math.abs(p.z-czW-4*s)<.5*s);
  assert.ok(bents.length>=2,"span bents at the kerb "+bents.length);
  const obstacles=groundObstacles(groundShapes(hugged));
  assert.ok(bents.every(p=>obstacles.post(p.x,p.z,0)),"every span bent is an obstacle to ground machines");
  const blind=routeWith(posts.filter(p=>p.kind!=="span")),seen=routeWith(posts);
  assert.ok(blind&&seen,"no route");
  assert.ok(gapTo(blind,bents)<1,"without the bents the kerb lane passes "+gapTo(blind,bents).toFixed(2)+" m from one");
  assert.ok(gapTo(seen,bents)>=1,"the rover passes "+gapTo(seen,bents).toFixed(2)+" m from a span bent");
});
