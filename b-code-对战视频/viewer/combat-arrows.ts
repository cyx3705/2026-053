/* Manual combat controls:
 * - 'single' (战线控制): left-drag attack arrow, right-drag defense line.
 * - 'front' and 'pincer' use map clicks and the scenario's point orders.
 * - 'spearhead' (纵深闪击): left-drag thrust corridor to deliver staggered narrow-front high-pressure breakthrough waves.
 * - 'fortify' (筑垒防线): left-drag or right-drag a polyline to lay down continuous multi-segment defense works.
 */
import {sampleFrontCells,resolveFrontlineOrigins,planSinglePointPincer} from './battle-orders.js';
import type {Camera,MapState} from '../contracts/battle-types.js';

export type CombatToolMode='single'|'front'|'pincer'|'spearhead'|'fortify';
type Kind='attack'|'defend';
type Btn='left'|'right';
type XY={x:number;y:number};
function samplePolyline(pts:XY[],count:number):XY[]{
 if(!pts.length)return [];
 if(pts.length===1||count<=1)return [pts[0]];
 const cum=[0];
 for(let i=1;i<pts.length;i++)cum.push(cum[i-1]+Math.hypot(pts[i].x-pts[i-1].x,pts[i].y-pts[i-1].y));
 const total=cum[cum.length-1];
 if(total<=1e-6)return [pts[0]];
 const out:XY[]=[];
 for(let k=0;k<count;k++){
  const d=total*(k/(count-1));
  let j=1;while(j<cum.length-1&&cum[j]<d)j++;
  const span=cum[j]-cum[j-1],f=span>1e-9?(d-cum[j-1])/span:0;
  out.push({x:pts[j-1].x+(pts[j].x-pts[j-1].x)*f,y:pts[j-1].y+(pts[j].y-pts[j-1].y)*f});
 }
 return out;
}
function polyLength(pts:XY[]):number{
 let s=0;for(let i=1;i<pts.length;i++)s+=Math.hypot(pts[i].x-pts[i-1].x,pts[i].y-pts[i-1].y);return s;
}
export class CombatArrows{
 stroke:{from:XY;to:XY;button:Btn;mode:CombatToolMode;pts:XY[]}|null=null;
 pending=false;
 constructor(private frontline:any,private redraw:()=>void,private report:(text:string)=>void){}
 start(p:XY,button:Btn,mode:CombatToolMode='single'){if(this.pending)return;this.stroke={from:p,to:p,button,mode,pts:[p]};this.redraw();}
 move(p:XY){
  if(!this.stroke)return;
  this.stroke.to=p;
  const last=this.stroke.pts[this.stroke.pts.length-1];
  if(!last||Math.hypot(p.x-last.x,p.y-last.y)>1e-4)this.stroke.pts.push(p);
  this.redraw();
 }
 cancel(){this.stroke=null;this.redraw();}
 draw(ctx:CanvasRenderingContext2D,camera:Camera,state:MapState,simTime?:number){
  if(!state.combatActive||!state.combatVisible)return;
  if(!state.arrows&&!this.stroke)return;
  const globe=state.projection==='globe'?state.globe:undefined;
  const frame=globe&&(state.globeFrame??globe.frame(state.width,state.height,state.globeLighting,state.sunLon));
  const project=(p:XY)=>frame?globe!.projectMercator(p.x,p.y,frame):{
   x:(p.x-camera.x)/camera.scale+state.width/2,y:(camera.y-p.y)/camera.scale+state.height/2,visible:true
  };
  const segment=(from:XY,to:XY,kind:Kind,alpha:number)=>{
   const count=frame?18:1;
   const points=Array.from({length:count+1},(_,i)=>project({x:from.x+(to.x-from.x)*i/count,y:from.y+(to.y-from.y)*i/count}));
   if(!points.some(p=>p.visible))return;
   ctx.save();ctx.globalAlpha=alpha;ctx.lineJoin='round';ctx.lineCap='round';ctx.beginPath();
   for(let i=0;i<points.length;i++){
    const p=points[i];if(!p.visible)continue;
    if(i&&points[i-1].visible)ctx.lineTo(p.x,p.y);else ctx.moveTo(p.x,p.y);
   }
   const a=points[0],b=points[count],previous=points[count-1];
   if(kind==='attack'&&b.visible&&previous.visible){
    const angle=Math.atan2(b.y-previous.y,b.x-previous.x),head=Math.min(18,Math.hypot(b.x-a.x,b.y-a.y)*.3);
    ctx.moveTo(b.x-head*Math.cos(angle-.5),b.y-head*Math.sin(angle-.5));
    ctx.lineTo(b.x,b.y);ctx.lineTo(b.x-head*Math.cos(angle+.5),b.y-head*Math.sin(angle+.5));
   }
   ctx.strokeStyle='#142835';ctx.lineWidth=9;ctx.stroke();
   ctx.strokeStyle=kind==='defend'?'#8ee8ff':'#ffe288';ctx.lineWidth=5;ctx.stroke();ctx.restore();
  };
  if(state.arrows){
   const time=simTime??this.frontline.getSimTime();
   for(const command of this.frontline.scene?.scenario.commands??[]){
    const from=command.from??command.point,to=command.to??command.target;
    if(!from||!to||from.length<2||to.length<2||command.duration<=0)continue;
    const age=time-command.start;
    if(age<0||age>=command.duration+3)continue;
    const alpha=(1-.55*Math.min(1,age/command.duration))*(1-Math.max(0,(age-command.duration)/3));
    segment({x:from[0],y:from[1]},{x:to[0],y:to[1]},command.kind==='defend'?'defend':'attack',alpha);
   }
  }
  if(this.stroke){
   const {pts,from,to,button,mode}=this.stroke;
   const kind=button==='right'||mode==='fortify'?'defend':'attack';
   if(mode==='single')segment(from,to,kind,.9);
   else for(let i=1;i<pts.length;i++)segment(pts[i-1],pts[i],i===pts.length-1?kind:'defend',.9);
  }
 }
 resolveFrontlineOrigins(targets:XY[]):XY[]{
  return resolveFrontlineOrigins(this.frontline.modelData,(index)=>this.frontline.gridPhi(index),targets);
 }
 async finish(camera:Camera,state:MapState){
  const stroke=this.stroke;this.stroke=null;if(!stroke)return;
  const scene=this.frontline.scene;
  if(stroke.mode==='single'){
   const kind:Kind=stroke.button==='right'?'defend':'attack';
   this.pending=true;
   try{
    const drive=await this.frontline.addArrow(stroke.from,stroke.to,kind);
    if(this.frontline.remote||scene!==this.frontline.scene||!state.combatActive)return;
    this.report((kind==='defend'?'防线指令':'进攻指令')+'已下达 · '+Math.round(drive.duration)+'秒局部'+(kind==='defend'?'防守':'推进'));
    this.frontline.play();
   }catch(e){this.report(e.message);}finally{this.pending=false;this.redraw();}
   return;
  }
  // 'spearhead': 纵深闪击
  if(stroke.mode==='spearhead'){
   const ptsPoly=stroke.pts.length>=2?stroke.pts:[stroke.from,stroke.to];
   if(polyLength(ptsPoly)/camera.scale<10){this.report('闪击轴线太短，请按住左键拖出纵深突击路径');this.redraw();return;}
   const len=polyLength(ptsPoly);
   const segCount=Math.max(2,Math.min(5,Math.round(len/45000)+1));
   const pts=samplePolyline(ptsPoly,segCount+1);
   const items:Array<{from:XY;to:XY;kind:'attack';startOffset:number;duration:number;sectorMetres:number;pressureGroundMetresPerSecond:number;caption:string}>=[];
   for(let k=0;k<segCount;k++){
    items.push({from:pts[k],to:pts[k+1],kind:'attack',startOffset:k*1.8,duration:10,sectorMetres:14000,pressureGroundMetresPerSecond:11500,caption:'纵深闪击'});
   }
   this.pending=true;
   try{
    const drives=await this.frontline.addArrows(items);
    if(this.frontline.remote||scene!==this.frontline.scene||!state.combatActive)return;
    this.report('纵深闪击已下达 · '+drives.length+' 波接力穿插');
    this.frontline.play();
   }catch(e){this.report((e as Error).message);}finally{this.pending=false;this.redraw();}
   return;
  }
  // 'fortify': 筑垒防线
  if(stroke.mode==='fortify'){
   const ptsPoly=stroke.pts.length>=2?stroke.pts:[stroke.from,stroke.to];
   if(polyLength(ptsPoly)/camera.scale<10){this.report('防线太短，请沿战线拖出筑垒折线');this.redraw();return;}
   const len=polyLength(ptsPoly);
   const segCount=Math.max(1,Math.min(6,Math.round(len/55000)+1));
   const pts=samplePolyline(ptsPoly,segCount+1);
   const items:Array<{from:XY;to:XY;kind:'defend';caption:string}>=[];
   for(let k=0;k<segCount;k++)items.push({from:pts[k],to:pts[k+1],kind:'defend',caption:'筑垒防线'});
   this.pending=true;
   try{
    const drives=await this.frontline.addArrows(items);
    if(this.frontline.remote||scene!==this.frontline.scene||!state.combatActive)return;
    this.report('筑垒防线已构筑 · '+drives.length+' 段防线生效');
    this.frontline.play();
   }catch(e){this.report((e as Error).message);}finally{this.pending=false;this.redraw();}
   return;
  }
 }
 async pickPoint(mode:'pincer'|'front',point:XY,state:MapState){
  if(this.pending||!state.combatActive||this.frontline.frozen)return;
  const {scene,modelData:model}=this.frontline;
  if(!model||!scene)return;
  const {bounds:b,width:w,height:h}=model;
  const gx=Math.round((point.x-b[0])*(w-1)/(b[2]-b[0])),gy=Math.round((b[3]-point.y)*(h-1)/(b[3]-b[1]));
  if(gx<0||gx>=w||gy<0||gy>=h||!model.domain[gy*w+gx]){
   this.report('请点选当前交战区域内的地图位置');return;
  }
  const phi=(i:number)=>this.frontline.gridPhi(i);
  const side=phi(gy*w+gx)<0?'red':'blue';
  this.pending=true;
  try{
   if(mode==='pincer'){
    const plan=planSinglePointPincer(model,phi,point,{factions:this.frontline.activeFactions()});
    await this.frontline.addArrows(plan.items);
    if(scene!==this.frontline.scene||!state.combatActive)return;
    this.report('钳形合围已落点推进');
   }else{
    const points=sampleFrontCells(model,phi,side);
    if(!points.length){this.report('当前战线没有可选的交界点');return;}
    await this.frontline.addArrows(points.map(point=>({kind:'pressure',point,side,caption:'全线推进'})));
    if(scene!==this.frontline.scene||!state.combatActive)return;
    this.report('全线推进已生成 · '+points.length+' 个前沿点');
   }
   if(!this.frontline.remote)this.frontline.play();
  }catch(e){this.report((e as Error).message);}finally{this.pending=false;this.redraw();}
 }
}
