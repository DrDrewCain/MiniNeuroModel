import {actorMaterial} from "./field_detail.js";

const DEG=Math.PI/180,SWING=Object.freeze([270,160]),LIFT=Object.freeze([.02,10,80]),NEAR_M=40,EASE_S=.25;

export const PEOPLE_PARTS=Object.freeze(["body","arm_l","arm_r","thigh_l","thigh_r","shin_l","shin_r","foot_l","foot_r"]);

export const PEOPLE_KINDS=Object.freeze([
  Object.freeze({model:"person_commuter",A:20,K:62,B:16,hip:.954,Lt:.441,Ls:.4374,a:.0756,heel:-.072,toe:.218,D:.053,stride:1.2,pace:1,walk:Object.freeze([.837,1.44,.172])}),
  Object.freeze({model:"person_student",A:22,K:64,B:18,hip:.8904,Lt:.4116,Ls:.4082,a:.0706,heel:-.067,toe:.203,D:.06,stride:1.23,pace:1.08,walk:Object.freeze([.781,1.344,.149])}),
  Object.freeze({model:"person_elder",A:15,K:55,B:12,hip:.9222,Lt:.4263,Ls:.4228,a:.0731,heel:-.07,toe:.211,D:.029,stride:.88,pace:.74,walk:Object.freeze([.809,1.392,.192])}),
  Object.freeze({model:"person_shopper",A:19,K:60,B:14,hip:.8586,Lt:.3969,Ls:.3937,a:.068,heel:-.065,toe:.196,D:.043,stride:1.03,pace:.9,walk:Object.freeze([.753,1.296,.158])})
]);

export const PEOPLE_CLOTHES=Object.freeze([0x2b3a55,0x5d6532,0x8e3b2f,0x3d3f42,0x7a6248,0x2f4a3a,0x5e2433,0x4a5d7a,0x9a7b3e,0x6e6a62]);

const turn=degrees=>(degrees%360+360)%360;
const bump=(degrees,start,width)=>{const u=turn(degrees-start)/width;return u<=1?Math.sin(Math.PI*u)**2:0;};
const clamp=v=>Math.max(-1,Math.min(1,v));

export function phaseOf(distance,person){
  const A=person.A*DEG,L=person.Lt+person.Ls,step=2*L*Math.sin(A),n=Math.floor(distance/step),s=distance-n*step;
  return Math.PI*(n+1)-Math.asin(clamp(Math.asin(clamp(Math.sin(A)-s/L))/A));
}

function sole(person,thigh,shin,roll,bob){
  const ankle=person.hip+bob-person.Lt*Math.cos(thigh)-person.Ls*Math.cos(thigh+shin);
  return Math.min(...[person.heel,person.toe].map(x=>ankle-x*Math.sin(roll)-person.a*Math.cos(roll)));
}

export function gait(phase,person,amount=1){
  const degrees=phase/DEG,out={thigh:[0,0],shin:[0,0],foot:[0,0],arm:[0,0],bob:0};
  const depth=(person.Lt+person.Ls)*(1-Math.cos(person.A*DEG));
  const [lift,start,width]=LIFT,bob=-depth*Math.sin(phase)**2+lift*bump(degrees%180,start,width);
  [degrees,degrees+180].forEach((own,k)=>{
    const thigh=person.A*Math.sin(own*DEG)*DEG,shin=-person.K*bump(own,...SWING)*DEG;
    const height=person.hip+bob-person.Lt*Math.cos(thigh)-person.Ls*Math.cos(thigh+shin);
    const trailing=turn(own)>180&&turn(own)<270&&height>person.a;
    const roll=trailing?Math.asin(Math.min(1,height/Math.hypot(person.toe,person.a)))-Math.atan2(person.a,person.toe):0;
    out.thigh[k]=thigh*amount;out.shin[k]=shin*amount;out.foot[k]=-(roll+thigh+shin)*amount;out.arm[k]=-person.B*Math.sin(own*DEG)*DEG*amount;
  });
  if(amount>=1){out.bob=bob;return out;}
  const low=Math.min(...[0,1].map(k=>sole(person,out.thigh[k],out.shin[k],-(out.thigh[k]+out.shin[k]+out.foot[k]),0)));
  out.bob=-low;
  return out;
}

const pivotOf=asset=>asset.source.pivot.split(",").map(Number);
const angleOf=(part,pose)=>{
  if(part==="body")return 0;
  const [limb,side]=part.split("_");
  return pose[limb==="arm"?"arm":limb][side==="l"?0:1];
};

