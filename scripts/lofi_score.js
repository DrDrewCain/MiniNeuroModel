// @ts-check
// Lake Street • 75 BPM, 40 bars. Times are beats within a bar, pitches are MIDI.
// Render once, off the simulation thread. Ring-buffer writes carry every release
// and delay across the downbeat, so Web Audio can loop at an exact sample frame.
export const sampleRate = 24000;
const beat = sampleRate * 60 / 75;
const songFrames = 40 * 4 * beat;
const tau = Math.PI * 2;
const { sin, exp, tanh } = Math;

// Root followed by the upper voicing. The bass plays the root independently.
const Gmaj9=[43,59,62,66,69], Fs7=[42,57,61,64,66], B7b9=[35,57,60,63,66];
const Em9=[40,55,59,62,66], A13sus=[33,55,59,62,66], A13=[33,55,59,61,66];
const Dmaj9=[38,54,57,61,64], CsHalf=[37,55,59,61,64], Fs7b9=[42,58,61,64,67];
const Bm9=[35,57,61,62,66], Am9=[33,55,59,60,64], D13=[38,54,59,60,64];
const Gm6=[43,58,62,64,69], Bm7=[35,57,59,62,66];
const main=[[Gmaj9],[Fs7,B7b9],[Em9],[A13sus,A13],[Dmaj9],[CsHalf,Fs7b9],[Bm9],[Am9,D13]];
const bridge=[[Gmaj9],[Gm6],[Fs7],[Bm7],[Em9],[Fs7b9],[Bm9],[Am9,D13]];

// Leave space between phrases. The second voice answers the first on the
// offbeat, then resolves through the minor subdominant on the middle eight.
const theme=[
  [[.54,74,.58],[1.32,73,.19],[1.59,71,1.22],[3.54,69,.34]],
  [[.05,66,1.4],[2.55,69,.42],[3.10,71,.58]],
  [[.04,67,1.67],[2.61,66,.34],[3.09,64,.75]],
  [[1.56,62,.37],[2.06,61,1.14]],
  [[.58,64,.43],[1.13,66,.31],[1.60,69,1.36],[3.59,73,.28]],
  [[.06,71,1.23],[2.56,70,.33],[3.06,66,.66]],
  [[.06,62,1.32],[1.61,61,.34],[2.07,59,1.14]],
  [[2.58,66,.3],[3.05,69,.61]]
];
const answer=[
  [[1.12,71,.35],[1.61,74,.88],[3.06,76,.56]],
  [[.04,74,1.42],[2.34,70,.43],[3.08,69,.74]],
  [[.06,68,.24],[.36,69,1.27],[2.58,66,.63]],
  [[.64,62,.52],[1.33,64,.22],[1.62,66,1.21]],
  [[.06,67,1.38],[2.59,71,1.01]],
  [[.06,70,.62],[1.10,67,.38],[1.58,66,1.43]],
  [[.59,64,.33],[1.10,62,.35],[1.59,61,.61],[2.64,59,.97]],
  [[1.14,60,.48],[2.06,59,1.27]]
];

/** @param {string} voice @param {number} midi */
function sample(voice,midi){
  const f=440*2**((midi-69)/12);
  const audio=new Float32Array(beat*5);
  const step=tau*f/sampleRate;
  for(let i=0;i<audio.length;i++){
    const t=i/sampleRate;
    const w=step*i+.046*sin(t*4.7)+.013*sin(t*26.3);
    if(voice==="keys"){
      const tine=sin(2.003*w)*exp(-t*5.3);
      audio[i]=(1-exp(-t*185))*exp(-t*1.33)*
        (.74*sin(w+.58*tine)+.26*sin(.9976*w)+.18*sin(2*w)+.13*tine);
    }else if(voice==="bass"){
      const p=step*i+.48*(1-exp(-t*34));
      audio[i]=(1-exp(-t*108))*exp(-t*1.01)*tanh(1.24*sin(p)+.37*sin(2*p)+.22*exp(-t*9)*sin(3*p));
    }else if(voice==="guitar"){
      const p=w+.21*sin(30*t)*Math.min(t,1);
      audio[i]=(1-exp(-t*210))*exp(-t*1.74)*
        (.8*sin(p)+.34*sin(2.001*p)+exp(-t*5)*(.31*sin(3.002*p)+.15*sin(4.01*p)));
    }else{
      audio[i]=(1-exp(-t*42))*exp(-t*1.58)*(sin(w)+.23*sin(3.989*w)*exp(-t*2.1));
    }
  }
  return audio;
}

