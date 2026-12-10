/* Manual combat controls:
 * - 'single' (战线控制): right-click to pick a faction, left-click to set the attack target.
 * - 'front' and 'pincer' use map clicks and the scenario's point orders.
 * - 'spearhead' (纵深闪击): left-drag thrust corridor to deliver staggered narrow-front high-pressure breakthrough waves.
 * - 'fortify' (筑垒防线): left-drag or right-drag a polyline to lay down continuous multi-segment defense works.
 */
import {battleSideAt,factionForActor,sampleFrontCells,resolveFrontlineOrigins,planSinglePointPincer,type BattleOrderItem} from './battle-orders.js';
import {CITY_ATTACK_ARROW_FADE,CITY_ATTACK_ARROW_HOLD,type Camera,type MapState} from '../contracts/battle-types.js';
import type {NomosFrontline} from './frontline.js';

export type CombatToolMode='single'|'front'|'pincer'|'spearhead'|'fortify';
type Kind='attack'|'defend';
type DragMode='spearhead'|'fortify';
type Side='red'|'blue';
type XY={x:number;y:number};
const arrowColors={red:'#ff6369',blue:'#57acff'};
const sideLabels={red:'红方',blue:'蓝方'};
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
 stroke:{from:XY;to:XY;mode:DragMode;side:Side;pts:XY[]}|null=null;
 private side?:Side;
 private palette?:HTMLElement;
 pending=false;
 constructor(private frontline:InstanceType<typeof NomosFrontline>,private redraw:()=>void,private report:(text:string)=>void){}
 selectColor(x:number,y:number){
  if(this.frontline.frozen||!this.frontline.scene)return;
  const factions=this.frontline.activeFactions();
  this.palette?.remove();
  const palette=document.createElement('div');
  this.palette=palette;
  palette.className='surface diplomacy-menu battle-arrow-palette';
  palette.setAttribute('popover','auto');
  palette.setAttribute('role','group');
  palette.setAttribute('aria-label','箭头颜色');
  for(const side of ['red','blue'] as const){
   const button=document.createElement('button');
   button.type='button';
   button.disabled=!factions[side].length;
   button.setAttribute('aria-pressed',String(this.side===side));
   const swatch=document.createElement('span');
   swatch.style.backgroundColor=arrowColors[side];
   button.append(swatch,sideLabels[side]+'箭头');
   button.onclick=()=>{
    this.side=side;
    palette.hidePopover();
    this.report('已选'+sideLabels[side]+'箭头，左键点击目标');
   };
   palette.append(button);
  }
  document.body.append(palette);
  palette.showPopover();
  const {width,height}=palette.getBoundingClientRect();
  palette.style.left=Math.max(4,Math.min(x,innerWidth-width-4))+'px';
  palette.style.top=Math.max(4,Math.min(y,innerHeight-height-4))+'px';
 }
 async drawTo(to:XY,state:MapState){
  const {scene,modelData:model}=this.frontline;
  if(this.pending||!state.combatActive||this.frontline.frozen||!scene||!model)return;
  const side=this.side;
  if(!side||!this.frontline.activeFactions()[side].length){this.report('请先右键选择红方或蓝方箭头');return;}
  const phi=(i:number)=>this.frontline.gridPhi(i);
  if(!battleSideAt(model,phi,to)){this.report('请在当前交战区域内点击目标');return;}
  const [from]=resolveFrontlineOrigins(model,phi,[to],side);
  if(!from){this.report('当前没有'+sideLabels[side]+'可用的前沿起点');return;}
  this.pending=true;
  try{
   const drives=await this.frontline.addArrows([{from,to,kind:'attack',side,caption:'手绘推进箭头'}]);
   if(scene!==this.frontline.scene||!state.combatActive)return;
   if(!this.frontline.remote&&!drives.length)return;
   this.report(sideLabels[side]+'进攻箭头已下达');
   if(!this.frontline.remote)this.frontline.play();
  }catch(e){this.report((e as Error).message);}finally{this.pending=false;this.redraw();}
 }
 start(p:XY,mode:DragMode){
  if(this.pending||this.stroke||this.frontline.frozen||!this.frontline.scene||!this.frontline.modelData)return;
  const side=battleSideAt(this.frontline.modelData,i=>this.frontline.gridPhi(i),p);
  if(!side||!this.frontline.activeFactions()[side].length){this.report('请从交战一方的控制区内开始绘制');return;}
  this.stroke={from:p,to:p,mode,side,pts:[p]};
  this.redraw();
 }
 move(p:XY){
  if(!this.stroke)return;
  this.stroke.to=p;
  const last=this.stroke.pts[this.stroke.pts.length-1];
  if(!last||Math.hypot(p.x-last.x,p.y-last.y)>1e-4)this.stroke.pts.push(p);
  this.redraw();
 }
 cancel(){this.stroke=null;this.side=undefined;this.palette?.remove();this.palette=undefined;this.redraw();}
 draw(ctx:CanvasRenderingContext2D,camera:Camera,state:MapState,simTime?:number,showToolArrows=false,showCityAttackArrows=true){
  if(!state.combatActive||!state.combatVisible)return;
  const scene=this.frontline.scene;
  const time=simTime??this.frontline.getSimTime();
  const cityAttackArrows=showCityAttackArrows?this.frontline.colors?.cityAttackArrows:undefined;
  if(!state.arrows&&!showToolArrows&&!this.stroke&&!cityAttackArrows?.length)return;
  const globe=state.projection==='globe'?state.globe:undefined;
  const frame=globe&&(state.globeFrame??globe.frame(state.width,state.height,state.globeLighting,state.sunLon));
  const project=(p:XY)=>frame?globe!.projectMercator(p.x,p.y,frame):{
   x:(p.x-camera.x)/camera.scale+state.width/2,y:(camera.y-p.y)/camera.scale+state.height/2,visible:true
  };
  const segment=(from:XY,to:XY,kind:Kind,side:Side,alpha:number,cityWidth?:number)=>{
   const count=frame?18:1;
   const points=Array.from({length:count+1},(_,i)=>project({x:from.x+(to.x-from.x)*i/count,y:from.y+(to.y-from.y)*i/count}));
   if(!points.some(p=>p.visible))return;
   ctx.save();ctx.globalAlpha=alpha;ctx.lineJoin='round';ctx.lineCap='round';ctx.beginPath();
   for(let i=0;i<points.length;i++){
    const p=points[i];if(!p.visible)continue;
    if(i&&points[i-1].visible)ctx.lineTo(p.x,p.y);else ctx.moveTo(p.x,p.y);
   }
   const a=points[0],b=points[count],previous=points[count-1];
   const length=Math.hypot(b.x-a.x,b.y-a.y);
   const width=cityWidth===undefined?5:Math.min(cityWidth,Math.max(1.4,length*.14));
   if(kind==='attack'&&b.visible&&previous.visible){
    const angle=Math.atan2(b.y-previous.y,b.x-previous.x),head=Math.min(width*3.6,length*.3);
    ctx.moveTo(b.x-head*Math.cos(angle-.5),b.y-head*Math.sin(angle-.5));
    ctx.lineTo(b.x,b.y);ctx.lineTo(b.x-head*Math.cos(angle+.5),b.y-head*Math.sin(angle+.5));
   }
   ctx.strokeStyle='#142835';ctx.lineWidth=width+(cityWidth===undefined?4:1+width*.7);ctx.stroke();
   ctx.strokeStyle=arrowColors[side];ctx.lineWidth=width;ctx.stroke();ctx.restore();
  };
  if((state.arrows||showToolArrows)&&scene){
   const factions=this.frontline.activeFactions();
   for(const command of scene.scenario.commands){
    if(command.cityAttack)continue;
    const from=command.from??command.point,to=command.to??command.target;
    if(!from||!to||from.length<2||to.length<2||command.duration<=0)continue;
    const age=time-command.start;
    if(age<0||age>=command.duration+3)continue;
    const side=command.side==='red'||command.side==='blue'?command.side:factionForActor(factions,command.actor);
    if(!side)continue;
    const alpha=(1-.55*Math.min(1,age/command.duration))*(1-Math.max(0,(age-command.duration)/3));
    segment({x:from[0],y:from[1]},{x:to[0],y:to[1]},command.kind==='defend'?'defend':'attack',side,alpha);
   }
  }
  for(const {from,to,side,width,completedAt} of cityAttackArrows??[]){
   const fade=completedAt===undefined?0:Math.max(0,(time-completedAt-CITY_ATTACK_ARROW_HOLD)/CITY_ATTACK_ARROW_FADE);
   if(fade<1)segment({x:from[0],y:from[1]},{x:to[0],y:to[1]},'attack',side,.9*(1-fade),width);
  }
  if(this.stroke){
   const {pts,mode,side}=this.stroke;
   for(let i=1;i<pts.length;i++)segment(pts[i-1],pts[i],mode==='spearhead'&&i===pts.length-1?'attack':'defend',side,.9);
  }
 }
 resolveFrontlineOrigins(targets:XY[],side?:Side):XY[]{
  return resolveFrontlineOrigins(this.frontline.modelData,(index)=>this.frontline.gridPhi(index),targets,side);
 }
 async finish(camera:Camera,state:MapState){
  const stroke=this.stroke;this.stroke=null;if(!stroke)return;
  const scene=this.frontline.scene;
  // 'spearhead': 纵深闪击
  if(stroke.mode==='spearhead'){
   const ptsPoly=stroke.pts.length>=2?stroke.pts:[stroke.from,stroke.to];
   if(polyLength(ptsPoly)/camera.scale<10){this.report('闪击轴线太短，请按住左键拖出纵深突击路径');this.redraw();return;}
   const len=polyLength(ptsPoly);
   const segCount=Math.max(2,Math.min(5,Math.round(len/45000)+1));
   const pts=samplePolyline(ptsPoly,segCount+1);
   const items:BattleOrderItem[]=[];
   for(let k=0;k<segCount;k++){
    items.push({from:pts[k],to:pts[k+1],kind:'attack',side:stroke.side,startOffset:k*1.8,duration:10,sectorMetres:14000,pressureGroundMetresPerSecond:11500,caption:'纵深闪击'});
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
   const items:BattleOrderItem[]=[];
   for(let k=0;k<segCount;k++)items.push({from:pts[k],to:pts[k+1],kind:'defend',side:stroke.side,caption:'筑垒防线'});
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
  const phi=(i:number)=>this.frontline.gridPhi(i);
  const side=battleSideAt(model,phi,point);
  if(!side){
   this.report('请点选当前交战区域内的地图位置');return;
  }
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
