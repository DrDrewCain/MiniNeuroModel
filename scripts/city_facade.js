import {skyUniforms,SKY_COLOURS} from "./sky.js";

export const STYLE_COLOURS=Object.freeze({
  plaster:[0xd6cebd,0xcfc5b1,0xe0d8c6,0xc2b9a6,0xb8b0a1,0xd9cbb0],
  brick:[0x8e4f3c,0x9a5b45,0xa3644a,0x7d4535,0xab7458,0x86523f,0x95604c],
  stone:[0xc4b596,0xb9ac92,0xcec2a5,0xa99d87,0xd4cab2,0xbfae8c],
  concrete:[0xa6a39b,0x9b9991,0xb4b1a9,0x8f8d86,0xaaa49a],
  glass:[0x5f7584,0x4b5a66,0x6d8595,0x3f4c57,0x768c99,0x56697a],
  metal:[0x8f9ca5,0x9ca4a9,0x737e85,0xa9b0b4,0x7d878d]
});

const FAR_GLOW=.3,GLASS_GLOW=.6;
const glslColour=rgb=>"vec3("+rgb.map(v=>v.toFixed(3)).join(",")+")";

const FACADE_FUNCTIONS=`
float cityHash(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453);}
float cityHash2(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float cityNoise(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);
  return mix(mix(cityHash2(i),cityHash2(i+vec2(1.,0.)),u.x),mix(cityHash2(i+vec2(0.,1.)),cityHash2(i+vec2(1.,1.)),u.x),u.y);}
float cityBand(float x,float a,float b,float aa){return smoothstep(a-aa,a+aa,x)-smoothstep(b-aa,b+aa,x);}
float cityJoint(float edge,float width,float aa){return 1.-smoothstep(width,width+aa,edge);}
vec3 citySlot(sampler2D map,float on,vec2 at){
  if(on<.5)return vec3(1.);
  return texture(map,at).rgb/max(textureLod(map,vec2(.5),12.).rgb,vec3(.04));
}
`;

const FACADE_VERTEX=`
  #include <begin_vertex>
  cityFacade=facade;
  cityFacadeUv=uv;
  cityFacadeNormal=normal;
  cityFacadeTop=facadeTop;
  cityFacadePoint=(modelMatrix*vec4(transformed,1.)).xyz;
`;

const FACADE_LAYOUT=`
  float cityWall=1.-step(.5,abs(cityFacadeNormal.y));
  float cityRoof=step(.5,cityFacadeNormal.y);
  float cityCode=floor(cityFacade.w+.0001);
  float cityStyle=floor(cityCode*.5+.0001);
  float cityShop=cityCode-2.*cityStyle;
  float citySeed=fract(cityFacade.w);
  float cityGlazing=cityFacade.z;
  float cityCurtain=step(3.5,cityStyle)*step(cityStyle,4.5);
  float cityMasonry=step(.5,cityStyle)*step(cityStyle,2.5);
  vec2 cityP=cityFacadeUv;
  vec2 citySize=vec2(cityFacade.y,cityFacade.x);
  vec2 cityCell=cityP/citySize;
  vec2 cityId=floor(cityCell);
  vec2 citySpan=fwidth(cityCell);
  vec2 citySharp=1.-smoothstep(vec2(.22),vec2(.5),citySpan);
  float cityDetail=citySharp.x*citySharp.y;
  vec2 cityMs=fwidth(cityP)+1e-5;
  float cityPx=max(cityMs.x,cityMs.y);
  float cityNear=1.-smoothstep(.025,.07,cityPx);
  float cityMid=1.-smoothstep(.07,.25,cityPx);
  float cityRoll=cityHash(vec3(cityId,citySeed*97.));
  float cityFirst=1.-step(1.,cityCell.y);
  float cityGroundFloor=cityShop*cityFirst;
  float cityDoor=(1.-cityShop)*cityFirst*step(cityHash(vec3(cityId.x,7.,citySeed*31.)),.09)*step(2.6,cityFacade.x)*step(.01,cityGlazing);
  vec2 cityHalf=mix(vec2(.5*cityGlazing,.2+.2*cityGlazing),vec2(.47,.36),cityCurtain);
  cityHalf=mix(cityHalf,vec2(.46,.4),cityGroundFloor);
  vec2 cityCentre=vec2(.5,mix(.56,.46,cityGroundFloor));
  vec2 cityHalfM=cityHalf*citySize;
  vec2 cityLocal=(fract(cityCell)-cityCentre)*citySize;
  cityHalfM=mix(cityHalfM,vec2(min(.6,.4*citySize.x),1.15),cityDoor);
  cityLocal=mix(cityLocal,vec2((fract(cityCell.x)-.5)*citySize.x,fract(cityCell.y)*citySize.y-1.15),cityDoor);
  vec2 cityAa=cityMs*.75+.002;
  vec2 cityInside=1.-smoothstep(-cityAa,cityAa,abs(cityLocal)-cityHalfM);
  vec2 cityOpenV=mix(2.*cityHalf,cityInside,citySharp);
  float cityWindow=cityWall*step(.01,cityGlazing)*cityOpenV.x*cityOpenV.y;
`;

