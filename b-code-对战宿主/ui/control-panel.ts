import {PANEL_CHANNEL,PANEL_VERSION} from '../contracts/panel.js';
import type {PanelCommand,PanelPage,ViewerSnapshot,ViewerSettings,ViewerAction,ViewerToPanel} from '../contracts/panel.js';
import type {BilibiliStatusResponse,ExportConfig,ExportFolderSummary,TaskInfo} from '../contracts/index.js';
import {actionLabels,pages} from './controls.js';
import {controls} from '../contracts/viewer-controls.js';
import {controlWidget} from './control-widget.js';
import {createCommandDirectory} from './command-directory.js';
import {workflowCommands} from '../contracts/workflow-commands.js';
const fieldWidgets:{key:keyof ViewerSettings;widget:ReturnType<typeof controlWidget>}[]=[];

const root=document.getElementById('pages')!,tabs=document.getElementById('tabs')!,notice=document.getElementById('notice')!,connection=document.getElementById('connection')!;
let current:ViewerSnapshot|undefined,page:PanelPage='home',serial=0,noticeTimer:ReturnType<typeof setTimeout>;
const pending=new Map<number,{resolve:(value:ExportConfig['view']|undefined)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
const send=(message:object)=>parent.postMessage({channel:PANEL_CHANNEL,version:PANEL_VERSION,...message},location.origin);
function tell(message:string){notice.textContent=message;notice.hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>notice.hidden=true,6500);}
function request(command:PanelCommand):Promise<ExportConfig['view']|undefined>{
 return new Promise((resolve,reject)=>{const id=++serial,timer=setTimeout(()=>{pending.delete(id);reject(Error('地图操作等待超时，请重试。'));},150000);pending.set(id,{resolve,reject,timer});send({type:'command',id,command});});
}
function perform(command:PanelCommand){void request(command).catch(e=>tell(e.message));}
function node<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,className?:string){const n=document.createElement(tag);if(text)n.textContent=text;if(className)n.className=className;return n;}
function section(parent:HTMLElement,title:string){const s=node('section',undefined,'card');s.append(node('h2',title));parent.append(s);return s;}
function status(parent:HTMLElement,key:string){const p=node('p',undefined,'status');p.dataset.text=key;parent.append(p);return p;}
function field(parent:HTMLElement,key:keyof ViewerSettings){
 const widget=controlWidget(controls.find(c=>c.key===key)!,value=>perform({kind:'setting',key,value} as PanelCommand));
 fieldWidgets.push({key,widget});parent.append(widget.element);
}
function fields(parent:HTMLElement,keys:(keyof ViewerSettings)[]){const n=node('div',undefined,'fields');keys.forEach(k=>field(n,k));parent.append(n);}
function buttons(parent:HTMLElement,names:ViewerAction[]){const row=node('div',undefined,'row');for(const name of names){const b=node('button',actionLabels[name]);b.dataset.action=name;b.onclick=()=>perform({kind:'action',name});row.append(b);}parent.append(row);}
function shortcut(parent:HTMLElement,title:string,target:PanelPage){const b=node('button',title);b.onclick=()=>activate(target);parent.append(b);}

