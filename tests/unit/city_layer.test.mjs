import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {decodeLine,decodePolygon,signedArea,frameAt,insideRings,cityArea,cityWorld,drawnSolids,createGrid,fillRings,
  gridAt,gridMax,gridBoxes,unitRing,WORLD_SCALE,GRID_CELL} from "../../scripts/city_layer.js";
import {landmarksFor} from "../../scripts/city_landmarks.js";

const chicago=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
const loop=cityArea(chicago,0);

function seeded(seed){
  let t=seed>>>0;
  return ()=>{
    t=(t+0x6D2B79F5)>>>0;
    let r=Math.imul(t^t>>>15,t|1);
    r^=r+Math.imul(r^r>>>7,r|61);
    return ((r^r>>>14)>>>0)/4294967296;
  };
}

const square=(x,z,half)=>[[x-half,z+half],[x+half,z+half],[x+half,z-half],[x-half,z-half]];

test("delta decoding turns decimetre steps into absolute metres",()=>{
  assert.deepEqual(decodeLine([10,20,5,-5,-15,0]),[[1,2],[1.5,1.5],[0,1.5]]);
  assert.deepEqual(decodePolygon([[0,0,100,0,0,-100],[20,-20,10,0,0,-10]]),[[[0,0],[10,0],[10,-10]],[[2,-2],[3,-2],[3,-3]]]);
});

test("outer rings wind counter-clockwise from above, so their raw shoelace sum is negative",()=>{
  assert.ok(signedArea(square(0,0,5))<0);
  const willis=loop.buildings.find(b=>b.id==="w380868216");
  assert.ok(signedArea(willis.rings[0])<0);
  const holed=[...loop.buildings,...loop.green,...loop.water].filter(f=>f.rings.length>1);
  assert.ok(holed.length>0);
  for(const f of holed.slice(0,40))assert.ok(signedArea(f.rings[1])>0,f.id+" hole winds clockwise");
});

test("holes are outside their polygon",()=>{
  const rings=[square(0,0,10),square(0,0,3).reverse()];
  assert.equal(insideRings(rings,6,0),true);
  assert.equal(insideRings(rings,0,0),false);
  assert.equal(insideRings(rings,12,0),false);
});

test("world and latitude-longitude conversions are inverse and place the area centre at the origin",()=>{
  const frame=frameAt(41.8805,-87.619);
  assert.deepEqual(frame.fromLatLon(41.8805,-87.619).map(v=>Math.abs(v)),[0,0]);
  for(const [lat,lon] of [[41.9,-87.6],[41.86,-87.64],[41.878884,-87.635901]]){
    const [x,z]=frame.fromLatLon(lat,lon);
    const [a,b]=frame.toLatLon(x,z);
    assert.ok(Math.abs(a-lat)<1e-9&&Math.abs(b-lon)<1e-9);
  }
  const [x,z]=frame.fromLatLon(41.8815,-87.619);
  assert.ok(Math.abs(x)<1e-9&&z<0,"north is negative z");
  assert.ok(Math.abs(-z/WORLD_SCALE-111.08)<.1,"one thousandth of a degree north is about 111 m");
  assert.deepEqual(frame.toMetres(frame.toWorld([12,-8])),[12,-8]);
});

test("Willis Tower's outline is 442 m tall and its tallest part reaches 527 m",()=>{
  const outline=loop.buildings.find(b=>b.id==="w380868216");
  assert.equal(outline.h/WORLD_SCALE,442);
  assert.equal(outline.skip,1);
  const parts=loop.parts.filter(p=>p.of==="w380868216");
  assert.equal(Math.max(...parts.map(p=>p.h))/WORLD_SCALE,527);
});

test("Cloud Gate's mapped point lies within 5 m of its ledger position",()=>{
  const bean=loop.landmarks.find(l=>l.n==="Cloud Gate");
  const ledger=landmarksFor("chicago-downtown").find(l=>l.model==="chicago_cloud_gate");
  const [x,z]=loop.frame.fromLatLon(...ledger.at);
  assert.ok(Math.hypot(bean.x-x,bean.z-z)/WORLD_SCALE<5);
});

