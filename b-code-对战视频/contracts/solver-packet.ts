export interface NativeFramePreparation {
 appendSample(phi:Float32Array,snapshot:Float32Array,low:Float32Array,high:Float32Array,a:Float32Array,b:Float32Array,reset:boolean,advance:boolean):number;
 packField(phi:Float32Array, high:Float32Array, low:Float32Array, a:Float32Array, b:Float32Array, out:Float32Array):number;
 rebuildHistory(low:Float32Array[],high:Float32Array[]):number;
}

// JSON describes the state. Typed arrays travel as their original bytes.
export function packSolverPacket(state:unknown):Blob {
 const buffers:BlobPart[]=[];
 let offset=0;
 const json=JSON.stringify(state,(_key,value)=>{
  if(value instanceof Float32Array||value instanceof Uint8Array||value instanceof Int32Array){
   const {byteLength}=value;
   const descriptor={array:value instanceof Float32Array?'f32':value instanceof Int32Array?'i32':'u8',offset,byteLength};
   buffers.push(new Uint8Array(value.buffer,value.byteOffset,byteLength) as Uint8Array<ArrayBuffer>);
   offset+=byteLength;
   return descriptor;
  }
  if(typeof value==='number'&&!Number.isFinite(value))return {number:String(value)};
  return value;
 });
 const header=new TextEncoder().encode(json);
 const size=new ArrayBuffer(4);
 new DataView(size).setUint32(0,header.length,true);
 return new Blob([size,header,...buffers],{type:'application/octet-stream'});
}

export function unpackSolverPacket(buffer:ArrayBuffer):unknown {
 if(buffer.byteLength<4)throw Error('Truncated export checkpoint');
 const size=new DataView(buffer).getUint32(0,true),start=4+size;
 if(start>buffer.byteLength)throw Error('Truncated export checkpoint header');
 const json=new TextDecoder().decode(new Uint8Array(buffer,4,size));
 return JSON.parse(json,(_key,value)=>{
  if(value?.array==='f32'||value?.array==='u8'||value?.array==='i32'){
   const {offset,byteLength}=value;
   const end=start+offset+byteLength;
   if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(byteLength)||offset<0||byteLength<0||end>buffer.byteLength)
    throw Error('Invalid export checkpoint array');
   const bytes=buffer.slice(start+offset,end);
   return value.array==='f32'?new Float32Array(bytes):value.array==='i32'?new Int32Array(bytes):new Uint8Array(bytes);
  }
  if(value?.number==='NaN'||value?.number==='Infinity'||value?.number==='-Infinity')return Number(value.number);
  return value;
 });
}
