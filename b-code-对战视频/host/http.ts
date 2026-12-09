import type {IncomingMessage,ServerResponse} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {COMPUTE,DATA,ROOT,RUNTIME} from '../../b-code-对战宿主/src/paths.js';
import {CountryRenderCache} from '../../../2026-052-NomosCore/b-code-底座服务/src/country-render-cache.js';
import {TerritoryTopology,type AtlasRequest} from '../contracts/territory-topology.js';
import {ArbitrationSessions} from './arbitration.js';
import {CudaSession,solverMode} from './cuda-session.js';
import type {LiveSession} from './live-session.js';

interface BattleHttpOptions {
 url:string;
 port:number;
 live:LiveSession;
 body(req:IncomingMessage,limit:number):Promise<any>;
 json(res:ServerResponse,status:number,value:unknown):void;
 file(res:ServerResponse,path:string):void;
}

const legacyImages=new Map(['mobility','terrain','river','divide','city','evidence']
 .map(kind=>['/frontline-'+kind+'.png',kind+'.png']));
const obsoleteViews=new Set(['trajectory','control','state','field','frame','evidence-field'].map(name=>'/frontline-'+name));
const getPaths=new Set(['/frontline-solver.js','/live','/live.html','/live/state','/live/map',
 '/live/geometry','/live/events',...legacyImages.keys(),...obsoleteViews]);
const postPaths=new Set(['/live/edit','/arbitration','/political-event','/territory-atlas']);