test("the main river channel is water and the middle of Millennium Park is not",()=>{
  const wet=([x,z])=>loop.water.some(w=>insideRings(w.rings,x*WORLD_SCALE,z*WORLD_SCALE));
  assert.ok(wet([-415,-899.7]));
  assert.ok(wet([-597.6,-855.2]));
  assert.ok(!wet([-332,-233.2]));
  assert.ok(!wet([-207.5,-255.5]));
  assert.ok(loop.green.some(g=>g.n==="Millennium Park"&&insideRings(g.rings,-332*WORLD_SCALE,-233.2*WORLD_SCALE)));
});

test("a polygon rasterises onto every cell it touches and nothing else",()=>{
  const grid=createGrid([0,10,0,10],1);
  fillRings(grid,[[[2.5,2.5],[6.5,2.5],[6.5,4.5],[2.5,4.5]]],3);
  assert.equal(gridAt(grid,2.1,2.1),3);
  assert.equal(gridAt(grid,6.9,4.9),3);
  assert.equal(gridAt(grid,7.1,3),0);
  assert.equal(gridAt(grid,3,1.9),0);
  const ring=createGrid([0,10,0,10],1);
  fillRings(ring,[square(5,5,4),square(5,5,2).reverse()],2);
  assert.equal(gridAt(ring,5,5),0);
  assert.equal(gridAt(ring,1.5,5),2);
  assert.equal(gridMax(ring,4.6,5.4,4.6,5.4),0);
  assert.equal(gridMax(ring,4.2,5.8,4.2,5.8),0);
  assert.equal(gridMax(ring,4,6,4,6),2,"a cell touching the window edge counts");
  assert.equal(gridMax(ring,2.5,5,4.2,5.8),2);
});

test("merged boxes cover exactly the filled cells",()=>{
  const grid=createGrid([0,8,0,6],.5);
  fillRings(grid,[[[1,1],[5,1],[5,3],[1,3]]],4);
  fillRings(grid,[[[2,2],[3,2],[3,5],[2,5]]],7);
  const boxes=gridBoxes(grid);
  const random=seeded(7);
  for(let i=0;i<2000;i++){
    const x=random()*8,z=random()*6;
    const fromBoxes=boxes.reduce((h,[bx,bz,w,d,top])=>Math.abs(bx-x)<w/2&&Math.abs(bz-z)<d/2?Math.max(h,top):h,0);
    assert.equal(fromBoxes,gridAt(grid,x,z));
  }
});

test("the Loop height grid agrees with exact point-in-polygon heights, differing only at footprint edges",()=>{
  const world=cityWorld(loop,{trees:false,rail:false,furniture:false});
  const {outlines,parts}=drawnSolids(loop);
  const solids=[...outlines,...parts].map(f=>({...f,box:f.rings[0].reduce(([a,b,c,d],[x,z])=>[Math.min(a,x),Math.max(b,x),Math.min(c,z),Math.max(d,z)],[Infinity,-Infinity,Infinity,-Infinity])}));
  const nearEdge=(f,x,z,r)=>f.rings.some(ring=>ring.some((p,i)=>{
    const q=ring[(i+1)%ring.length],dx=q[0]-p[0],dz=q[1]-p[1],l=dx*dx+dz*dz||1;
    const t=Math.max(0,Math.min(1,((x-p[0])*dx+(z-p[1])*dz)/l));
    return Math.hypot(p[0]+t*dx-x,p[1]+t*dz-z)<=r;
  }));
  const random=seeded(2026);
  const [x0,x1,z0,z1]=loop.extent;
  let samples=0,differ=0,edge=0;
  const reach=GRID_CELL*Math.SQRT2+1e-6;
  while(samples<4000){
    const x=x0+random()*(x1-x0),z=z0+random()*(z1-z0);
    samples++;
    const exact=solids.reduce((h,f)=>f.box[0]<=x&&x<=f.box[1]&&f.box[2]<=z&&z<=f.box[3]&&insideRings(f.rings,x,z)?Math.max(h,f.h):h,0);
    const grid=gridAt(world.heights,x,z);
    assert.ok(grid>=exact-1e-4,"grid below a building at "+x+","+z);
    if(Math.abs(grid-exact)<=1e-4)continue;
    differ++;
    const cause=solids.find(f=>Math.abs(f.h-grid)<=1e-4&&f.box[0]-reach<=x&&x<=f.box[1]+reach&&f.box[2]-reach<=z&&z<=f.box[3]+reach&&nearEdge(f,x,z,reach));
    assert.ok(cause,"grid differs away from any footprint edge at "+x+","+z);
    edge++;
  }
  console.log("height grid: cell "+GRID_CELL+" units ("+GRID_CELL/WORLD_SCALE+" m), "+samples+" random points, "+differ+" differ ("+(100*differ/samples).toFixed(2)+"%), all within one cell diagonal of a footprint edge");
  assert.equal(edge,differ);
  assert.ok(differ/samples<.05);
});

