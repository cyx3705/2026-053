/* Off-main-thread WebCodecs video encoder and WebM (VP9/VP8) muxer for 2K combat recording. */
const post=(msg:unknown,transfer:Transferable[]=[])=>(self as unknown as {postMessage:(m:unknown,t:Transferable[])=>void}).postMessage(msg,transfer);

function ebmlId(id:number):Uint8Array{
 if(id<0x100)return new Uint8Array([id]);
 if(id<0x10000)return new Uint8Array([id>>8,id&0xff]);
 if(id<0x1000000)return new Uint8Array([id>>16,(id>>8)&0xff,id&0xff]);
 return new Uint8Array([(id>>>24)&0xff,(id>>16)&0xff,(id>>8)&0xff,id&0xff]);
}
function ebmlSize(len:number):Uint8Array{
 if(len<0x7f)return new Uint8Array([0x80|len]);
 if(len<0x3fff)return new Uint8Array([0x40|(len>>8),len&0xff]);
 if(len<0x1fffff)return new Uint8Array([0x20|(len>>16),(len>>8)&0xff,len&0xff]);
 return new Uint8Array([0x10|(len>>>24),(len>>16)&0xff,(len>>8)&0xff,len&0xff]);
}
function uInt(v:number):Uint8Array{
 if(v<0x100)return new Uint8Array([v]);
 if(v<0x10000)return new Uint8Array([v>>8,v&0xff]);
 if(v<0x1000000)return new Uint8Array([v>>16,(v>>8)&0xff,v&0xff]);
 return new Uint8Array([(v>>>24)&0xff,(v>>16)&0xff,(v>>8)&0xff,v&0xff]);
}
function f64(v:number):Uint8Array{const b=new Uint8Array(8);new DataView(b.buffer).setFloat64(0,v,false);return b;}
function str(s:string):Uint8Array{return new TextEncoder().encode(s);}
function cat(...parts:Uint8Array[]):Uint8Array{
 let n=0;for(const p of parts)n+=p.length;
 const out=new Uint8Array(n);let o=0;for(const p of parts){out.set(p,o);o+=p.length;}
 return out;
}
function el(id:number,data:Uint8Array):Uint8Array{return cat(ebmlId(id),ebmlSize(data.length),data);}

class WebMMuxer{
 chunks:Uint8Array[]=[];
 clusterTime=-1;
 lastMs=0;
 durationOffset=0;
 constructor(width:number,height:number,codecId:string){
  const ebml=el(0x1A45DFA3,cat(
   el(0x4286,uInt(1)),el(0x42F7,uInt(1)),el(0x42F2,uInt(4)),el(0x42F3,uInt(8)),
   el(0x4282,str('webm')),el(0x4287,uInt(2)),el(0x4285,uInt(2))
  ));
  const segHead=cat(ebmlId(0x18538067),new Uint8Array([0x01,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF]));
  const durEl=el(0x4489,f64(0));
  const info=el(0x1549A966,cat(el(0x2AD7B1,uInt(1000000)),el(0x4D80,str('Nomos')),el(0x5741,str('Nomos')),durEl));
  const tracks=el(0x1654AE6B,el(0xAE,cat(
   el(0xD7,uInt(1)),el(0x73C5,uInt(1)),el(0x83,uInt(1)),el(0x86,str(codecId)),
   el(0xE0,cat(el(0xB0,uInt(width)),el(0xBA,uInt(height))))
  )));
  this.durationOffset=ebml.length+segHead.length+info.length-8;
  this.chunks.push(ebml,segHead,info,tracks);
 }
 addChunk(chunk:EncodedVideoChunk){
  const ms=Math.max(0,Math.round(chunk.timestamp/1000));
  if(ms>this.lastMs)this.lastMs=ms;
  const isKey=chunk.type==='key';
  if(this.clusterTime<0||isKey||ms-this.clusterTime>=2000){
   this.clusterTime=ms;
   this.chunks.push(ebmlId(0x1F43B675),new Uint8Array([0x01,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF]),el(0xE7,uInt(ms)));
  }
  const rel=Math.max(-32768,Math.min(32767,ms-this.clusterTime));
  const payload=new Uint8Array(chunk.byteLength);
  chunk.copyTo(payload);
  const hdr=new Uint8Array(4);
  hdr[0]=0x81;hdr[1]=(rel>>8)&0xff;hdr[2]=rel&0xff;hdr[3]=isKey?0x80:0x00;
  this.chunks.push(el(0xA3,cat(hdr,payload)));
 }
 finish():ArrayBuffer{
  const total=cat(...this.chunks);
  new DataView(total.buffer).setFloat64(this.durationOffset,this.lastMs+33,false);
  return total.buffer as ArrayBuffer;
 }
}

let encoder:VideoEncoder|null=null;
let muxer:WebMMuxer|null=null;
let queueLimit=4;
let inFlight=0;

self.onmessage=async e=>{
 const m=e.data;
 try{
  if(m.type==='init'){
   inFlight=0;
   const width=m.width||2560,height=m.height||1440,fps=m.fps||60,bitrate=m.bitrate||14000000;
   const candidates:[string,string][]=[['vp09.00.41.08','V_VP9'],['vp8','V_VP8']];
   let chosen:[string,string]|null=null;
   for(const c of candidates){
    const sup=await VideoEncoder.isConfigSupported({codec:c[0],width,height,bitrate,framerate:fps});
    if(sup.supported){chosen=c;break;}
   }
   if(!chosen)throw Error('当前浏览器不支持 WebCodecs VP9/VP8 后台编码');
   muxer=new WebMMuxer(width,height,chosen[1]);
   encoder=new VideoEncoder({
    output:(chunk)=>muxer?.addChunk(chunk),
    error:(err)=>post({type:'error',error:err.message})
   });
   encoder.configure({codec:chosen[0],width,height,bitrate,framerate:fps,latencyMode:'realtime'});
   post({type:'ready',codec:chosen[0]});
   return;
  }
  if(m.type==='frame'){
   const bitmap=m.bitmap as ImageBitmap;
   if(!encoder||encoder.state!=='configured'||inFlight>=queueLimit){bitmap.close();return;}
   inFlight++;
   const vf=new VideoFrame(bitmap,{timestamp:m.timestampUs});
   bitmap.close();
   try{encoder.encode(vf,{keyFrame:!!m.keyFrame});}finally{vf.close();inFlight--;}
   return;
  }
  if(m.type==='finish'){
   if(encoder){await encoder.flush();encoder.close();encoder=null;}
   const buf=muxer?muxer.finish():new ArrayBuffer(0);
   muxer=null;
   post({type:'done',buffer:buf},[buf]);
  }
 }catch(err){
  post({type:'error',error:(err as Error).message});
 }
};