const FACADE_DEPTH=`
  vec3 cityN=normalize(cityFacadeNormal);
  vec3 cityU=vec3(cityN.z,0.,-cityN.x);
  vec3 cityView=normalize(cityFacadePoint-cameraPosition);
  float cityFacing=max(-dot(cityView,cityN),.1);
  vec2 cityRay=vec2(dot(cityView,cityU),cityView.y)/cityFacing;
  float cityDepth=mix(mix(.2,.08,cityCurtain),.3,max(cityGroundFloor,cityDoor))*cityMid;
  vec2 cityGlass=cityLocal+cityRay*cityDepth;
  vec2 citySide=step(0.,cityRay)*2.-1.;
  vec2 cityExit=(cityHalfM-cityLocal*citySide)/max(abs(cityRay)*cityDepth,vec2(1e-4));
  float cityReveal=(1.-smoothstep(.96,1.,min(cityExit.x,cityExit.y)))*cityMid;
  float cityRevealTop=step(cityExit.y,cityExit.x);
  float cityRevealShade=mix(.66,mix(1.04,.45,step(0.,citySide.y)),cityRevealTop);
`;

const FACADE_SURFACE=`
  float cityTone=1.;
  float cityFine=1.-smoothstep(.012,.035,cityPx);
  if(cityStyle>.5&&cityStyle<1.5){
    vec2 cityB=cityP/vec2(.225,.075);
    cityB.x+=.5*mod(floor(cityB.y),2.);
    vec2 cityBe=.5-abs(fract(cityB)-.5),cityBa=fwidth(cityB);
    float cityMortar=max(cityJoint(cityBe.y,.07,cityBa.y),cityJoint(cityBe.x,.022,cityBa.x));
    cityTone*=mix(1.,(1.+.18*(cityHash(vec3(floor(cityB),citySeed*13.))-.5))*mix(1.,1.32,cityMortar),cityFine);
  }else if(cityStyle<2.5){
    vec2 cityS=cityP/vec2(.9,.45);
    cityS.x+=.37*mod(floor(cityS.y),2.);
    vec2 citySe=.5-abs(fract(cityS)-.5),citySa=fwidth(cityS);
    float cityStoneJoint=max(cityJoint(citySe.y,.02,citySa.y),cityJoint(citySe.x,.01,citySa.x));
    cityTone*=mix(1.,(1.+.1*(cityHash(vec3(floor(cityS),citySeed*5.))-.5))*(1.-.24*cityStoneJoint),1.-smoothstep(.02,.06,cityPx));
  }else if(cityStyle<3.5){
    vec2 cityC=cityP/vec2(citySize.x*2.,citySize.y);
    vec2 cityCe=.5-abs(fract(cityC)-.5),cityCa=fwidth(cityC);
    float cityPanel=max(cityJoint(cityCe.y,.006,cityCa.y),cityJoint(cityCe.x,.004,cityCa.x));
    cityTone*=mix(1.,(.94+.12*cityNoise(cityP*.8))*(1.-.2*cityPanel),1.-smoothstep(.03,.1,cityPx));
  }else if(cityStyle>4.5){
    float citySeamEdge=.5-abs(fract(cityP.x/.6)-.5);
    cityTone*=mix(1.,1.-.22*cityJoint(citySeamEdge,.02,fwidth(cityP.x/.6)),1.-smoothstep(.02,.07,cityPx));
  }else if(cityStyle<.5){
    cityTone*=mix(1.,.95+.1*cityNoise(cityP*1.3),1.-smoothstep(.03,.12,cityPx));
  }
  float cityAged=1.-cityCurtain;
  cityTone*=1.-.12*cityAged*smoothstep(.55,.92,cityNoise(vec2(cityP.x*2.7+citySeed*31.,cityP.y*.12)))*cityMid;
  cityTone*=1.-.16*(1.-smoothstep(0.,1.4,cityP.y))*cityWall;
  float cityBelowTop=cityFacadeTop-cityP.y;
  float cityTall=step(6.,cityFacadeTop)*cityWall*cityMid;
  float cityCap=cityBand(cityBelowTop,0.,.3,cityMs.y),cityUnderCap=cityBand(cityBelowTop,.3,.48,cityMs.y),cityFrieze=cityBand(cityBelowTop,.48,.95,cityMs.y);
  cityTone*=1.+cityTall*cityAged*(.18*cityCap-.36*cityUnderCap-.06*cityFrieze);
  float cityCrown=cityTall*cityCurtain*cityBand(cityBelowTop,0.,1.1,cityMs.y);
  float cityPlinth=cityWall*cityBand(cityP.y,-1.,.55,cityMs.y)*(1.-cityGroundFloor);
  cityTone*=1.-.2*cityPlinth;
  float cityPunched=cityWall*step(.01,cityGlazing)*cityAged*(1.-cityGroundFloor)*(1.-cityDoor)*cityNear;
  float cityUnder=-cityLocal.y-cityHalfM.y,cityOver=cityLocal.y-cityHalfM.y,cityAcross=abs(cityLocal.x)-cityHalfM.x;
  float cityLedge=1.-smoothstep(.06,.06+cityAa.x,cityAcross);
  float citySill=cityPunched*cityLedge*cityBand(cityUnder,0.,.07,cityAa.y);
  float citySillShadow=cityPunched*cityLedge*cityBand(cityUnder,.07,.14,cityAa.y);
  float cityLintel=cityPunched*cityMasonry*(1.-smoothstep(.1,.1+cityAa.x,cityAcross))*cityBand(cityOver,0.,.17,cityAa.y);
  cityTone*=1.+.24*citySill-.28*citySillShadow+.1*cityLintel;
  float cityFascia=cityWall*cityGroundFloor*cityBand(cityLocal.y-cityHalfM.y,.05,.45,cityAa.y)*(1.-smoothstep(0.,cityAa.x,cityAcross-.02))*cityMid;
  vec3 citySign=vec3(.08,.1,.12);
  float citySignPick=cityHash(vec3(cityId.x,3.,citySeed*17.));
  citySign=citySignPick<.2?vec3(.42,.08,.07):citySignPick<.4?vec3(.06,.18,.12):citySignPick<.6?vec3(.07,.1,.22):citySignPick<.8?vec3(.12,.11,.1):vec3(.55,.42,.18);
  cityTone=mix(1.,cityTone,cityWall);
`;

