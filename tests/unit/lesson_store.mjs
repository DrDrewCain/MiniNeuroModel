export function mapStore(){
  const values=new Map(),lessons=new Map(),inputs=new Map(),writes=[];
  const id=(...parts)=>parts.join("\u0000");
  const within=(map,key)=>[...map].filter(([at])=>at.startsWith(key+"\u0000")).map(([,value])=>structuredClone(value));
  return {values,lessons,inputs,writes,
    load:async key=>({record:values.has(key)?structuredClone(values.get(key)):undefined,lessons:within(lessons,key),inputs:within(inputs,key)}),
    swap:async(key,value,expected,change)=>{
      writes.push(structuredClone({value,change}));
      if((values.get(key)?.writes??0)!==expected)return false;
      values.set(key,structuredClone(value));
      lessons.set(id(key,change.put.seq),structuredClone(change.put));
      for(const input of change.inputs)inputs.set(id(key,input.seq,input.head),structuredClone(input));
      for(const seq of change.remove)lessons.delete(id(key,seq));
      for(const [seq,head] of change.drop)inputs.delete(id(key,seq,head));
      return true;
    }};
}
