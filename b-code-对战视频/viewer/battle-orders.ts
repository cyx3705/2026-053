import {cityPressureOrder} from '../contracts/director.js';
import {indexFrontDistance} from './front-distance.js';
import {analyzeFrontlineComponents,findNearestFrontlineComponent,type FrontlineComponentAnalysis,type FrontlineComponentInfo} from './front-components.js';
import type {Drive,GridModel,Point,Scenario,Scene} from '../contracts/battle-types.js';
import {
 CITY_ZH_NAMES,
 computeEncirclementJudgmentMetres,
 computeFrontlineOrderModifiers,
 computeGeographicDistanceMetres,
 computeGeographicGridCellMetres,
 computeMaxCityAdvanceDistanceMetres,
 computePointPressurePhysics
} from '../contracts/battle-script.js';
import type {WarFactions} from '../contracts/settlement.js';

type XY={x:number;y:number};
export interface BattleOrderItem {
 from?:XY;
 to?:XY;
 point?:XY;
 target?:XY;
 pressure?:number;
 side?:'red'|'blue';
 pointPush?:boolean;
 encirclePush?:boolean;
 cityPush?:boolean;
 cityAttackStage?:Drive['cityAttackStage'];
 guaranteed?:boolean;
 untilTarget?:boolean;
 kind?:'attack'|'defend'|'pressure'|'encircle';
 actor?:string;
 duration?:number;
 startOffset?:number;
 sectorMetres?:number;
 pressureGroundMetresPerSecond?:number;
 headingDegrees?:number;
 caption?:string;
 orderId?:string;
 orderKind?:string;
}

interface BattleOrderContext {
 model:GridModel;
 factions:WarFactions;
 simTime:number;
 remaining:number;
 getPhi:(index:number)=>number;
 probe:(x:number,y:number)=>{owner:string}|Promise<{owner:string}>;
 isCurrent?:()=>boolean;
}

export function factionForActor(factions:WarFactions,actor:string|undefined){
 if(actor&&factions.red.includes(actor))return 'red';
 if(actor&&factions.blue.includes(actor))return 'blue';
 return undefined;
}

export function battleSideAt(model:GridModel,getPhi:(index:number)=>number,point:XY){
 const {bounds:b,width:w,height:h}=model;
 if(!Number.isFinite(point.x)||!Number.isFinite(point.y)||point.x<b[0]||point.x>b[2]||point.y<b[1]||point.y>b[3])return undefined;
 const gx=Math.round((point.x-b[0])*(w-1)/(b[2]-b[0])),gy=Math.round((b[3]-point.y)*(h-1)/(b[3]-b[1]));
 const i=gy*w+gx;
 return model.domain[i]?(getPhi(i)<0?'red':'blue'):undefined;
}

export function estimateOutwardHeading(m:GridModel,getPhi:(index:number)=>number,x:number,y:number,isRed:boolean){
 if(!m?.domain)return 0;
 const w=m.width,h=m.height,b=m.bounds,dx=(b[2]-b[0])/(w-1),dy=(b[3]-b[1])/(h-1);
 const gx0=Math.max(1,Math.min(w-2,Math.round((x-b[0])/dx)));
 const gy0=Math.max(1,Math.min(h-2,Math.round((b[3]-y)/dy)));
 let sumGx=0,sumGy=0,weight=0;
 for(let oy=-2;oy<=2;oy++){
  const ny=gy0+oy;if(ny<1||ny>=h-1)continue;
  for(let ox=-2;ox<=2;ox++){
   const nx=gx0+ox;if(nx<1||nx>=w-1)continue;
   const i=ny*w+nx;
   if(!m.domain[i]||!m.domain[i-1]||!m.domain[i+1]||!m.domain[i-w]||!m.domain[i+w])continue;
   sumGx+=(getPhi(i+1)-getPhi(i-1))/(2*dx);
   sumGy+=(getPhi(i-w)-getPhi(i+w))/(2*dy);
   weight++;
  }
 }
 if(!weight||Math.hypot(sumGx,sumGy)<1e-12)return 0;
 const sign=isRed?1:-1;
 return Math.atan2(sign*sumGy,sign*sumGx)*180/Math.PI;
}

function detectEnclosedPocketPerimeter(
 model:GridModel,
 getPhi:(index:number)=>number,
 analysis:FrontlineComponentAnalysis,
 comp:FrontlineComponentInfo,
 side:'red'|'blue'
):Array<{x:number;y:number;headingDegrees:number}>{
 if(comp.spanKm>350)return [];
 const w=model.width,h=model.height,b=model.bounds;
 const dx=(b[2]-b[0])/Math.max(1,w-1),dy=(b[3]-b[1])/Math.max(1,h-1);
 const wantRed=side==='red';
 const cells:Array<{x:number;y:number;ang:number}>=[];
 for(let i=0;i<analysis.frontCompId.length;i++){
  if(analysis.frontCompId[i]!==comp.id)continue;
  if((getPhi(i)<0)!==wantRed)continue;
  const gx=i%w,gy=(i-gx)/w;
  const x=b[0]+gx*dx,y=b[3]-gy*dy;
  cells.push({x,y,ang:Math.atan2(y-comp.cy,x-comp.cx)});
 }
 if(cells.length<3)return [];
 const sortedAngs=cells.map(c=>c.ang).sort((a,b0)=>a-b0);
 let maxGap=(sortedAngs[0]+Math.PI*2)-sortedAngs[sortedAngs.length-1];
 for(let i=1;i<sortedAngs.length;i++){
  const gap=sortedAngs[i]-sortedAngs[i-1];
  if(gap>maxGap)maxGap=gap;
 }
 const coverage=Math.PI*2-maxGap;
 if(coverage<(240*Math.PI)/180)return [];
 const picked:typeof cells=[];
 const maxPts=Math.min(4,cells.length);
 let bestFirst=cells[0];
 picked.push(bestFirst);
 while(picked.length<maxPts){
  let next:typeof cells[number]|null=null,bestMinAng=-1;
  for(const c of cells){
   let minAng=Math.PI;
   for(const p of picked){
    let da=Math.abs(c.ang-p.ang);
    if(da>Math.PI)da=Math.PI*2-da;
    if(da<minAng)minAng=da;
   }
   if(minAng>bestMinAng){bestMinAng=minAng;next=c;}
  }
  if(!next||bestMinAng<Math.PI/4)break;
  picked.push(next);
 }
 if(picked.length<2)return [];
 const cgx=Math.max(0,Math.min(w-1,Math.round((comp.cx-b[0])/dx)));
 const cgy=Math.max(0,Math.min(h-1,Math.round((b[3]-comp.cy)/dy)));
 const cidx=cgy*w+cgx;
 const centerSameSide=Boolean(model.domain[cidx])&&((getPhi(cidx)<0)===wantRed);
 const degOffset=centerSameSide?0:180;
 return picked.map(p=>({
  x:Math.round(p.x),
  y:Math.round(p.y),
  headingDegrees:(p.ang*180)/Math.PI+degOffset
 }));
}