test("a height lookup costs microseconds, not a scan",()=>{
  const world=cityWorld(loop);
  const random=seeded(3);
  const points=Array.from({length:200000},()=>[loop.extent[0]+random()*(loop.extent[1]-loop.extent[0]),loop.extent[2]+random()*(loop.extent[3]-loop.extent[2])]);
  let sum=0;
  const start=performance.now();
  for(const [x,z] of points)sum+=gridMax(world.heights,x-.45,x+.45,z-.45,z+.45);
  const each=(performance.now()-start)*1000/points.length;
  console.log("height lookup "+each.toFixed(3)+" µs over "+points.length+" points, "+world.solids.length+" boxes",sum>0);
  assert.ok(each<5);
});

test("an indexed city resolves by name, alias, slug or area, and other places fall through",async()=>{
  const {cityRequest}=await import("../../scripts/city_layer.js");
  const {placeIndex}=await import("../../scripts/places.js");
  const cities=JSON.parse(readFileSync(new URL("../../assets/cities/index.json",import.meta.url))).cities;
  const places=placeIndex(JSON.parse(readFileSync(new URL("../../assets/places.json",import.meta.url))));
  const ask=text=>cityRequest(cities,text,places(text));
  for(const [text,slug,area] of [["Chicago","chicago-downtown",0],["show me the Loop","chicago-downtown",0],["Chicago Loop","chicago-downtown",0],
    ["Show me Chicago, Illinois","chicago-downtown",0],["NYC","new-york",0],["Lower Manhattan","new-york",1],["New York Lower Manhattan","new-york",1],
    ["london southwark","london",1],["hong-kong","hong-kong",0],["Sao Paulo","sao-paulo",0],["São Paulo","sao-paulo",0],["Washington, D.C.","washington",0],
    ["Golden Gate Bridge","san-francisco",1],["take me to Tokyo","tokyo",0],["Kiev","kyiv",0]]){
    const request=ask(text);
    assert.equal(request?.city?.slug,slug,text);
    assert.equal(request.city.area,area,text);
    assert.equal(request.kind,"city");
  }
  for(const text of ["Paris, Texas","Springfield","survey","find the red parcel","Financial District","factory","unknown location xyzzy"]){
    assert.equal(ask(text),null,text);
  }
  assert.equal(ask("Chicago").seed,ask("the loop").seed);
  assert.notEqual(ask("Tokyo").seed,ask("Tokyo Yaesu 2").seed);
  assert.equal(cities.length,36);
  for(const city of cities)assert.equal(ask(city.name)?.city.slug,city.slug,city.name);
});

test("street lamps stand on pavement beside the carriageway and roof plant sits on flat roofs, both inside the height grid",()=>{
  const world=cityWorld(loop);
  const bare=cityWorld(loop,{furniture:false});
  assert.ok(world.lamps.length>1000,"lamps "+world.lamps.length);
  assert.ok(world.plant.length>1000,"roof units "+world.plant.length);
  for(const l of world.lamps){
    assert.equal(gridAt(bare.heights,l.x,l.z),0,"lamp inside a building or tree");
    assert.equal(gridAt(world.water,l.x,l.z),0,"lamp in water");
    assert.equal(gridAt(world.roads,l.x,l.z),0,"lamp on a carriageway");
    assert.ok(gridAt(world.heights,l.x,l.z)>=l.h);
  }
  const roofs=Map.groupBy([...loop.buildings,...loop.parts],f=>f.id);
  for(const u of world.plant){
    const roof=roofs.get(u.of).find(f=>unitRing(u).every(([x,z])=>insideRings(f.rings,x,z)));
    assert.ok(roof,"roof unit overhangs "+u.of);
    assert.equal(u.base,roof.h);
    assert.ok(gridAt(world.heights,u.x,u.z)>=u.base+u.h-1e-3);
  }
});

