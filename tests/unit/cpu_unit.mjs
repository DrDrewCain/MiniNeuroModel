const ROUNDS=6,CELLS=1<<14;

function referenceWork(){
  const rows=[];
  let sum=0;
  for(let round=0;round<ROUNDS;round++){
    const values=new Float32Array(CELLS);
    for(let i=0;i<CELLS;i++){
      values[i]=Math.sin(i*.37+round)*Math.sqrt(i+1);
      if(i%8===0)rows.push([values[i],i,round]);
    }
    sum+=values[CELLS-1];
  }
  return rows.length+sum;
}

export function cpuUnits(count){
  const units=[];
  for(let k=0;k<count;k++){
    const start=performance.now();
    referenceWork();
    units.push(performance.now()-start);
  }
  return units;
}

export function median(values){
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted[sorted.length>>1];
}