export async function resolveBattleOrders(items:BattleOrderItem[],{
 model,factions,simTime,remaining,getPhi,probe,isCurrent=()=>true
}:BattleOrderContext){
 const {bounds:b,metric}=model;
 const dx=(b[2]-b[0])/(model.width-1),dy=(b[3]-b[1])/(model.height-1);
 const solverCellMetres=Math.min(dx,dy)/metric;
 const geoCellMetres=computeGeographicGridCellMetres(b,model.width,model.height);
 const minLen=solverCellMetres;
 const defaultDur=Math.min(18,remaining);
 if(defaultDur<0.5)throw Error('交战时间已结束');
 let analysis:FrontlineComponentAnalysis|undefined;
 const resolved: {drive:Drive; command:Scenario['commands'][number]}[]=[];
 let noPush=0;
 for(const item of items){
  const isEnc=Boolean(item.kind==='encircle'||item.encirclePush);
  const isCity=Boolean(item.cityPush||(item.kind==='pressure'&&item.target&&!isEnc));
  const isGuaranteed=Boolean(item.guaranteed||(isCity&&item.untilTarget));
  const isPoint=Boolean(item.point||item.kind==='pressure'||item.pointPush||isEnc||isCity);
  const actorKey=item.actor?.trim().toLowerCase();
  let owner=actorKey?[...factions.red,...factions.blue].find(actor=>actor.toLowerCase()===actorKey):undefined;
  const actorSide=factionForActor(factions,owner);
  if(item.actor&&(!actorSide||item.side&&item.side!==actorSide))throw Error('指令所属国家必须在指定的交战阵营中');
  let resolvedSide=actorSide??item.side;
  const dur=item.duration!==undefined?Math.min(item.duration,remaining):Math.min(item.untilTarget?300:18,remaining);
  if(dur<0.4)continue;
  const itemStart=Math.max(0,Math.floor((simTime+(item.startOffset||0))/model.dt)*model.dt);
  if(isPoint){
   const basePhys=computePointPressurePhysics(item.pressure??(isCity?80:isEnc?75:50),geoCellMetres,solverCellMetres);
   if(basePhys.pressure===0||(item.pressureGroundMetresPerSecond!==undefined&&item.pressureGroundMetresPerSecond<=0)){noPush++;continue;}
   const origin=item.point??item.from??(isCity?item.target:undefined);
   if(!origin)continue;
   if(origin.x<b[0]||origin.x>b[2]||origin.y<b[1]||origin.y>b[3])throw Error('请在当前交战区范围内选择施压点');
   const tgt=item.target??item.to??(isCity?origin:undefined);
   if(isCity&&tgt&&(tgt.x<b[0]||tgt.x>b[2]||tgt.y<b[1]||tgt.y>b[3]))throw Error('请在当前交战区范围内选择目标城市');
   if(!resolvedSide){
    const pr=await probe(origin.x,origin.y);
    if(!isCurrent())throw Error('交战场景已改变');
    const probedSide=factionForActor(factions,pr.owner);
    if(probedSide)owner=pr.owner;
    resolvedSide=probedSide??battleSideAt(model,getPhi,origin);
   }
   owner??=resolvedSide&&factions[resolvedSide]?.[0];
   if(!owner||!resolvedSide)throw Error('该施压点没有所属阵营，请指定红方或蓝方');
   if(model.domain)analysis??=analyzeFrontlineComponents({width:model.width,height:model.height,bounds:b,domain:model.domain,phiAt:getPhi});
   const local=analysis?findNearestFrontlineComponent(analysis,model.width,model.height,b,origin.x,origin.y,resolvedSide,getPhi):null;
   const localSpanKm=local?.comp.spanKm??0;
   const mods=computeFrontlineOrderModifiers(localSpanKm);
   const phys=computePointPressurePhysics(item.pressure??(isCity?80:isEnc?75:50),geoCellMetres,solverCellMetres);
   const scaledPressureMps=Math.round(phys.pressureGroundMetresPerSecond*mods.speedScale);
   const pressureMps=item.pressureGroundMetresPerSecond??(isCity?Math.round(scaledPressureMps*(isGuaranteed?1.35:1.5)):scaledPressureMps);
   if(phys.pressure===0||pressureMps<=0){noPush++;continue;}
   const rawGapSolverM=tgt?Math.hypot(tgt.x-origin.x,tgt.y-origin.y)/metric:0;
   const encCapSolverM=(computeEncirclementJudgmentMetres(geoCellMetres)/Math.max(1,geoCellMetres))*solverCellMetres*1.2*mods.sectorScale;
   const encLenM=isEnc?Math.max(solverCellMetres*1.2,Math.min(encCapSolverM,rawGapSolverM||solverCellMetres*3)):0;
   const baseSectorGroundKm=(phys.sectorMetres/Math.max(1,solverCellMetres))*geoCellMetres/1000;
   const maxPointSectorSolver=(Math.max(baseSectorGroundKm,localSpanKm*0.25)*1000/Math.max(1,geoCellMetres))*solverCellMetres;
   const sector=item.sectorMetres!==undefined
    ?item.sectorMetres
    :(isCity
     ?(isGuaranteed
      ?Math.round(Math.min(115000,Math.max(phys.sectorMetres*mods.sectorScale,solverCellMetres*5.0,42000)))
      :Math.round(Math.max(phys.sectorMetres*mods.sectorScale,solverCellMetres*4.5,26000,rawGapSolverM*1.28+solverCellMetres*3.0)))
     :(isEnc
      ?Math.max(Math.round(phys.sectorMetres*mods.sectorScale),Math.round(Math.min(Math.max(18000,solverCellMetres*9)*mods.sectorScale,Math.max(solverCellMetres*2.2,encLenM*0.45))))
      :Math.round(Math.min(phys.sectorMetres*mods.sectorScale,maxPointSectorSolver))));
   let driveX=origin.x,driveY=origin.y;
   let heading=item.headingDegrees!==undefined
    ?item.headingDegrees
    :((isEnc||isCity)&&tgt&&rawGapSolverM>1e-3?Math.atan2(tgt.y-origin.y,tgt.x-origin.x)*180/Math.PI:estimateOutwardHeading(model,getPhi,origin.x,origin.y,resolvedSide==='red'));
   if(!isEnc&&!isCity&&item.headingDegrees===undefined&&local&&analysis){
    const gx=Math.max(0,Math.min(model.width-1,Math.round((origin.x-b[0])/dx)));
    const gy=Math.max(0,Math.min(model.height-1,Math.round((b[3]-origin.y)/dy)));
    const idx=gy*model.width+gx;
    const onEnemySide=Boolean(model.domain[idx])&&((getPhi(idx)<0)!==(resolvedSide==='red'));
    if(onEnemySide){
     driveX=Math.round(local.nearestWorld[0]);
     driveY=Math.round(local.nearestWorld[1]);
     const dToTarget=Math.hypot(origin.x-driveX,origin.y-driveY);
     if(dToTarget>1e-3)heading=Math.atan2(origin.y-driveY,origin.x-driveX)*180/Math.PI;
    }else{
     const nearPocket=Math.hypot(origin.x-local.comp.cx,origin.y-local.comp.cy)<=Math.max(solverCellMetres*metric*6,(local.comp.bounds[2]-local.comp.bounds[0])*1.2)||local.distWorld<=Math.max(solverCellMetres*metric*4,80000);
     const pocketPts=nearPocket?detectEnclosedPocketPerimeter(model,getPhi,analysis,local.comp,resolvedSide):[];
     if(pocketPts.length>=2){
      for(const pt of pocketPts){
       const drive={kind:'attack' as const,pointPush:true,encirclePush:false,actor:owner,x:pt.x,y:pt.y,headingDegrees:pt.headingDegrees,start:itemStart,duration:dur,rampSeconds:1,lengthMetres:0,sectorMetres:sector,pressureGroundMetresPerSecond:pressureMps};
       resolved.push({drive,command:{...drive,id:'pressure-',kind:'pressure' as const,caption:item.caption||'',side:resolvedSide,point:[pt.x,pt.y],pressure:phys.pressure,...(item.orderId?{orderId:item.orderId}:{}),...(item.orderKind?{orderKind:item.orderKind}:{})}});
      }
      continue;
     }
    }
   }
   if(isCity&&tgt){
    const drive:Drive={kind:'attack',cityPush:true,...(isGuaranteed?{guaranteed:true}:{}),...(item.untilTarget?{untilTarget:true,targetX:tgt.x,targetY:tgt.y}:{}),...(item.cityAttackStage?{cityAttackStage:item.cityAttackStage}:{}),launchX:origin.x,launchY:origin.y,actor:owner,x:tgt.x,y:tgt.y,headingDegrees:heading,start:itemStart,duration:dur,rampSeconds:item.cityAttackStage?.index?0.5:1,lengthMetres:0,sectorMetres:sector,pressureGroundMetresPerSecond:pressureMps};
    resolved.push({drive,command:{...drive,id:'city-pressure-',kind:'pressure',cityPush:true,...(isGuaranteed?{guaranteed:true}:{}),caption:item.caption||'',side:resolvedSide,point:[origin.x,origin.y],target:[tgt.x,tgt.y],pressure:phys.pressure,...(item.orderId?{orderId:item.orderId}:{}),...(item.orderKind?{orderKind:item.orderKind}:{})}});
    continue;
   }
   const targetPt=tgt??origin;
   const drive={kind:'attack' as const,pointPush:!isEnc,encirclePush:isEnc,...(item.untilTarget?{untilTarget:true,targetX:targetPt.x,targetY:targetPt.y}:{}),actor:owner,x:driveX,y:driveY,headingDegrees:heading,start:itemStart,duration:dur,rampSeconds:1,lengthMetres:encLenM,sectorMetres:sector,pressureGroundMetresPerSecond:pressureMps};
   resolved.push({drive,command:{...drive,id:(isEnc?'encircle-':'pressure-'),kind:(isEnc?'encircle':'pressure') as 'encircle'|'pressure',caption:item.caption||'',side:resolvedSide,point:[driveX,driveY],...(tgt?{target:[tgt.x,tgt.y]}:{}),pressure:phys.pressure,...(item.orderId?{orderId:item.orderId}:{}),...(item.orderKind?{orderKind:item.orderKind}:{})}});
   continue;
  }
  const kind:'attack'|'defend'=item.kind==='defend'?'defend':'attack';
  owner??=resolvedSide&&factions[resolvedSide]?.[0];
  if(!owner||!resolvedSide)throw Error('箭头必须指定红方或蓝方');
  const {from,to}=item;
  if(!from||!to)continue;
  if([from,to].some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<b[0]||p.x>b[2]||p.y<b[1]||p.y>b[3]))throw Error('请在当前交战区范围内画箭头');
  const length=Math.hypot(to.x-from.x,to.y-from.y)/metric;
  if(length<minLen)continue;
  const sector=item.sectorMetres!==undefined?item.sectorMetres:Math.max(model.dynamics.correlationGroundMetres*.8,Math.min(50000,length*.22));
  const pressure=item.pressureGroundMetresPerSecond!==undefined?item.pressureGroundMetresPerSecond:Math.min(26000,Math.max(5000,length/5));
  const drive={kind,actor:owner,x:from.x,y:from.y,headingDegrees:Math.atan2(to.y-from.y,to.x-from.x)*180/Math.PI,start:itemStart,duration:dur,rampSeconds:1,lengthMetres:length,sectorMetres:sector,pressureGroundMetresPerSecond:pressure};
  resolved.push({drive,command:{...drive,id:(kind==='defend'?'defense-':'arrow-'),caption:item.caption||'',side:resolvedSide,from:[from.x,from.y],to:[to.x,to.y],...(item.orderId?{orderId:item.orderId}:{}),...(item.orderKind?{orderKind:item.orderKind}:{})}});
 }
 if(!resolved.length&&(!noPush||noPush!==items.length))throw Error('施压点须在交战区有效范围内');
 return resolved;
}

