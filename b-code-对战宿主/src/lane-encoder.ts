import type { FrameConfig, FrameTimings, VideoRenderAPI } from '../contracts/index.js';

export interface LaneSegmentTimings extends Partial<FrameTimings> {
  renderMs:number;
  encodeWaitMs:number;
}

interface EncoderSettings {
  frame: FrameConfig;
  fps: number;
  start: number;
  endTime?: number;
  codec: string;
  bitrate: number;
  chunkUrl: string;
}

// Playwright installs this function in each export page. Timestamps are lane-wide,
// including the intro and any resumed gaps. FFmpeg still timestamps each clip locally.
export function createLaneEncoder({frame, fps, start, endTime, codec, bitrate, chunkUrl}: EncoderSettings) {
  const api=(window as unknown as {nomosRender:VideoRenderAPI}).nomosRender;
  const submitted=new Map<number,{part:number|null;first:boolean}>();
  let error:Error|undefined, wake:(()=>void)|undefined;
  let pending:{part:number;bytes:Uint8Array}[]=[];
  let serialFrame=0;
  const fail=(e:Error)=>{error=e;wake?.();};
  const lost=()=>fail(Error('GPU 上下文丢失'));
  const encoder=new VideoEncoder({
    output(chunk) {
      const target=submitted.get(chunk.timestamp);
      if(!target || (target.first && chunk.type!=='key')) {
        fail(Error('VideoEncoder segment keyframe or timestamp mismatch'));
        return;
      }
      submitted.delete(chunk.timestamp);
      if(target.part===null)return; // Replayed a verified segment to restore this lane's encoder state.
      const bytes=new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      pending.push({part:target.part,bytes});
    },
    error:fail,
  });
  encoder.configure({codec,width:frame.width,height:frame.height,bitrate,framerate:fps,
    bitrateMode:'variable',latencyMode:'quality',hardwareAcceleration:'prefer-hardware',avc:{format:'annexb'}});
  document.addEventListener('webglcontextlost',lost,true);
  encoder.ondequeue=()=>{if(encoder.encodeQueueSize<=6)wake?.();};
  let uploading=Promise.resolve();
  async function send() {
    if(!pending.length)return;
    await uploading;
    const batch=pending;
    pending=[];
    uploading=(async()=>{
      for(let i=0;i<batch.length;){
        const first=i,part=batch[i].part;
        let size=0;
        do{size+=batch[i++].bytes.length;}while(i<batch.length&&batch[i].part===part);
        const data=new Uint8Array(size);
        let offset=0;
        for(let j=first;j<i;j++){data.set(batch[j].bytes,offset);offset+=batch[j].bytes.length;}
        const response=await fetch(chunkUrl+'?part='+part+'&frames='+(i-first),{method:'POST',body:data});
        if(!response.ok)throw Error('Segment upload failed: '+await response.text());
      }
    })();
    void uploading.catch(fail);
  }
  return {
    async render(seg:{part:number|null;begin:number;count:number;isIntro:boolean;isOutro?:boolean}):Promise<LaneSegmentTimings>{
      const gop=Math.max(15,Math.min(fps*2,60)),frameUs=1e6/fps;
      const before=api.frameTimings && {...api.frameTimings};
      let renderMs=0, encodeWaitMs=0;
      for(let i=0;i<seg.count;i++){
        const gpu=(window as unknown as {nomos?:{gpu?:{error?:string}}}).nomos?.gpu;
        if(gpu?.error)throw Error(gpu.error);
        if(error)throw error;
        const renderStart=performance.now();
        if(seg.isIntro)await api.renderIntroAt!(i/fps,frame);
        else if(seg.isOutro)await api.renderOutroAt!(i/fps,frame,endTime);
        else await api.renderAt(start+(seg.begin+i)/fps,frame,i+1<seg.count?start+(seg.begin+i+1)/fps:undefined,true);
        renderMs+=performance.now()-renderStart;
        const timestamp=Math.round(serialFrame++*frameUs);
        const vf=new VideoFrame(document.getElementById('renderSurface') as HTMLCanvasElement,{timestamp,duration:Math.round(frameUs)});
        submitted.set(timestamp,{part:seg.part,first:i===0});
        try{encoder.encode(vf,{keyFrame:i%gop===0});}finally{vf.close();}
        if(encoder.encodeQueueSize>6){
          const queueStart=performance.now();
          await new Promise<void>((resolve,reject)=>{
            const timer=setTimeout(()=>reject(Error('VideoEncoder GPU stall timeout')),20000);
            wake=()=>{clearTimeout(timer);resolve();};
          });
          wake=undefined;
          encodeWaitMs+=performance.now()-queueStart;
        }
        if(pending.length>=10)await send();
      }
      const after=api.frameTimings;
      return {renderMs,encodeWaitMs,...(before && after ? {
        assetWaitMs:after.assetWaitMs-before.assetWaitMs,simWaitMs:after.simWaitMs-before.simWaitMs,
        composeMs:after.composeMs-before.composeMs,
      } : {})};
    },
    async finish(){
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{
        await Promise.race([encoder.flush(),new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>reject(Error('VideoEncoder flush GPU timeout')),20000);
        })]);
        if(error)throw error;
        if(submitted.size)throw Error('VideoEncoder dropped frames');
        await send();
        await uploading;
      }finally{
        clearTimeout(timer);
        document.removeEventListener('webglcontextlost',lost,true);
        if(encoder.state!=='closed')encoder.close();
      }
    }
  };
}
