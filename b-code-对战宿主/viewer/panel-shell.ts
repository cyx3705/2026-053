import {createMapTools} from './map-tools.js';
import {PANEL_CHANNEL,PANEL_VERSION} from '../contracts/panel.js';
import type {PanelCommand,PanelPage,ViewerSnapshot,ViewerToPanel} from '../contracts/panel.js';
import type {ExportConfig} from '../contracts/index.js';

// Window placement belongs to the viewer; workflow controls belong to the host page.
export function createPanelShell(snapshot:()=>ViewerSnapshot,execute:(command:PanelCommand)=>Promise<ExportConfig['view']|void>,availableTools:()=>string[]){
 const {refresh:refreshTools,pauseTimeline:pauseMapTimeline}=createMapTools(snapshot,execute);
 const shell=document.getElementById('controlWindow')!,viewport=document.getElementById('viewport')!;
 let frame:HTMLIFrameElement|undefined,ready=false,page:PanelPage='home',placed=false,last='';
 const post=(message:ViewerToPanel)=>{if(ready)frame?.contentWindow?.postMessage(message,location.origin);};
 function publish(force=false){
  if(!ready||shell.hidden)return;
  const value=snapshot();
  if(page==='battleTools')value.availableBattleTools=availableTools();
  const key=JSON.stringify(value);
  if(force||key!==last){last=key;post({channel:PANEL_CHANNEL,version:PANEL_VERSION,type:'state',snapshot:value});}
 }
 function clamp(){const gap=12;shell.style.width=Math.min(shell.offsetWidth,innerWidth-gap*2)+'px';shell.style.height=Math.min(shell.offsetHeight,innerHeight-gap*2)+'px';const r=shell.getBoundingClientRect();shell.style.left=Math.max(gap,Math.min(innerWidth-r.width-gap,r.left))+'px';shell.style.top=Math.max(gap,Math.min(innerHeight-r.height-gap,r.top))+'px';}
 function open(target?:PanelPage){
  if(target)page=target;shell.hidden=false;
  if(!placed){shell.style.left=Math.max(12,(innerWidth-shell.offsetWidth)/2)+'px';shell.style.top=Math.max(12,(innerHeight-shell.offsetHeight)/2)+'px';placed=true;}clamp();
  if(!frame){frame=document.createElement('iframe');frame.title='Nomos 控制面板';frame.src='/control-panel';document.getElementById('panelContent')!.append(frame);}
  else {post({channel:PANEL_CHANNEL,version:1,type:'page',page});publish(true);}shell.focus();
 }
 function hide(){shell.hidden=true;viewport.focus();}
 document.getElementById('openControl')!.onclick=()=>shell.hidden?open():hide();
 document.getElementById('openBattleTools')!.onclick=()=>open('battleTools');
 // Eight handles resize from the grabbed edge, keeping the opposite edge fixed.
 let resizing=false;
 for(const edge of ['n','s','e','w','ne','nw','se','sw']){
  const handle=document.createElement('div');handle.className='resize-handle resize-'+edge;handle.setAttribute('aria-label','调整控制面板'+edge+'边界');shell.append(handle);
  let start:{x:number;y:number;left:number;top:number;right:number;bottom:number}|null=null;
  handle.addEventListener('pointerdown',e=>{if(e.button!==0)return;e.preventDefault();e.stopPropagation();const r=shell.getBoundingClientRect();start={x:e.clientX,y:e.clientY,left:r.left,top:r.top,right:r.right,bottom:r.bottom};resizing=true;shell.classList.add('resizing');handle.setPointerCapture(e.pointerId);});
  handle.addEventListener('pointermove',e=>{
   if(!start)return;const dx=e.clientX-start.x,dy=e.clientY-start.y,minW=Math.min(320,innerWidth-24),minH=Math.min(240,innerHeight-24);
   let {left,top,right,bottom}=start;
   if(edge.includes('w'))left=Math.max(12,Math.min(right-minW,left+dx));
   if(edge.includes('e'))right=Math.min(innerWidth-12,Math.max(left+minW,right+dx));
   if(edge.includes('n'))top=Math.max(12,Math.min(bottom-minH,top+dy));
   if(edge.includes('s'))bottom=Math.min(innerHeight-12,Math.max(top+minH,bottom+dy));
   Object.assign(shell.style,{left:left+'px',top:top+'px',width:right-left+'px',height:bottom-top+'px'});
  });
  const finish=()=>{start=null;resizing=false;shell.classList.remove('resizing');};
  handle.addEventListener('pointerup',finish);handle.addEventListener('pointercancel',finish);handle.addEventListener('lostpointercapture',finish);
 }
 window.addEventListener('resize',()=>{if(!shell.hidden)clamp();});
 window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!shell.hidden)hide();});
 window.addEventListener('message',async e=>{
  if(e.origin!==location.origin||e.source!==frame?.contentWindow)return;const m=e.data;
  if(m?.channel!==PANEL_CHANNEL||m.version!==PANEL_VERSION)return;
  if(m.type==='ready'){ready=true;post({channel:PANEL_CHANNEL,version:1,type:'page',page});publish(true);}
  else if(m.type==='snapshot')publish(true);
  else if(m.type==='tab'&&['home','battleTools','tests','data','about'].includes(m.page)){
   page=m.page;if(page==='battleTools')publish(true);
  }
  else if(m.type==='close')hide();
  else if(m.type==='move'&&!shell.hidden&&!resizing&&Number.isFinite(m.dx)&&Number.isFinite(m.dy)){const r=shell.getBoundingClientRect();shell.style.left=r.left+Math.max(-innerWidth,Math.min(innerWidth,m.dx))+'px';shell.style.top=r.top+Math.max(-innerHeight,Math.min(innerHeight,m.dy))+'px';clamp();}
  else if(m.type==='command'&&Number.isSafeInteger(m.id)&&m.command){
   try{const value=await execute(m.command);post({channel:PANEL_CHANNEL,version:1,type:'result',id:m.id,ok:true,...(value?{value}: {})});}
   catch(error){post({channel:PANEL_CHANNEL,version:1,type:'result',id:m.id,ok:false,error:(error as Error).message});}
   refreshTools();publish(true);
  }
 });
 let pending:ReturnType<typeof setTimeout>|undefined;
 function notify(){
  if(!ready||shell.hidden||document.hidden||pending!==undefined)return;
  pending=setTimeout(()=>{pending=undefined;publish();},100);
 }
 function settingsChanged(){refreshTools();notify();}
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)settingsChanged();});
 window.addEventListener('pagehide',()=>clearTimeout(pending),{once:true});
 let shownPitch=-1;
 function frameChanged(pitch:number){
  if(shownPitch!==pitch){shownPitch=pitch;refreshTools();}
  notify();
 }
 return {open,publish,settingsChanged,pauseMapTimeline,notify,toolsChanged:()=>{if(page==='battleTools')notify();},frame:frameChanged};
}
