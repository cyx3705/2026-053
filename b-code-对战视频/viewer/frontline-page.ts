import {element} from '../../../2026-052-NomosCore/b-code-图引擎/src/dom.js';
import {control} from '../../../2026-052-NomosCore/b-code-图引擎/src/dom.js';
import {params} from '../../../2026-052-NomosCore/b-code-图引擎/src/dom.js';
import { NomosFrontline } from './frontline.js';

'use strict';
const $=element,canvas=$('map'),ctx=canvas.getContext('2d');
const camera={x:0,y:0,scale:1},state={width:1,height:1};let drag=null,probeTimer=null,probeRevision=0;
const frontline=new NomosFrontline(draw);
function fit(){const b=frontline.scene.bounds;Object.assign(camera,{x:(b[0]+b[2])/2,y:(b[1]+b[3])/2,scale:Math.max((b[2]-b[0])/state.width,(b[3]-b[1])/state.height)*1.04});draw();}
function resize(){const r=canvas.getBoundingClientRect();state.width=r.width;state.height=r.height;canvas.width=Math.round(r.width*devicePixelRatio);canvas.height=Math.round(r.height*devicePixelRatio);if(frontline.scene)fit();}
function draw(){ctx.setTransform(canvas.width/state.width,0,0,canvas.height/state.height,0,0);ctx.clearRect(0,0,state.width,state.height);frontline.draw(ctx,camera,state);if(frontline.scene){document.querySelectorAll('#events li').forEach((li,i)=>{const e=frontline.scene.scenario.events[i];li.classList.toggle('active',frontline.time>=e.time&&frontline.time<e.time+e.duration);});const commands=frontline.scene.scenario.commands;document.querySelectorAll('#commands li').forEach((li,i)=>li.classList.toggle('active',frontline.time>=commands[i].start&&(frontline.time<commands[i].start+commands[i].duration||i===commands.length-1&&frontline.time===frontline.scene.scenario.duration)));}}
$('frontPlay').onclick=()=>frontline.playing?frontline.pause():frontline.play();
$('frontTime').oninput=e=>{const t=Number(control(e).value);frontline.pause();frontline.seek(t);};
$('reset').onclick=()=>{frontline.pause();frontline.seek(0);};$('fit').onclick=fit;
$('speed').oninput=e=>{frontline.speed=Number(control(e).value);$('speedValue').textContent=frontline.speed+'×';};$('frontLayer').onchange=e=>{frontline.layer=control(e).value;draw();};$('frontAmplitude').oninput=e=>{frontline.fractalStrength=Number(control(e).value);$('frontAmplitudeValue').textContent=frontline.fractalStrength.toFixed(2)+'×';draw();};$('frontIntensity').oninput=e=>{frontline.fractalIntensity=Number(control(e).value);$('frontIntensityValue').textContent=frontline.fractalIntensity.toFixed(2)+'×';draw();};$('frontSource').oninput=e=>{frontline.sourceStrength=Number(control(e).value);$('frontSourceValue').textContent=Math.round(frontline.sourceStrength*100)+'%';draw();};$('frontCities').onchange=draw;$('frontFractal').onchange=e=>{frontline.fractalDisplay=control(e).checked;draw();};
canvas.onwheel=e=>{e.preventDefault();const r=canvas.getBoundingClientRect(),px=e.clientX-r.left,py=e.clientY-r.top,wx=camera.x+(px-state.width/2)*camera.scale,wy=camera.y-(py-state.height/2)*camera.scale;camera.scale=Math.max(.0001,Math.min(10000,camera.scale*Math.exp(e.deltaY*.001)));camera.x=wx-(px-state.width/2)*camera.scale;camera.y=wy+(py-state.height/2)*camera.scale;draw();};
canvas.onpointerdown=e=>{if(e.button!==0)return;canvas.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY};};
canvas.onpointerup=()=>drag=null;canvas.onpointercancel=()=>drag=null;canvas.onlostpointercapture=()=>drag=null;
canvas.onpointermove=e=>{if(!frontline.scene)return;const r=canvas.getBoundingClientRect();if(drag){camera.x-=(e.clientX-drag.x)*camera.scale;camera.y+=(e.clientY-drag.y)*camera.scale;drag={x:e.clientX,y:e.clientY};draw();}const x=camera.x+(e.clientX-r.left-state.width/2)*camera.scale,y=camera.y-(e.clientY-r.top-state.height/2)*camera.scale;clearTimeout(probeTimer);const revision=++probeRevision;probeTimer=setTimeout(async()=>{try{const v=await frontline.probe(x,y);if(revision===probeRevision){$('probe').textContent='F = '+v.level.toFixed(3)+' 地面米 · '+(v.owner==='neutral'?'第三国中立':v.owner==='austria'?'奥方':'匈方')+' · 吸引力 '+v.attraction.toFixed(3)+' · 机动率 '+v.mobility.toFixed(3)+' · 求解时间 '+v.time.toFixed(2)+' s';}}catch{}},100);};
window.addEventListener('resize',resize);
window.nomosFront={frontline,camera,state};
// Opt-in, bounded local performance comparison; no changes to simulation data.
async function runFrontBenchmark(mode){
 frontline.fractalStrength=1;$('frontAmplitude').value=String(1);$('frontAmplitudeValue').textContent='1.00×';frontline.layer='control';frontline.seek(33);
 while(!frontline.colors||frontline.colors.time<32.99)await new Promise(r=>setTimeout(r,25));
 if(mode==='local'){const ring=frontline.colors.rings.find(r=>r.length>100)||frontline.colors.rings[0],p=ring[Math.floor(ring.length*.5)];camera.x=p[0];camera.y=p[1];camera.scale*=.25;}
 draw();
 while(frontline.renderBusy)await new Promise(r=>setTimeout(r,25));
 frontline.perf={frames:[],draw:[],path:[],geometry:[],lag:[]};frontline.perfReportAt=0;
 frontline.play();setTimeout(()=>{frontline.pause();frontline.perfReportAt=0;draw();canvas.dataset.benchmarkDone=mode;},10000);
}

resize();frontline.load().then(s=>{frontline.active=true;$('frontTime').max=String(s.scenario.duration);for(const c of s.scenario.commands){const li=document.createElement('li');li.textContent=c.start+'–'+(c.start+c.duration)+' s · '+(c.caption||c.kind||'施压');li.style.cursor='pointer';li.onclick=()=>{frontline.pause();frontline.seek(c.start);};$('commands').append(li);}for(const e of s.scenario.events){const li=document.createElement('li');li.textContent=e.time+' s · '+e.text;li.style.cursor='pointer';li.onclick=()=>{frontline.pause();frontline.seek(e.time);};$('events').append(li);}$('status').textContent=s.cities.length+' 个城市 · '+s.scenario.commands.length+' 条推进 · '+s.scenario.events.length+' 个事件 · 5:00';fit();const benchmark=new URLSearchParams(location.search).get('benchmark');if(benchmark)runFrontBenchmark(benchmark);}).catch(e=>$('status').textContent=e.message);
