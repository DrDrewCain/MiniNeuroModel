export const landmarkFrame=Object.freeze({
  units:"metres",
  at:"origin latitude and longitude, WGS84",
  yaw:"degrees counter-clockwise seen from above, model +Z (Three.js) points south at yaw 0",
  offset:"Three.js model axes: x east, y up, z south",
  replaces:"OpenStreetMap ids of mapped outlines, parts and areas the model stands in for",
  hides:"ids of mapped outlines, parts and pools drawn no more where the model stands: at least half under its triangles, or one of a set it stands in for",
  solid:"collision size [x, z, y] in metres around the origin, for dressing models that carry no collision boxes",
  deck:"height in metres of the model's street deck above its origin, which sits that far below the ground",
  deckSize:"[across, along] in metres of that deck on model x and z, where no mapped ground, way or kerb is drawn"
});

export const landmarkSets=Object.freeze({
  "chicago-downtown":Object.freeze({
    credit:"Landmark models built from OpenStreetMap footprints, © OpenStreetMap contributors, ODbL 1.0",
    placements:Object.freeze([
      {name:"Willis Tower",aliases:["Sears Tower"],model:"chicago_willis_tower",at:[41.878884,-87.635901],yaw:1.1,
        hides:["w137162289","w137162290","w137162293","w137162295","w137162296","w137162297","w137162298","w137162299","w233918141","w233918220","w1178226299","w1178243970","w1178243971","w1178243972","w1178243973"],
        replaces:["w380868216"],reference:[41.878702,-87.635993],source:"way 380868216"},
      {name:"Cloud Gate",aliases:["The Bean"],model:"chicago_cloud_gate",at:[41.882686,-87.623331],yaw:0,
        hides:[],
        replaces:["w137060274"],reference:[41.882686,-87.623331],source:"way 137060274, plaza way 210671718"},
      {name:"Marina City west tower",aliases:["Marina City"],model:"chicago_marina_city_tower",at:[41.88796,-87.629135],yaw:0,
        hides:["w1177923716","w1177923717","w1177923718","w1177923719","w1177925119"],
        replaces:["w1177923716"],reference:[41.88796,-87.629135],source:"way 1177923716"},
      {name:"Marina City east tower",model:"chicago_marina_city_tower",at:[41.88821,-87.628469],yaw:0,
        hides:["w284822924","w284822929","w284822930","w284822932"],
        replaces:["w284822929"],reference:[41.88821,-87.628469],source:"way 284822929"},
      {name:"875 North Michigan Avenue",aliases:["John Hancock Center","Hancock Center","Hancock"],model:"chicago_hancock_center",at:[41.898817,-87.62309],yaw:1,
        hides:["w31064573","w232905278","w232905280","w232905283","w232906397","w232914185","w279951771","w279951772","w1282265474"],
        replaces:["w31064573"],reference:[41.898806,-87.623051],source:"way 31064573"},
      {name:"Aon Center",model:"chicago_aon_center",at:[41.885282,-87.621548],yaw:.95,
        hides:["w64388609","w284775635"],
        replaces:["w64388609"],reference:[41.885273,-87.621586],source:"way 64388609"},
      {name:"Two Prudential Plaza",model:"chicago_two_prudential",at:[41.885418,-87.62272],yaw:1.1,
        hides:["w64388666"],
        replaces:["w64388666"],reference:[41.88537,-87.622745],source:"way 64388666"},
      {name:"Crain Communications Building",model:"chicago_crain_building",at:[41.884827,-87.624971],yaw:0,
        hides:["w210671717","w284816227","w284816228","w284816229"],
        replaces:["w210671717"],reference:[41.884805,-87.624927],source:"way 210671717"},
      {name:"Trump International Hotel and Tower",aliases:["Trump Tower"],model:"chicago_trump_tower",at:[41.888873,-87.626457],yaw:0,
        hides:["w64594680","w188338548","w188338549","w188338550","w188338859","w188356529","w284773991","w284773992","w1581549015"],
        replaces:["w64594680"],reference:[41.888853,-87.626493],source:"way 64594680"},
      {name:"St. Regis Chicago",model:"chicago_st_regis",at:[41.887231,-87.617258],yaw:0,
        hides:["w464802811","w465242989","w465242990","w465242991","w465242992"],
        replaces:["w464802811"],reference:[41.887233,-87.617353],source:"way 464802811"},
      {name:"Wrigley Building",model:"chicago_wrigley_building",at:[41.889661,-87.624796],yaw:0,
        hides:["r17460539","w686197567","w686197572","w686197576"],
        replaces:["r17460539","w686197576"],reference:[41.8895,-87.6245],source:"relation 17460539, way 686197576"},
      {name:"Tribune Tower",model:"chicago_tribune_tower",at:[41.890383,-87.623697],yaw:0,
        hides:["w127107038"],
        replaces:["w150407241"],reference:[41.89047,-87.62359],source:"way 150407241"},
      {name:"Chicago Board of Trade Building",model:"chicago_board_of_trade",at:[41.877505,-87.632271],yaw:0,
        hides:["w28951633","w685519267","w685519269","w685519270","w1425860168","w1425860169"],
        replaces:["w28951633"],reference:[41.877322,-87.631974],source:"way 28951633"},
      {name:"DuSable Bridge",model:"chicago_bascule_bridge",at:[41.888864,-87.624388],yaw:-9.9,deck:8.6,deckSize:[27.6,110.6],
        hides:["w509026425","w548266139","w751165455","w751165456","w751165457"],
        replaces:[],reference:[41.8885,-87.6244],source:"ways 548266139, 751165455, 509026425, 751165467",
        dress:[{model:"chicago_bascule_leaf_south",offset:[0,1.6,39.3]},{model:"chicago_bascule_leaf_north",offset:[0,1.6,-39.3]}]},
      {name:"Jay Pritzker Pavilion",model:"chicago_pritzker_pavilion",at:[41.883413,-87.621897],yaw:.8,
        hides:["w126978545","w764598205","w764598206","w764598207","w764598208","w764598209","w764598243"],
        replaces:["w126978545","w764598205"],reference:[41.8834,-87.6218],source:"way 126978545, way 764598205"},
      {name:"Pritzker Pavilion trellis",model:"chicago_pritzker_trellis",at:[41.88261,-87.621884],yaw:0,
        hides:["w1278678874","w1278678875","w1278678876","w1278678877","w1278678878","w1278678879","w1278678880","w1278678881","w1278678882","w1278678883","w1278678884","w1278678885","w1278678886","w1278678887","w1278678888","w1278678889","w1278678890","w1278678891","w1278678892","w1278678893","w1278678894","w1278678895","w1278678896","w1278678897"],
        replaces:[],reference:[41.8834,-87.6218],source:"ways 764598247 to 764598267, 764598269"},
      {name:"Crown Fountain north tower",model:"chicago_crown_fountain_tower",at:[41.881716,-87.62376],yaw:0,
        hides:["w126945440"],
        replaces:["w126945440"],reference:[41.881716,-87.62376],source:"way 126945440"},
      {name:"Crown Fountain south tower",model:"chicago_crown_fountain_tower",at:[41.881262,-87.623742],yaw:180,
        hides:["w126945441"],
        replaces:["w126945441"],reference:[41.881262,-87.623742],source:"way 126945441"},
      {name:"Buckingham Fountain",model:"chicago_buckingham_fountain",at:[41.875812,-87.618965],yaw:0,
        hides:["w561821879","w762937609","w762937610","w762937611"],
        replaces:["w561821879"],reference:[41.875802,-87.618977],source:"way 561821879",
        dress:[{model:"chicago_buckingham_jets",offset:[0,0,0]}]},
      {name:"Navy Pier",model:"chicago_navy_pier_headhouse",at:[41.891682,-87.609285],yaw:0,
        hides:["w752899916","w752901098","w752901099"],
        replaces:["w752899916","w752901098","w752901099"],reference:[41.8917,-87.6094],source:"way 752899916, parts 752901098 and 752901099"},
      {name:"Centennial Wheel",model:"chicago_centennial_wheel_stand",at:[41.891689,-87.607476],yaw:1.2,
        hides:["w686996484"],
        replaces:["w686996484"],reference:[41.891689,-87.607476],source:"way 686996484",
        solid:{size:[9,62,63]},
        dress:[{model:"chicago_centennial_wheel",offset:[0,31.3,0]},
          {model:"chicago_centennial_gondola",offset:[0,31.3,0],ring:{count:42,radius:28}}]}
    ]),
    kit:Object.freeze([
      {model:"chicago_l_track",use:"30 m of elevated structure, two 15 m bays, long axis along model z, rail top 6.9 m above the origin"},
      {model:"chicago_l_station",use:"60 m side-platform station on the same structure, platform 7.9 m above the origin"},
      {model:"chicago_l_car",use:"14.63 m CTA car, long axis along model z, origin on the rail top"},
      {model:"chicago_tour_boat",use:"29.9 by 8.5 m, bow toward model -z, waterline 1.0 m above the origin"},
      {model:"chicago_water_taxi",use:"21.3 by 6.4 m, bow toward model -z, waterline 0.95 m above the origin"}
    ])
  })
});

