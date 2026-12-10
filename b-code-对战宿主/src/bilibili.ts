/* Bilibili Creator Studio web automation: saved account sessions (QR only when expired), fixed categorization, first-frame cover extraction, and Playwright upload/publish. */
import {chromium,type Browser,type BrowserContext,type Page} from 'playwright';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir,readFile,rm,stat,unlink,writeFile} from 'node:fs/promises';
import {basename,dirname,join,relative,resolve} from 'node:path';
import type {
 BilibiliAccountInfo,
 BilibiliPublishConfig,
 BilibiliPublishResult,
 BilibiliStatusResponse,
 ExportFolderSummary,
 FrameConfig,
 RenderAPI,
 ViewSettings
} from '../contracts/index.js';
import {COUNTRY_ZH_NAMES,parseBattleScript,resolveTimelineClock,scriptFactions,viewerSettingsToDefaults,type BattleScript} from '../../b-code-对战视频/contracts/battle-script.js';
import {readBattleScriptFile} from './script-assets.js';
import {EXPORTS,ROOT,RUNTIME} from './paths.js';
import {ensureHostHandle} from './host-client.js';
import {coverPathFor4x3,findExportMedia,listExportDirectory,readExportTitle} from './export-directory.js';
import {normalizeVideoTitle} from './export-folder.js';
import {mergeExportView} from './export.js';
import {frontlineCoverText,frontlineCoverTimes,renderBronzeFrontlineCover,type CoverWindow} from './frontline-cover.js';
import {composeExportCovers} from './bronze-cover-art.js';
import {BATTLE_DUSK_RENDER_VIEW} from '../../b-code-对战视频/contracts/terminator.js';

const BILI_DIR=join(RUNTIME,'bilibili');
const ACCOUNTS_DIR=join(BILI_DIR,'accounts');
const ACCOUNTS_INDEX=join(BILI_DIR,'accounts.json');
const BILI_QR=join(BILI_DIR,'login-qr.png');
const UPLOAD_URL='https://member.bilibili.com/platform/upload/video/frame';
const NAV_API='https://api.bilibili.com/x/web-interface/nav';

/* Hardcoded Bilibili classification rules for all Nomos alternate-history videos. */
export const FIXED_DECLARATION='含虚构演绎内容';
export const FIXED_AUTH='内容为自制：未经作者允许，禁止转载';
export const FIXED_PARTITION='游戏';
export const FIXED_TAGS=['Nomos','架空世界观','架空历史','地图推演','战线模拟','策略游戏','娱乐'];

interface StoredAccountsRegistry {
 activeKey?:string;
 accounts:BilibiliAccountInfo[];
}

let activeLoginPromise:Promise<BilibiliStatusResponse>|null=null;
let activeLoginError='';
let activeLoginToken=0;
let activeLoginAbort:{aborted:boolean;closeBrowser:()=>Promise<void>}|null=null;

function stateFileForAccount(key:string){
 return join(ACCOUNTS_DIR,key+'.json');
}

async function readRegistry():Promise<StoredAccountsRegistry>{
 if(!existsSync(ACCOUNTS_INDEX))return{accounts:[]};
 try{
  const parsed=JSON.parse(await readFile(ACCOUNTS_INDEX,'utf8')) as StoredAccountsRegistry;
  return{activeKey:parsed.activeKey,accounts:Array.isArray(parsed.accounts)?parsed.accounts:[]};
 }catch{return{accounts:[]};}
}

async function writeRegistry(reg:StoredAccountsRegistry):Promise<void>{
 await mkdir(ACCOUNTS_DIR,{recursive:true});
 const normalized:StoredAccountsRegistry={
  ...(reg.activeKey?{activeKey:reg.activeKey}:{}),
  accounts:reg.accounts.map(a=>({...a,active:a.key===reg.activeKey}))
 };
 await writeFile(ACCOUNTS_INDEX,JSON.stringify(normalized,null,2),'utf8');
}

function buildStatusResponse(reg:StoredAccountsRegistry,lastError=activeLoginError):BilibiliStatusResponse{
 const accounts=reg.accounts.map(a=>({...a,active:a.key===reg.activeKey}));
 const activeAccount=accounts.find(a=>a.key===reg.activeKey)||accounts.find(a=>a.loggedIn)||accounts[0];
 return{
  loggedIn:Boolean(activeAccount?.loggedIn),
  ...(activeAccount?{activeAccount}:{}),
  accounts,
  checkedAt:new Date().toISOString(),
  loginInProgress:Boolean(activeLoginPromise),
  qrAvailable:Boolean(activeLoginPromise&&existsSync(BILI_QR)),
  ...(lastError?{lastError}:{})
 };
}

async function fetchNavStatus(context:BrowserContext):Promise<{loggedIn:boolean;uname?:string;mid?:number}>{
 const cookies=await context.cookies('https://member.bilibili.com');
 const hasSess=cookies.some(c=>c.name==='SESSDATA'&&c.value);
 const hasCsrf=cookies.some(c=>c.name==='bili_jct'&&c.value);
 if(!hasSess||!hasCsrf)return{loggedIn:false};
 const page=context.pages()[0]||await context.newPage();
 if(!page.url().includes('bilibili.com')){
  await page.goto(UPLOAD_URL,{waitUntil:'domcontentloaded',timeout:25000});
 }
 return await page.evaluate(async api=>{
  try{
   const r=await fetch(api,{credentials:'include'});
   const j=await r.json() as {code:number;data?:{isLogin?:boolean;uname?:string;mid?:number}};
   if(j.code===0&&j.data?.isLogin)return{loggedIn:true,uname:j.data.uname||'',mid:j.data.mid||0};
   return{loggedIn:false};
  }catch{return{loggedIn:false};}
 },NAV_API);
}

