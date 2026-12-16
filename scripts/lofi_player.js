// @ts-check
// Audio has its own clock and stays alive when the simulation changes sites.
const preference="minimac.music.volume";
const controls=document.getElementById("music");
const toggle=document.getElementById("musicToggle");
const slider=document.getElementById("musicVolume");
if(controls&&toggle instanceof HTMLButtonElement&&slider instanceof HTMLInputElement&&
   typeof AudioContext==="function"&&typeof Worker==="function"){
  attachPlayer(controls,toggle,slider);
}

/** @param {HTMLElement} panel @param {HTMLButtonElement} button @param {HTMLInputElement} volume */
function attachPlayer(panel,button,volume){
  /** @type {AudioContext | null} */
  let context=null;
  /** @type {GainNode | null} */
  let output=null;
  /** @type {Worker | null} */
  let worker=null;
  let enabled=false,ready=false,suspendTimer=0;
  try{
    const saved=localStorage.getItem(preference);
    if(saved&&/^([0-9]{1,2}|100)$/.test(saved))volume.value=saved;
  }catch{ /* Storage is optional. */ }

  function show(failed=false){
    const loading=enabled&&!ready;
    panel.dataset.state=failed?"error":loading?"loading":enabled?"playing":"off";
    button.setAttribute("aria-pressed",String(enabled));
    button.setAttribute("aria-busy",String(loading));
    button.title=failed?"Music unavailable · Retry":loading?"Preparing Lake Street · Cancel":
      (enabled?"Pause":"Play")+" Lake Street · Lo-fi";
  }
  function fade(){
    volume.style.setProperty("--level",volume.value+"%");
    if(!context||!output)return;
    const gain=enabled&&ready?(volume.valueAsNumber/100)**2:0;
    output.gain.setTargetAtTime(gain,context.currentTime,.025);
  }
  function reset(failed=false){
    window.clearTimeout(suspendTimer);
    worker?.terminate();
    worker=null;
    void context?.close().catch(()=>{});
    context=null;output=null;enabled=false;ready=false;
    show(failed);
  }
  function prepare(){
    const audio=new AudioContext({latencyHint:"playback"});
    context=audio;
    const bus=audio.createGain();
    output=bus;
    bus.gain.value=0;
    bus.connect(audio.destination);
    const render=new Worker(new URL("./lofi_worker.js",import.meta.url),{type:"module"});
    worker=render;
    /** @type {AudioBufferSourceNode | null} */
    let intro=null;
    let downbeat=0;
    render.onerror=render.onmessageerror=()=>{if(worker===render)reset(true);};
    /** @param {MessageEvent<ReturnType<typeof import("./lofi_score.js").renderScore>>} event */
    render.onmessage=({data})=>{
      if(worker!==render)return;
      try{
        const buffer=audio.createBuffer(2,data.left.length,data.sampleRate);
        buffer.getChannelData(0).set(data.left);
        buffer.getChannelData(1).set(data.right);
        const source=audio.createBufferSource();
        source.buffer=buffer;source.loop=true;source.connect(bus);
        if(data.opening){
          intro=source;
          downbeat=audio.currentTime+.04;
          source.start(downbeat);
          ready=true;fade();show();
        }else if(intro?.buffer){
          // Schedule both sides of the handoff on the audio clock. On slower
          // machines the piano vamp can repeat until the mix is ready.
          const barPair=intro.buffer.duration;
          const repeats=Math.max(1,Math.ceil((audio.currentTime+.10-downbeat)/barPair));
          const join=downbeat+repeats*barPair;
          intro.stop(join);
          source.start(join,barPair);
          render.terminate();worker=null;
        }
      }catch{reset(true);}
    };
  }
  button.addEventListener("click",()=>{
    enabled=!enabled;
    window.clearTimeout(suspendTimer);
    try{
      if(!context)prepare();
      const audio=context;
      if(!audio)return;
      if(enabled){
        void audio.resume().catch(()=>{if(context===audio)reset(true);});
      }else{
        // Let the gain ramp reach silence before freezing the playhead.
        suspendTimer=window.setTimeout(()=>{
          if(!enabled&&context===audio)void audio.suspend().catch(()=>{});
        },180);
      }
      fade();show();
    }catch{reset(true);}
  });
  volume.addEventListener("input",()=>{
    fade();
    try{localStorage.setItem(preference,volume.value);}catch{ /* Session-only volume. */ }
  });
  window.addEventListener("pagehide",()=>reset());
  show();fade();panel.hidden=false;
}