export const landmarksFor=slug=>landmarkSets[slug]?.placements??[];

export const LANDMARK_COVER=.5,LANDMARK_FAR_M=400,LANDMARK_FAR_HEIGHTS=3;

export function placeLandmarks(area,manifest){
  const entries=new Map((manifest?.models??[]).map(m=>[m.name,m]));
  const known=l=>[l.model,...(l.dress??[]).map(d=>d.model)].every(name=>entries.has(name));
  const placed=landmarksFor(area.slug).filter(known).map(l=>placement(area,l,entries));
  return {placed,hidden:new Set(placed.flatMap(p=>p.hides))};
}

function placement(area,l,entries){
  const s=area.scale,[x,z]=area.frame.fromLatLon(...l.at),yaw=l.yaw*Math.PI/180,y=-(l.deck??0)*s,entry=entries.get(l.model);
  const at=([ox,oy,oz])=>{const [dx,dz]=turned(yaw,ox,oz);return [x+dx*s,y+oy*s,z+dz*s];};
  const dress=(l.dress??[]).map(d=>{const [dx,dy,dz]=at(d.offset);return {model:d.model,offset:d.offset,ring:d.ring??null,x:dx,y:dy,z:dz,files:filesOf(entries.get(d.model))};});
  const boxes=[...boxesOf(entry,[0,0,0]),...(l.dress??[]).filter(d=>!d.ring).flatMap(d=>boxesOf(entries.get(d.model),d.offset)),...solidBoxes(l.solid)];
  return {name:l.name,model:l.model,x,y,z,yaw,files:filesOf(entry),dress,hides:l.hides??[],building:l.replaces?.[0]??null,deck:l.deckSize?{ring:deckRing(l.deckSize,at),across:turned(yaw,1,0)}:null,
    far:Math.max(LANDMARK_FAR_M,LANDMARK_FAR_HEIGHTS*(entry.box?.[2]??0))*s,solids:boxes.map(b=>boxSolid(b,at,y,s))};
}

function turned(yaw,x,z){
  return [x*Math.cos(yaw)+z*Math.sin(yaw),-x*Math.sin(yaw)+z*Math.cos(yaw)];
}

function filesOf(entry){
  return {near:entry.file,far:entry.far?.file??null};
}

function boxesOf(entry,[ox,oy,oz]){
  return (entry.collision?.boxes??[]).map(([cx,cy,cz,w,h,d])=>[cx+ox,cy+oy,cz+oz,w,h,d]);
}

function solidBoxes(solid){
  if(!solid)return [];
  const [w,d,h]=solid.size;
  return [[0,h/2,0,w,h,d]];
}

function deckRing([w,d],at){
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,k])=>{const [px,,pz]=at([i*w/2,0,k*d/2]);return [px,pz];});
}

function boxSolid([cx,cy,cz,w,h,d],at,y,s){
  const ring=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,k])=>{const [px,,pz]=at([cx+i*w/2,0,cz+k*d/2]);return [px,pz];});
  return {rings:[ring],h:y+(cy+h/2)*s,mh:y+(cy-h/2)*s};
}