test("a named place in the city resolves to where it is, and fleet orders are left alone",async()=>{
  const {cityLookup}=await import("../../scripts/city_layer.js");
  const lookup=cityLookup(loop),home={x:0,z:0};
  const willis=loop.buildings.find(b=>b.id==="w380868216");
  const [wx,wz]=willis.rings[0].reduce(([a,b],[x,z])=>[a+x/willis.rings[0].length,b+z/willis.rings[0].length],[0,0]);
  const near=(spot,x,z,metres)=>Math.hypot(spot.x-x,spot.z-z)/WORLD_SCALE<metres;
  const to=lookup.place("fly to Willis Tower",home);
  assert.equal(to.name,"Willis Tower");
  assert.ok(near(to,wx,wz,60),"Willis spot "+JSON.stringify(to));
  const bean=loop.landmarks.find(l=>l.n==="Cloud Gate");
  assert.ok(near(lookup.place("Cloud Gate",home),bean.x,bean.z,1));
  assert.equal(lookup.place("Navy Pier",home).name,"Navy Pier");
  assert.match(lookup.place("Art Institute",home).name,/Art Institute of Chicago/);
  assert.equal(lookup.place("go to Michigan Avenue",home).kind,"street");
  for(const text of ["survey","go home","find the red parcel","stop","xyzzy","up 1 m"])assert.equal(lookup.place(text,home),null,text);
  for(const name of lookup.examples(home))assert.ok(lookup.place(name,home)?.exact,name);
});

test("what is at a point in the city: building with its real height, water, street or park",async()=>{
  const {cityLookup}=await import("../../scripts/city_layer.js");
  const lookup=cityLookup(loop),S=WORLD_SCALE;
  const tower=lookup.at(-351,49.4);
  assert.equal(tower.kind,"building");
  assert.equal(tower.name,"Willis Tower");
  assert.ok(tower.materials.some(t=>t.startsWith("442 m")),tower.materials.join(","));
  assert.deepEqual([lookup.at(-415*S,-899.7*S).kind,lookup.at(-415*S,-899.7*S).name],["water","Chicago River"]);
  assert.equal(lookup.at(0,0).kind,"park");
  const street=loop.roads.find(r=>r.n==="South Michigan Avenue"&&!r.t&&!r.b);
  const [a,b]=street.line;
  assert.deepEqual([lookup.at((a[0]+b[0])/2,(a[1]+b[1])/2).kind,lookup.at((a[0]+b[0])/2,(a[1]+b[1])/2).name],["street","South Michigan Avenue"]);
  const unnamed=loop.buildings.find(b=>!b.n&&!b.ne&&!b.skip&&loop.places.some(p=>p.c==="address"&&insideRings(b.rings,p.x,p.z)));
  const [ux,uz]=unnamed.rings[0][0];
  const card=lookup.card(unnamed,ux,uz);
  assert.ok(/\d/.test(card.name),"unnamed building is named by its address: "+card.name);
});

test("naming another city or a world kind switches worlds, while a named local feature still wins over a gazetteer guess",async()=>{
  const {cityLookup,cityRequest}=await import("../../scripts/city_layer.js");
  const cities=JSON.parse(readFileSync(new URL("../../assets/cities/index.json",import.meta.url))).cities;
  const lookup=cityLookup(loop),home={x:0,z:0};
  const mapped=text=>cityRequest(cities,text,null);
  assert.equal(lookup.place("Paris",home,mapped("Paris")),null);
  assert.equal(lookup.place("Chicago",home,mapped("Chicago")),null);
  assert.equal(lookup.place("forest",home,{kind:"camp",size:"small"}),null);
  const guess={...mapped("New York"),city:{...mapped("New York").city,named:false}};
  assert.equal(lookup.place("Tribune Tower",home,guess).name,"Tribune Tower");
  assert.equal(lookup.place("Navy Pier",home,{...mapped("Chicago"),city:{...mapped("Chicago").city,named:false}}).name,"Navy Pier");
  assert.equal(lookup.place("Art Institute",home,{kind:"offices",size:"x9"}),null);
  assert.match(lookup.place("Art Institute",home,null).name,/Art Institute of Chicago/);
  assert.equal(mapped("Paris").city.named,true);
});

