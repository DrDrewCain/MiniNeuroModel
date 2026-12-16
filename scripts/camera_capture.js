// This screen belongs only to the separate local dataset harness.
const studio=node("div","");document.body.append(studio);
studio.style.cssText="position:fixed;inset:0;background:#0b1117;overflow:auto;padding:4vh 4vw;z-index:99";
studio.innerHTML='<div style="max-width:1180px;margin:auto"><div class="between"><h1>MiniMac &nbsp; / &nbsp; Camera training</h1><span class="badge" id="phase">Synthetic RGB-D</span></div><p id="sessionNote" style="color:#a6bfcc;margin:14px 0 22px">Separate geometry masks label the visible surfaces in each frame.</p><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:18px">'+["Front camera","Reference classes","MiniMac prediction"].map((caption,i)=>'<section><h2>'+caption+'</h2><canvas style="width:100%;margin-top:12px;background:#1f2f39;image-rendering:pixelated" id="example'+i+'" width=160 height=96></canvas></section>').join("")+'</div><div id="legend" class="row" style="gap:22px;margin:20px 0"></div><div class="between"><strong id="readProgress">Preparing scene list…</strong><button id="capture" class="primary">Capture dataset</button></div><div class="track"><div class="bar" style="background:#69f2c9" id="doneBar"></div></div><section style="margin-top:20px"><div class="between"><h2 id="chartTitle">Validation results</h2><span class="mono" id="metric"></span></div><canvas id="lossChart" width="1080" height="178" style="width:100%;margin-top:15px"></canvas></section><p class="tip" id="trainingNote">All images come from local 3D scenes. No device camera or cloud services.</p></div>';
const palette=[[30,46,60],[122,157,182],[245,180,88],[85,226,187],[252,75,194]];
palette.forEach((col,i)=>{let s=node("span","","■  "+["Background","Floor","Wall","Crate","Dock"][i]);s.style.color="rgb("+col+")";$("legend").append(s)});
const labelTarget=new T.WebGLRenderTarget(W,H);
const labels=palette.map((_,i)=>new T.MeshBasicMaterial({color:new T.Color(i/255,0,0),side:T.DoubleSide}));
const npx=W*H, rgb=new Uint8Array(npx*4),dMap=new Uint8Array(npx*4),mask=new Uint8Array(npx*4),packed=new Uint8Array(npx*9);
const palettePreview=(layer,source,step=1)=>{
 const ctx=$("example"+layer).getContext("2d"),im=ctx.createImageData(W,H);
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){
   const j=y*W+x,k=(H-1-y)*W+x;
   const col=layer===0?source.subarray(4*k,4*k+3):palette[step===1?source[k]:source[Math.floor(y/4)*40+Math.floor(x/4)]];
   im.data.set(col,4*j);im.data[4*j+3]=255
 }
 ctx.putImageData(im,0,0)
};
const cases=await (await fetch("/manifest")).json();
let previousSeed=-1;
function renderCase(r){
 if(previousSeed!==r.seed){
   for(const c of crates){scene.remove(c);c.traverse(p=>{if(p.material?.map){p.material.map.dispose();p.material.dispose();p.geometry.dispose()}})}
   crates.length=0;r.boxes.forEach(crate);previousSeed=r.seed;
   if(r.split==="yard")crates.forEach((c,i)=>{
     c.rotation.y=Math.sin(i*r.seed)*.37;
     c.children[0].material=material([0x9f503a,0x675475,0x819155,0x313640][i%4])
   });
 }
 const [x,z,yaw]=r.camera;
 front.position.set(x,.32,z);front.lookAt(x+Math.cos(yaw),.32,z+Math.sin(yaw));
 marker.position.set(r.goal[0],.52,r.goal[1]);marker.visible=true;
 sun.intensity=r.lights*2.15;scene.children[0].intensity=r.lights*1.85;
 sun.position.set(10*r.tint-5,6+5*r.tint,2.5+4*r.tint);
 const renderRead=(target,buffer)=>{renderer.setRenderTarget(target);renderer.render(scene,front);renderer.readRenderTargetPixels(target,0,0,W,H,buffer)};
 renderRead(rgbTarget,rgb);
 marker.visible=false;scene.overrideMaterial=depthPass;renderRead(depthTarget,dMap);scene.overrideMaterial=null;marker.visible=true;
 const originals=[];
 scene.traverseVisible(m=>{
   if(!m.isMesh)return;
   let label=m===marker?4:m.parent.userData.crate!=null?3:m===floor||m.position.y<.04?1:2;
   originals.push([m,m.material]);m.material=labels[label]
 });
 renderRead(labelTarget,mask);
 originals.forEach(([m,mat])=>m.material=mat);renderer.setRenderTarget(null);
 if(r.missing)dMap.fill(0);
 let rand=9531+r.id;
 for(let k=0;k<npx;k++){
   packed[8*npx+k]=mask[4*k];
   if(r.split==="yard"){
     rand=(Math.imul(rand,1664525)+1013904223)>>>0;
     const noise=((rand>>>16)%39)-19;
     for(let i=0;i<3;i++)rgb[4*k+i]=Math.min(255,Math.max(0,rgb[4*k+i]+noise));
     if(rand%11===0)dMap[4*k]=dMap[4*k+1]=0;
   }
 }
 packed.set(rgb);packed.set(dMap,4*npx);
}
[bot,dock,trail,pathLine,highlight,grid,startPad].forEach(o=>o.visible=false);
put("readProgress",cases.length+" views across "+new Set(cases.map(r=>r.seed)).size+" layouts");
function previewCase(r){
 renderCase(r);palettePreview(0,rgb);palettePreview(1,packed.subarray(8*npx));
}
previewCase(cases[0]);
let collecting=false;
$("capture").onclick=async()=>{
 collecting=true;$("capture").disabled=true;
 try{
  for(const r of cases){
   previewCase(r);put("readProgress",r.family+"  ·  "+r.split+"  ·  "+(r.id+1)+" / "+cases.length);$("doneBar").style.width=((r.id+1)*100/cases.length)+"%";
   const res=await fetch("/capture",{method:"POST",body:packed,headers:{"X-MiniMac":"1","X-Frame":String(r.id)}});
   if(!res.ok)throw Error("Frame "+r.id+" rejected");
  }
  put("readProgress","Captured "+cases.length+" views · Dataset ready");put("phase","Ready for training")
 }catch(e){put("readProgress",e.message);$("capture").disabled=false}
 finally{collecting=false}
};
let displayed=-1;
function languageStatus(s){
 const state=[s.phase,s.history.length,s.validation.length].join(",");
 if(displayed===state)return;
 displayed=state;
 const c=s.capacity, last=s.history.at(-1), val=s.validation.at(-1), fmt=n=>n.toLocaleString("en-US");
 studio.innerHTML='<div style="max-width:1170px;margin:1vh auto">'+
  '<div class="between"><h1>MiniMac &nbsp; / &nbsp; Sparse training</h1><span class="badge" id="phase"></span></div>'+
  '<p style="color:#aec3d4;margin:16px 0 26px">Local stream &nbsp; / &nbsp; WikiText + FineWeb-Edu &nbsp; / &nbsp; Top-1 routing</p>'+
  '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:15px">'+
  [["Total parameters",fmt(c.total)],["Active per token",fmt(c.active_per_token)],["Validation accuracy",val?(100*val.accuracy).toFixed(2)+"%":"—"]].map(([title,value])=>
  '<section><h2>'+title+'</h2><div style="font-size:32px;color:#73efd5;margin-top:10px;font-variant-numeric:tabular-nums">'+value+'</div></section>').join("")+
  '</div><div class="between" style="margin:25px 0 10px"><strong>Step '+s.history.length+' / '+s.steps+'</strong><span class="mono">'+fmt(s.tokens)+' training tokens</span></div>'+
  '<div class="track"><div class="bar" style="background:#69f2c9;width:'+(100*s.history.length/s.steps)+'%"></div></div>'+
  '<section style="margin-top:18px"><div class="between"><h2>Token routing &nbsp; / &nbsp; 16 layers</h2><span class="mono">'+c.experts+' experts &nbsp; · &nbsp; '+c.selected_per_token+' selected per token</span></div>'+
  '<canvas id="routeChart" width=1080 height=188 style="width:100%;margin-top:12px"></canvas></section>'+
  '<section style="margin-top:16px"><div class="between"><h2>Training loss</h2><span class="mono">'+(last?last.loss.toFixed(4):"—")+'</span></div>'+
  '<canvas id="trend" width=1080 height=120 style="width:100%;margin-top:10px"></canvas></section>'+
  '<p class="tip">Each column represents one transformer layer. Cells show the number of tokens sent to each expert in the latest batch.</p></div>';
 put("phase",s.phase);
 const chart=$("routeChart").getContext("2d");
 chart.textAlign="center";chart.font="14px monospace";
 const routes=last?.routes??Array.from({length:16},()=>[]);
 routes.forEach((row,i)=>{
   const x=2+i*67;chart.fillStyle="#9cb6c3";chart.fillText("L"+(i+1),x+31,16);
   row.forEach((n,j)=>{
     chart.fillStyle="rgba(90,236,204,"+(.09+.91*Math.min(1,n/165))+")";
     chart.fillRect(x,25+j*23,62,20);chart.fillStyle=n>=80?"#071e24":"#c9e6eb";
     chart.fillText(String(n),x+31,40+j*23);
   })
 });
 const ctx=$("trend").getContext("2d");ctx.font="14px monospace";
 for(let i=0;i<=4;i++){ctx.fillStyle="#91a8b5";ctx.fillText((5-i*.75).toFixed(2),0,14+25*i);ctx.fillStyle="#35454e";ctx.fillRect(48,10+25*i,1028,1)}
 ctx.beginPath();s.history.forEach((v,i)=>ctx.lineTo(50+i*1020/Math.max(1,s.steps-1),10+100*(5-v.loss)/3));ctx.strokeStyle="#69f2c9";ctx.lineWidth=3;ctx.stroke()
}
async function trainingStatus(){
 try{
  if(!collecting){
    const s=await (await fetch("/status",{cache:"no-store"})).json();
    if(s.mode==="language"){languageStatus(s);return}
    if(typeof displayed==="string"){location.reload();return}
    if(s.history&&displayed!==s.history.length+Number(!!s.complete)){
      displayed=s.history.length+Number(!!s.complete);$("capture").hidden=true;put("phase",s.complete?"Training complete":"Training");
      put("sessionNote","MiniMac  ·  RGB-D features  ·  Final normalization and five vocabulary rows");
      put("readProgress","Epoch "+s.epoch+" / "+s.epochs+"   ·   "+s.frames+" training images");
      $("doneBar").style.width=(100*s.epoch/s.epochs)+"%";const current=s.history.at(-1);
      put("metric","Mean IoU "+(100*current.miou).toFixed(1)+"%   ·   Loss "+current.loss.toFixed(3));
      put("chartTitle","Mean intersection over union · validation");
      put("trainingNote","Validation sample "+s.preview.id+"  ·  Synthetic surfaces. The warehouse maze and unfamiliar yard are reserved for evaluation.");
      previewCase(cases[s.preview.id]);palettePreview(2,s.preview.prediction,4);
      const ctx=$("lossChart").getContext("2d");ctx.clearRect(0,0,1080,178);ctx.font="14px monospace";
      for(let i=0;i<=4;i++){ctx.fillStyle="#91a8b5";ctx.fillText((100-i*25)+"%",0,16+38*i);ctx.fillStyle="#35454e";ctx.fillRect(49,12+38*i,1028,1)}
      ctx.beginPath();s.history.forEach((v,i)=>ctx.lineTo(50+i*1020/s.epochs,164-152*v.miou));ctx.strokeStyle="#69f2c9";ctx.lineWidth=3;ctx.stroke()
    }
  }
 }finally{setTimeout(trainingStatus,370)}
}
trainingStatus();