function kindOf(T,{kit,assets,person,members,scale}){
  const names=PEOPLE_PARTS.map(part=>person.model+"_"+part);
  const whole=assets.get(person.model);
  const jointed=names.every(name=>assets.get(name)?.source?.pivot);
  const parts=jointed?names.map((name,i)=>{
    const asset=assets.get(name),parent=asset.source.parent,pivot=pivotOf(asset);
    const from=parent===person.model?[0,0,0]:pivotOf(assets.get(parent));
    return {part:PEOPLE_PARTS[i],parent:names.indexOf(parent),offset:pivot.map((v,k)=>v-from[k]),mesh:kit.batch(person.model+" "+PEOPLE_PARTS[i],name,members.length,actorMaterial(T))};
  }):null;
  const room=!jointed&&whole?kit.batch(person.model,person.model,members.length,actorMaterial(T,{walk:person.walk}),{stride:true}):null;
  const far=whole?kit.batch(person.model+" far",person.model,members.length,actorMaterial(T,{walk:person.walk}),{stride:true,far:true}):null;
  return {person,members,parts,room,far,scale,states:members.map(w=>({last:w.stride,amount:0}))};
}

export function peopleLayer(T,{kit,assets,walkers,scale=1,near=NEAR_M,kinds:rows=PEOPLE_KINDS,clothes=PEOPLE_CLOTHES}){
  const kinds=rows.map((person,k)=>kindOf(T,{kit,assets,person,members:walkers.filter(w=>(w.build??0)===k),scale})).filter(k=>k.members.length);
  const local=new T.Matrix4(),turn=new T.Matrix4(),place=new T.Matrix4(),worlds=PEOPLE_PARTS.map(()=>new T.Matrix4());
  const swing=(mesh,slot,phase,amount)=>{mesh.geometry.getAttribute("stride").array[slot]=Math.asin(amount*Math.sin(phase));};
  const whole=(mesh,slot,w,phase,amount)=>{
    kit.pose(mesh,slot,w.pose.x,0,w.pose.z,Math.cos(w.pose.yaw),-Math.sin(w.pose.yaw),scale);
    swing(mesh,slot,phase,amount);
    mesh.setColorAt(slot,kit.color);
  };
  const jointed=(kind,slot,w,phase,amount)=>{
    const pose=gait(phase,kind.person,amount);
    place.makeRotationY(-w.pose.yaw).scale({x:scale,y:scale,z:scale}).setPosition(w.pose.x,0,w.pose.z);
    kind.parts.forEach((p,i)=>{
      const lift=p.part==="body"?pose.bob:0;
      local.makeTranslation(p.offset[0],p.offset[1]+lift,p.offset[2]).multiply(turn.makeRotationZ(angleOf(p.part,pose)));
      worlds[i].multiplyMatrices(p.parent<0?place:worlds[p.parent],local);
      p.mesh.setMatrixAt(slot,worlds[i]);
      p.mesh.setColorAt(slot,kit.color);
    });
  };
  const finish=(mesh,count,stride)=>{
    if(!mesh)return;
    mesh.count=count;
    mesh.instanceMatrix.needsUpdate=true;
    if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;
    if(stride)mesh.geometry.getAttribute("stride").needsUpdate=true;
  };
  function draw(points,dt){
    const eye=points[0];
    for(const kind of kinds){
      let close=0,away=0;
      kind.members.forEach((w,j)=>{
        const state=kind.states[j],moved=w.stride!==state.last;
        state.last=w.stride;
        state.amount=Math.min(1,Math.max(0,state.amount+(moved?dt:-dt)/EASE_S));
        if(!w.way)return;
        const phase=phaseOf(w.stride/scale,kind.person);
        kit.color.setHex(clothes[w.paint%clothes.length]);
        const distant=!eye||Math.hypot(w.pose.x-eye.x,eye.y??0,w.pose.z-eye.z)>near*scale;
        if(distant&&kind.far){whole(kind.far,away++,w,phase,state.amount);return;}
        if(kind.parts){jointed(kind,close++,w,phase,state.amount);return;}
        if(kind.room){whole(kind.room,close++,w,phase,state.amount);return;}
        if(kind.far)whole(kind.far,away++,w,phase,state.amount);
      });
      for(const p of kind.parts??[])finish(p.mesh,close,false);
      finish(kind.room,kind.parts?0:close,true);
      finish(kind.far,away,true);
    }
  }
  return {draw,kinds};
}