function matchAccount(reg:StoredAccountsRegistry,accountQuery?:string):BilibiliAccountInfo|undefined{
 const q=(accountQuery||'').trim();
 if(!q||q==='default'){
  return reg.accounts.find(a=>a.key===reg.activeKey)||reg.accounts.find(a=>a.loggedIn)||reg.accounts[0];
 }
 return reg.accounts.find(a=>a.key===q||String(a.mid||'')===q||a.uname===q);
}

export async function getBilibiliQrPath():Promise<string|null>{
 if(!activeLoginPromise||!existsSync(BILI_QR))return null;
 return BILI_QR;
}

export async function getBilibiliStatus(verifyRemote=false,accountQuery?:string):Promise<BilibiliStatusResponse>{
 const reg=await readRegistry();
 if(!verifyRemote||activeLoginPromise)return buildStatusResponse(reg);
 const target=matchAccount(reg,accountQuery);
 if(!target||!existsSync(stateFileForAccount(target.key))){
  if(target){
   target.loggedIn=false;
   target.checkedAt=new Date().toISOString();
   await writeRegistry(reg);
  }
  return buildStatusResponse(reg,'');
 }
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({
   storageState:stateFileForAccount(target.key),
   viewport:{width:1360,height:900},
   locale:'zh-CN'
  });
  const nav=await fetchNavStatus(context);
  target.loggedIn=nav.loggedIn;
  if(nav.uname)target.uname=nav.uname;
  if(nav.mid)target.mid=nav.mid;
  target.checkedAt=new Date().toISOString();
  if(nav.loggedIn)await context.storageState({path:stateFileForAccount(target.key)});
  await writeRegistry(reg);
  return buildStatusResponse(reg,'');
 }catch(e){
  return buildStatusResponse(reg,(e as Error).message);
 }finally{
  await browser.close().catch(()=>{});
 }
}

export function startBilibiliLogin(timeoutMs=300_000,headless=true,forceRefresh=false):Promise<BilibiliStatusResponse>{
 if(activeLoginPromise&&!forceRefresh)return activeLoginPromise;
 if(activeLoginAbort){
  activeLoginAbort.aborted=true;
  void activeLoginAbort.closeBrowser().catch(()=>{});
  activeLoginAbort=null;
 }
 activeLoginPromise=null;
 activeLoginError='';
 const token=++activeLoginToken;
 const abortState:{aborted:boolean;closeBrowser:()=>Promise<void>}={aborted:false,closeBrowser:async()=>{}};
 activeLoginAbort=abortState;
 activeLoginPromise=(async()=>{
  await mkdir(ACCOUNTS_DIR,{recursive:true});
  await unlink(BILI_QR).catch(()=>{});
  const browser=await chromium.launch({headless});
  abortState.closeBrowser=async()=>{await browser.close().catch(()=>{});};
  if(abortState.aborted||token!==activeLoginToken){
   await browser.close().catch(()=>{});
   return buildStatusResponse(await readRegistry(),'');
  }
  try{
   const context=await browser.newContext({viewport:{width:1360,height:900},locale:'zh-CN'});
   const page=await context.newPage();
   await page.goto(UPLOAD_URL,{waitUntil:'domcontentloaded',timeout:30000});
   const deadline=Date.now()+timeoutMs;
   while(Date.now()<deadline){
    if(abortState.aborted||token!==activeLoginToken)break;
    const nav=await fetchNavStatus(context).catch(():{loggedIn:boolean;uname?:string;mid?:number}=>({loggedIn:false}));
    if(abortState.aborted||token!==activeLoginToken)break;
    if(nav.loggedIn){
     if(!page.url().startsWith('https://member.bilibili.com/platform/upload')){
      await page.goto(UPLOAD_URL,{waitUntil:'domcontentloaded',timeout:30000}).catch(()=>{});
      await page.waitForTimeout(1500);
     }
     if(abortState.aborted||token!==activeLoginToken)break;
     const key=String(nav.mid||'account-'+Date.now());
     await context.storageState({path:stateFileForAccount(key)});
     await unlink(BILI_QR).catch(()=>{});
     const reg=await readRegistry();
     const entry:BilibiliAccountInfo={
      key,
      loggedIn:true,
      mid:nav.mid,
      uname:nav.uname,
      checkedAt:new Date().toISOString(),
      active:true
     };
     const idx=reg.accounts.findIndex(a=>a.key===key||(nav.mid&&a.mid===nav.mid));
     if(idx>=0)reg.accounts[idx]=entry;else reg.accounts.unshift(entry);
     reg.activeKey=key;
     await writeRegistry(reg);
     return buildStatusResponse(reg,'');
    }
    if(page.url().includes('passport.bilibili.com')){
     const qrLoc=page.locator('img');
     let captured=false;
     const count=await qrLoc.count().catch(()=>0);
     for(let i=0;i<count;i++){
      const box=await qrLoc.nth(i).boundingBox().catch(()=>null);
      if(box&&box.width>=110&&box.height>=110&&box.width<=260){
       if(abortState.aborted||token!==activeLoginToken)break;
       await page.screenshot({
        path:BILI_QR,
        clip:{x:Math.max(0,box.x-16),y:Math.max(0,box.y-16),width:box.width+32,height:box.height+32}
       }).catch(()=>{});
       captured=true;break;
      }
     }
     if(!captured&&!abortState.aborted&&token===activeLoginToken)await page.screenshot({path:BILI_QR}).catch(()=>{});
    }
    await new Promise(r=>setTimeout(r,1500));
   }
   if(abortState.aborted||token!==activeLoginToken)return buildStatusResponse(await readRegistry(),'');
   throw Error('B站扫码登录等待超时（'+Math.round(timeoutMs/1000)+'秒），请重新发起扫码登录。');
  }catch(e){
   if(abortState.aborted||token!==activeLoginToken)return buildStatusResponse(await readRegistry(),'');
   activeLoginError=(e as Error).message;
   throw e;
  }finally{
   await browser.close().catch(()=>{});
   if(token===activeLoginToken){
    await unlink(BILI_QR).catch(()=>{});
    activeLoginPromise=null;
    activeLoginAbort=null;
   }
  }
 })();
 return activeLoginPromise;
}

