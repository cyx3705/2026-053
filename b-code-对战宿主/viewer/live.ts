import {unpackFloatMembers} from './live-map-codec.js';

type LiveState={session:string;frame:number;time:number;phase:string;playbackRate?:number};
type MapSnapshot=LiveState&{geometryId:number;field:any;historyId?:number;history?:object};

export function connectLiveMap(handlers:{
 ready:()=>Promise<void>;
 preferredRate:()=>number;
 paint:(state:MapSnapshot,geometry:any,values:any,first:boolean)=>void;
 leave:()=>void;
}){
 const button=document.querySelector<HTMLButtonElement>('#liveLink')!;
 const clock=document.querySelector<HTMLOutputElement>('#clock')!;
 let current:LiveState|undefined,available='',ignored='',requested='',geometryId=-1;
 let generation=0,active=false,version=0,painted=0,loading=false;
 let historyId=-1,sceneHistory:object|undefined;
 let stream:EventSource,connected=false,status:LiveState|undefined;
 let rateWork=Promise.resolve(),rateVersion=0,pendingRate:number|undefined;
 function caption(s:LiveState){
  clock.textContent=(s.phase==='advancing'?'正在推演':'等待下一轮')+' · '+s.time.toFixed(2)+' 秒';
 }
 async function fetchGeometry(id:number,session:string){
  const r=await fetch('/live/geometry?'+new URLSearchParams({id:String(id),session}));
  if(r.status===409)return null;
  if(!r.ok)throw Error('共享场景读取失败');
  const geometry=await r.json();
  unpackFloatMembers(geometry.model);
  return geometry;
 }
 function syncLiveUrl(id:string){
  const url=new URL(location.href);
  url.searchParams.set('live',id);
  history.replaceState(history.state,'',url);
 }
 async function refresh(){
  if(loading)return;
  loading=true;
  const token=generation;
  try{
   while(token===generation&&active&&painted<version){
    const seen=version;
    await handlers.ready();
    const r=await fetch('/live/map?'+new URLSearchParams({history:String(historyId),session:current?.session??''}));
    if(!r.ok)throw Error('共享地图读取失败');
    const session=r.headers.get('X-Nomos-Session'),hint=r.headers.get('X-Nomos-Geometry');
    if(session&&requested&&requested!==session){requested=session;syncLiveUrl(session);}
    const fetchAhead=session&&hint!==null&&(current?.session!==session||Number(hint)!==geometryId);
    const [map,ahead]:[MapSnapshot,any]=await Promise.all([r.json(),fetchAhead?fetchGeometry(Number(hint),session):undefined]);
    if(token!==generation)return;
    if(!map.session||!map.field){
     if(current)handlers.leave();
     current=undefined;geometryId=-1;painted=seen;
     clock.textContent='等待开局';continue;
    }
    if(requested&&requested!==map.session){
     requested=map.session;
     syncLiveUrl(map.session);
    }
    const first=current?.session!==map.session;
    let geometry;
    if(first||map.geometryId!==geometryId){
     geometry=fetchAhead&&session===map.session&&Number(hint)===map.geometryId?ahead:await fetchGeometry(map.geometryId,map.session);
     if(geometry===null)continue;
    }
    if(token!==generation)return;
    if(current?.frame!==map.frame||first){
     const history=map.history??sceneHistory;
     const values=map.field;
     unpackFloatMembers(values.colors);
     if(map.historyId!==undefined)Object.assign(values,history);
     handlers.paint(map,geometry,values,first);
     sceneHistory=history;historyId=map.historyId??-1;
     geometryId=map.geometryId;
    }
    current=map;painted=seen;caption(status?.frame===map.frame?status:map);
    if(first&&map.playbackRate===undefined)await edit('playback_rate',{rate:handlers.preferredRate(),initial:true});
   }
  }catch(e){
   if(token===generation){clock.textContent=(e as Error).message;setTimeout(()=>{if(token===generation)void refresh();},1000);}
  }finally{loading=false;if(token!==generation&&active)void refresh();}
 }
 function select(open:boolean,id='',changeUrl=true){
  ++generation;++rateVersion;pendingRate=undefined;stream?.close();connected=false;status=undefined;
  if(current)handlers.leave();
  current=undefined;geometryId=-1;historyId=-1;sceneHistory=undefined;requested=id;active=open;painted=version;
  clock.hidden=!open;clock.textContent='连接中';
  button.setAttribute('aria-pressed',String(open));
  button.textContent=open?'退出共享推演':'共享推演';
  if(!open)ignored=available;
  if(changeUrl){
   const url=new URL(location.href);
   if(open)url.searchParams.set('live',id);else url.searchParams.delete('live');
   history.replaceState(history.state,'',url);
  }
  stream=new EventSource(open?'/live/events':'/live/events?view=entry');
  stream.onmessage=e=>{
   connected=true;status=JSON.parse(e.data) as LiveState;available=status.session;
   if(!open){if(available&&available!==ignored)select(true,'',false);return;}
   if(available&&requested&&available!==requested){
    requested=available;
    syncLiveUrl(available);
   }
   if(current&&current.session===available&&current.frame===status.frame){caption(status);return;}
   version++;void refresh();
  };
  stream.onerror=()=>{connected=false;if(active)clock.textContent='正在重新连接';};
 }
 button.hidden=false;
 button.onclick=()=>select(!active,active?'':available);
 const query=new URLSearchParams(location.search);
 select(query.has('live'),query.get('live')||'',false);
 window.addEventListener('pagehide',()=>stream.close(),{once:true});
 async function edit(action:string,args:object={}){
   if(!current||!connected)throw Error('共享地图尚未就绪');
   const r=await fetch('/live/edit',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({session:current.session,frame:current.frame,id:crypto.randomUUID(),action,args})});
   const receipt=await r.json();if(!r.ok)throw Error(receipt.error);return receipt;
 }
 return {
  get active(){return active;},
  get advancing(){return status?.phase==='advancing';},
  get rate(){return pendingRate??status?.playbackRate??current?.playbackRate??handlers.preferredRate();},
  async seek(time:number){
   const token=generation;
   const receipt=await edit('seek',{time});
   // The next edit must reference the newly painted frame, including its camera.
   const deadline=performance.now()+30000;
   while(token===generation&&current&&(receipt.frame!==undefined?current.frame<receipt.frame:Math.abs(current.time-receipt.time)>.001)){
    if(performance.now()>deadline)throw Error('等待共享战线回放超时');
    await new Promise(resolve=>setTimeout(resolve,25));
   }
   if(token!==generation)throw Error('共享会话已切换');
  },
  setRate(rate:number){
   const version=++rateVersion,session=current?.session;
   pendingRate=rate;
   rateWork=rateWork.catch(()=>{}).then(async()=>{
    if(version!==rateVersion||current?.session!==session)return;
    try{await edit('playback_rate',{rate});}
    finally{if(version===rateVersion)pendingRate=undefined;}
   });
   return rateWork;
  },
  leave:()=>select(false),edit
 };
}
