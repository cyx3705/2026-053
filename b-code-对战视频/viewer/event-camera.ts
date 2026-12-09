import type {Camera,Point} from '../contracts/battle-types.js';
import {DEG,EARTH_R,GlobeCamera,clamp,lonLatToMercator,wrapLon} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import {eventDuration,isOnMapChronicleEvent,type BattleChronicleEvent} from '../contracts/battle-script.js';
import {fitDeclarationOutlines,type DeclarationOutline,type DeclarationViewport} from './declaration-camera.js';

export const EVENT_ADJUST_SECONDS=1.6;
export const EVENT_MARKER_TAIL_SECONDS=3;
const PADDING=.06;

type EventShot=BattleChronicleEvent&{point:Point};
type Viewport=DeclarationViewport;
type ShotGroup={event:EventShot;events:EventShot[];sites:Point[]};
type MarkerWindow={start:number;end:number};
export type MarkerPlayback={time:number;windows:ReadonlyMap<string,MarkerWindow>};

function groupShots(events:readonly BattleChronicleEvent[]):ShotGroup[]{
 const groups:ShotGroup[]=[];
 for(const event of events){
  if(!isOnMapChronicleEvent(event))continue;
  const sites=[event.point,...(event.origins??[]),...(event.targets??[])];
  if(event.to)sites.push(event.to);
  const previous=groups.at(-1);
  if(previous?.event.time===event.time){
   previous.events.push(event);
   previous.sites.push(...sites);
  }else groups.push({event,events:[event],sites});
 }
 return groups;
}

function ease(progress:number){
 const t=clamp(progress,0,1);
 return t*t*t*(10+t*(-15+6*t));
}

function activeUntil(shot:ShotGroup){
 return Math.max(EVENT_ADJUST_SECONDS,...shot.events.map(eventDuration));
}

function markerWindow(shot:ShotGroup,start:number):MarkerWindow{
 return {start,end:start+activeUntil(shot)+EVENT_ADJUST_SECONDS+EVENT_MARKER_TAIL_SECONDS};
}

function inFrame(camera:Camera,points:readonly Point[],view:Viewport,padding:number,globe?:GlobeCamera){
 const halfW=view.width*(.5-padding),halfH=view.height*(.5-padding);
 if(!globe)return points.every(([x,y])=>
  Math.abs(x-camera.x)<=halfW*camera.scale&&Math.abs(y-camera.y)<=halfH*camera.scale);
 globe.syncFromMercator(camera);
 const frame=globe.frame(view.width,view.height);
 return points.every(([x,y])=>{
  const p=globe.projectMercator(x,y,frame);
  return p.visible&&p.limb>=0&&Math.abs(p.x-view.width/2)<=halfW&&Math.abs(p.y-view.height/2)<=halfH;
 });
}

const offsetX=(x:number,globe:boolean)=>globe?wrapLon(x/EARTH_R)*EARTH_R:x;

function outlinePoints(ring:readonly Point[]):Point[]{
 // Retain the actual directional extrema in addition to evenly spaced contour samples.
 let west=ring[0],east=west,south=west,north=west;
 const sampled:Point[]=[];
 const stride=Math.max(1,Math.floor(ring.length/24));
 for(let i=0;i<ring.length;i++){
  const p=ring[i];
  if(i%stride===0)sampled.push(p);
  if(p[0]<west[0])west=p;
  if(p[0]>east[0])east=p;
  if(p[1]<south[1])south=p;
  if(p[1]>north[1])north=p;
 }
 return ring.length?[...sampled,west,east,south,north]:[];
}

function closerFrame(base:Camera,focus:Camera,points:readonly Point[],view:Viewport,globe?:GlobeCamera){
 const scale=Math.max(base.scale,focus.scale);
 const zoomOut=Math.max(scale,base.scale*1.24);
 const fits=(camera:Camera)=>inFrame(camera,points,view,PADDING,globe);
 if(fits({...base,scale:zoomOut})){
  let low=base.scale,high=zoomOut;
  for(let i=0;i<9;i++){
   const mid=(low+high)*.5;
   if(fits({...base,scale:mid}))high=mid;else low=mid;
  }
  return {...base,scale:high};
 }

 const dx=offsetX(focus.x-base.x,view.globe),dy=focus.y-base.y;
 const at=(t:number):Camera=>({x:offsetX(base.x+dx*t,view.globe),y:base.y+dy*t,scale:zoomOut});
 if(!fits(at(1)))return {...focus,scale};
 let low=0,high=1;
 for(let i=0;i<9;i++){
  const mid=(low+high)*.5;
  if(fits(at(mid)))high=mid;else low=mid;
 }
 return at(high);
}