/** @param {string} drum @param {()=>number} noise */
function percussion(drum,noise){
  const audio=new Float32Array(sampleRate*.48);
  let low=0,mid=0;
  for(let i=0;i<audio.length;i++){
    const t=i/sampleRate,white=noise();
    low+=.13*(white-low);
    mid+=.67*(white-mid);
    if(drum==="kick"){
      const p=tau*49*t+12*(1-exp(-t*46));
      audio[i]=tanh(1.45*sin(p)+.14*sin(2*p)+.23*white*exp(-t*180))*exp(-t*10);
    }else if(drum==="rim"){
      const slap=exp(-t*28)+(t>.013?.58*exp(-34*(t-.013)):0);
      audio[i]=(mid-low)*slap+.52*sin(tau*184*t)*exp(-t*27)+.25*sin(tau*332*t)*exp(-t*57);
    }else{
      const brush=drum==="brush";
      audio[i]=(white-mid+.17*(mid-low))*exp(-t*(brush?15:49))*(1-exp(-t*(brush?151:2000)));
    }
  }
  return audio;
}

// Render the opening separately for immediate playback while the worker
// finishes the whole track. Use the same tape phase and mastering gain.
export function renderScore(opening=false){
  const bars=opening?2:40,frames=bars*4*beat;
  let state=0x74c1a11;
  const random=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
  const noise=()=>2*random()-1;
  const left=new Float32Array(frames),right=new Float32Array(frames);
  const drums=new Float32Array(frames),duck=new Float32Array(frames);
  /** @type {Map<string,Float32Array>} */
  const samples=new Map();
  /**
   * @param {string} voice @param {number} pitch @param {number} at
   * @param {number} length @param {number} gain @param {number} pan
   */
  function play(voice,pitch,at,length,gain,pan){
    const key=voice+pitch;
    let sound=samples.get(key);
    if(!sound){
      sound=pitch?sample(voice,pitch):percussion(voice,noise);
      samples.set(key,sound);
    }
    const start=Math.round(at*beat)+frames;
    const gate=Math.floor(length*beat),release=pitch?Math.round(beat*(voice==="bass"?.09:.42)):0;
    const end=Math.min(sound.length,gate+release);
    const l=gain*Math.sqrt(1-pan),r=gain*Math.sqrt(1+pan);
    for(let i=0;i<end;i++){
      const n=(start+i)%frames;
      const v=sound[i]*(i<gate?1:((end-i)/release)**2);
      if(!pitch){
        drums[n]+=gain*v;
        if(voice==="kick")duck[n]=.19*(1-i/end)**3;
        continue;
      }
      left[n]+=l*v;right[n]+=r*v;
      if(voice==="guitar"||voice==="bell"){
        right[(n+beat*.75)%frames]+=v*gain*.23;
        left[(n+beat*1.5)%frames]+=v*gain*.12;
      }
    }
  }
  for(let bar=0;bar<bars;bar++){
    const section=Math.floor(bar/8),k=bar%8,at=bar*4;
    const chords=(section===2||section===4?bridge:main)[k];
    const sparse=bar<4||bar>=36||bar===23;
    for(const [j,[root,...tones]] of chords.entries()){
      const span=4/chords.length,t=at+j*span;
      tones.forEach((note,i)=>{
        const pan=(i-1.5)*.27;
        play("keys",note,t+.014*i+.006*noise(),span*.81,.126+noise()*.013,pan);
        if(!sparse&&span===4&&i>0)play("keys",note,t+2.57+i*.012,.55,.062,-pan);
      });
      if(bar>=2&&bar<39){
        play("bass",root,t+.028,span===4?1.6:1.32,.35,0);
        if(span===4){
          play("bass",root+(k===4?12:7),t+1.59,.32,.18,0);
          play("bass",root,t+2.11,1.03,.265,0);
        }
      }
    }
    if(bar===0||bar===32){
      play("bell",78,at+1.57,.85,.082,-.25);
      play("bell",76,at+2.56,.46,.063,-.24);
      play("bell",74,at+3.08,.79,.070,-.22);
    }
    const line=section===2||section===4?answer[k]:theme[k];
    if(section!==0||k===2||k===6){
      for(const [pos,note,duration] of line){
        if(section===4&&k>=4)continue;
        play(section===0||section===4?"bell":"guitar",note,at+pos+.009*noise(),duration,.164+noise()*.013,.12);
      }
    }
    if(section===3&&k%2===1){
      play("bell",chords[0][2]+12,at+1.67,.69,.087,-.42);
      play("bell",chords[0][3]+12,at+2.20,.87,.076,-.38);
    }
    if(bar>=2&&bar<39){
      if(!sparse){
        const kicks=[[0,1.57,2.55],[0,2.06,3.56],[0,.83,2.54],[0,1.58,2.32]][k%4];
        for(const p of kicks)play("kick",0,at+p,.6,p===0?.56:.405,0);
        if(k%2)play("rim",0,at+2.84,.6,.066,0);
      }
      for(const p of [1.04,3.05]){
        play("rim",0,at+p+.008*noise(),.6,sparse?.096:.210+noise()*.024,0);
        play("brush",0,at+p+.016,.6,.124,0);
      }
      for(let i=0;i<8;i++){
        if(sparse&&i%2===0)continue;
        const pos=at+i*.5+(i%2?.061:0)+.012*noise();
        play(i===7&&k%2?"brush":"hat",0,pos,.6,(i%2?.17:.122)+noise()*.031,0);
      }
    }
  }

  // Feed the room the end of the piece first so its tails wrap cleanly.
  // The unequal, damped delay lines give the keys a little width.
  const room=[887,1151,1459,1777].map(size=>new Float32Array(size));
  const damp=new Float32Array(room.length);
  for(let t=frames-sampleRate;t<2*frames;t++){
    const i=t%frames,send=(left[i]+right[i])*.5;
    for(let j=0;j<room.length;j++){
      const line=room[j],slot=t%line.length;
      damp[j]+=.46*(line[slot]-damp[j]);
      line[slot]=send+damp[j]*.57;
      if(t>=frames)(j%2?right:left)[i]+=damp[j]*.086;
    }
  }

  // Early reflections, kick ducking, and a slow shared tape drift.
  const mixL=new Float32Array(frames),mixR=new Float32Array(frames);
  let hiss=0,vinyl=0,warm=0;
  for(let i=0;i<frames;i++){
    const phase=tau*i/songFrames;
    const pos=i+frames+8*sin(phase*79)+.43*sin(phase*663);
    const head=Math.floor(pos),a=head%frames,b=(a+1)%frames,u=pos-head;
    const early=(i+frames-1211)%frames,late=(i+frames-1978)%frames;
    warm+=.66*(drums[i]-warm);
    hiss+=.48*(noise()-hiss);
    vinyl=.8*vinyl+(random()<.00012?noise()*.019:0);
    const bed=warm+.006*hiss+vinyl;
    mixL[i]=tanh(bed+(1-duck[i])*(left[a]*(1-u)+left[b]*u+.14*right[early]+.08*left[late]));
    mixR[i]=tanh(bed+(1-duck[i])*(right[a]*(1-u)+right[b]*u+.14*left[late]+.08*right[early]));
  }
  return {left:mixL,right:mixR,sampleRate,opening};
}
