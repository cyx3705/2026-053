// Preserve the solver's float bits when crossing the browser/host JSON boundary.
export function packFloatMembers(value:object|null|undefined){
 if(!value)return value;
 return Object.fromEntries(Object.entries(value).map(([key,v])=>{
  if(!(v instanceof Float32Array))return [key,v];
  const bytes=new Uint8Array(v.buffer,v.byteOffset,v.byteLength) as Uint8Array & {toBase64?():string};
  if(bytes.toBase64)return [key,{float32:bytes.toBase64()}];
  let raw='';
  for(let i=0;i<bytes.length;i+=32768)raw+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return [key,{float32:btoa(raw)}];
 }));
}
const nativeDecode=(Uint8Array as typeof Uint8Array & {fromBase64?(value:string):Uint8Array}).fromBase64;

export function unpackFloatMembers(container:any){
 if(!container)return;
 for(const [key,value] of Object.entries(container) as [string,any][]){
  if(typeof value?.float32!=='string')continue;
  if(nativeDecode){
   const bytes=nativeDecode(value.float32);
   container[key]=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
   continue;
  }
  const raw=atob(value.float32),bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  container[key]=new Float32Array(bytes.buffer);
 }
}
