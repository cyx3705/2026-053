import {apiFetch} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import {isTrafficRevision} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/traffic-field.js';
export interface EuropeFrontField{width:number;height:number;bounds:number[];values:Float32Array}
export async function currentTrafficRevision(fetcher=apiFetch):Promise<string|undefined>{
 const response=await fetcher('/_engine/transport/latest.json');
 if(response.status===404)return;
 if(!response.ok)throw Error('读取交通场版本失败');
 const {revision}=await response.json();
 if(!isTrafficRevision(revision))throw Error('交通场版本无效');
 return revision;
}
export async function computeFrontField(bounds:number[],width:number,height:number,fetcher=apiFetch,trafficRevision?:string,landscapeModel:0|1=1):Promise<EuropeFrontField>{
 const q=new URLSearchParams({x0:String(bounds[0]),y0:String(bounds[1]),x1:String(bounds[2]),y1:String(bounds[3]),width:String(width),height:String(height)});
 if(landscapeModel===0)q.set('landscape','0');
 if(trafficRevision)q.set('traffic',trafficRevision);
 const r=await fetcher('/compute-frontline-field?'+q);
 if(!r.ok)throw Error('战线场实时计算失败: '+await r.text());
 const data=await r.arrayBuffer();
 if(data.byteLength!==width*height*4)throw Error('战线场计算尺寸不匹配');
 return{width,height,bounds:[...bounds],values:new Float32Array(data)};
}
export function fieldValue(field:EuropeFrontField,x:number,y:number){
 const {bounds:b,width:w,height:h,values:v}=field;if(x<b[0]||x>b[2]||y<b[1]||y>b[3])return 0;
 const gx=(x-b[0])/(b[2]-b[0])*(w-1),gy=(b[3]-y)/(b[3]-b[1])*(h-1),ix=Math.min(w-2,Math.floor(gx)),iy=Math.min(h-2,Math.floor(gy)),u=gx-ix,t=gy-iy,i=iy*w+ix;
 return(v[i]*(1-u)+v[i+1]*u)*(1-t)+(v[i+w]*(1-u)+v[i+w+1]*u)*t;
}
export const mobility=(e:number)=>.02+.98*Math.exp(-5*Math.pow(e,1.55));