export function inBattleDomain(geometry:Scene['political']['domain'],x:number,y:number){
 const polygons=geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates;
 return polygons.some((polygon:Point[][])=>{
  let inside=false;
  for(const ring of polygon)for(let i=1;i<ring.length;i++){
   const a=ring[i-1],b=ring[i];
   if((a[1]>y)!==(b[1]>y)&&x<a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1]))inside=!inside;
  }
  return inside;
 });
}

// Spread a small number of game markers across the current two-colour contour.
export function sampleFrontCells(model:GridModel,phi:(i:number)=>number,side:'red'|'blue'):XY[]{
 const {width:w,height:h,bounds:b,domain}=model;
 const dx=(b[2]-b[0])/(w-1),dy=(b[3]-b[1])/(h-1);
 const candidates:XY[]=[];
 if(w<2||h<2||dx<=0||dy<=0)return [];
 const red=side==='red';
 const other=(j:number)=>domain[j]&&(phi(j)<0)!==red;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=y*w+x;
  if(!domain[i]||(phi(i)<0)!==red)continue;
  if((x>0&&other(i-1))||(x<w-1&&other(i+1))||(y>0&&other(i-w))||(y<h-1&&other(i+w))){
   candidates.push({x:b[0]+x*dx,y:b[3]-y*dy});
  }
 }
 if(!candidates.length)return [];
 const points=[candidates[0]],distance=new Float64Array(candidates.length).fill(Infinity);
 const spacingSquared=(4*Math.max(dx,dy))**2;
 while(points.length<5){
  const last=points[points.length-1];let farthest=0;
  for(let i=0;i<candidates.length;i++){
   const p=candidates[i];
   distance[i]=Math.min(distance[i],(last.x-p.x)**2+(last.y-p.y)**2);
   if(distance[i]>distance[farthest])farthest=i;
  }
  if(distance[farthest]<spacingSquared)break;
  points.push(candidates[farthest]);
 }
 return points;
}