function exportControls(parent:HTMLElement){const row=node('div',undefined,'row'),start=node('button','导出交战视频'),cancel=node('button','取消导出'),p=node('p',undefined,'status');start.dataset.export='';cancel.dataset.cancel='';cancel.hidden=true;p.dataset.task='';start.onclick=()=>void startExport();cancel.onclick=()=>void cancelExport();row.append(start,cancel);parent.append(row,p);}
const panels=new Map<PanelPage,HTMLElement>();
for(const [id,title] of pages){const button=node('button',title);button.id='tab-'+id;button.setAttribute('role','tab');button.setAttribute('aria-controls','page-'+id);button.onclick=()=>activate(id);tabs.append(button);const panel=node('article');panel.id='page-'+id;panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',button.id);panel.hidden=true;panels.set(id,panel);root.append(panel);}
const home=panels.get('home')!;
const directory=createCommandDirectory(panels.get('battleTools')!,directoryAvailability);
home.append(node('div','YOUR WORLD, AT A GLANCE','lead'),node('h1','地图工作台'),node('p','常用操作集中在这里，与各功能页保持同步。'));
field(section(home,'相图设置'),'phaseShift');
const combatHome=section(home,'对战模式');combatHome.append(node('p','点击地图右上角双剑进入模式，右键国家编组红蓝双方。'));shortcut(combatHome,'查看工具目录','battleTools');buttons(combatHome,['frontEnter']);
const bilibiliHome=section(home,'B站网页自动投稿');
const biliAccountLine=node('p','正在检查 B 站登录态…','status');
const biliQr=document.createElement('img');biliQr.alt='B站扫码登录';biliQr.hidden=true;biliQr.style.cssText='display:block;max-width:220px;border:1px solid var(--line);border-radius:6px;margin:8px 0';
const biliLoginBtn=node('button','生成 B 站登录二维码'),biliVerifyBtn=node('button','刷新登录态'),biliLogoutBtn=node('button','退出当前号');biliLogoutBtn.hidden=true;
let biliLoginStarting=false;
const biliAuthRow=node('div',undefined,'row');biliAuthRow.append(biliLoginBtn,biliVerifyBtn,biliLogoutBtn);
const biliForm=node('div',undefined,'fields');
function makeInputField(label:string,el:HTMLElement){const w=node('label',undefined,'field');const cap=node('div',undefined,'label');cap.append(node('span',label));w.append(cap,el);biliForm.append(w);}
const biliAccountSel=document.createElement('select');
makeInputField('已登录的 B 站号',biliAccountSel);
const biliFolderSel=document.createElement('select'),biliRefreshFolders=node('button','刷新视频列表');
const biliFolderWrap=node('div',undefined,'row');biliFolderSel.style.flex='1';biliFolderWrap.append(biliFolderSel,biliRefreshFolders);
makeInputField('已导出的 2K 视频目录 (z-剧本与视频导出)',biliFolderWrap);
const biliFixedInfo=node('p','固定分类：含虚构演绎内容 · 游戏 · Nomos/架空世界观等（标题直接复用视频标题）','status');
const biliCoverIn=document.createElement('input');biliCoverIn.type='text';biliCoverIn.placeholder='留空默认截取视频第一帧 (cover.jpg)';
makeInputField('视频封面（可选）',biliCoverIn);
const biliDescIn=document.createElement('textarea');biliDescIn.rows=4;biliDescIn.placeholder='自动从剧本战况节点生成简介';
makeInputField('简介',biliDescIn);
const biliDraftBtn=node('button','保存为 B 站草稿'),biliSubmitBtn=node('button','立即投稿发布'),biliCancelBtn=node('button','取消投稿');biliCancelBtn.hidden=true;
const biliActionRow=node('div',undefined,'row');biliActionRow.append(biliDraftBtn,biliSubmitBtn,biliCancelBtn);
const biliTaskLine=node('p',undefined,'status');
bilibiliHome.append(biliAccountLine,biliQr,biliAuthRow,biliFixedInfo,biliForm,biliActionRow,biliTaskLine);
const shortcuts=section(home,'更多工具');shortcuts.classList.add('shortcuts');const links=node('div',undefined,'row');for(const [id,title] of pages.filter(([id])=>id!=='home'))shortcut(links,title,id);shortcuts.append(links);
const tests=panels.get('tests')!;tests.append(node('h1','历史验收测试'),node('p','保留已经建立的实验和检查入口，供后续对照。'));
const locations=section(tests,'定位样例');buttons(locations,['proceduralExperiment','corsicaDetail','fractalCoastDetail','alpineDetail','rhineView','europeBoundaryOverview']);
const delu=section(tests,'德—卢边界实验');buttons(delu,['deLuExperiment']);const boundaryParameters=section(tests,'边界实验参数');boundaryParameters.dataset.experiment='boundary';fields(boundaryParameters,['boundaryYear','boundaryScale']);buttons(boundaryParameters,['resegment','clearResegment']);status(boundaryParameters,'libraryStatus');status(delu,'experimentStatus');const report=node('div');report.dataset.partition='';delu.append(report);status(delu,'partitionInfo');
const procedural=section(tests,'程序化试验参数');procedural.dataset.experiment='procedural';fields(procedural,['dataset','seed','landscapeSeed','detail']);buttons(procedural,['newSeed']);
const combatEntry=section(tests,'交战实验入口');buttons(combatEntry,['frontEnter']);
const recording=section(tests,'奥匈历史剧本与离线导出');recording.append(node('p','奥匈演示仍为固定历史验收剧本；播放控制请使用地图右下角。'));exportControls(recording);
const checks=section(tests,'源函数验证');buttons(checks,['gpuCheck','lineCheck']);status(checks,'gpuCheckResult');status(checks,'lineCheckResult');checks.append(node('p','旧高程海岸校验已停用：现使用独立海陆多边形与共享分形，不再按高程判断海陆。'));
const data=panels.get('data')!;data.append(node('h1','数据显示'),node('p','查看鼠标所在位置的源坐标和采样值；移回地图即可更新探针。'));
const probe=section(data,'坐标探针');const list=node('dl',undefined,'data-list');for(const [key,title] of [['probeX','X'],['probeY','Y'],['probeH','高度H'],['probeM','景观L'],['probeB','边界倾向B'],['probeBorder','边界水平集'],['probeRiver','河岸函数'],['probeWidth','估算河宽']]){const dd=node('dd','—');dd.dataset.text=key;list.append(node('dt',title),dd);}probe.append(list);
const phases=section(data,'海陆双相图');for(const [domain,title] of [['land','陆相图'],['sea','海相图']]){phases.append(node('p',title+' · 纵轴高度，横轴景观'));const wrap=node('div',undefined,'phase'),img=node('img'),marker=node('i');img.alt=title;img.dataset.phase=domain;marker.dataset.marker=domain;wrap.append(img,marker);phases.append(wrap);}phases.append(node('p','低于海平面的陆地仍用陆相图；海岸线独立于高程。'));
const integral=section(data,'积分与显示状态');status(integral,'massTitle');status(integral,'mass');status(integral,'massDescription');const values=node('dl',undefined,'data-list');for(const [key,title] of [['resolved','当前细节积分'],['residual','未显示修正'],['zoom','缩放'],['precision','显示尺度'],['quality','输出尺寸'],['levels','显示层级']]){const dd=node('dd','—');dd.dataset.text=key;values.append(node('dt',title),dd);}integral.append(values);
const metadata=section(data,'数据集与加载状态');status(metadata,'datasetInfo');status(metadata,'cityStatus');status(metadata,'borderStatus');status(metadata,'status');const metaButton=node('button','查看数据集元信息'),metaOutput=node('pre');metaOutput.hidden=true;metaButton.onclick=()=>void loadDocument('/gis-metadata',metaOutput);metadata.append(metaButton,metaOutput);
const about=panels.get('about')!;about.append(node('div','A WORLD DEFINED BY XY','lead'),node('h1','Nomos'),node('p','二维连续场地图引擎 · 2026-047 · 作者 pinavia'));
const intro=section(about,'简介');intro.append(node('p','以XY为唯一空间真值，面向地图游戏与历史演化视频。C++负责计算，TS前端负责地图与模拟，TS工作流宿主负责控制面板、任务、2K MP4 导出与 B 站网页自动投稿。'));
const manual=section(about,'操作说明');for(const p of ['地图：左键拖动，滚轮缩放；地图获得焦点后，+ / −缩放，0复位，G切换网格。左上角Nomos打开控制面板，主界面可以调节相图景观偏移，地图左下角的地图工具包含图层与显示、球体与视图；共享推演入口在右下角的「播放与场景」，其上方的「现场监控区」显示地图和战局状态；实验参数在历史验收测试选择相应实验后出现。','面板：拖动选页行空白处移动窗口，拖动四边或四角调整长宽，×或Esc关闭；关闭不暂停交战，再次打开恢复页签。面板内的鼠标和键盘操作不控制底图。','交战工具：启用右下战线控制后，右键选择红方或蓝方箭头，左键点击一次目标即可绘制。使用「筑垒防线」沿己方战线拖出防线。Esc 退出。指令推进战线，画面保留战况事件。左侧战线场只显示全欧洲综合吸引场，采用4097×4097源网格采样；通用交战读取同一场，奥匈历史实验保留专用场。','显示：国界、海岸和控制区共用世界坐标分形，默认范围1、强度1、源参考60%。放大展开细节，但不提高源数据真实精度。河流宽度按平均流量估算，非实测。','海陆：独立地理多边形决定归属，允许负海拔陆地。海相图和陆相图使用同一高度、景观轴；地理数据和高程不一致时不以海拔覆盖海陆真值。','边界：B(XY,t,c,s)是证据倾向评分，尚未校准为统计概率。欧洲历史为1500—2010的14个粗快照。德卢实验融合县/市镇界、河流、DEM分水岭及1815/1900历史证据；重分割为固定A/B端点的可恢复预览，属性采用数值积分近似。','交战：打开交战图层后，各国独立分色；直接右键国家编入红蓝双方，再到「外交系统」点击「开战」。战中右键国家可办理外交操作，在「播放与场景」可导出视频。通用场景使用基础机动场，历史奥匈实验保留专用证据。奥匈五分钟架空剧本，多次局部突破与反击，最后攻打布达佩斯并保留东部战线。仅取河流、分水岭和城市证据；网格推进和历史为模拟真值，分形仅用于显示。红蓝各三层：深色完整控制、鲜色稳固控制、亮色临时控制，3秒后稳固。','出片：导出当前视图，复用同一WebGL渲染器，默认2K / 30fps、H.264无声视频；任务可取消。命令行--resume可恢复输入一致的完整片段。载入指令必须使用与服务端数据匹配的已编译scene.json。'])manual.append(node('p',p));
const docs=section(about,'来源、约束与署名');const documentSelect=node('div',undefined,'document-choices');documentSelect.setAttribute('role','group');documentSelect.setAttribute('aria-label','来源文档');let documentUrl='/gis-attribution';const documents=[['/gis-attribution','高程来源与署名'],['/gis-metadata','地理数据集说明'],['/region-sources','区域场来源'],['/line-sources','国界、河流与宽度模型'],['/contour-sources','轮廓参数与约束'],['/boundary-sources','德卢实验来源与缺口'],['/europe-boundary-sources','欧洲证据、精度与来源'],['/frontline-scenario','交战剧本与城市来源']];for(const [url,title] of documents){const option=node('button',title,'choice');option.setAttribute('aria-pressed',String(url===documentUrl));option.onclick=()=>{documentUrl=url;documentSelect.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===option)));};documentSelect.append(option);}const read=node('button','在面板内查看'),documentOutput=node('pre');documentOutput.hidden=true;read.onclick=()=>void loadDocument(documentUrl,documentOutput);const docRow=node('div',undefined,'row');docRow.append(documentSelect,read);docs.append(docRow,documentOutput);
docs.append(node('p','本地JSON显示结构摘要，数组展示数量与首项节选。原始资料仍保留在数据目录，各自许可与署名不因本软件重新限制。Natural Earth为公共领域；土地覆盖保留CC BY 4.0署名。'));
const source=node('a','土地覆盖来源：Impact Observatory / Microsoft / Esri ↗');source.href='https://livingatlas.arcgis.com/landcover/';source.target='_blank';source.rel='noopener noreferrer';docs.append(source,node('p','项目软件采用PolyForm Noncommercial 1.0.0。未经授权不得商业使用，引用时保留作者、来源与第三方许可。'));

