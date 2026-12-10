import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';

async function bundleModule(relPath){
 const targetUrl=new URL(relPath,import.meta.url);
 const pwUrl=import.meta.resolve('playwright');
 return build({
  entryPoints:[decodeURIComponent(targetUrl.pathname.replace(/^\/(\w:)/,'$1'))],
  bundle:true,format:'esm',platform:'node',packages:'external',write:false,
  plugins:[{name:'resolve-pw-url',setup(b){b.onResolve({filter:/^playwright$/},()=>({path:pwUrl,external:true}));}}],
  define:{'import.meta.url':JSON.stringify(targetUrl.href)}
 });
}
async function loadModule(relPath){
 const result=await bundleModule(relPath);
 return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

async function loadBattleScriptContract(){
 return loadModule('../../b-code-对战视频/contracts/battle-script.ts');
}

test('viewerSettingsToDefaults maps all supported fields and omits undefined keys', async () => {
 const {viewerSettingsToDefaults}=await loadBattleScriptContract();
 const full=viewerSettingsToDefaults({
  layer:'background',
  projection:'globe',
  globeLighting:'solar',
  globeAtmosphere:false,
  sunLon:45,
  frontLayer:'evidence',
  borders:true,
  waterOverlay:false,
  cities:true,
  heightOverlay:true,
  landscapeOverlay:false,
  economyOverlay:true,
  boundaryOverlay:true,
  frontfieldOverlay:true,
  contourDetail:false,
  terrainFractal:false,
  displayQuality:1.6,
  bendStrength:1.65,
  fractalIntensity:0.2,
  sourceStrength:0.6,
  phaseShift:-0.1,
  boundaryYear:1900,
  boundaryScale:1400,
  frontFieldStrength:1.2,
  frontTemperature:2.4,frontTemperatureMin:.3,
  frontTugDensity:0.5
 });

 assert.deepEqual(full.dynamics,{fieldStrength:1.2,temperature:2.4,temperatureMin:.3});
 assert.deepEqual(full.view,{
  boundaryYear:1900,
  boundaryScale:1400,
  projection:'globe',
  globeLighting:'solar',
  globeAtmosphere:false,
  sunLon:45,
  layers:{
   borders:true,
   cities:true,
   heightOverlay:true,
   landscapeOverlay:false,
   frontfieldOverlay:true,
   boundaryOverlay:true,
   waterOverlay:false,
   economyOverlay:true
  },
  range:1.65,
  intensity:0.2,
  sourceStrength:0.6,
  displayQuality:1.6,
  contourDetail:false,
  terrainFractal:false,
  phaseShift:-0.1,
  layer:'background',
  frontLayer:'evidence'
 });

 const sparse=viewerSettingsToDefaults({displayQuality:1.8});
 assert.equal('boundaryYear' in sparse.view,false);
 assert.equal('boundaryScale' in sparse.view,false);
 assert.deepEqual(sparse.view,{displayQuality:1.8});
 assert.deepEqual(viewerSettingsToDefaults({terrainFractal:'false',displayQuality:1.2}).view,
  {displayQuality:1.2});

 const legacyFrontfield=viewerSettingsToDefaults({layer:'frontfield'});
 assert.equal(legacyFrontfield.view.layer,'background');
 assert.equal(legacyFrontfield.view.layers?.frontfieldOverlay,true);

 assert.deepEqual(viewerSettingsToDefaults({cityTimeline:true,cityYear:500}).view,
  {regionTimeline:true,regionYear:500});
 assert.deepEqual(viewerSettingsToDefaults({regionTimeline:true,regionYear:0,cityTimeline:true,cityYear:500}).view,
  {regionTimeline:true,regionYear:0});
 assert.deepEqual(viewerSettingsToDefaults({regionTimeline:false,regionYear:1999}).view,
  {regionTimeline:true,regionYear:1999});
 assert.deepEqual(viewerSettingsToDefaults({regionTimeline:false,regionYear:2000,cityTimeline:true,cityYear:500}).view,
  {regionTimeline:false,regionYear:2000});
});

test('mergeExportView prefers latest webpage settings over stale script view while preserving script-only flags and config overrides', async () => {
 const {mergeExportView}=await loadModule('../src/export.ts');
 const merged=mergeExportView(
  {
   projection:'flat',
   globeLighting:'solar',
   displayQuality:1.6,
   range:1.65,
   intensity:0.2,
   layers:{cities:true,economyOverlay:true,frontfieldOverlay:true}
  },
  {
   projection:'globe',
   displayQuality:1.0,
   range:1.0,
   highlightCountry:'Austria',
   highlightColor:[196,48,43],
   soloHighlight:true,
   hideCornerHud:true,
   layers:{cities:false,borders:true}
  },
  {
   displayQuality:2.0,
   showArrows:true,
   layers:{cities:false,arrows:true}
  }
 );

 assert.equal(merged.projection,'flat');
 assert.equal(merged.globeLighting,'solar');
 assert.equal(merged.range,1.65);
 assert.equal(merged.intensity,0.2);
 assert.equal(merged.displayQuality,2.0);
 assert.equal(merged.highlightCountry,'Austria');
 assert.deepEqual(merged.highlightColor,[196,48,43]);
 assert.equal(merged.soloHighlight,true);
 assert.equal(merged.hideCornerHud,true);
 assert.equal(merged.showArrows,false);
 assert.deepEqual(merged.layers,{
  cities:false,
  borders:true,
  economyOverlay:true,
  frontfieldOverlay:true
 });

 const legacy=mergeExportView(
  {layer:'frontfield',displayQuality:1.0},
  {layer:'boundary',layers:{boundaryOverlay:undefined}}
 );
 assert.equal(legacy.displayQuality,2);
 assert.equal(legacy.layer,'background');
 assert.equal(legacy.layers?.boundaryOverlay,true);
 assert.equal(legacy.layers?.frontfieldOverlay,true);
});

test('MAP-OVERLAY-007 battle export supplies terrain defaults and respects explicit layer choices',async()=>{
 const [{battleVideoMode},{mergeExportView}]=await Promise.all([
  loadModule('../../b-code-对战视频/host/video-mode.ts'),loadModule('../src/export.ts')
 ]);
 const input='battle Austria vs Hungary duration=5 intro=0';
 const defaults=await battleVideoMode.prepare(input,null,{});
 assert.deepEqual(mergeExportView(defaults.persistedView,defaults.view).layers,{heightOverlay:true,landscapeOverlay:true});
 const persisted=await battleVideoMode.prepare(input,{heightOverlay:false},{});
 const view=mergeExportView(persisted.persistedView,persisted.view,{layers:{landscapeOverlay:false}});
 assert.deepEqual(view.layers,{heightOverlay:false,landscapeOverlay:false});
});

test('MAP-SETTINGS-001 GATE: frontline preferences survive browser and host restarts', {timeout:45000},async t=>{
 const runtime=await mkdtemp(join(tmpdir(),'nomos-settings-restart-'));
 const serverEntry=fileURLToPath(new URL('../dist/server.js',import.meta.url));
 const web=new URL('../viewer/',import.meta.url);
 const socket=createServer();
 socket.listen(0,'127.0.0.1');
 await once(socket,'listening');
 const port=socket.address().port;
 await new Promise(resolve=>socket.close(resolve));
 const url='http://127.0.0.1:'+port;
 let host,browser;
 async function stop(){
  if(!host||host.exitCode!==null||host.signalCode!==null)return;
  const exited=once(host,'exit');
  host.kill();
  await exited;
 }
 t.after(async()=>{
  await browser?.close();
  await stop();
  await rm(runtime,{recursive:true,force:true,maxRetries:5});
 });
 const [main,index]=await Promise.all([
  build({absWorkingDir:import.meta.dirname,entryPoints:['../viewer/main.ts'],
   bundle:true,format:'esm',target:'es2022',write:false}),
  readFile(new URL('public/index.html',web),'utf8')
 ]);

 async function start(){
  host=spawn(process.execPath,[serverEntry],{
   env:{...process.env,NOMOS_RUNTIME_DIR:runtime,NOMOS_PORT:String(port),NOMOS_FRONT_SOLVER:'cpu'},
   windowsHide:true,stdio:['ignore','pipe','pipe']
  });
  let diagnostics='';
  host.stderr.on('data',chunk=>{diagnostics+=chunk;});
  for(let attempt=0;attempt<100;attempt++){
   if(host.exitCode!==null||host.signalCode!==null)break;
   if(await fetch(url+'/viewer-settings',{signal:AbortSignal.timeout(500)}).then(r=>r.ok,()=>false))return;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail('Settings host did not start: '+diagnostics);
 }
 async function read(){
  const response=await fetch(url+'/viewer-settings');
  assert.equal(response.status,200);
  return response.json();
 }
 async function openPage(stale){
  const context=await browser.newContext();
  if(stale)await context.addInitScript(()=>{
   localStorage.setItem('nomos.viewer.settings.v1',JSON.stringify({
    frontFieldStrength:1,frontTemperature:1,frontTemperatureMin:0,frontSpeed:1,frontLayer:'control',arrows:true
   }));
  });
  const page=await context.newPage();
  // Preferences use the real host and page entry point. Map assets are unnecessary for this gate.
  await page.route(url+'/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/')return route.fulfill({contentType:'text/html',body:index});
   if(path==='/main.js')return route.fulfill({contentType:'text/javascript',body:main.outputFiles[0].text});
   if(path==='/viewer-settings'||/\.(js|css)$/.test(path))return route.continue();
   if(path==='/frontline-fractal')return route.fulfill({json:{bounds:[0,0,100,100],gridResolution:[2,2],seed:1}});
   if((path==='/_engine/regions/snapshot'||path==='/historical-countries')&&new URL(route.request().url()).searchParams.get('year')==='2000'){
    const empty=Buffer.alloc(56);
    empty.write('NMCC');
    empty.writeUInt32LE(1,4);
    return route.fulfill({contentType:'application/octet-stream',body:empty});
   }
   return route.fulfill({status:404});
  });
  await page.goto(url+'/?demo=settings');
  await page.waitForFunction(()=>!!window.nomosRender);
  return page;
 }
 const inspect=page=>page.evaluate(()=>{
  const {frontline,state}=window.nomos;
  return {frontSpeed:frontline.speed,frontFieldStrength:frontline.fieldStrength,frontTemperature:frontline.temperature,
   frontTemperatureMin:frontline.temperatureMin,frontLayer:frontline.layer,combatVisible:state.combatVisible,arrows:state.arrows,
   terrainFractal:state.terrainFractal};
 });
 await start();
 browser=await chromium.launch();
 const page=await openPage(false);
 await page.evaluate(async()=>{
  for(const [key,value] of Object.entries({frontSpeed:1.45,frontTemperature:4.3,
   frontTemperatureMin:2.6,frontLayer:'mobility',combatVisible:true,arrows:true,terrainFractal:false})){
   await window.nomos.execute({kind:'setting',key,value});
  }
 });
 const field=page.getByRole('slider',{name:'战线场强度',includeHidden:true});
 const previous=(await inspect(page)).frontFieldStrength;
 const preview=await field.evaluate(input=>{
  for(const value of ['.65','.95','1.35']){
   input.value=value;
   input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  return {label:input.closest('.control-widget').querySelector('.ruler-value').textContent,
   applied:window.nomos.frontline.fieldStrength};
 });
 assert.deepEqual(preview,{label:'1.35',applied:previous});
 const saved=page.waitForResponse(response=>new URL(response.url()).pathname==='/viewer-settings'&&response.request().method()==='POST');
 await field.dispatchEvent('change');
 assert.ok((await saved).ok());
 const expected={frontSpeed:1.45,frontFieldStrength:1.35,frontTemperature:4.3,
  frontTemperatureMin:2.6,frontLayer:'mobility',combatVisible:true,arrows:true,terrainFractal:false};
 const displayed={...expected};
 assert.deepEqual(await read(),expected);
 await page.reload();
 await page.waitForFunction(()=>!!window.nomosRender);
 assert.deepEqual(await inspect(page),displayed);

 // A replay's current dynamics must never become the next battle's defaults when another setting is edited.
 await page.evaluate(async()=>{
  window.nomos.frontline.setFieldStrength(.25);
  window.nomos.frontline.setTemperature(1,0);
  await window.nomos.execute({kind:'setting',key:'grid',value:true});
 });
 assert.deepEqual(await read(),{...expected,grid:true});
 await page.context().close();
 await stop();
 await start();
 const fresh=await openPage(false);
 assert.deepEqual(await inspect(fresh),displayed);
 const reopened=await openPage(true);
 assert.deepEqual(await inspect(reopened),displayed);
 assert.deepEqual(await read(),{...expected,grid:true});
});

test('GATE: director and MCP always use frontend viewer settings for frontFieldStrength and temperature (no custom initial values)', async t => {
 const directorSrc=await readFile(new URL('../../b-code-对战视频/host/director.ts',import.meta.url),'utf8');
 assert.equal(/DEFAULT_DIRECTOR_FIELD_STRENGTH/.test(directorSrc),false,'director.ts must not hardcode DEFAULT_DIRECTOR_FIELD_STRENGTH');

 const [{NomosDirector},{UnifiedNomosMcp}]=await Promise.all([
  loadModule('../src/director.ts'),
  loadModule('../src/mcp-surface.ts')
 ]);

 const discovery=new UnifiedNomosMcp();
 const describe=async operation=>JSON.parse((await discovery.callTool('nomos_battle',{action:'describe',operation})).content[0].text);
 const startTool=await describe('nomos_start_battle');
 assert.ok(startTool,'nomos_start_battle tool must exist');
 const startProps=Object.keys(startTool.inputSchema.properties||{});
 assert.equal(startProps.includes('fieldStrength'),false,'nomos_start_battle must not accept custom fieldStrength');
 assert.equal(startProps.includes('temperature'),false,'nomos_start_battle must not accept custom temperature');
 assert.equal(startProps.includes('temperatureMin'),false,'nomos_start_battle must not accept custom temperatureMin');

 const cmdTool=await describe('nomos_attack_city');
 await discovery.close();
 assert.ok(cmdTool,'nomos_attack_city tool must exist');
 const cmdProps=Object.keys(cmdTool.inputSchema.properties||{});
 assert.equal(cmdProps.includes('dynamics'),false,'nomos_attack_city must not override frontend dynamics');
 assert.equal(cmdProps.includes('includeImage'),false,'nomos_attack_city must not accept image flags');

 const dir=await mkdtemp(join(tmpdir(),'nomos-gate-'));
 const director=new NomosDirector({draftDirectory:dir});
 t.after(async()=>{await director.close();await rm(dir,{recursive:true,force:true});});

 const frontendDynamics={fieldStrength:1.35,temperatureMin:2.6,temperature:4.3};
 director.readPersistedViewerDefaults=async()=>({view:{sunLon:7},dynamics:frontendDynamics});
 const baseTel={
  time:0,duration:120,participants:['Germany','Poland'],factions:{red:['Germany'],blue:['Poland']},transitionsCount:0,
  names:['德国','波兰'],shares:{red:52,blue:48,redLabel:'红',blueLabel:'蓝'},frontBounds:null,sceneBounds:[0,0,200,200],
  camera:{x:100,y:100,scale:1,width:1280,height:720},
  anchors:[{id:'R0',side:'red',role:'concave',world:[80,80],norm:[400,500]}],
  cities:[],pockets:{red:0,blue:0,cellsRed:0,cellsBlue:0},situation:null,activeEvents:[],concurrency:{status:'optimal',activeCount:1,targetMin:2,targetMax:3,minRequired:1,nextEventEndTime:12,hint:''}
 };
 director.telemetry={...baseTel};
 director.browser={isConnected:()=>true,close:async()=>{}};
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k1Q0AAAAASUVORK5CYII=','base64');
 director.page={
  isClosed:()=>false,
  close:async()=>{},
  async evaluate(fn,arg){
   const src=String(fn);
   if(src.includes('sharedMap'))return {field:'{}'};
   if(src.includes('planCityAdvance'))return {
    city:{name:'Poznan',zhName:'波兹南',world:[1880000,6870000]},
    side:'red',actor:'Germany',point:[1650000,6850000],target:[1880000,6870000],
    pressure:92,duration:300,untilTarget:true,guaranteed:true,sectorMetres:65000,frontDistanceKm:230,maxFrontDistanceKm:350
   };
   if(arg?.step){
    director.telemetry={...(director.telemetry||baseTel),time:arg.step.to};
    return {telemetry:director.telemetry,resolvedCount:arg.step.orders.length};
   }
   director.telemetry={...baseTel};
   return baseTel;
  },
  locator:()=>({boundingBox:async()=>({width:1,height:1,x:0,y:0}),async screenshot(){return png;}})
 };

 const mcp=new UnifiedNomosMcp({director});
 const startReply=await mcp.callTool('nomos_start_battle',{
  attacker:'Germany',
  defender:'Poland',
  includeIntro:false,
  daylight:false,
  fieldStrength:0.55,
  temperature:1.0,
  temperatureMin:0
 });
 assert.equal(startReply.content.some(c=>c.type==='image'),false,'nomos_start_battle must not return screenshots');
 assert.deepEqual(director.script.initialDynamics,frontendDynamics,'startBattle must use frontend persisted dynamics and ignore custom overrides');

 const atkReply=await mcp.callTool('nomos_attack_city',{
  attacks:[{city:'Poznan',title:'德军挺进波兹南'}],
  advanceSeconds:0
 });
 assert.equal(atkReply.content.some(c=>c.type==='image'),false,'nomos_attack_city must not return screenshots');
 assert.deepEqual(director.script.situations.at(-1).point,[1880000,6870000],'situation must anchor exactly to target city coordinates');
 assert.equal(director.script.dynamicsChanges.length,0,'attackCities must not inject dynamicsChanges overriding frontend settings');
});