export function resolveFrontlineOrigins(m:GridModel|undefined,getPhi:(index:number)=>number,targets:XY[],side?:'red'|'blue'):XY[]{
 if(!m?.domain||!targets.length)return [];
 const w=m.width,h=m.height,b=m.bounds,dx=(b[2]-b[0])/(w-1),dy=(b[3]-b[1])/(h-1);
 // Determine which side lies inside the dragged target zone (targetSign = +1 if phi>0 owns targets, -1 if phi<0 owns targets).
 let sumSign=0;
 for(const q of targets){
  const gx=Math.round((q.x-b[0])/dx),gy=Math.round((b[3]-q.y)/dy);
  if(gx<0||gx>=w||gy<0||gy>=h)continue;
  const idx=gy*w+gx;
  if(m.domain[idx])sumSign+=getPhi(idx)>=0?1:-1;
 }
 const red=side?side==='red':sumSign>=0;
 const targetSign=red?1:-1;
 // Gather active frontline cells on the attacker's side bordering enemy cells.
 const frontPts:XY[]=[];
 for(let gy=0;gy<h;gy++){
  for(let gx=0;gx<w;gx++){
   const idx=gy*w+gx;
   const phi=getPhi(idx);
   if(!m.domain[idx]||(phi<0)!==red)continue;
   let touchesEnemy=false,bestIx=gx,bestIy=gy,bestVal=phi*targetSign;
   for(const [ox,oy] of [[1,0],[-1,0],[0,1],[0,-1]]){
    const nx=gx+ox,ny=gy+oy;
    if(nx<0||nx>=w||ny<0||ny>=h)continue;
    const ni=ny*w+nx;if(!m.domain[ni])continue;
    const neighborPhi=getPhi(ni),nv=neighborPhi*targetSign;
    if((neighborPhi<0)!==red)touchesEnemy=true;
    else if(nv<bestVal){bestVal=nv;bestIx=nx;bestIy=ny;}
   }
   if(touchesEnemy)frontPts.push({x:b[0]+bestIx*dx,y:b[3]-bestIy*dy});
  }
 }
 if(!frontPts.length)return [];
 const minLengthSquared=side?Math.min(dx,dy)**2:0;
 return targets.map(q=>{
  let best=frontPts[0],bestD2=Infinity;
  for(const fp of frontPts){
   const d2=(fp.x-q.x)*(fp.x-q.x)+(fp.y-q.y)*(fp.y-q.y);
   if(d2>=minLengthSquared&&d2<bestD2){bestD2=d2;best=fp;}
  }
  return best;
 });
}

