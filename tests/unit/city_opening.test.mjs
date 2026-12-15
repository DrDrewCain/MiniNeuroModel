import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite,cityArea,drawnSolids,footprintArea,gridAt,gridMax} from "../../scripts/city_layer.js";

const layerOf=slug=>JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/"+slug+".json.gz",import.meta.url))));

function volumeNear(area,[x,z],radius){
  const {outlines,parts}=drawnSolids(area,new Set());
  let total=0;
  for(const f of [...outlines,...parts]){
    const ring=f.rings[0],cx=ring.reduce((s,p)=>s+p[0],0)/ring.length,cz=ring.reduce((s,p)=>s+p[1],0)/ring.length;
    if(Math.hypot(cx-x,cz-z)<=radius)total+=footprintArea(f.rings)*(f.h-f.mh);
  }
  return total;
}

function peakVolume(area,radius){
  const [x0,x1,z0,z1]=area.extent;
  let best=0;
  for(let x=x0;x<=x1;x+=radius/2)for(let z=z0;z<=z1;z+=radius/2)best=Math.max(best,volumeNear(area,[x,z],radius));
  return best;
}

for(const slug of ["chicago-downtown","sydney","new-york","london","hong-kong","tokyo"]){
  test(slug+": the fleet starts in the densest, tallest part of the map, not at the centre of the box",()=>{
    const layer=layerOf(slug),site=citySite(layer,{area:0,seed:7});
    const area=cityArea(layer,0),home=site.start.slice(0,2);
    const here=volumeNear(area,home,60),peak=peakVolume(area,60);
    assert.ok(here>=.55*peak,slug+" home "+home.map(v=>v.toFixed(0))+" holds "+(here/peak*100).toFixed(0)+"% of the peak volume");
  });
}

test("Chicago's fleet starts in the Loop core, with the Board of Trade and Willis Tower close by",()=>{
  const layer=layerOf("chicago-downtown"),site=citySite(layer,{area:0,seed:7}),area=cityArea(layer,0);
  const [hx,hz]=site.start,at=name=>area.buildings.find(b=>b.n===name).rings[0][0];
  assert.ok(Math.hypot(hx-at("Chicago Board of Trade Building")[0],hz-at("Chicago Board of Trade Building")[1])<140,"home "+hx+","+hz);
  assert.ok(Math.hypot(hx-at("Willis Tower")[0],hz-at("Willis Tower")[1])<240);
});

test("the opening view looks across towers from a clear spot, with more city behind the fleet",()=>{
  for(const slug of ["chicago-downtown","sydney","new-york"]){
    const site=citySite(layerOf(slug),{area:0,seed:7}),{world}=site.city,view=site.city.view;
    assert.ok(view.elevation>.2&&view.elevation<.6,slug+" elevation "+view.elevation);
    const [hx,hz]=site.start,flat=view.distance*Math.cos(view.elevation),y=view.distance*Math.sin(view.elevation);
    const cx=hx+Math.sin(view.azimuth)*flat,cz=hz+Math.cos(view.azimuth)*flat;
    assert.ok(gridMax(world.heights,cx-3,cx+3,cz-3,cz+3)<y-3,slug+" camera is clear of buildings");
    let behind=0;
    for(let d=20;d<=260;d+=10)behind+=Math.max(0,...[-.3,0,.3].map(t=>{
      const a=view.azimuth+Math.PI+t;
      return gridAt(world.heights,hx+Math.sin(a)*d,hz+Math.cos(a)*d);
    }));
    assert.ok(behind>40,slug+" towers behind the fleet "+behind.toFixed(1));
  }
});