export async function logoutBilibili(accountQuery?:string):Promise<BilibiliStatusResponse>{
 const reg=await readRegistry();
 const target=matchAccount(reg,accountQuery);
 if(target){
  await unlink(stateFileForAccount(target.key)).catch(()=>{});
  reg.accounts=reg.accounts.filter(a=>a.key!==target.key);
  if(reg.activeKey===target.key)reg.activeKey=reg.accounts[0]?.key;
  await writeRegistry(reg);
 }else{
  await rm(ACCOUNTS_DIR,{recursive:true,force:true}).catch(()=>{});
  await writeRegistry({accounts:[]});
 }
 activeLoginError='';
 return buildStatusResponse(await readRegistry(),'');
}

async function resolveVideoTitle(script:BattleScript|null,folderDir:string|undefined,fallback:string){
 const exported=folderDir?await readExportTitle(folderDir):undefined;
 return normalizeVideoTitle(exported??script?.meta.title??'',normalizeVideoTitle(fallback));
}

function buildDefaults(script:BattleScript|null,title:string,descriptionMode:'minimal'|'timeline'|'custom'='timeline'){
 const isShowcase=script?.meta.scenario==='showcase';
 const names=script?.meta.names;
 const lines:string[]=[
  isShowcase
   ?`【${title}】使用 Nomos 二维连续场地图引擎渲染导出 2K 30fps 中国标准地图展示视频。`
   :`【${title}】使用 Nomos 二维连续场地图引擎实时推演并导出 2K 30fps 视频。`
 ];
 if(!isShowcase&&names?.length===2)lines.push(`交战双方：${names[0]}（红方） vs ${names[1]}（蓝方）`);
 if(script?.meta.duration)lines.push(`${isShowcase?'视频时长':'推演时长'}：${Math.round(script.meta.duration)} 秒（含 3D 球面全景开场转场）`);
 if(descriptionMode!=='minimal'&&script?.situations?.length){
  lines.push(isShowcase?'巡礼节点：':'战局节点：');
  for(const s of script.situations.slice(0,8)){
   const sec=Math.round(s.time);
   lines.push(`- ${sec}s ${s.title}${s.text?'：'+s.text.slice(0,80):''}`);
  }
 }
 lines.push(
  isShowcase
   ?'中国地图数据来源合规性过审：依据中国官方标准行政区划与国界向量构建，完整呈现藏南、阿克赛钦、南海十段线与诸岛、台湾省及钓鱼岛等领土与海疆边界。'
   :'地理底图与边界依据 Natural Earth / Mapzen / Sentinel-2 / Copernicus GHSL 等公开数据，纯架空娱乐推演。'
 );
 return{
  title,
  description:lines.join('\n').slice(0,2000)
 };
}

export async function listExportFolders():Promise<ExportFolderSummary[]>{
 return readPublishingSummaries(await listExportDirectory(EXPORTS,false));
}

export async function readPublishingSummaries(folders:string[]):Promise<ExportFolderSummary[]>{
 const list:ExportFolderSummary[]=[];
 for(const folder of folders){
  const dir=join(EXPORTS,folder);
  const {videoPath:mp4,coverPath:coverFile}=findExportMedia(dir);
  const scriptFile=join(dir,'compiled-script.json');
  const receiptFile=join(dir,'bilibili-publish.json');
  const hasMp4=existsSync(mp4);
  const st=hasMp4?await stat(mp4):await stat(dir);
  let script:BattleScript|null=null;
  if(existsSync(scriptFile)){
   try{script=JSON.parse(await readFile(scriptFile,'utf8')) as BattleScript;}catch{}
  }
  let published:BilibiliPublishResult|null=null;
  if(existsSync(receiptFile)){
   try{published=JSON.parse(await readFile(receiptFile,'utf8')) as BilibiliPublishResult;}catch{}
  }
  const defaults=buildDefaults(script,await resolveVideoTitle(script,dir,folder));
  const hasCover=existsSync(coverFile);
  list.push({
   folder,
   hasMp4,
   ...(hasMp4?{mp4Path:mp4,mp4SizeBytes:st.size}:{}),
   hasCover,
   ...(hasCover?{coverPath:coverFile}:{}),
   updatedAt:st.mtime.toISOString(),
   title:defaults.title,
   ...(script?.meta.pair?{pairs:script.meta.pair}:{}),
   ...(script?.meta.names?{names:script.meta.names}:{}),
   ...(script?.meta.duration?{durationSec:script.meta.duration}:{}),
   fixedDeclaration:FIXED_DECLARATION,
   fixedPartition:FIXED_PARTITION,
   fixedTags:FIXED_TAGS,
   defaultDescription:defaults.description,
   published
  });
 }
 return list;
}