const FACADE_OPENING=`
  vec2 cityGa=fwidth(cityGlass)+.002;
  vec2 cityToEdge=cityHalfM-abs(cityGlass);
  float cityFrameW=mix(mix(.06,.035,cityCurtain),.05,max(cityGroundFloor,cityDoor));
  float cityFrame=cityJoint(min(cityToEdge.x,cityToEdge.y),cityFrameW,max(cityGa.x,cityGa.y))*cityMid;
  float cityPlain=(1.-cityCurtain)*(1.-cityGroundFloor)*(1.-cityDoor);
  float cityBars=cityPlain*step(.45,cityHalfM.x)*cityJoint(abs(cityGlass.x),.025,cityGa.x);
  cityBars=max(cityBars,cityPlain*cityJoint(abs(cityGlass.y-cityHalfM.y*.38),.025,cityGa.y));
  cityBars=max(cityBars,cityGroundFloor*cityJoint(abs(fract(cityGlass.x/1.3+.5)-.5)*1.3,.03,cityGa.x));
  cityBars*=cityNear;
  vec3 cityR=reflect(cityView,cityN);
  float cityUp=clamp(cityR.y,0.,1.);
  vec3 citySkyTone=mix(mix(${glslColour(SKY_COLOURS.horizonDay)},${glslColour(SKY_COLOURS.zenithDay)},cityUp),
    mix(${glslColour(SKY_COLOURS.horizonOvercast)},${glslColour(SKY_COLOURS.zenithOvercast)},cityUp),skyCloud);
  citySkyTone=mix(citySkyTone,mix(${glslColour(SKY_COLOURS.horizonNight)},${glslColour(SKY_COLOURS.zenithNight)},cityUp),skyNight);
  float cityAzimuth=atan(cityR.x,cityR.z);
  float citySkyline=.04+.34*cityNoise(vec2(cityAzimuth*6.+citySeed*17.,citySeed*3.))*cityNoise(vec2(cityAzimuth*2.3,citySeed*7.));
  float cityBuilt=1.-smoothstep(citySkyline-.015,citySkyline+.015,cityR.y);
  vec3 cityOpposite=mix(vec3(.16,.155,.15),vec3(.3,.29,.27),cityNoise(vec2(cityAzimuth*36.,floor(cityR.y*24.))))*(1.-.85*skyNight);
  vec3 cityReflected=mix(citySkyTone,cityOpposite,cityBuilt);
  float cityFresnel=.04+.96*pow(1.-cityFacing,5.);
  float cityMirror=clamp(mix(mix(.3,.6,cityCurtain),.16,cityGroundFloor)+cityFresnel,0.,1.);
  float cityBlindDrop=cityHalfM.y*2.*(.2+.6*fract(cityRoll*7.31));
  float cityBlind=cityPlain*cityDetail*step(.58,cityRoll)*step(cityHalfM.y-cityBlindDrop,cityGlass.y);
  vec3 cityRoom=mix(vec3(.03,.035,.04),vec3(.09,.085,.08),mix(.45,cityRoll,cityDetail))*(1.-.35*cityCurtain);
  vec3 cityPane=mix(cityRoom,mix(vec3(.56,.53,.48),vec3(.42,.44,.46),step(.8,cityRoll)),cityBlind);
  vec3 cityGlassTint=mix(vec3(1.),vec3(.86,.94,1.),cityCurtain*step(.5,fract(citySeed*5.3)))*(.9+.2*fract(cityRoll*3.7));
  vec3 cityGlassGlow=cityReflected*cityMirror*cityGlassTint*(1.-.6*cityBlind);
  cityPane*=mix(vec3(1.),citySlot(cityGlassMap,cityGlassOn,cityP/cityGlassMetres),cityCurtain);
  cityGlassGlow*=mix(vec3(1.),citySlot(cityGlassMap,cityGlassOn,cityP/cityGlassMetres),cityCurtain);
  float cityWoodDoor=cityDoor*step(.5,fract(citySeed*11.));
  cityPane=mix(cityPane,vec3(.2,.13,.08),cityWoodDoor);
  vec3 cityFrameTone=mix(vec3(mix(.14,.78,step(.5,fract(citySeed*7.)))),vec3(.3,.31,.33),cityCurtain);
  cityFrameTone=mix(cityFrameTone,vec3(.1),max(cityGroundFloor,cityDoor));
  float cityMullion=max(cityFrame,cityBars);
  float cityPaneMask=cityWindow*(1.-cityReveal)*(1.-cityMullion);
`;