export function createBattleHttp({url,port,live,body,json,file}:BattleHttpOptions){
 const frontSolver=solverMode();
 const sessions=new Map<string,CudaSession>();
 const atlasMemory=new Map<string,Promise<TerritoryTopology>>();
 const atlasCache=new CountryRenderCache(join(RUNTIME,'territory-atlas'),DATA,COMPUTE);
 let atlasRevision:Promise<string>|undefined;
 const arbitration=new ArbitrationSessions(url,undefined,spec=>{
  const key=JSON.stringify(spec),found=atlasMemory.get(key);
  if(found)return found;
  const next=atlasBytes(spec).then(data=>new TerritoryTopology(JSON.parse(data.toString())));
  if(atlasMemory.size>=4)atlasMemory.delete(atlasMemory.keys().next().value!);
  atlasMemory.set(key,next);
  next.catch(()=>{if(atlasMemory.get(key)===next)atlasMemory.delete(key);});
  return next;
 });
 async function atlasBytes(spec:AtlasRequest):Promise<Buffer>{
  if(spec.cuts?.length){
   const {cuts,...base}=spec;
   const atlas=JSON.parse((await atlasBytes(base)).toString());
   const refined=await arbitration.executePoliticalEvent({action:'refine_territory_cuts',atlas,cuts},{timeoutMs:180000});
   return Buffer.from(JSON.stringify(refined));
  }
  atlasRevision??=Promise.all(['Settlement.py','settlement_topology.py'].map(name=>readFile(join(ROOT,'b-code-对战视频','host',name))))
   .then(parts=>createHash('sha256').update(parts[0]).update(parts[1]).digest('hex'))
   .catch(error=>{atlasRevision=undefined;throw error;});
  const build=async()=>Buffer.from(JSON.stringify(await arbitration.executePoliticalEvent({action:'build_territory_atlas',spec},{timeoutMs:180000})));
  return atlasCache.get('atlas:'+await atlasRevision+':'+JSON.stringify(spec),build);
 }

 return {
  matches(method:string|undefined,path:string){
   if(path==='/frontline-session'||path.startsWith('/frontline-session/'))return true;
   return method==='GET'?getPaths.has(path):method==='POST'&&postPaths.has(path);
  },
  health(){return {frontSolver,frontlineSessions:sessions.size,frontlineStats:Array.from(sessions.values(),session=>session.stats)};},
  close(){
   for(const session of sessions.values())session.close();
   sessions.clear();arbitration.close();atlasMemory.clear();
  },
  async handle(req:IncomingMessage,res:ServerResponse,u:URL){
   const path=u.pathname;
   if(path==='/frontline-solver.js'){
    res.writeHead(307,{Location:frontSolver==='cpu'?'/frontline-worker.js':'/frontline-export-worker.js?audit='+Number(frontSolver==='audit')});res.end();return;
   }
   if(path==='/frontline-session'||path.startsWith('/frontline-session/')){
    const localHost=req.headers.host;
    if(req.method!=='POST'||(localHost!=='127.0.0.1:'+port&&localHost!=='localhost:'+port)||req.headers.origin!=='http://'+localHost){json(res,403,{error:'Local same-origin POST required'});return;}
    if(path==='/frontline-session'){
     if(req.headers['x-nomos-worker']!=='1'||frontSolver==='cpu'){json(res,400,{error:'CUDA session unavailable'});return;}
     const id=randomUUID(),session=new CudaSession(url,frontSolver==='audit');
     sessions.set(id,session);
     res.on('close',()=>{sessions.delete(id);session.close();});
     res.writeHead(200,{Location:path+'/'+id,'Content-Type':'application/octet-stream'});
     res.write('1');return;
    }
    const session=sessions.get(path.slice('/frontline-session/'.length));
    if(!session){json(res,404,{error:'CUDA session closed'});return;}
    await session.handle(req,res);return;
   }
   if(path==='/live/state'){json(res,200,live.state);return;}
   if(path==='/live/map'){
    const history=u.searchParams.get('history'),session=u.searchParams.get('session');
    if(u.searchParams.get('format')==='object')live.sendMap(res,history,session);
    else json(res,200,live.mapFor(history,session));
    return;
   }
   if(path==='/live/geometry'){
    if(u.searchParams.get('id')!==String(live.currentGeometryId)||u.searchParams.get('session')!==live.state.session){json(res,409,{error:'地图已更新'});return;}
    res.setHeader('Content-Type','application/json');res.end(live.terrain);return;
   }
   if(path==='/live/events'){live.subscribe(res,u.searchParams.get('view')!=='entry');return;}
   if(path==='/live/edit'){
    if(req.headers.origin&&req.headers.origin!==url||!req.headers['content-type']?.startsWith('application/json')){json(res,403,{error:'Same-origin JSON required'});return;}
    try{json(res,200,await live.edit(await body(req,65536)));}catch(e){json(res,409,{error:(e as Error).message});}
    return;
   }
   if(path==='/live'||path==='/live.html'){
    res.writeHead(302,{Location:'/?live='+encodeURIComponent(u.searchParams.get('session')||'')});res.end();return;
   }
   if(path==='/arbitration'||path==='/political-event'){
    if(req.headers.origin&&req.headers.origin!==url)throw Error('Origin mismatch');
    const abort=new AbortController();res.on('close',()=>abort.abort());
    try{
     const command=await body(req,64*1024*1024),options={signal:abort.signal};
     const result=path==='/arbitration'?await arbitration.execute(command,options):await arbitration.executePoliticalEvent(command,options);
     json(res,200,result);
    }catch(e){if(!res.headersSent)json(res,400,{error:(e as Error).message});}
    return;
   }
   if(path==='/territory-atlas'){
    if(req.headers.origin&&req.headers.origin!==url)throw Error('Origin mismatch');
    const spec=await body(req,64*1024*1024) as AtlasRequest;
    if(!Array.isArray(spec.codes)||!spec.codes.every(c=>/^[A-Z]{3}$/.test(c))||
       !Array.isArray(spec.layers)||!spec.layers.every(l=>/^[A-Z]{3}-[12]$/.test(l)&&spec.codes.includes(l.slice(0,3))))throw Error('无效的拓扑索引范围');
    const bytes=await atlasBytes(spec);
    res.writeHead(200,{'Content-Type':'application/json'});res.end(bytes);return;
   }

   const image=legacyImages.get(path);
   if(image){file(res,join(DATA,'Frontline/generated',image));return;}
   if(obsoleteViews.has(path))json(res,410,{error:'Simulation and history live in the playback worker'});
  }
 };
}