async function resolveVideoAndFolder(config:BilibiliPublishConfig){
 let folderName=config.folder?basename(config.folder):undefined;
 let folderDir=config.folder?resolve(EXPORTS,config.folder):undefined;
 let videoPath=config.videoPath?resolve(ROOT,config.videoPath):undefined;
 if(!folderDir&&!videoPath){
  const [latest]=await listExportDirectory(EXPORTS,true);
  if(latest){folderName=latest;folderDir=resolve(EXPORTS,latest);}
 }
 if(folderDir&&!videoPath)videoPath=findExportMedia(folderDir).videoPath;
 if(videoPath&&!folderDir){
  const parent=dirname(videoPath);
  const rel=relative(EXPORTS,parent);
  if(rel&&!rel.startsWith('..')){folderDir=parent;folderName=basename(parent);}
 }
 if(!videoPath||!existsSync(videoPath)){
  throw Error('找不到可投稿的视频文件：'+(videoPath||config.folder||'z-剧本与视频导出 目录为空'));
 }
 return{folderName,folderDir,videoPath};
}

async function extractFirstFrame(videoPath:string,signal:AbortSignal):Promise<Buffer>{
 const p=spawn('ffmpeg',['-hide_banner','-loglevel','error','-ss','0','-i',videoPath,'-frames:v','1','-q:v','2','-f','image2pipe','-c:v','mjpeg','pipe:1'],{
  windowsHide:true,
  signal,
  stdio:['ignore','pipe','pipe']
 });
 const chunks:Buffer[]=[];
 p.stdout.on('data',b=>chunks.push(b));
 let err='';
 p.stderr.on('data',b=>{err=(err+b).slice(-4000);});
 const [code]=await once(p,'close');
 if(code!==0||!chunks.length)throw Error('截取视频第一帧封面失败：'+(err||'exit '+code));
 return Buffer.concat(chunks);
}

async function uploadCoverInModal(page:Page,coverPath:string){
 const trigger=page.locator('.cover-empty .add-text, .cover-empty-pill, .cover-empty').first();
 await trigger.waitFor({state:'visible',timeout:15000});
 const coverDialog=page.locator('.cover-editor .bcc-dialog').first();
 await trigger.click();
 await coverDialog.waitFor({state:'visible',timeout:8000}).catch(async()=>{
  await trigger.click({force:true});
  await coverDialog.waitFor({state:'visible',timeout:15000});
 });
 const uploadInput=coverDialog.locator('.bcc-upload.cover-upload input[type="file"], input[type="file"]').last();
 await uploadInput.waitFor({state:'attached',timeout:15000});
 await uploadInput.setInputFiles(coverPath);
 await page.waitForTimeout(2500);
 const confirmBtn=coverDialog.locator('.cover-editor-button .button.submit').first();
 await confirmBtn.waitFor({state:'visible',timeout:15000});
 await confirmBtn.click();
 await coverDialog.waitFor({state:'hidden',timeout:15000}).catch(async()=>{
  await confirmBtn.click({force:true}).catch(()=>{});
  await coverDialog.waitFor({state:'hidden',timeout:10000}).catch(()=>{});
 });
 await page.waitForTimeout(600);
}

async function fillCreatorForm(page:Page,opts:{
 title:string;
 coverPath:string;
 description:string;
 declaration:string;
 partition:string;
 tags:string[];
}){
 const titleSel='.video-title-content input.input-val, input[placeholder="请输入稿件标题"], input[placeholder*="标题"]';
 await page.waitForSelector(titleSel,{timeout:30000});

 // 1. Upload cover (custom or extracted first frame) via verified 2026 cover-editor modal.
 await uploadCoverInModal(page,opts.coverPath);

 // 2. Directly reuse video title.
 const titleInput=page.locator(titleSel).first();
 await titleInput.click();
 await titleInput.fill(opts.title.slice(0,80));

 // 3. Creative declaration (when non-empty) + self-made authorization toggle.
 if(opts.declaration){
  const stmtInput=page.locator('.statement-content .bcc-select .bcc-select-input-wrap input.bcc-select-input-inner, input[placeholder*="创作声明"]').first();
  if(await stmtInput.isVisible().catch(()=>false)){
   await stmtInput.click().catch(()=>{});
   await page.waitForTimeout(300);
   const declOpt=page.locator(`.bcc-option:has-text("${opts.declaration}"), li:has-text("${opts.declaration}"), span:has-text("${opts.declaration}")`).first();
   if(await declOpt.isVisible().catch(()=>false))await declOpt.click().catch(()=>{});
  }
 }
 const authOpt=page.locator('.auth-content .option-text:has-text("内容为自制"), .auth-content:has-text("内容为自制")').first();
 if(await authOpt.isVisible().catch(()=>false))await authOpt.click().catch(()=>{});

 // 4. Partition selection.
 if(opts.partition){
  const partTrigger=page.locator('.selector-container .select-controller, .select-controller').first();
  if(await partTrigger.isVisible().catch(()=>false)){
   await partTrigger.click().catch(()=>{});
   await page.waitForTimeout(300);
   const mainOpt=page.locator(`.drop-list-v2-container .drop-list-v2-item:has-text("${opts.partition}"), .drop-list-v2-item:has-text("${opts.partition}")`).first();
   if(await mainOpt.isVisible().catch(()=>false))await mainOpt.click().catch(()=>{});
  }
 }

 // 5. Clear default tags and enter target tags.
 const tagInput=page.locator('.tag-input-wrp input.input-val[placeholder*="Enter"], .tag-input-wrp input.input-val, input[placeholder*="按回车键Enter创建标签"]').first();
 if(await tagInput.isVisible().catch(()=>false)){
  for(let guard=0;guard<12;guard++){
   const existingCount=await page.locator('.tag-container .tag-pre-wrp .label-item-v2-container').count();
   if(existingCount===0)break;
   const closeBtn=page.locator('.tag-container .tag-pre-wrp .label-item-v2-container').first().locator('svg, i, .label-item-v2-close').last();
   if(await closeBtn.isVisible().catch(()=>false)){
    await closeBtn.click().catch(()=>{});
   }else{
    await tagInput.click();
    await tagInput.press('Backspace');
   }
   await page.waitForTimeout(100);
  }
  for(const tag of opts.tags){
   await tagInput.fill(tag);
   await tagInput.press('Enter');
   await page.waitForTimeout(150);
  }
 }

 // 6. Description editor.
 const editable=page.locator('.archive-info-editor .ql-editor[contenteditable="true"], [contenteditable="true"].ql-editor, textarea[placeholder*="简介"]').first();
  if(await editable.isVisible().catch(()=>false)){
   await editable.click();
   await editable.fill(opts.description.slice(0,2000)).catch(async()=>{
    await editable.evaluate((el,text)=>{
     el.focus();
     document.execCommand('selectAll',false);
     document.execCommand('insertText',false,text);
    },opts.description.slice(0,2000));
   });
  }
 }