let requestedTasks=false,requestedPublishing=false;
function activate(id:PanelPage,notify=true){
 if(!panels.has(id))return;page=id;for(const [key,p] of panels)p.hidden=key!==id;
 if(id==='battleTools')directory.open();
 if((id==='home'||id==='tests')&&!requestedTasks){requestedTasks=true;void refreshTask();}
 if(id==='home'&&!requestedPublishing){requestedPublishing=true;void refreshBiliTask();void refreshBiliStatus(false);void refreshExportsList();}
 tabs.querySelectorAll<HTMLButtonElement>('button').forEach(b=>{const selected=b.id==='tab-'+id;b.setAttribute('aria-selected',String(selected));b.tabIndex=selected?0:-1;});root.scrollTop=0;if(notify)send({type:'tab',page:id});if(current)paint(current);
}
document.getElementById('panelClose')!.onclick=()=>send({type:'close'});
const bar=document.getElementById('panelBar')!;
let drag:{x:number;y:number}|null=null;
bar.addEventListener('pointerdown',e=>{if(e.button!==0||(e.target as HTMLElement).closest('button'))return;drag={x:e.screenX,y:e.screenY};bar.setPointerCapture(e.pointerId);});
bar.addEventListener('pointermove',e=>{if(!drag)return;send({type:'move',dx:e.screenX-drag.x,dy:e.screenY-drag.y});drag={x:e.screenX,y:e.screenY};});
for(const name of ['pointerup','pointercancel','lostpointercapture'])bar.addEventListener(name,()=>drag=null);
tabs.addEventListener('keydown',e=>{const keys=['ArrowLeft','ArrowRight','Home','End'];if(!keys.includes(e.key))return;e.preventDefault();const index=pages.findIndex(([id])=>id===page),next=e.key==='Home'?0:e.key==='End'?pages.length-1:(index+(e.key==='ArrowRight'?1:-1)+pages.length)%pages.length;activate(pages[next][0]);document.getElementById('tab-'+page)!.focus();});
window.addEventListener('keydown',e=>{if(e.key==='Escape')send({type:'close'});});
function paint(s:ViewerSnapshot){
 current=s;connection.textContent=s.text.error?'地图提示：'+s.text.error:'已连接 · '+(s.gpu?'WebGL2':'CPU兼容模式')+' · '+(s.text.precision||'地图就绪');
 const visible=panels.get(page)!;
 if(page==='battleTools')directory.sync(s);
 visible.querySelectorAll<HTMLElement>('[data-experiment]').forEach(n=>n.hidden=n.dataset.experiment!==s.experiment);
 for(const {key,widget} of fieldWidgets){if(!visible.contains(widget.element))continue;
  const real=s.settings.dataset==='europe',geo=['borders','waterOverlay','cities','combatVisible','contourDetail','displayQuality','bendStrength','fractalIntensity','sourceStrength','boundaryYear','boundaryScale'];
  widget.sync(s.settings[key],(!real&&geo.includes(key))||(key==='waterOverlay'&&!s.waterOverlayAvailable)||(!s.gpu&&['contourDetail','bendStrength','fractalIntensity','sourceStrength'].includes(key))||(real&&['seed','landscapeSeed','detail'].includes(key)));
 }
 visible.querySelectorAll<HTMLElement>('[data-text]').forEach(n=>{const text=s.text[n.dataset.text!]||'';if(n.textContent!==text)n.textContent=text;});
 visible.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(b=>{
  const a=b.dataset.action;b.disabled=s.busy||(a==='newSeed'&&s.settings.dataset==='europe')||(['resegment','clearResegment'].includes(a!)&&!s.experimentActive)||(['deLuExperiment','europeBoundaryOverview','gpuCheck','lineCheck'].includes(a!)&&!s.gpu)||(['frontFocus','frontSave','frontReset','frontLeave'].includes(a!)&&!s.combat.loaded);
  if(a==='frontPlay')b.textContent=s.combat.playing?'暂停':'播放';
 });
 visible.querySelectorAll<HTMLInputElement>('[data-seek]').forEach(n=>{n.disabled=!s.combat.loaded;n.max=String(s.combat.duration);if(document.activeElement!==n)n.value=String(s.combat.time);n.parentElement!.style.setProperty('--fill',Number(n.value)/Math.max(1,s.combat.duration)*100+'%');});
 const time=(v:number)=>Math.floor(v/60)+':'+String(Math.floor(v%60)).padStart(2,'0');visible.querySelectorAll<HTMLElement>('[data-time]').forEach(n=>n.textContent='交战时间  '+time(s.combat.time)+' / '+time(s.combat.duration));
 if(page==='data'){
  for(const domain of ['land','sea']){const img=visible.querySelector<HTMLImageElement>('[data-phase='+domain+']')!,url='/phase?domain='+domain+'&w=256&h=128&phaseShift='+s.settings.phaseShift;if(img.getAttribute('src')!==url)img.src=url;const marker=visible.querySelector<HTMLElement>('[data-marker='+domain+']')!,p=s.phaseProbe;marker.style.display=p&&p.land===(domain==='land')?'block':'none';if(p){marker.style.left=p.x*100+'%';marker.style.top=p.y*100+'%';}}
 }
 if(page==='tests'){
  const target=visible.querySelector<HTMLElement>('[data-partition]')!,key=JSON.stringify(s.partition);if(target.dataset.key!==key){target.dataset.key=key;target.replaceChildren();if(s.partition.length){const table=node('table',undefined,'table'),tr=node('tr');['节点','原面积','新面积'].forEach(t=>tr.append(node('th',t)));table.append(tr);s.partition.forEach(row=>{const tr=node('tr');[row.id,row.before.toFixed(2),row.after.toFixed(2)].forEach(t=>tr.append(node('td',t)));table.append(tr);});target.append(table);}}
 }
 paintTask();
}
function summary(value:unknown,depth=0):unknown{if(depth>5)return '（深层内容略）';if(Array.isArray(value))return {count:value.length,preview:value.slice(0,3).map(v=>summary(v,depth+1))};if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).slice(0,80).map(([k,v])=>[k,summary(v,depth+1)]));return value;}
async function loadDocument(url:string,out:HTMLElement,compact=true){out.hidden=false;out.textContent='正在载入…';try{const r=await fetch(url);if(!r.ok)throw Error('文档载入失败 '+r.status);if(r.headers.get('Content-Type')?.includes('json')){const data=await r.json();out.textContent=JSON.stringify(compact?summary(data):data,null,2);}else out.textContent=(await r.text()).slice(0,60000);}catch(e){out.textContent=(e as Error).message;}}
let task:TaskInfo|undefined,biliTask:TaskInfo|undefined,taskTimer:ReturnType<typeof setTimeout>|undefined,biliTimer:ReturnType<typeof setTimeout>|undefined,starting=false,biliStarting=false;
let biliStatus:BilibiliStatusResponse|undefined,exportFolders:ExportFolderSummary[]=[],lastQrAt=0;
function availablePanelCommands(){
 const enabled=new Set<string>([workflowCommands.listExports,workflowCommands.accountStatus]);
 if(current&&!starting&&task?.state!=='running')enabled.add('export');
 if(!biliLoginBtn.disabled)enabled.add(workflowCommands.login);
 if(biliStatus?.loggedIn)enabled.add(workflowCommands.logout);
 if(biliStatus?.loggedIn&&biliFolderSel.value&&!biliDraftBtn.disabled)enabled.add('bili');
 if(task||biliTask)enabled.add(workflowCommands.taskStatus);
 if(task?.state==='running'||biliTask?.state==='running')enabled.add(workflowCommands.cancelTask);
 return enabled;
}
function directoryAvailability(s:ViewerSnapshot){
 // The battle drawer also contains two actions implemented by the workflow host.
 const map:{battle:string[];host:string[]}={battle:[],host:[]};
 for(const id of s.availableBattleTools??[])map[id==='export'||id==='bili'?'host':'battle'].push(id);
 return {map,panel:{host:[...availablePanelCommands()]}};
}
function paintBili(){
 if(biliStatus){
  const cur=biliStatus.activeAccount;
  const prevAcc=biliAccountSel.value;
  biliAccountSel.replaceChildren();
  const validAccs=biliStatus.accounts.filter(a=>a.loggedIn);
  if(validAccs.length===0){
   const opt=document.createElement('option');opt.value='';opt.textContent='（暂无已保存的有效登录态）';biliAccountSel.append(opt);
  }else{
   for(const a of validAccs){
    const opt=document.createElement('option');opt.value=a.key;opt.textContent=`${a.uname||'B站账号'} (UID ${a.mid||a.key})`;biliAccountSel.append(opt);
   }
   if(prevAcc&&validAccs.some(a=>a.key===prevAcc))biliAccountSel.value=prevAcc;
   else if(cur?.key)biliAccountSel.value=cur.key;
  }
  if(biliStatus.loggedIn)biliAccountLine.textContent=`已保存登录态：${cur?.uname||'已认证账号'}${cur?.mid?' (UID '+cur.mid+')':''} · 仅在登录失效时弹窗/扫码`;
  else if(biliStatus.loginInProgress)biliAccountLine.textContent=biliStatus.qrAvailable?'请使用手机哔哩哔哩 App 扫描下方二维码完成登录（登录后长期保存至本机 runtime/）：':'正在生成 B 站登录二维码…';
  else biliAccountLine.textContent='登录未就绪或已失效'+(biliStatus.lastError?' · '+biliStatus.lastError:'（点击“生成 B 站登录二维码”完成登录，后续无需重复扫码）');
  biliLoginBtn.textContent=biliStatus.loggedIn?'扫码新增/切换 B 站号':(biliStatus.loginInProgress?'刷新 B 站登录二维码':'生成 B 站登录二维码');
  biliLoginBtn.disabled=biliLoginStarting;
  biliLogoutBtn.hidden=!biliStatus.loggedIn;
  if(!biliStatus.loggedIn&&biliStatus.loginInProgress&&biliStatus.qrAvailable){
   const now=Date.now();
   if(biliQr.hidden||now-lastQrAt>15000){biliQr.hidden=false;biliQr.src='/bilibili/qr.png?t='+now;lastQrAt=now;}
  }else{biliQr.hidden=true;lastQrAt=0;}
 }
 const busy=biliStarting||biliTask?.state==='running'||!biliFolderSel.value;
 biliDraftBtn.disabled=busy;
 biliSubmitBtn.disabled=busy;
 biliCancelBtn.hidden=biliTask?.state!=='running';
 biliTaskLine.textContent=biliTask?Math.round(biliTask.progress*100)+'% · '+biliTask.message+(biliTask.output?' · '+biliTask.output:''):'';
}
async function refreshBiliStatus(verify=false){
 try{
  const q=biliAccountSel.value?'&account='+encodeURIComponent(biliAccountSel.value):'';
  const r=await fetch('/bilibili/status?verify='+(verify?'1':'0')+q);if(!r.ok)throw Error('B站状态查询失败');
  biliStatus=await r.json() as BilibiliStatusResponse;paintBili();
  if(biliStatus.loginInProgress)setTimeout(()=>void refreshBiliStatus(false),1500);
 }catch(e){tell((e as Error).message);}
}
function applyFolderDefaults(folderName:string){
 const item=exportFolders.find(f=>f.folder===folderName);if(!item)return;
 biliDescIn.value=item.defaultDescription;
 biliFixedInfo.textContent=`标题复用：${item.title} ｜ 固定分类：${item.fixedDeclaration} · ${item.fixedPartition} · ${item.fixedTags.join('/')}`;
}
async function refreshExportsList(){
 try{
  const r=await fetch('/exports-list');if(!r.ok)throw Error('导出列表查询失败');
  exportFolders=(await r.json() as ExportFolderSummary[]).filter(f=>f.hasMp4);
  const prev=biliFolderSel.value;
  biliFolderSel.replaceChildren();
  for(const item of exportFolders){
   const opt=document.createElement('option');opt.value=item.folder;
   const mb=item.mp4SizeBytes?(item.mp4SizeBytes/1048576).toFixed(1)+' MB':'MP4';
   const pub=item.published?(item.published.mode==='draft'?' · 已存草稿':' · 已投稿'):'';
   opt.textContent=`${item.folder} (${mb}${pub})`;
   biliFolderSel.append(opt);
  }
  if(prev&&exportFolders.some(f=>f.folder===prev))biliFolderSel.value=prev;
  else if(exportFolders.length){biliFolderSel.value=exportFolders[0].folder;applyFolderDefaults(exportFolders[0].folder);}
  paintBili();
 }catch(e){tell((e as Error).message);}
}
biliFolderSel.onchange=()=>applyFolderDefaults(biliFolderSel.value);
biliRefreshFolders.onclick=()=>void refreshExportsList();
biliLoginBtn.onclick=async()=>{if(biliLoginStarting)return;const refresh=Boolean(biliStatus?.loginInProgress);biliLoginStarting=true;lastQrAt=0;biliQr.hidden=true;paintBili();try{const r=await fetch('/bilibili/login'+(refresh?'?refresh=1':''),{method:'POST'});if(!r.ok)throw Error('无法生成登录二维码');biliStatus=await r.json() as BilibiliStatusResponse;paintBili();setTimeout(()=>void refreshBiliStatus(false),1200);}catch(e){tell((e as Error).message);}finally{biliLoginStarting=false;paintBili();}};
biliVerifyBtn.onclick=()=>void refreshBiliStatus(true);
biliLogoutBtn.onclick=async()=>{try{const q=biliAccountSel.value?'?account='+encodeURIComponent(biliAccountSel.value):'';const r=await fetch('/bilibili/logout'+q,{method:'POST'});if(!r.ok)throw Error('退出失败');biliStatus=await r.json() as BilibiliStatusResponse;paintBili();}catch(e){tell((e as Error).message);}};
async function startBiliPublish(isDraft:boolean){
 if(biliStarting||biliTask?.state==='running')return;
 const folder=biliFolderSel.value;if(!folder){tell('请先选择已导出的视频目录');return;}
 const item=exportFolders.find(f=>f.folder===folder);
 if(!isDraft&&!confirm(`确认要立即公开投稿《${item?.title||folder}》到 B 站吗？`))return;
 biliStarting=true;paintBili();
 try{
  const body={
   account:biliAccountSel.value||undefined,
   folder,
   coverPath:biliCoverIn.value.trim()||undefined,
   description:biliDescIn.value.trim()||undefined,
   isDraft
  };
  const r=await fetch('/tasks/bilibili',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const val=await r.json();if(!r.ok)throw Error(val.error||'提交 B 站投稿任务失败');
  biliTask=val;clearTimeout(biliTimer);void refreshBiliTask();
 }catch(e){tell((e as Error).message);}finally{biliStarting=false;paintBili();}
}
biliDraftBtn.onclick=()=>void startBiliPublish(true);
biliSubmitBtn.onclick=()=>void startBiliPublish(false);
biliCancelBtn.onclick=async()=>{if(!biliTask)return;try{await fetch('/tasks/'+biliTask.id+'/cancel',{method:'POST'});}catch(e){tell((e as Error).message);}};
async function refreshBiliTask(){try{const r=await fetch('/tasks');if(!r.ok)return;const tasks=await r.json() as TaskInfo[];if(biliTask)biliTask=tasks.find(t=>t.id===biliTask!.id);else biliTask=tasks.filter(t=>t.kind==='bilibili').at(-1);paintBili();}finally{if(biliTask?.state==='running')biliTimer=setTimeout(()=>void refreshBiliTask(),1000);}}
function paintTask(){document.querySelectorAll<HTMLButtonElement>('[data-export]').forEach(n=>n.disabled=starting||task?.state==='running');document.querySelectorAll<HTMLButtonElement>('[data-cancel]').forEach(n=>n.hidden=task?.state!=='running');document.querySelectorAll<HTMLElement>('[data-task]').forEach(n=>n.textContent=task?Math.round(task.progress*100)+'% · '+(task.output||task.message):'');paintBili();}
async function refreshTask(){try{const r=await fetch('/tasks');if(!r.ok)throw Error('任务查询失败');const tasks=await r.json() as TaskInfo[];if(task)task=tasks.find(t=>t.id===task!.id);else task=tasks.filter(t=>t.kind==='export').at(-1);paintTask();}catch(e){tell((e as Error).message);}finally{if(task?.state==='running')taskTimer=setTimeout(()=>void refreshTask(),1000);}}
async function startExport(){if(starting||task?.state==='running')return;starting=true;paintTask();try{const view=await request({kind:'exportView'});if(!view)throw Error('当前视图不可用');const r=await fetch('/tasks/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({output:'frontline-'+Date.now(),view})});const value=await r.json();if(!r.ok)throw Error(value.error);task=value;clearTimeout(taskTimer);void refreshTask();}catch(e){tell((e as Error).message);}finally{starting=false;paintTask();}}
async function cancelExport(){if(!task)return;try{const r=await fetch('/tasks/'+task.id+'/cancel',{method:'POST'});if(!r.ok)throw Error('取消导出失败');}catch(e){tell((e as Error).message);}}
window.addEventListener('message',e=>{
 if(e.origin!==location.origin||e.source!==parent)return;const m=e.data as ViewerToPanel;if(m?.channel!==PANEL_CHANNEL||m.version!==PANEL_VERSION)return;
 if(m.type==='state')paint(m.snapshot);else if(m.type==='page')activate(m.page);else if(m.type==='result'){const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);if(m.ok)p.resolve(m.value);else p.reject(Error(m.error||'地图操作失败'));}}
});
if(parent===window){activate('home',false);connection.textContent='请从地图左上角Nomos打开控制面板。';}
else send({type:'ready'});
