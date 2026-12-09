import {controls} from '../contracts/viewer-controls.js';
import {controlWidget} from '../ui/control-widget.js';
import {MAP_OVERLAY_KEYS,TERRAIN_DETAIL_KEYS} from '../contracts/panel.js';
import type {PanelCommand,ViewerSnapshot,ViewerSettings,ViewerAction} from '../contracts/panel.js';

const SPEEDS=[1,5,20,50,100].map(rate=>({unit:'year' as const,rate,label:`${rate}年/秒`}));
type TimelinePosition={month:number;unit:typeof SPEEDS[number]['unit']};
const QUICK_YEARS=[0,500,1000,1500,1914] as const;

export function createMapTools(snapshot:()=>ViewerSnapshot,execute:(command:PanelCommand)=>Promise<unknown>){
 const root=document.getElementById('mapToolsContent')!,tabs=document.createElement('nav');tabs.className='map-tool-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','地图工具栏目');root.append(tabs);
 // Inline SVGs keep layer icons consistent without platform emoji/fonts.
 const icons:Record<string,string>={background:'M3 5h18v14H3z M3 14l5-5 5 6 4-4 4 4',landscape:'M2 19l7-13 5 8 3-5 5 10z',height:'M3 18l6-12 4 8 3-5 5 9 M7 18h10',economy:'M4 20h16 M6 16v-4 M10 16v-8 M14 16v-6 M18 16v-11 M5 10l5-4 4 2 5-5',boundary:'M4 4c15 0-9 8 6 8s-4 8 10 8',frontfield:'M3 12c0-10 18-10 18 0s-18 10-18 0 M7 12c0-5 10-5 10 0s-10 5-10 0',cities:'M4 20V9h6v11 M10 20V4h6v16 M16 20v-9h4v9 M2 20h20',borders:'M3 20l5-16 8 16 5-16 M4 12h16',coastline:'M9 2c-8 8 10 12 0 20 M15 7h6 M15 12h5 M15 17h6',rivers:'M7 2c-9 8 17 9 3 20 M21 3c-8 1-2 7-8 8',contourDetail:'M3 18l4-7 3 3 3-11 3 10 3-4 3 9',grid:'M3 3h18v18H3z M9 3v18 M15 3v18 M3 9h18 M3 15h18',roi:'M3 8V3h5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M7 7h10v10H7z'};
 icons.waterOverlay=icons.rivers;
 icons.heightOverlay=icons.height;
 icons.landscapeOverlay=icons.landscape;
 icons.economyOverlay=icons.economy;
 icons.boundaryOverlay=icons.boundary;
 icons.frontfieldOverlay=icons.frontfield;
 icons.trafficOverlay='M5 21L10 3h4l5 18 M12 5v3 M12 11v3 M12 17v3';
 icons.eventOverlay='M12 22s-7-6.5-7-12a7 7 0 1 1 14 0c0 5.5-7 12-7 12z M12 7v3l2 1';
 const shortLabels:Record<string,string>={background:'合成',landscape:'景观',height:'高度',economy:'经济',boundary:'边界',frontfieldOverlay:'战线',trafficOverlay:'交通',cities:'城市',borders:'区域',waterOverlay:'水系'};
 function iconButton(button:HTMLButtonElement,id:string,label:string){button.textContent='';button.title=label;button.setAttribute('aria-label',label);const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',icons[id]||icons.grid);svg.append(path);const text=document.createElement('span');text.className='icon-tile-label';text.textContent=shortLabels[id]||label;button.append(svg,text);}
 const bindings:{key:keyof ViewerSettings;widget:ReturnType<typeof controlWidget>}[]=[];
 const status=document.createElement('p');status.className='map-tools-error';status.setAttribute('role','status');
 async function run(command:PanelCommand){try{status.textContent='';await execute(command);refresh();}catch(error){status.textContent=(error as Error).message;refresh();}}
 const groups:[string,(keyof ViewerSettings)[]][]=[['图层与显示',[...MAP_OVERLAY_KEYS,'displayQuality']],['球体与视图',['projection','globeLighting','globeAtmosphere','globePitch','sunLon',...TERRAIN_DETAIL_KEYS,'grid','roi']]];
 const panels:HTMLElement[]=[],buttons:HTMLButtonElement[]=[];
 function activate(index:number){if(index!==0)speedMenu.hidePopover();panels.forEach((p,i)=>p.hidden=i!==index);buttons.forEach((b,i)=>{b.setAttribute('aria-selected',String(i===index));b.tabIndex=i===index?0:-1;});}

 function timelineBounds(s:ViewerSnapshot){
  const available=Boolean(s.historicalRegions?.available);
  const bounds=s.historicalRegions;
  const minY=bounds?.minYear??0,maxY=bounds?.maxYear??2000;
  return {available,minY,maxY,currentYear:s.settings.regionYear,
   currentMonth:s.settings.regionYear*12,cameraInteracting:!!s.cameraInteracting,
   disabled:s.settings.dataset!=='europe'||!s.gpu||!available||s.combat.active||minY===maxY};
 }
 let playing=false,speedIdx=SPEEDS.findIndex(speed=>speed.rate===20),rafId=0,lastTick=0,stepAccum=0;
 let seeking:TimelinePosition|null=null,queued:TimelinePosition|null=null;
 let timelineStatus!:HTMLElement;
 let playBtn!:HTMLButtonElement,speedBtn!:HTMLButtonElement,stepBackBtn!:HTMLButtonElement,stepFwdBtn!:HTMLButtonElement;
 const speedMenu=document.createElement('div');
 speedMenu.id='timeline-speed-menu';speedMenu.className='timeline-speed-menu surface';speedMenu.popover='auto';
 speedMenu.setAttribute('role','group');speedMenu.setAttribute('aria-label','时间轴播放速度');
 function setSpeed(index:number){
  speedIdx=index;
  refresh();
 }
 const speedOptions=SPEEDS.map((speed,index)=>{
  const option=document.createElement('button');
  option.type='button';option.textContent=speed.label;
  option.onclick=()=>{setSpeed(index);speedMenu.hidePopover();speedBtn.focus();};
  speedMenu.append(option);
  return option;
 });
 function openSpeedMenu(event:Event){
  event.preventDefault();
  if(speedBtn.disabled)return;
  const anchor=speedBtn.getBoundingClientRect();
  const above=anchor.top>=160||anchor.top>innerHeight-anchor.bottom;
  speedMenu.style.left=`${Math.max(8,Math.min(anchor.left,innerWidth-120))}px`;
  speedMenu.style.top=above?'auto':`${anchor.bottom+4}px`;
  speedMenu.style.bottom=above?`${innerHeight-anchor.top+4}px`:'auto';
  speedMenu.style.maxHeight=`${Math.max(32,(above?anchor.top:innerHeight-anchor.bottom)-12)}px`;
  speedBtn.focus({preventScroll:true});
  speedMenu.showPopover();
  speedOptions[speedIdx].focus();
 }
 speedMenu.addEventListener('toggle',()=>speedBtn.setAttribute('aria-expanded',String(speedMenu.matches(':popover-open'))));
 window.addEventListener('resize',()=>speedMenu.hidePopover());
 let yearSliderWidget!:ReturnType<typeof controlWidget>,yearRangeInput!:HTMLInputElement;
 let draggingYear=false;
 const quickYearBtns:Array<{year:number;btn:HTMLButtonElement}>=[];

 function stop(){
  playing=false;lastTick=0;stepAccum=0;
  if(rafId){cancelAnimationFrame(rafId);rafId=0;}
 }
 async function flushTimeline(){
  if(seeking)return;
  try{
   while(queued&&(!playing||!snapshot().cameraInteracting)){
    seeking=queued;queued=null;
    await execute({kind:'setting',key:'regionYear',value:seeking.month/12,playback:playing});
   }
   status.textContent='';
  }catch(error){
   queued=null;
   stop();
   status.textContent=(error as Error).message;
  }finally{
   seeking=null;
   refresh();
  }
 }
 function queueYear(raw:number){
  queuePosition(Math.round(raw)*12,'year');
 }
 function queuePosition(month:number,unit:TimelinePosition['unit']){
  const {minY,maxY}=timelineBounds(snapshot());
  queued={month:Math.max(minY*12,Math.min(maxY*12,month)),unit};
  if(!playing||!snapshot().cameraInteracting)void flushTimeline();
 }
 function stepYear(delta:number){
  stop();
  const month=queued?.month??seeking?.month??timelineBounds(snapshot()).currentMonth;
  queueYear(Math.floor(month/12)+delta);
 }
 function step(now:number){
  const b=timelineBounds(snapshot());
  if(b.disabled){stop();queued=null;refresh();return;}
  if(!lastTick)lastTick=now;
  const {unit,rate}=SPEEDS[speedIdx];
  stepAccum+=(now-lastTick)/1000*rate;
  lastTick=now;
  const steps=Math.floor(stepAccum);
  if(steps>0){
   stepAccum-=steps;
   const current=queued?.month??seeking?.month??b.currentMonth;
   const next=(Math.floor(current/12)+steps)*12;
   queuePosition(next,unit);
   if(next>=b.maxY*12&&!b.cameraInteracting){stop();refresh();return;}
  }
  if(queued&&!b.cameraInteracting&&!seeking)void flushTimeline();
  rafId=requestAnimationFrame(step);
 }
 function togglePlay(){
  if(playing){stop();queued=null;refresh();return;}
  const b=timelineBounds(snapshot());
  if(b.disabled)return;
  const current=queued?.month??seeking?.month??b.currentMonth;
  const unit=SPEEDS[speedIdx].unit;
  playing=true;lastTick=0;stepAccum=0;
  if(current>=b.maxY*12)queuePosition(b.minY*12,unit);
  rafId=requestAnimationFrame(step);
  refresh();
 }

 groups.forEach(([title,keys],index)=>{
  const group=document.createElement('section');group.id='map-tools-page-'+index;group.setAttribute('role','tabpanel');group.setAttribute('aria-labelledby','map-tools-tab-'+index);panels.push(group);
  const tab=document.createElement('button');tab.type='button';tab.textContent=title;tab.id='map-tools-tab-'+index;tab.setAttribute('role','tab');tab.setAttribute('aria-controls',group.id);tab.onclick=()=>activate(index);buttons.push(tab);tabs.append(tab);
  tab.onkeydown=e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const count=groups.length,next=e.key==='Home'?0:e.key==='End'?count-1:(index+(e.key==='ArrowRight'?1:count-1))%count;activate(next);buttons[next].focus();};
  const toggles=document.createElement('div');toggles.className='map-layer-choices';
  let overlayMatrix:HTMLDivElement|undefined,sliderWrap:HTMLDivElement|undefined;
  if(index===0){
   const makeGroup=(heading:string,cls:string)=>{const g=document.createElement('div');g.className='layer-group '+cls;const h=document.createElement('div');h.className='layer-group-head';h.textContent=heading;const m=document.createElement('div');m.className='map-layer-choices layer-icon-matrix';g.append(h,m);group.append(g);return m;};
   overlayMatrix=makeGroup('叠加图层','layer-overlay-group');
   sliderWrap=document.createElement('div');sliderWrap.className='map-sliders';
  }
  for(const key of keys){
   const descriptor=controls.find(c=>c.key===key)!;
   const widget=controlWidget({...descriptor,label:({roi:'积分区域'} as Record<string,string>)[key]||descriptor.label},value=>void run({kind:'setting',key,value} as PanelCommand));
   bindings.push({key,widget});
   if(index===0&&descriptor.kind==='check'){
    widget.element.querySelector('.control-title')?.remove();
    widget.element.querySelectorAll<HTMLButtonElement>('button').forEach(button=>iconButton(button,key,descriptor.label));
    overlayMatrix!.append(widget.element);
   }else if(index===0&&descriptor.kind==='range'){
    sliderWrap!.append(widget.element);
   }else if(descriptor.kind==='check')toggles.append(widget.element);else{if(toggles.childElementCount&&!toggles.parentNode)group.append(toggles);group.append(widget.element);}
  }
  if(sliderWrap?.childElementCount)group.append(sliderWrap);
  if(index===0){
   const timelineBox=document.createElement('div');timelineBox.className='region-timeline-box';timelineBox.setAttribute('aria-label','地图时间轴');
   const tlHead=document.createElement('div');tlHead.className='region-timeline-head';
   const tlTitle=document.createElement('span');tlTitle.className='layer-group-head';tlTitle.textContent='地图时间轴';
   timelineStatus=document.createElement('small');timelineStatus.textContent='未准备历史库';
   tlHead.append(tlTitle,timelineStatus);

   const yearDesc=controls.find(c=>c.key==='regionYear')!;
   yearSliderWidget=controlWidget({...yearDesc,commitOnChange:true},value=>{
    stop();
    queueYear(Number(value));
   });
   yearRangeInput=yearSliderWidget.element.querySelector('input')!;
   yearRangeInput.addEventListener('keydown',event=>{
    if(event.key!=='Home'&&event.key!=='End')return;
    event.preventDefault();
    stop();
    const {minY,maxY}=timelineBounds(snapshot());
    queueYear(event.key==='Home'?minY:maxY);
   });
   yearRangeInput.addEventListener('pointerdown',event=>{
    if(event.button!==0)return;
    draggingYear=true;
    stop();
    queued=null;
   });
   yearRangeInput.addEventListener('input',()=>{
    if(!draggingYear)return;
    timelineStatus.hidden=false;
    timelineStatus.textContent=`公元 ${yearRangeInput.value} 年`;
   });
   yearSliderWidget.element.classList.add('region-year-slider');
   yearSliderWidget.element.querySelector('.ruler-head')?.remove();

   const tlTransport=document.createElement('div');tlTransport.className='region-timeline-transport';
   playBtn=document.createElement('button');playBtn.type='button';playBtn.className='tl-btn tl-play';playBtn.textContent='播放';
   playBtn.onclick=togglePlay;
   speedBtn=document.createElement('button');speedBtn.type='button';speedBtn.className='tl-btn tl-speed';speedBtn.textContent=SPEEDS[speedIdx].label;
   speedBtn.title='左键循环切换，右键选择播放速度';
   speedBtn.setAttribute('aria-controls',speedMenu.id);speedBtn.setAttribute('aria-expanded','false');
   speedBtn.onclick=()=>setSpeed((speedIdx+1)%SPEEDS.length);
   speedBtn.oncontextmenu=openSpeedMenu;
   speedBtn.onkeydown=event=>{
    if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')openSpeedMenu(event);
   };
   stepBackBtn=document.createElement('button');stepBackBtn.type='button';stepBackBtn.className='tl-btn';stepBackBtn.textContent='−10年';
   stepBackBtn.onclick=()=>stepYear(-10);
   stepFwdBtn=document.createElement('button');stepFwdBtn.type='button';stepFwdBtn.className='tl-btn';stepFwdBtn.textContent='+10年';
   stepFwdBtn.onclick=()=>stepYear(10);
   tlTransport.append(playBtn,speedBtn,stepBackBtn,stepFwdBtn);

   const quickRow=document.createElement('div');quickRow.className='region-timeline-presets';
   for(const y of QUICK_YEARS){
    const btn=document.createElement('button');btn.type='button';btn.className='tl-preset';btn.textContent=y===0?'公元0':String(y);
    btn.dataset.year=String(y);
    btn.onclick=()=>{stop();queueYear(y);};
    quickYearBtns.push({year:y,btn});
    quickRow.append(btn);
   }
   timelineBox.append(tlHead,yearSliderWidget.element,tlTransport,speedMenu,quickRow);
   group.append(timelineBox);
  }
  if(toggles.childElementCount&&!toggles.parentNode)group.append(toggles);
  if(index===1){
   const rowGlobe=document.createElement('div');rowGlobe.className='map-tool-actions';
   for(const [name,title] of [['viewGlobe','全球轨道'],['viewEurope','欧洲轨道'],['alignNorth','回正北向']]){const button=document.createElement('button');button.textContent=title;button.onclick=()=>void run({kind:'action',name:name as ViewerAction});rowGlobe.append(button);}
   group.append(rowGlobe);
   const row=document.createElement('div');row.className='map-tool-actions';
   for(const [name,title] of [['reset','复位'],['view1','1×'],['view100','100×'],['view10000','10k×']]){const button=document.createElement('button');button.textContent=title;button.onclick=()=>void run({kind:'action',name:name as ViewerAction});row.append(button);}
   group.append(row);
  }
  root.append(group);
 });
 activate(0);document.querySelector('.map-dock')!.append(status);
 window.addEventListener('pagehide',stop,{once:true});
 window.addEventListener('pointerup',()=>{
  if(!draggingYear)return;
  draggingYear=false;
  timelineStatus.hidden=timelineBounds(snapshot()).available;
 });
 window.addEventListener('pointercancel',()=>{
  if(!draggingYear)return;
  draggingYear=false;
  refresh();
 });
 document.addEventListener('visibilitychange',()=>{lastTick=0;});
 function refresh(){
  const s=snapshot(),real=s.settings.dataset==='europe',isGlobe=s.settings.projection==='globe'&&real&&s.gpu;
 for(const {key,widget} of bindings){widget.sync(s.settings[key],((key==='economyOverlay'||TERRAIN_DETAIL_KEYS.some(detail=>detail===key))&&(!real||!s.gpu))||((key==='waterOverlay'||key==='trafficOverlay')&&(!real||!s.waterOverlayAvailable))||((key==='heightOverlay'||key==='landscapeOverlay'||key==='frontfieldOverlay')&&(!real||!s.gpu))||(!real&&['borders','cities','displayQuality','projection','globeLighting','globeAtmosphere','globePitch','sunLon'].includes(key))||(!s.gpu&&['projection','globeLighting','globeAtmosphere','globePitch','sunLon'].includes(key))||(!isGlobe&&['globeLighting','globeAtmosphere','globePitch','sunLon'].includes(key))||(isGlobe&&key==='sunLon'&&s.settings.globeLighting!=='solar'));}
  const rb=timelineBounds(s),tlDisabled=rb.disabled,maxY=rb.maxY;
  if(tlDisabled){stop();queued=null;speedMenu.hidePopover();}
  timelineStatus.hidden=rb.available&&!draggingYear;
  yearRangeInput.min=String(rb.minY);
  if(!draggingYear&&(document.activeElement!==yearRangeInput||(!queued&&!seeking))){
   yearSliderWidget.sync(rb.currentYear,tlDisabled,maxY);
  }else{
   yearRangeInput.disabled=tlDisabled;
  }
  playBtn.disabled=tlDisabled;
  playBtn.textContent=playing?'暂停':'播放';
  playBtn.setAttribute('aria-pressed',String(playing));
  speedBtn.disabled=tlDisabled;
  speedBtn.textContent=SPEEDS[speedIdx].label;
  speedOptions.forEach((option,index)=>option.setAttribute('aria-pressed',String(index===speedIdx)));
  stepBackBtn.disabled=tlDisabled||rb.currentYear<=rb.minY;
  stepFwdBtn.disabled=tlDisabled||rb.currentYear>=maxY;
  for(const {year,btn} of quickYearBtns){
   btn.disabled=tlDisabled||year<rb.minY||year>maxY;
   btn.setAttribute('aria-pressed',String(rb.currentYear===year));
  }
 }
 refresh();
 return {refresh,pauseTimeline(){stop();queued=null;refresh();}};
}