async function loadScriptForCover(folderDir?:string,scriptSource?:string):Promise<BattleScript|null>{
 if(scriptSource){
  const t=scriptSource.trim();
  if(t.startsWith('{')||t.startsWith('#')||t.startsWith('battle ')||t.startsWith('@'))return parseBattleScript(scriptSource);
  const p=existsSync(resolve(ROOT,scriptSource))?resolve(ROOT,scriptSource):resolve(scriptSource);
  if(existsSync(p))return readBattleScriptFile(p);
 }
 if(folderDir){
  const jsonFile=join(folderDir,'compiled-script.json');
  if(existsSync(jsonFile)){try{return JSON.parse(await readFile(jsonFile,'utf8')) as BattleScript;}catch{}}
  const nomosFile=join(folderDir,'compiled-script.nomos');
  if(existsSync(nomosFile)){try{return await readBattleScriptFile(nomosFile);}catch{}}
 }
 return null;
}

export interface ExportCoverResult {
 coverPath:string;
 coverPath4x3?:string;
 width:number;
 height:number;
 modeUsed:'bronze-frontline'|'first-frame';
 title:string;
 coverTime?:number;
}

/** Auto covers use a representative battle frame when the export contains a visible front. */
export async function generateExportCover(
 opts:{folder?:string;scriptSource?:string;videoPath?:string;outputPath?:string;mode?:'auto'|'first-frame';hostUrl?:string},
 signal:AbortSignal=new AbortController().signal,
 renderPage?:Page
):Promise<ExportCoverResult>{
 signal.throwIfAborted();
 let folderDir=opts.folder?resolve(EXPORTS,opts.folder):undefined;
 let videoPath=opts.videoPath?resolve(ROOT,opts.videoPath):undefined;
 if(!folderDir&&!videoPath&&!opts.scriptSource){
  const latest=(await listExportDirectory(EXPORTS,true))[0]??(await listExportDirectory(EXPORTS,false))[0];
  if(latest)folderDir=resolve(EXPORTS,latest);
 }
 if(!folderDir&&videoPath){
  const parent=dirname(videoPath);
  if(dirname(parent)===EXPORTS)folderDir=parent;
 }
 const media=folderDir?findExportMedia(folderDir):undefined;
 if(!videoPath)videoPath=media?.videoPath;
 const savedScript=folderDir?await loadScriptForCover(folderDir):null;
 const script=savedScript??await loadScriptForCover(undefined,opts.scriptSource);
 const title=await resolveVideoTitle(script,folderDir,media?.title??(videoPath?basename(videoPath,'.mp4'):'Nomos 战线推演'));
 const outPath=opts.outputPath
  ?resolve(ROOT,opts.outputPath)
  :media?.coverPath??join(BILI_DIR,title+'.jpg');
 const report:undefined|{format?:CoverWindow&{view?:ViewSettings}}=folderDir&&!opts.scriptSource
  ?await readFile(join(folderDir,'render-report.json'),'utf8').then(text=>JSON.parse(text)).catch(()=>undefined)
  :undefined;
 const times=script?frontlineCoverTimes(script,report?.format??{}):[];
 const clock=script?resolveTimelineClock(times[0]??0,scriptFactions(script.meta),script.transitions,script.settlement,script.chronicles):undefined;
 const factions=clock&&(clock.activeFactions.red.length||clock.activeFactions.blue.length)?clock.activeFactions:script?.meta.factions;
 const name=(id:string|undefined)=>id?(clock?.splitEntities?.[id]?.name||COUNTRY_ZH_NAMES[id]||id):'';
 const formatSide=(ids:string[])=>name(ids[0])+(ids.length>1?' 等'+ids.length+'国':'');
 const rawNames=script?.meta.names?.length?script.meta.names:script?.meta.pair??['',''];
 const sides:[string,string]=factions?[formatSide(factions.red),formatSide(factions.blue)]:[name(rawNames[0]),name(rawNames[1])];
 const typography=frontlineCoverText(title,sides);
 const savePair=async({wide,classic,width,height}:Awaited<ReturnType<typeof composeExportCovers>>)=>{
  signal.throwIfAborted();
  await mkdir(dirname(outPath),{recursive:true});
  const coverPath4x3=coverPathFor4x3(outPath);
  await Promise.all([
   writeFile(outPath,Buffer.from(wide.split(',')[1],'base64')),
   writeFile(coverPath4x3,Buffer.from(classic.split(',')[1],'base64')),
  ]);
  return {coverPath:outPath,coverPath4x3,width,height,title};
 };
 const firstFrame=async(page=renderPage):Promise<ExportCoverResult>=>{
  if(!videoPath||!existsSync(videoPath))throw Error('无法生成封面：未找到视频文件或剧本');
  const frame=await extractFirstFrame(videoPath,signal);
  const browser=page?undefined:await chromium.launch({headless:true});
  try{
   const target=page??await browser!.newPage();
   const images=await target.evaluate(composeExportCovers,{image:'data:image/jpeg;base64,'+frame.toString('base64'),...typography});
   return {...await savePair(images),modeUsed:'first-frame'};
  }finally{await browser?.close().catch(()=>{});}
 };
 if(!script||!times.length||opts.mode==='first-frame')return firstFrame();

 const host=renderPage?undefined:await ensureHostHandle(opts.hostUrl);
 const browserArgs=process.platform==='win32'
  ?['--use-gl=angle','--use-angle=vulkan','--enable-webgl','--ignore-gpu-blocklist']
  :['--enable-webgl','--ignore-gpu-blocklist'];
 const browser=renderPage?undefined:await chromium.launch({headless:true,args:browserArgs});
 try{
  const page=renderPage??await browser!.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1});
  if(renderPage)await page.setViewportSize({width:1920,height:1080});
  // The render lane's private solver endpoint is closed by the time the cover starts.
  const origin=renderPage?new URL(renderPage.url()).origin:host!.url;
  await page.goto(origin+'/?render=1&mode=battle&batch=1',{waitUntil:'domcontentloaded',timeout:30000});
  await page.waitForFunction(()=>!!(window as unknown as {nomosRender?:RenderAPI}).nomosRender,{timeout:30000});
  const persistedPath=join(RUNTIME,'viewer-settings.json');
  let persistedRaw:Record<string,unknown>|null=null;
  if(existsSync(persistedPath)){try{persistedRaw=JSON.parse(await readFile(persistedPath,'utf8'));}catch{}}
  const persisted=viewerSettingsToDefaults(persistedRaw);
  const mergedView=mergeExportView(persisted.view,script?.meta.view,report?.format?.view);
  const frame:FrameConfig={
   globeAtmosphere:true,...mergedView,...BATTLE_DUSK_RENDER_VIEW,
   width:1920,height:1080,introHud:false,
    hideCornerHud:true,hideSituationHud:true,hideEventBar:true,
   layers:{borders:true,waterOverlay:true,heightOverlay:true,landscapeOverlay:true,...(mergedView.layers||{}),cities:false}
  };
  const battleFrame:FrameConfig={
   ...frame,height:1280,camera:undefined,layer:'background',frontLayer:'control',glowStyle:3,
   hideEventBar:true,regionFill:false,soloHighlight:false,highlightCountry:undefined,
   displayQuality:2,contourDetail:true,
   layers:{borders:true,cities:false,waterOverlay:true,heightOverlay:true,landscapeOverlay:true,
    trafficOverlay:false,economyOverlay:false,boundaryOverlay:false,frontfieldOverlay:false},
  };
  try{
   const cover=await renderBronzeFrontlineCover(page,script,times,battleFrame,typography);
   if(cover)return {...await savePair(cover),modeUsed:'bronze-frontline',coverTime:cover.coverTime};
  }catch(error){
   signal.throwIfAborted();
   console.warn('战线封面回退：',error instanceof Error?error.message:String(error));
  }
  return await firstFrame(page);
 }finally{
  await browser?.close().catch(()=>{});
  await host?.close().catch(()=>{});
 }
}