export interface CityCandidate {
 name?:string;
 id?:string;
 zhName?:string;
 x?:number;
 y?:number;
 world?:Point;
 capital?:boolean;
 pop?:number;
}

export interface ResolvedTargetCity {
 name:string;
 id?:string;
 zhName?:string;
 x:number;
 y:number;
 capital?:boolean;
 pop?:number;
}

function stripDiacritics(value:string):string{
 return value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/ł/g,'l').replace(/Ł/g,'L');
}

export function parseCityAdvanceText(raw:string):string{
 let s=String(raw||'').trim();
 if(!s)return '';
 s=s.replace(/^[,，。.;；:：\s]+|[,，。.;；:：\s]+$/g,'');
 s=s.replace(/^(?:向|朝|往|对|从战线)?(?:全力|快速|集中|多路|分路|全面)?(?:推进到|推进至|推进向|进军到|进军至|攻占|攻打|进攻|打到|打向|合围|直指|夺取|拿下|推进|进军|向|朝|往)\s*/,'');
 s=s.replace(/\s*(?:方向|一带|周边|地区|城市|市|城)?(?:推进|进攻|进军|合围|攻势)?$/,'');
 s=s.replace(/^(?:advance\s+to|push\s+to|attack|capture|toward|towards)\s+/i,'');
 return s.trim();
}

function collectDedupedCities(cities:CityCandidate[]):ResolvedTargetCity[]{
 const deduped=new Map<string,ResolvedTargetCity>();
 for(const c of cities){
  const x=typeof c.x==='number'&&Number.isFinite(c.x)?c.x:(Array.isArray(c.world)&&Number.isFinite(c.world[0])?c.world[0]:NaN);
  const y=typeof c.y==='number'&&Number.isFinite(c.y)?c.y:(Array.isArray(c.world)&&Number.isFinite(c.world[1])?c.world[1]:NaN);
  const name=String(c.name||c.id||c.zhName||'').trim();
  if(!Number.isFinite(x)||!Number.isFinite(y)||!name)continue;
  const zhName=c.zhName||CITY_ZH_NAMES[c.id||'']||CITY_ZH_NAMES[name]||CITY_ZH_NAMES[stripDiacritics(name)];
  const key=`${Math.round(x/1000)}:${Math.round(y/1000)}:${name.toLowerCase()}`;
  const existing=deduped.get(key);
  if(!existing){
   deduped.set(key,{name,...(c.id?{id:c.id}:{}),...(zhName?{zhName}:{}),x,y,capital:Boolean(c.capital),pop:typeof c.pop==='number'?c.pop:0});
  }else{
   if(!existing.zhName&&zhName)existing.zhName=zhName;
   if(!existing.capital&&c.capital)existing.capital=true;
   if((c.pop??0)>(existing.pop??0))existing.pop=c.pop;
  }
 }
 return Array.from(deduped.values());
}

export function resolveTargetCity(
 query:string,
 cities:CityCandidate[],
 bounds?:[number,number,number,number]
):ResolvedTargetCity|null{
 const parsed=parseCityAdvanceText(query)||String(query||'').trim();
 if(!parsed||!cities?.length)return null;
 const qNorm=parsed.toLowerCase();
 const qAscii=stripDiacritics(qNorm);
 const inBounds=(c:ResolvedTargetCity)=>!bounds||(c.x>=bounds[0]&&c.x<=bounds[2]&&c.y>=bounds[1]&&c.y<=bounds[3]);
 let best:ResolvedTargetCity|null=null;
 let bestScore=-1;
 for(const c of collectDedupedCities(cities)){
  const labels=[c.name,c.zhName,c.id].filter((v):v is string=>Boolean(v));
  let matchTier=0;
  for(const lbl of labels){
   const lNorm=lbl.toLowerCase();
   const lAscii=stripDiacritics(lNorm);
   if(lNorm===qNorm||lAscii===qAscii){matchTier=Math.max(matchTier,3);break;}
   if(lNorm.startsWith(qNorm)||lAscii.startsWith(qAscii)){matchTier=Math.max(matchTier,2);}
   else if(lNorm.includes(qNorm)||lAscii.includes(qAscii)){matchTier=Math.max(matchTier,1);}
  }
  if(!matchTier)continue;
  const score=matchTier*100000+(inBounds(c)?10000:0)+(c.capital?1000:0)+Math.min(999,Math.round((c.pop||0)/10000));
  if(score>bestScore){bestScore=score;best=c;}
 }
 return best;
}