const FACADE_COLOUR=`
  #include <color_fragment>
  ${FACADE_LAYOUT}
  ${FACADE_DEPTH}
  ${FACADE_SURFACE}
  ${FACADE_OPENING}
  vec3 cityWallSlot=cityStyle<.5?citySlot(cityPlasterMap,cityPlasterOn,cityP/cityPlasterMetres):
    cityStyle<1.5?citySlot(cityBrickMap,cityBrickOn,cityP/cityBrickMetres):
    cityStyle<2.5?citySlot(cityMasonryMap,cityMasonryOn,cityP/cityMasonryMetres):
    cityStyle<3.5?citySlot(cityConcreteMap,cityConcreteOn,cityP/cityConcreteMetres):
    cityStyle>4.5?citySlot(cityMetalMap,cityMetalOn,cityP/cityMetalMetres):vec3(1.);
  vec3 cityBase=diffuseColor.rgb*mix(vec3(1.),cityWallSlot,cityWall);
  vec3 cityWallTone=mix(cityBase*cityTone,vec3(.36,.38,.4),cityCrown);
  cityWallTone=mix(cityWallTone,citySign,cityFascia);
  vec3 cityOpening=mix(cityPane,cityFrameTone,cityMullion);
  cityOpening=mix(cityOpening,cityBase*cityRevealShade*.9,cityReveal);
  diffuseColor.rgb=mix(cityWallTone,cityOpening,cityWindow);
  vec2 cityRoofM=cityFacadePoint.xz*CITY_METRES;
  float cityRoofPx=max(fwidth(cityRoofM).x,fwidth(cityRoofM).y);
  float cityRoofSeam=cityJoint(.5-abs(fract(cityRoofM.x)-.5),.02,fwidth(cityRoofM.x));
  float cityRoofTone=(.92+.14*cityNoise(cityRoofM*.35))*(1.-.12*cityRoofSeam*(1.-smoothstep(.03,.1,cityRoofPx)))
    *(1.+.06*(cityNoise(cityRoofM*3.)-.5)*(1.-smoothstep(.02,.08,cityRoofPx)));
  diffuseColor.rgb*=mix(vec3(1.),cityRoofTone*citySlot(cityRoofMap,cityRoofOn,cityRoofM/cityRoofMetres),cityRoof);
`;