async function detectRiskOrCaptcha(page:Page):Promise<string|null>{
 return await page.evaluate(()=>{
  const blockers=['.geetest_panel','.geetest_popup','.bili-mini','.risk-verify'];
  for(const sel of blockers){
   const el=document.querySelector(sel) as HTMLElement|null;
   if(el&&el.offsetParent!==null)return sel;
  }
  const text=document.body.innerText||'';
  if(/请完成安全验证|短信验证|手机验证|滑动拼图/.test(text))return '安全验证提示';
  return null;
 }).catch(()=>null);
}

async function verifySubmittedArticleOnManager(page:Page,title:string):Promise<{url:string;bvid?:string;verifyStatus?:string}>{
 await page.goto('https://member.bilibili.com/platform/upload-manager/article',{waitUntil:'domcontentloaded',timeout:25000});
 await page.waitForTimeout(3000);
 const match=await page.evaluate(targetTitle=>{
  const norm=(s:string)=>s.replace(/\s+/g,' ').trim();
  const key=norm(targetTitle).slice(0,24);
  const items=[...document.querySelectorAll('.article-list-item, .video-list-item, [class*="article-card"], [class*="list-item"]')];
  const hit=items.find(el=>norm(el.textContent||'').includes(key));
  const raw=norm((hit||document.body).textContent||'').slice(0,1500);
  const link=hit?.querySelector('a[href*="BV"]') as HTMLAnchorElement|null;
  const bv=/BV[0-9A-Za-z]{10}/.exec((link?.href||'')+' '+raw)?.[0];
  const statuses:string[]=[];
  if(/转码完成/.test(raw))statuses.push('转码完成');
  else if(/转码中/.test(raw))statuses.push('转码中');
  if(/审核中/.test(raw))statuses.push('审核中');
  else if(/已通过|已发布/.test(raw))statuses.push('已发布');
  else if(/未通过|退回/.test(raw))statuses.push('未通过');
  return{found:Boolean(hit)||raw.includes(key),bvid:bv,verifyStatus:statuses.join(' · ')||undefined};
 },title).catch(()=>({found:false,bvid:undefined,verifyStatus:undefined}));
 return{
  url:page.url(),
  ...(match.bvid?{bvid:match.bvid}:{}),
  verifyStatus:match.verifyStatus||(match.found?'已进入稿件管理列表':'待创作中心刷新同步')
 };
}