class EventCameraAdjustments{
 private globe=new GlobeCamera();
 private plans=new WeakMap<ShotGroup,{key:string;points:Point[];whole?:Camera;sites?:Camera}>();
 constructor(private readonly outline?:DeclarationOutline){}

 private target(shot:ShotGroup,base:Camera,view:Viewport){
  const camEvents=shot.events.filter(event=>event.id!=='auto-war-decl'&&event.id!=='auto-settlement');
  if(!camEvents.length)return;
  const camSites=camEvents.flatMap(event=>{
   const s=[event.point,...(event.origins??[]),...(event.targets??[])];
   if(event.to)s.push(event.to);
   return s;
  });
  const globe=view.globe?this.globe:undefined;
  if(globe){globe.pitch=view.pitch??0;globe.bearing=view.bearing??0;}
  if(inFrame(base,camSites,view,0,globe))return;

  const key=`${view.width}:${view.height}:${view.globe}:${view.pitch??0}:${view.bearing??0}`;
  let plan=this.plans.get(shot);
  if(plan?.key!==key){
   const countries=new Set(camEvents.flatMap(event=>event.countries??[]));
   const points=[...camSites];
   const localDistance=1600000;
   for(const id of countries){
    const rings=this.outline?.(id,shot.event.time);
    if(!rings)continue;
    for(const ring of rings){
     const samples=outlinePoints(ring);
     if(samples.some(([x,y])=>camSites.some(([sx,sy])=>
      Math.hypot(offsetX(x-sx,view.globe),y-sy)<=localDistance)))points.push(...samples);
    }
   }
   plan={key,points,whole:fitDeclarationOutlines(points,view),sites:fitDeclarationOutlines(camSites,view)};
   this.plans.set(shot,plan);
  }
  const wholeFits=plan.whole&&plan.whole.scale<=base.scale*1.55;
  const points=wholeFits?plan.points:camSites;
  const framing=wholeFits?plan.whole:plan.sites;
  if(!framing)return;
  const target=closerFrame(base,framing,points,view,globe);
  const originalSubject:Point=[base.x,base.y];
  if(inFrame(target,[originalSubject],view,PADDING,globe))return target;
  // A wider correction must still keep the subject of the authored shot in frame.
  const together=[originalSubject,...points];
  const overview=fitDeclarationOutlines(together,view);
  if(overview)return closerFrame(base,overview,together,view,globe);
 }

 sample(shots:Iterable<{shot:ShotGroup;elapsed:number}>,base:Camera,view:Viewport){
  let x=0,y=0,scale=0,total=0,moving=false;
  for(const {shot,elapsed} of shots){
   const end=activeUntil(shot);
   if(elapsed<0||elapsed>=end+EVENT_ADJUST_SECONDS)continue;
   const progress=ease(elapsed/EVENT_ADJUST_SECONDS)*ease((end+EVENT_ADJUST_SECONDS-elapsed)/EVENT_ADJUST_SECONDS);
   if(progress<=0)continue;
   const target=this.target(shot,base,view);
   if(!target)continue;
   total+=progress;
   x+=offsetX(target.x-base.x,view.globe)*progress;
   y+=(target.y-base.y)*progress;
   scale+=Math.log(target.scale/base.scale)*progress;
   moving||=elapsed<EVENT_ADJUST_SECONDS||elapsed>end;
  }
  if(!total)return;
  const divisor=Math.max(1,total);
  return {pose:{x:offsetX(base.x+x/divisor,view.globe),y:base.y+y/divisor,scale:base.scale*Math.exp(scale/divisor)},moving};
 }
}

function lastAt(items:readonly ShotGroup[],time:number){
 let lo=0,hi=items.length;
 while(lo<hi){
  const mid=(lo+hi)>>>1;
  if(items[mid].event.time<=time)lo=mid+1;else hi=mid;
 }
 return lo-1;
}

/** Compose an event offset onto the current authored camera at each sampled frame. */
export class EventCameraTimeline{
 private source?:readonly BattleChronicleEvent[];
 private shots:ShotGroup[]=[];
 private windowLength=0;
 private markerWindows=new Map<string,MarkerWindow>();
 private adjustments:EventCameraAdjustments;