const FACADE_LIGHT=`
  #include <emissivemap_fragment>
  float cityOn=smoothstep(0.,.35,skyNight);
  float cityShare=skyNight*(.2+.55*fract(citySeed*7.31));
  float cityFlick=cityHash(vec3(cityId,floor(cityTime/43.+cityRoll*11.)+citySeed*13.));
  float cityLit=max(mix(cityShare*FAR_GLOW,step(cityFlick,cityShare),cityDetail),cityGroundFloor*.9)*cityOn*(1.-cityWoodDoor);
  vec3 cityLamp=cityRoll<.5?${glslColour(SKY_COLOURS.windowWarm)}:cityRoll<.84?${glslColour(SKY_COLOURS.windowOffice)}:${glslColour(SKY_COLOURS.windowCool)};
  cityLamp=mix(${glslColour(SKY_COLOURS.windowOffice)},cityLamp,cityDetail);
  totalEmissiveRadiance+=cityLamp*cityLit*cityPaneMask*(.8+.4*cityRoll*cityDetail);
  totalEmissiveRadiance+=citySign*2.2*cityFascia*cityOn;
  totalEmissiveRadiance+=cityGlassGlow*cityPaneMask*GLASS_GLOW*(1.-cityWoodDoor);
`;

const FACADE_ROUGHNESS=`
  #include <roughnessmap_fragment>
  roughnessFactor=mix(roughnessFactor,.16,cityPaneMask);
  roughnessFactor=mix(roughnessFactor,.45,step(4.5,cityStyle)*cityWall*(1.-cityWindow));
`;

const SLOT_UNIFORM={brick:"Brick",plaster:"Plaster",concrete:"Concrete",metal:"Metal",facade_masonry:"Masonry",facade_glass:"Glass",roofing:"Roof"};

function slotUniforms(blank){
  return Object.fromEntries(Object.values(SLOT_UNIFORM).flatMap(name=>[["city"+name+"Map",{value:blank}],["city"+name+"On",{value:0}],["city"+name+"Metres",{value:1}]]));
}

const SLOT_DECLARATIONS=Object.values(SLOT_UNIFORM).map(name=>`uniform sampler2D city${name}Map;\nuniform float city${name}On;\nuniform float city${name}Metres;\n`).join("");

export function facadeMaterial(T,clock,scale,blank){
  const material=new T.MeshStandardMaterial({vertexColors:true,roughness:.84,metalness:.04});
  const uniforms={skyNight:skyUniforms.skyNight,skyCloud:skyUniforms.skyCloud,cityTime:clock,...slotUniforms(blank)};
  material.customProgramCacheKey=()=>"city-facade-v2";
  material.onBeforeCompile=program=>{
    Object.assign(program.uniforms,uniforms);
    const varyings="varying vec4 cityFacade;\nvarying vec2 cityFacadeUv;\nvarying vec3 cityFacadeNormal;\nvarying float cityFacadeTop;\nvarying vec3 cityFacadePoint;\n";
    program.vertexShader="attribute vec4 facade;\nattribute float facadeTop;\n"+varyings+program.vertexShader.replace("#include <begin_vertex>",FACADE_VERTEX);
    program.fragmentShader="#define FAR_GLOW "+FAR_GLOW.toFixed(2)+"\n#define GLASS_GLOW "+GLASS_GLOW.toFixed(2)+"\n#define CITY_METRES "+(1/scale).toFixed(4)+"\nuniform float skyNight;\nuniform float skyCloud;\nuniform float cityTime;\n"+
      SLOT_DECLARATIONS+varyings+FACADE_FUNCTIONS+
      program.fragmentShader.replace("#include <color_fragment>",FACADE_COLOUR)
        .replace("#include <roughnessmap_fragment>",FACADE_ROUGHNESS)
        .replace("#include <emissivemap_fragment>",FACADE_LIGHT);
  };
  material.userData.useSlots=slots=>{
    for(const [slot,name] of Object.entries(SLOT_UNIFORM)){
      const found=slots[slot];
      uniforms["city"+name+"Map"].value=found?.colour??blank;
      uniforms["city"+name+"On"].value=found?1:0;
      uniforms["city"+name+"Metres"].value=found?.metres??1;
    }
  };
  return material;
}
