export const landmarkFrame=Object.freeze({
  units:"metres",
  at:"origin latitude and longitude, WGS84",
  yaw:"degrees counter-clockwise seen from above, model +Z (Three.js) points south at yaw 0",
  offset:"Three.js model axes: x east, y up, z south",
  replaces:"OpenStreetMap ids of mapped outlines, parts and areas the model stands in for",
  solid:"collision size [x, z, y] in metres around the origin, for dressing models that carry no collision boxes"
});

export const landmarkSets=Object.freeze({
  "chicago-downtown":Object.freeze({
    credit:"Landmark models built from OpenStreetMap footprints, © OpenStreetMap contributors, ODbL 1.0",
    placements:Object.freeze([
      {name:"Willis Tower",aliases:["Sears Tower"],model:"chicago_willis_tower",at:[41.878884,-87.635901],yaw:1.1,
        replaces:["w380868216"],reference:[41.878702,-87.635993],source:"way 380868216"},
      {name:"Cloud Gate",aliases:["The Bean"],model:"chicago_cloud_gate",at:[41.882686,-87.623331],yaw:0,
        replaces:["w137060274"],reference:[41.882686,-87.623331],source:"way 137060274, plaza way 210671718"},
      {name:"Marina City west tower",aliases:["Marina City"],model:"chicago_marina_city_tower",at:[41.88796,-87.629135],yaw:0,
        replaces:["w1177923716"],reference:[41.88796,-87.629135],source:"way 1177923716"},
      {name:"Marina City east tower",model:"chicago_marina_city_tower",at:[41.88821,-87.628469],yaw:0,
        replaces:["w284822929"],reference:[41.88821,-87.628469],source:"way 284822929"},
      {name:"875 North Michigan Avenue",aliases:["John Hancock Center","Hancock Center","Hancock"],model:"chicago_hancock_center",at:[41.898817,-87.62309],yaw:1,
        replaces:["w31064573"],reference:[41.898806,-87.623051],source:"way 31064573"},
      {name:"Aon Center",model:"chicago_aon_center",at:[41.885282,-87.621548],yaw:.95,
        replaces:["w64388609"],reference:[41.885273,-87.621586],source:"way 64388609"},
      {name:"Two Prudential Plaza",model:"chicago_two_prudential",at:[41.885418,-87.62272],yaw:1.1,
        replaces:["w64388666"],reference:[41.88537,-87.622745],source:"way 64388666"},
      {name:"Crain Communications Building",model:"chicago_crain_building",at:[41.884827,-87.624971],yaw:0,
        replaces:["w210671717"],reference:[41.884805,-87.624927],source:"way 210671717"},
      {name:"Trump International Hotel and Tower",aliases:["Trump Tower"],model:"chicago_trump_tower",at:[41.888873,-87.626457],yaw:0,
        replaces:["w64594680"],reference:[41.888853,-87.626493],source:"way 64594680"},
      {name:"St. Regis Chicago",model:"chicago_st_regis",at:[41.887231,-87.617258],yaw:0,
        replaces:["w464802811"],reference:[41.887233,-87.617353],source:"way 464802811"},
      {name:"Wrigley Building",model:"chicago_wrigley_building",at:[41.889661,-87.624796],yaw:0,
        replaces:["r17460539","w686197576"],reference:[41.8895,-87.6245],source:"relation 17460539, way 686197576"},
      {name:"Tribune Tower",model:"chicago_tribune_tower",at:[41.890383,-87.623697],yaw:0,
        replaces:["w150407241"],reference:[41.89047,-87.62359],source:"way 150407241"},
      {name:"Chicago Board of Trade Building",model:"chicago_board_of_trade",at:[41.877505,-87.632271],yaw:0,
        replaces:["w28951633"],reference:[41.877322,-87.631974],source:"way 28951633"},
      {name:"DuSable Bridge",model:"chicago_bascule_bridge",at:[41.888864,-87.624388],yaw:-9.9,deck:8.6,
        replaces:[],reference:[41.8885,-87.6244],source:"ways 548266139, 751165455, 509026425, 751165467",
        dress:[{model:"chicago_bascule_leaf_south",offset:[0,1.6,39.3]},{model:"chicago_bascule_leaf_north",offset:[0,1.6,-39.3]}]},
      {name:"Jay Pritzker Pavilion",model:"chicago_pritzker_pavilion",at:[41.883413,-87.621897],yaw:.8,
        replaces:["w126978545","w764598205"],reference:[41.8834,-87.6218],source:"way 126978545, way 764598205"},
      {name:"Pritzker Pavilion trellis",model:"chicago_pritzker_trellis",at:[41.88261,-87.621884],yaw:0,
        replaces:[],reference:[41.8834,-87.6218],source:"ways 764598247 to 764598267, 764598269"},
      {name:"Crown Fountain north tower",model:"chicago_crown_fountain_tower",at:[41.881716,-87.62376],yaw:0,
        replaces:["w126945440"],reference:[41.881716,-87.62376],source:"way 126945440"},
      {name:"Crown Fountain south tower",model:"chicago_crown_fountain_tower",at:[41.881262,-87.623742],yaw:180,
        replaces:["w126945441"],reference:[41.881262,-87.623742],source:"way 126945441"},
      {name:"Buckingham Fountain",model:"chicago_buckingham_fountain",at:[41.875812,-87.618965],yaw:0,
        replaces:["w561821879"],reference:[41.875802,-87.618977],source:"way 561821879",
        dress:[{model:"chicago_buckingham_jets",offset:[0,0,0]}]},
      {name:"Navy Pier",model:"chicago_navy_pier_headhouse",at:[41.891682,-87.609285],yaw:0,
        replaces:["w752899916","w752901098","w752901099"],reference:[41.8917,-87.6094],source:"way 752899916, parts 752901098 and 752901099"},
      {name:"Centennial Wheel",model:"chicago_centennial_wheel_stand",at:[41.891689,-87.607476],yaw:1.2,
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