export function planCityAdvancePressure(
 model:GridModel,
 getPhi:(index:number)=>number,
 target:ResolvedTargetCity,
 opts?:{
  factions?:WarFactions;
  side?:'red'|'blue';
  duration?:number;
  pressure?:number;
  maxDistanceMetres?:number;
  allowDistant?:boolean;
  guaranteed?:boolean;
  untilTarget?:boolean;
  staged?:boolean;
  candidates?:CityCandidate[];
 }
){
 const b=model.bounds,w=model.width,h=model.height,metric=model.metric||1;
 const dx=(b[2]-b[0])/(w-1),dy=(b[3]-b[1])/(h-1);
 const cityLabel=target.zhName||target.name;
 if(target.x<b[0]||target.x>b[2]||target.y<b[1]||target.y>b[3]){
  throw Error(`目标城市「${cityLabel}」不在当前交战区范围内`);
 }
 const tgx=Math.max(0,Math.min(w-1,Math.round((target.x-b[0])/dx)));
 const tgy=Math.max(0,Math.min(h-1,Math.round((b[3]-target.y)/dy)));
 const phiTarget=getPhi(tgy*w+tgx);
 const targetSign=phiTarget>=0?1:-1;
 const attackerSide:'red'|'blue'=targetSign>0?'red':'blue';
 if(opts?.side&&opts.side!==attackerSide){
  throw Error(`目标城市「${cityLabel}」已在本方控制区内`);
 }
 const actor=attackerSide==='red'
  ?(opts?.factions?.red[0]??model.participants?.[0]??'red')
  :(opts?.factions?.blue[0]??model.participants?.[1]??'blue');

 type FrontCell={gx:number;gy:number;x:number;y:number;dist:number;geoDist:number;compId:number};
 const allFront:FrontCell[]=[];
 const dom=model.domain;
 const analysis=analyzeFrontlineComponents({width:w,height:h,bounds:b,domain:dom,phiAt:getPhi});
 const tgtPt:Point=[target.x,target.y];
 for(let gy=0;gy<h;gy++){
  for(let gx=0;gx<w;gx++){
   const idx=gy*w+gx;
   if(!dom[idx]||getPhi(idx)*targetSign>=0)continue;
   let touchesEnemy=false;
   for(const [ox,oy] of [[1,0],[-1,0],[0,1],[0,-1]]){
    const nx=gx+ox,ny=gy+oy;
    if(nx<0||nx>=w||ny<0||ny>=h)continue;
    const ni=ny*w+nx;
    if(dom[ni]&&getPhi(ni)*targetSign>=0){touchesEnemy=true;break;}
   }
   if(!touchesEnemy)continue;
   const x=b[0]+gx*dx,y=b[3]-gy*dy;
   const dist=Math.hypot(target.x-x,target.y-y);
   const geoDist=computeGeographicDistanceMetres([x,y],tgtPt);
   allFront.push({gx,gy,x,y,dist,geoDist,compId:analysis.frontCompId[idx]});
  }
 }
 if(!allFront.length){
  throw Error(`未能定位朝向「${cityLabel}」的有效战线`);
 }

 let nearest=allFront[0];
 for(const c of allFront)if(c.geoDist<nearest.geoDist)nearest=c;
 const localComp=nearest.compId>=0?analysis.components[nearest.compId]:undefined;
 const scopedFront=nearest.compId>=0?allFront.filter(c=>c.compId===nearest.compId):allFront;
 const activeFront=scopedFront.length?scopedFront:allFront;
 const mods=computeFrontlineOrderModifiers(localComp?.spanKm??0);
 const frontDistGeoM=nearest.geoDist;
 const baseMaxDistGeoM=computeMaxCityAdvanceDistanceMetres(b,w,h);
 const maxDistGeoM=opts?.maxDistanceMetres??Math.min(350000,Math.round(baseMaxDistGeoM*mods.sectorScale));
 if(!opts?.allowDistant&&frontDistGeoM>maxDistGeoM){
  let suggestions='';
  if(opts?.candidates?.length){
   const nearby:{label:string;km:number}[]=[];
   const nearestFront=indexFrontDistance(allFront.map(f=>[f.x,f.y]));
   for(const cand of collectDedupedCities(opts.candidates)){
    if(cand.x<b[0]||cand.x>b[2]||cand.y<b[1]||cand.y>b[3])continue;
    const cgx=Math.max(0,Math.min(w-1,Math.round((cand.x-b[0])/dx)));
    const cgy=Math.max(0,Math.min(h-1,Math.round((b[3]-cand.y)/dy)));
    const cidx=cgy*w+cgx;
    if(!dom[cidx]||(getPhi(cidx)>=0?1:-1)!==targetSign)continue;
    const minG=nearestFront([cand.x,cand.y],maxDistGeoM);
    if(minG<=maxDistGeoM){
     nearby.push({label:cand.zhName||cand.name,km:Math.round(minG/1000)});
    }
   }
   nearby.sort((a,b0)=>a.km-b0.km);
   if(nearby.length){
    suggestions=nearby.slice(0,5).map(n=>`${n.label}(${n.km}km)`).join('、');
   }
  }
  throw Error(`目标城市「${cityLabel}」距离当前战线约 ${Math.round(frontDistGeoM/1000)} km，超过允许上限（${Math.round(maxDistGeoM/1000)} km），城市不允许距离战线过远${suggestions?`（当前可选前沿目标：${suggestions}）`:''}`);
 }

 const cellWorld=Math.min(dx,dy);
 const bandLimit=Math.max(nearest.dist*1.45,nearest.dist+cellWorld*5);
 let sumW=0,sumX=0,sumY=0;
 for(const c of activeFront){
  if(c.dist>bandLimit)continue;
  const wCell=1/Math.max(cellWorld,c.dist);
  sumW+=wCell;sumX+=c.x*wCell;sumY+=c.y*wCell;
 }
 const approachX=sumW>0?sumX/sumW:nearest.x;
 const approachY=sumW>0?sumY/sumW:nearest.y;

 const guaranteed=Boolean(opts?.guaranteed);
 const untilTarget=opts?.untilTarget??guaranteed;
 const duration=opts?.duration??(guaranteed?300:18);
 const pressure=Math.max(10,Math.min(100,Math.round(opts?.pressure??(guaranteed?78:80))));
 const solverCellMetres=cellWorld/metric;
 const geoCellMetres=computeGeographicGridCellMetres(b,w,h);
 const phys=computePointPressurePhysics(pressure,geoCellMetres,solverCellMetres);
 const pressureGroundMetresPerSecond=Math.round(phys.pressureGroundMetresPerSecond*mods.speedScale*(guaranteed?1.35:1.5));
 const sectorMetres=guaranteed
  ?Math.round(Math.min(115000,Math.max(phys.sectorMetres*mods.sectorScale,solverCellMetres*5.0,42000)))
  :Math.round(Math.max(phys.sectorMetres*mods.sectorScale,solverCellMetres*4.5,26000,(nearest.dist/metric)*1.28+solverCellMetres*3.0));
 const point:Point=opts?.staged?[Math.round(nearest.x),Math.round(nearest.y)]:[Math.round(approachX),Math.round(approachY)];
 const targetPt:Point=[Math.round(target.x),Math.round(target.y)];
 const cityWaypoints:Point[]=[];
 if(opts?.staged){
  const count=Math.min(6,Math.ceil(frontDistGeoM/Math.max(65000,geoCellMetres*4)));
  let previous=-1;
  for(let stage=1;stage<count;stage++){
   const f=stage/count;
   const x=point[0]+(targetPt[0]-point[0])*f,y=point[1]+(targetPt[1]-point[1])*f;
   const gx=Math.round((x-b[0])/dx),gy=Math.round((b[3]-y)/dy),idx=gy*w+gx;
   if(idx===previous||idx===tgy*w+tgx||!dom[idx]||model.sea?.[idx]||(getPhi(idx)<0)===(attackerSide==='red'))continue;
   cityWaypoints.push([Math.round(b[0]+gx*dx),Math.round(b[3]-gy*dy)]);
   previous=idx;
  }
 }
 const plan={
  city:{name:target.name,...(target.zhName?{zhName:target.zhName}:{}),world:targetPt},
  side:attackerSide,actor,point,target:targetPt,pressure,duration,
  ...(untilTarget?{untilTarget:true}:{}),
  ...(guaranteed?{guaranteed:true}:{}),
  sectorMetres,
  frontDistanceKm:Math.round(frontDistGeoM/1000),
  maxFrontDistanceKm:Math.round(maxDistGeoM/1000),
  ...(opts?.staged?{cityWaypoints}:{}),
 };
 const item:BattleOrderItem={
  ...cityPressureOrder(plan),pressureGroundMetresPerSecond,
  point:{x:point[0],y:point[1]},target:{x:targetPt[0],y:targetPt[1]},
 };
 return {...plan,items:[item]};
}