test("short names in Han or Hangul script, place names starting with a fleet word, and ledger aliases all resolve",async()=>{
  const {cityLookup}=await import("../../scripts/city_layer.js");
  const beijing=cityArea(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/beijing.json.gz",import.meta.url)))),0);
  assert.equal(cityLookup(beijing).place("太庙",{x:0,z:0})?.name,"太庙");
  const york=cityArea(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/new-york.json.gz",import.meta.url)))),1);
  assert.equal(cityLookup(york).place("Home Insurance Plaza",{x:0,z:0})?.name,"Home Insurance Plaza");
  assert.equal(cityLookup(loop).place("go home",{x:0,z:0}),null);
  const bean=landmarksFor("chicago-downtown").find(l=>l.name==="Cloud Gate");
  const [bx,bz]=loop.frame.fromLatLon(...bean.at);
  const lookup=cityLookup(loop,{aliases:landmarksFor("chicago-downtown").flatMap(l=>(l.aliases??[]).map(name=>({name,lat:l.at[0],lon:l.at[1]})))});
  for(const text of ["the Bean","fly to the bean","Bean"]){
    const spot=lookup.place(text,{x:0,z:0});
    assert.ok(spot&&Math.hypot(spot.x-bx,spot.z-bz)<1,text+" "+JSON.stringify(spot));
  }
  assert.equal(lookup.place("Hancock",{x:0,z:0})?.kind,"landmark");
});

test("a single common word is too vague to fly to, but a rare one still finds its place",async()=>{
  const {cityLookup}=await import("../../scripts/city_layer.js");
  const lookup=cityLookup(loop),home={x:0,z:0};
  for(const text of ["lake","river","central","fly to the river"])assert.equal(lookup.place(text,home),null,text);
  assert.equal(lookup.place("Willis",home)?.name,"Willis Tower");
  assert.equal(lookup.place("Chicago River",home)?.kind,"water");
});

test("a bare world word switches worlds even when a local feature shares it, but a full local street name stays local",async()=>{
  const {cityLookup}=await import("../../scripts/city_layer.js");
  const {worldRequest}=await import("../../scripts/flight.js");
  const lookup=cityLookup(loop),home={x:0,z:0};
  assert.ok(worldRequest("Lake Shore Drive"));
  assert.equal(lookup.place("Lake Shore Drive",home,worldRequest("Lake Shore Drive"))?.kind,"street");
  assert.equal(lookup.place("harbor",home,worldRequest("harbor")),null);
  assert.equal(lookup.place("Financial District Ace",home),null);
});

test("a building card never pairs a tall height with a low outline's level count",async()=>{
  const {cityLookup}=await import("../../scripts/city_layer.js");
  const lookup=cityLookup(loop);
  const card=name=>{const b=loop.buildings.find(b=>b.n===name);return lookup.card(b,...b.rings[0][0]);};
  assert.deepEqual(card("Tribune Tower").materials.slice(0,3),["office","141 m tagged height","34 levels"]);
  const trump=card("Trump International Hotel & Tower Chicago").materials;
  assert.deepEqual(trump.slice(0,4),["tower","357 m tagged height","423 m to the top","98 levels"]);
  assert.deepEqual(lookup.at(-351,49.4).materials.slice(0,3),["commercial","442 m tagged height","527 m to the top"]);
});

test("facades come from the building's own levels, type and material, and shopfronts from real shops inside it",async()=>{
  const {facadeOf,storefronts}=await import("../../scripts/city_layer.js");
  const S=WORLD_SCALE,plain={id:"w1",k:"yes",h:30*S,mh:0};
  const [floor,bay,glass,mark]=facadeOf(plain,S,false);
  assert.ok(floor>2.6&&floor<4.5&&bay>1&&glass>0&&mark<1);
  assert.equal(facadeOf({...plain,lv:10,h:41*S},S,false)[0],4.1);
  assert.ok(facadeOf({...plain,m:"glass"},S,false)[2]>facadeOf({...plain,m:"brick"},S,false)[2]);
  assert.ok(facadeOf({...plain,k:"house",h:8*S},S,false)[1]>facadeOf({...plain,k:"office"},S,false)[1]);
  assert.equal(facadeOf({...plain,k:"garage"},S,false)[2],0);
  assert.equal(facadeOf({...plain,k:"roof"},S,false)[2],0);
  assert.ok(facadeOf(plain,S,true)[3]>=1);
  const twin=facadeOf({...plain,id:"w2"},S,false);
  assert.deepEqual(twin.slice(0,3),[floor,bay,glass]);
  const shops=storefronts(loop);
  assert.ok(shops.size>50,"buildings with a shop or restaurant inside: "+shops.size);
  const shop=loop.places.find(p=>p.c==="restaurant");
  const holder=loop.buildings.find(b=>!b.skip&&insideRings(b.rings,shop.x,shop.z));
  assert.ok(holder&&shops.has(holder.id));
});