 constructor(outline?:DeclarationOutline){this.adjustments=new EventCameraAdjustments(outline);}

 private prepare(events:readonly BattleChronicleEvent[]){
  if(this.source===events)return;
  this.source=events;
  this.shots=groupShots(events);
  this.windowLength=0;
  this.markerWindows=new Map();
  for(const shot of this.shots){
   const window=markerWindow(shot,shot.event.time);
   this.windowLength=Math.max(this.windowLength,activeUntil(shot)+EVENT_ADJUST_SECONDS);
   for(const event of shot.events)this.markerWindows.set(event.id,window);
  }
 }

 poseAt(events:readonly BattleChronicleEvent[],time:number,base:Camera,view:Viewport):Camera{
  this.prepare(events);
  const start=lastAt(this.shots,time-this.windowLength)+1;
  const end=lastAt(this.shots,time)+1;
  const active=this.shots.slice(start,end).map(shot=>({shot,elapsed:time-shot.event.time}));
  return this.adjustments.sample(active,base,view)?.pose??base;
 }

 markerPlaybackAt(events:readonly BattleChronicleEvent[],time:number):MarkerPlayback{
  this.prepare(events);
  return {time,windows:this.markerWindows};
 }
}

/** Live reveals use wall time and leave the operator's camera as the base. */
export class LiveEventCamera{
 private source?:readonly BattleChronicleEvent[];
 private shots:ShotGroup[]=[];
 private active:Array<{shot:ShotGroup;start:number;window:MarkerWindow}>=[];
 private markerWindows=new Map<string,MarkerWindow>();
 private lastTime=-Infinity;
 private adjustments:EventCameraAdjustments;

 constructor(outline?:DeclarationOutline){this.adjustments=new EventCameraAdjustments(outline);}

 sample(events:readonly BattleChronicleEvent[],time:number,now:number,camera:Camera,view:Viewport){
  if(time<this.lastTime-0.05)this.reset();
  const crossedFrom=this.lastTime;
  this.lastTime=time;
  if(this.source!==events){
   this.source=events;
   this.shots=groupShots(events);
  }
  const wallTime=now/1000;
  const latest=lastAt(this.shots,time+1e-6);
  const start=crossedFrom===-Infinity||time-crossedFrom>12?latest:Math.max(0,lastAt(this.shots,crossedFrom-0.05));
  for(let i=Math.max(0,start);i<=latest;i++){
   const shot=this.shots[i];
   if(shot.events.every(event=>this.markerWindows.has(event.id)))continue;
   const crossed=Number.isFinite(crossedFrom)&&time-crossedFrom<=12&&shot.event.time>=crossedFrom-0.05;
   if(time-shot.event.time>activeUntil(shot)&&!crossed)continue;
   const window=markerWindow(shot,wallTime);
   this.active.push({shot,start:wallTime,window});
   for(const event of shot.events)if(!this.markerWindows.has(event.id))this.markerWindows.set(event.id,window);
  }
  if(!this.markerWindows.size)return;
  this.active=this.active.filter(({shot,start})=>wallTime-start<activeUntil(shot)+EVENT_ADJUST_SECONDS);
  const active=this.active.map(({shot,start})=>({shot,elapsed:wallTime-start}));
  const adjustment=this.adjustments.sample(active,camera,view);
  const animatingMarkers=[...this.markerWindows.values()].some(window=>wallTime<window.end);
  return {pose:adjustment?.pose,moving:adjustment?.moving??false,
   markerPlayback:{time:wallTime,windows:this.markerWindows},animatingMarkers};
 }

 cancel(now=performance.now()){
  for(const {window} of this.active)window.end=Math.min(window.end,now/1000+EVENT_MARKER_TAIL_SECONDS);
  this.active=[];
 }

 reset(){this.active=[];this.markerWindows.clear();this.lastTime=-Infinity;}
}

export function createEventCameraDemo(){
 const city=(lon:number,lat:number):Point=>{
  const {x,y}=lonLatToMercator(lon*DEG,lat*DEG);
  return [x,y];
 };
 return {
  start:city(4.35,50.85),duration:19.5,
  events:[
   {id:'event-camera-brussels',time:4.6,kind:'custom',marker:'mobilize',title:'布鲁塞尔 · 动员',point:city(4.35,50.85)},
   {id:'event-camera-milan',time:12.3,kind:'custom',marker:'surrender',title:'米兰 · 投降',point:city(9.19,45.46)}
  ] satisfies BattleChronicleEvent[]
 };
}