/** Plans a single-point pincer encirclement: the clicked point lies on the side to be encircled, and two flanking wings advance from the opposite frontline to enclose it. */
export function planSinglePointPincer(
 model:GridModel,
 getPhi:(index:number)=>number,
 targetPoint:{x:number;y:number},
 opts?:{
  factions?:WarFactions;
  side?:'red'|'blue';
  pressure?:number;
  duration?:number;
 }
){
 const b=model.bounds,w=model.width,h=model.height;
 const dx=(b[2]-b[0])/(w-1),dy=(b[3]-b[1])/(h-1);
 const tgx=Math.round((targetPoint.x-b[0])/dx),tgy=Math.round((b[3]-targetPoint.y)/dy);
 if(tgx<0||tgx>=w||tgy<0||tgy>=h||!model.domain[tgy*w+tgx]){
  throw Error('请点选当前交战区域内的地图位置');
 }
 const phiTarget=getPhi(tgy*w+tgx);
 const clickedSide:'red'|'blue'=phiTarget<0?'red':'blue';
 const attackerSide:'red'|'blue'=opts?.side??(phiTarget>=0?'red':'blue');
 const targetSign=attackerSide==='red'?1:-1;
 const actor=attackerSide==='red'
  ?(opts?.factions?.red[0]??model.participants?.[0]??'red')
  :(opts?.factions?.blue[0]??model.participants?.[1]??'blue');

 type FrontCell={x:number;y:number;dist:number;compId:number};
 const allFront:FrontCell[]=[];
 const dom=model.domain;
 const analysis=analyzeFrontlineComponents({width:w,height:h,bounds:b,domain:dom,phiAt:getPhi});
 for(let gy=0;gy<h;gy++){
  for(let gx=0;gx<w;gx++){
   const idx=gy*w+gx;
   if(!dom[idx]||getPhi(idx)*targetSign>=0)continue;
   let touchesEnemy=false;
   for(const [ox,oy] of [[1,0],[-1,0],[0,1],[0,-1]]){
    const nx=gx+ox,ny=gy+oy;
    if(nx<0||nx>=w||ny<0||ny>=h)continue;
    const ni=ny*w+nx;
    if(dom[ni]&&getPhi(ni)*targetSign>=0){touchesEnemy=true;break;}
   }
   if(!touchesEnemy)continue;
   const x=b[0]+gx*dx,y=b[3]-gy*dy;
   allFront.push({x,y,dist:Math.hypot(targetPoint.x-x,targetPoint.y-y),compId:analysis.frontCompId[idx]});
  }
 }
 if(!allFront.length){
  throw Error('当前战线没有可发起钳形合围的前沿阵地');
 }

 const localComp=findNearestFrontlineComponent(analysis,w,h,b,targetPoint.x,targetPoint.y,attackerSide,getPhi)?.comp;
 const scopedFront=localComp?allFront.filter(c=>c.compId===localComp.id):allFront;
 const activeFront=scopedFront.length?scopedFront:allFront;
 const mods=computeFrontlineOrderModifiers(localComp?.spanKm??0);

 let nearest=activeFront[0];
 for(const c of activeFront)if(c.dist<nearest.dist)nearest=c;
 const cellWorld=Math.min(dx,dy);
 let effectiveTarget=targetPoint;
 let rawLen=Math.max(cellWorld,nearest.dist);
 let ux=(effectiveTarget.x-nearest.x)/rawLen,uy=(effectiveTarget.y-nearest.y)/rawLen;
 if(clickedSide===attackerSide){
  const outDx=localComp?nearest.x-localComp.cx:0,outDy=localComp?nearest.y-localComp.cy:0;
  const outMag=Math.hypot(outDx,outDy);
  if(outMag>1e-3){
   ux=outDx/outMag;uy=outDy/outMag;
  }else{
   const deg=estimateOutwardHeading(model,getPhi,nearest.x,nearest.y,attackerSide==='red');
   const rad=deg*Math.PI/180;
   ux=Math.cos(rad);uy=Math.sin(rad);
  }
  const projectDist=Math.max(cellWorld*4,(localComp?.spanKm??80)*1000*0.5);
  effectiveTarget={
   x:Math.round(Math.max(b[0],Math.min(b[2],nearest.x+ux*projectDist))),
   y:Math.round(Math.max(b[1],Math.min(b[3],nearest.y+uy*projectDist)))
  };
  rawLen=Math.max(cellWorld,Math.hypot(effectiveTarget.x-nearest.x,effectiveTarget.y-nearest.y));
  ux=(effectiveTarget.x-nearest.x)/rawLen;
  uy=(effectiveTarget.y-nearest.y)/rawLen;
 }
 const px=-uy,py=ux;
 // Step 1 uses farther flanking origins on the attacking frontline; Step 2 hooks inward from mid-flank waypoints to a rear apex, forming a 2-step, 4-direction pentagon around effectiveTarget.
 const idealWing=Math.max(cellWorld*7,Math.min(cellWorld*24*mods.sectorScale,rawLen*1.15));

 const pickFlank=(sign:1|-1):FrontCell=>{
  let best:FrontCell|null=null,bestScore=Infinity;
  for(const c of activeFront){
   const lat=((c.x-nearest.x)*px+(c.y-nearest.y)*py)*sign;
   if(lat<=cellWorld*1.5)continue;
   const score=c.dist*0.6+Math.abs(lat-idealWing);
   if(score<bestScore){bestScore=score;best=c;}
  }
  return best??nearest;
 };

 const leftOrigin=pickFlank(1);
 const rightOrigin=pickFlank(-1);
 const clampPt=(x:number,y:number):{x:number;y:number}=>({
  x:Math.round(Math.max(b[0],Math.min(b[2],x))),
  y:Math.round(Math.max(b[1],Math.min(b[3],y)))
 });
 const midForward=Math.max(cellWorld*3,rawLen*0.75);
 const midWing=Math.max(cellWorld*6,Math.min(cellWorld*20*mods.sectorScale,rawLen*0.85));
 const leftMid=clampPt(nearest.x+ux*midForward+px*midWing,nearest.y+uy*midForward+py*midWing);
 const rightMid=clampPt(nearest.x+ux*midForward-px*midWing,nearest.y+uy*midForward-py*midWing);
 const overshoot=Math.max(cellWorld*3,Math.min(cellWorld*8*mods.sectorScale,rawLen*0.35));
 const pinchApex=clampPt(effectiveTarget.x+ux*overshoot,effectiveTarget.y+uy*overshoot);
 const pressure=Math.max(10,Math.min(100,Math.round(opts?.pressure??75)));
 const duration=opts?.duration??18;
 const step1Dur=Math.max(6,Math.round(duration*0.65));
 const step2Delay=Math.max(3,Math.round(duration*0.35));
 const step2Dur=Math.max(6,Math.round(duration*0.65));
 const items:BattleOrderItem[]=[
  {
   kind:'encircle',
   actor,
   side:attackerSide,
   point:{x:Math.round(leftOrigin.x),y:Math.round(leftOrigin.y)},
   target:leftMid,
   pressure,
   startOffset:0,
   duration:step1Dur,
   caption:'钳形合围'
  },
  {
   kind:'encircle',
   actor,
   side:attackerSide,
   point:{x:Math.round(rightOrigin.x),y:Math.round(rightOrigin.y)},
   target:rightMid,
   pressure,
   startOffset:0,
   duration:step1Dur,
   caption:'钳形合围'
  },
  {
   kind:'encircle',
   actor,
   side:attackerSide,
   point:leftMid,
   target:pinchApex,
   pressure,
   startOffset:step2Delay,
   duration:step2Dur,
   caption:'钳形合围'
  },
  {
   kind:'encircle',
   actor,
   side:attackerSide,
   point:rightMid,
   target:pinchApex,
   pressure,
   startOffset:step2Delay,
   duration:step2Dur,
   caption:'钳形合围'
  }
 ];

 return{
  side:attackerSide,
  actor,
  target:{x:Math.round(effectiveTarget.x),y:Math.round(effectiveTarget.y)},
  pressure,
  duration,
  items
 };
}