async function resolveLatestPublishedBvid(page:Page):Promise<string>{
 await page.goto('https://member.bilibili.com/platform/upload-manager/article',{waitUntil:'domcontentloaded',timeout:30000});
 await page.waitForTimeout(2500);
 if(page.url().includes('passport.bilibili.com'))throw Error('B 站登录已失效，请重新扫码登录。');
 const bvid=await page.evaluate(()=>{
  const items=[...document.querySelectorAll('.article-list_item, .archive-item, [class*="article"]')];
  for(const el of items){
   const m=/BV[0-9A-Za-z]{10}/.exec((el.innerHTML||'')+' '+(el.textContent||''));
   if(m)return m[0];
  }
  const bodyM=/BV[0-9A-Za-z]{10}/.exec(document.body?.innerHTML||'');
  return bodyM?bodyM[0]:'';
 });
 if(!bvid)throw Error('未在 B 站稿件管理页找到可追加分P的已发布稿件 BV 号。');
 return bvid;
}

export async function publishBilibiliVideo(
 config:BilibiliPublishConfig,
 signal:AbortSignal,
 progress:(value:number,message:string)=>void
):Promise<BilibiliPublishResult>{
 signal.throwIfAborted();
 const reg=await readRegistry();
 const account=matchAccount(reg,config.account);
 const statePath=account?stateFileForAccount(account.key):'';
 if(!account||!existsSync(statePath)){
  void startBilibiliLogin().catch(()=>{});
  throw Error(config.account
   ?`未找到已登录的 B 站号「${config.account}」，已在控制面板生成扫码二维码，请扫码登录后重试。`
   :'B 站登录状态缺失或已失效，已在控制面板生成扫码二维码，请扫码登录后重试。');
 }

 const {folderName,folderDir,videoPath}=await resolveVideoAndFolder(config);
 let script:BattleScript|null=null;
 if(folderDir&&existsSync(join(folderDir,'compiled-script.json'))){
  try{script=JSON.parse(await readFile(join(folderDir,'compiled-script.json'),'utf8')) as BattleScript;}catch{}
 }
 const defaults=buildDefaults(script,await resolveVideoTitle(script,folderDir,folderName||basename(videoPath,'.mp4')),config.descriptionMode||'timeline');
 const isShowcase=script?.meta.scenario==='showcase';
 const title=defaults.title;
 const description=(config.description?.trim()||defaults.description).slice(0,2000);
 const declaration=config.declaration!==undefined?config.declaration:(isShowcase?'':FIXED_DECLARATION);
 const partition=config.partition!==undefined?config.partition:(isShowcase?'知识':FIXED_PARTITION);
 const tags=config.tags?.length?config.tags:(isShowcase?['中国地图','地图','中国标准地图','合规过审','GIS','Nomos']:[...FIXED_TAGS]);
 const isDraft=config.isDraft??true;

 progress(0.02,'正在生成/准备视频封面…');
 let effectiveCoverPath=config.coverPath?resolve(ROOT,config.coverPath):'';
 if(effectiveCoverPath&&!existsSync(effectiveCoverPath)){
  throw Error('指定的视频封面文件不存在：'+effectiveCoverPath);
 }
 if(!effectiveCoverPath){
  const storedCover=folderDir?findExportMedia(folderDir).coverPath:undefined;
  effectiveCoverPath=storedCover&&existsSync(storedCover)&&!config.coverMode?storedCover:(await generateExportCover({
   ...(folderName?{folder:folderName}:{}),
   videoPath,
   mode:config.coverMode??'auto'
  },signal)).coverPath;
 }

 progress(0.05,`正在使用账号「${account.uname||account.key}」进入 B 站投稿页…`);
 const browser=await chromium.launch({headless:config.headless??true});
 try{
  const context=await browser.newContext({
   storageState:statePath,
   viewport:{width:1360,height:900},
   locale:'zh-CN'
  });
  const page=await context.newPage();
  const appendMode=Boolean(config.appendToBvid||config.appendLatest);
  let targetBvid=config.appendToBvid?.trim()||'';
  if(appendMode&&!targetBvid){
   progress(0.06,'正在查找最近一期已发布稿件 BV 号…');
   targetBvid=await resolveLatestPublishedBvid(page);
  }
  const targetUrl=appendMode
   ?`https://member.bilibili.com/platform/upload/video/frame?type=edit&bvid=${encodeURIComponent(targetBvid)}`
   :UPLOAD_URL;
  await page.goto(targetUrl,{waitUntil:'domcontentloaded',timeout:30000});
  await page.waitForTimeout(2000);
  if(page.url().includes('passport.bilibili.com')){
   account.loggedIn=false;
   account.checkedAt=new Date().toISOString();
   await writeRegistry(reg);
   void startBilibiliLogin().catch(()=>{});
   throw Error(`B 站账号「${account.uname||account.key}」登录已失效，已在控制面板弹出扫码二维码，请重新扫码后再投稿。`);
  }
  const videoInputSel='.bcc-upload.upload .bcc-upload-wrapper input[type="file"], .bcc-upload-wrapper input[type="file"]';
  await page.waitForSelector('.upload-btn, '+videoInputSel,{state:'visible',timeout:25000}).catch(async()=>{
   await page.waitForSelector(videoInputSel,{state:'attached',timeout:20000});
  });
  await page.waitForTimeout(800);

  const prevPartCount=appendMode?await page.locator('.file-item').count():0;
  progress(0.08,appendMode?`正在为 ${targetBvid} 追加分P视频：${basename(videoPath)}`:'正在上传视频：'+basename(videoPath));
  const videoInput=page.locator(videoInputSel).first();
  if(await videoInput.count())await videoInput.setInputFiles(videoPath);
  else await page.locator('input[type="file"]').first().setInputFiles(videoPath);

  if(appendMode){
   await page.waitForFunction((prev)=>document.querySelectorAll('.file-item').length>prev,prevPartCount,{timeout:15000}).catch(()=>{});
   if(config.partTitle?.trim()){
    const lastTitleInput=page.locator('.file-item').last().locator('input').first();
    if(await lastTitleInput.isVisible().catch(()=>false)){
     await lastTitleInput.fill(config.partTitle.trim().slice(0,80));
    }
   }
  }else{
   await page.locator('.video-title-content input.input-val').waitFor({state:'visible',timeout:8000}).catch(async()=>{
    await page.waitForTimeout(1000);
    if(await videoInput.count())await videoInput.setInputFiles(videoPath);
   });

   await fillCreatorForm(page,{
    title,
    coverPath:effectiveCoverPath,
    description,
    declaration,
    partition,
    tags
   });
  }

  const uploadDeadline=Date.now()+45*60*1000;
  while(Date.now()<uploadDeadline){
   signal.throwIfAborted();
   const uploadState=await page.evaluate((isAppend)=>{
    const items=[...document.querySelectorAll('.file-item')];
    const targetItem=isAppend&&items.length?items[items.length-1]:null;
    const scope=targetItem||document;
    const badge=scope.querySelector('.task-status')?.textContent||'';
    const status=scope.querySelector('.file-item-content-status-text')?.textContent||'';
    const pctEl=scope.querySelector('.progress-text')?.textContent||'';
    return{status,pctEl,done:/上传完成|等待审核/.test(badge+' '+status)||Boolean(scope.querySelector('.task-status-success'))};
   },appendMode);
   if(uploadState.done)break;
   const pctMatch=/(\d+(?:\.\d+)?)\s*%/.exec(uploadState.pctEl||uploadState.status);
   const pct=pctMatch?Math.max(0,Math.min(1,Number(pctMatch[1])/100)):0;
   progress(0.1+0.78*pct,`正在上传 B 站视频 (${Math.round(pct*100)}%)`);
   await new Promise(r=>setTimeout(r,1200));
  }

  progress(0.92,appendMode?`正在提交分P更新至 ${targetBvid}…`:(isDraft?'正在保存 B 站草稿…':'正在提交 B 站投稿…'));
  const submitSel=appendMode||!isDraft?'.submit-container .submit-add, .submit-add':'.submit-container .submit-draft, .submit-draft';
  const submitBtn=page.locator(submitSel).first();
  await submitBtn.waitFor({state:'visible',timeout:15000});
  await submitBtn.click();
  await page.waitForURL(u=>u.href.includes('/upload-manager')||u.href.includes('draftId='),{timeout:15000}).catch(()=>{});
  await page.waitForTimeout(2000);

  const riskBlocker=await detectRiskOrCaptcha(page);
  if(riskBlocker){
   throw Error(`B 站触发安全验证或人机校验（${riskBlocker}），已停止自动提交，请在可见浏览器完成验证后重试。`);
  }

  let finalText=await page.evaluate(()=>document.body.innerText||'');
  let finalUrl=page.url();
  let bvidMatch=/BV[0-9A-Za-z]{10}/.exec(finalText+' '+finalUrl)||(targetBvid?[targetBvid] as unknown as RegExpExecArray:null);
  const draftMatch=/[?&]draftId=(\d+)/.exec(finalUrl);
  const effectiveDraft=!appendMode&&isDraft;
  let verifyStatus=effectiveDraft?'已保存草稿':undefined;

  if(!effectiveDraft&&(!finalUrl.includes('/upload-manager')||!bvidMatch)){
   progress(0.96,'正在核对 B 站创作中心稿件状态…');
   const verified=await verifySubmittedArticleOnManager(page,title);
   finalUrl=verified.url||finalUrl;
   if(verified.bvid&&!bvidMatch)bvidMatch=[verified.bvid] as unknown as RegExpExecArray;
   verifyStatus=verified.verifyStatus;
  }

  const result:BilibiliPublishResult={
   mode:effectiveDraft?'draft':'submitted',
   account:{key:account.key,mid:account.mid,uname:account.uname},
   ...(folderName?{folder:folderName}:{}),
   videoPath,
   coverPath:effectiveCoverPath,
   title,
   declaration,
   partition,
   tags:[...tags],
   description,
   url:finalUrl,
   ...(bvidMatch?{bvid:bvidMatch[0]}:{}),
   ...(draftMatch?{draftId:draftMatch[1]}:{}),
   ...(verifyStatus?{verifyStatus}:{}),
   submittedAt:new Date().toISOString()
  };
  if(folderDir&&existsSync(folderDir)){
   const receiptPath=join(folderDir,'bilibili-publish.json');
   result.receiptPath=receiptPath;
   await writeFile(receiptPath,JSON.stringify(result,null,2),'utf8');
  }
  await context.storageState({path:statePath}).catch(()=>{});
  reg.activeKey=account.key;
  account.checkedAt=new Date().toISOString();
  await writeRegistry(reg);
  progress(1,isDraft?'B 站草稿保存完成':'B 站投稿提交完成');
  return result;
 }finally{
  await browser.close().catch(()=>{});
 }
}
