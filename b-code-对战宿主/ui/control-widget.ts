import type {Control} from '../contracts/viewer-controls.js';

export function temperatureRange(change:(key:'frontTemperature'|'frontTemperatureMin',value:number)=>Promise<unknown>){
 const element=document.createElement('div');
 element.className='control-widget range temperature-range';
 element.setAttribute('role','group');element.setAttribute('aria-label','战线温度');
 element.innerHTML='<div class="ruler-head"><span>战线温度</span><output class="ruler-value"></output></div>'+
  '<div class="value-bar"><div class="ruler-rail"><div class="ruler-fill"></div><div class="ruler-ticks" aria-hidden="true"></div></div>'+
  '<div class="ruler-thumb lower"></div><div class="ruler-thumb upper"></div>'+
  '<input type="range" class="lower" aria-label="最低温度"><input type="range" class="upper" aria-label="最高温度"></div>';
 const [low,high]=element.querySelectorAll('input'),value=element.querySelector('output')!;
 const ticks=element.querySelector('.ruler-ticks')!;
 for(let i=0;i<9;i++)ticks.append(document.createElement('i'));
 let editing=false,pending=0;
 function paint(){
  const min=low.valueAsNumber,max=high.valueAsNumber;
  element.style.setProperty('--low',min*20+'%');
  element.style.setProperty('--high',max*20+'%');
  element.style.setProperty('--mid',(min+max)*10+'%');
  value.textContent=min.toFixed(1)+' – '+max.toFixed(1);
  low.setAttribute('aria-valuemax',String(max));high.setAttribute('aria-valuemin',String(min));
 }
 for(const input of [low,high]){
  input.min='0';input.max='5';input.step='0.1';
  input.onpointerdown=()=>{editing=true;};
  input.onpointerup=input.onpointercancel=input.onblur=()=>{editing=false;};
  input.oninput=()=>{
   if(low.valueAsNumber>high.valueAsNumber)input.value=input===low?high.value:low.value;
   paint();
  };
  input.onchange=async()=>{
   pending++;
   try{await change(input===low?'frontTemperatureMin':'frontTemperature',input.valueAsNumber);}
   finally{pending--;}
  };
 }
 return {element,sync(min:number,max:number,disabled:boolean){
  low.disabled=high.disabled=disabled;
  element.classList.toggle('is-disabled',disabled);
  if(!editing&&!pending){low.value=String(min);high.value=String(max);paint();}
 }};
}

// Presentation shared by the viewer and host; state stays with the viewer.
export function controlWidget(c:Control,change:(value:string|number|boolean)=>void){
 const element=document.createElement('div');element.className='control-widget '+c.kind;
 const title=document.createElement('span');title.className='control-title';title.textContent=c.label;
 const choices:HTMLButtonElement[]=[];
 let input:HTMLInputElement|undefined,valEl:HTMLElement|undefined;
 if(c.kind==='check'||c.kind==='select'){
  element.setAttribute('role','group');element.setAttribute('aria-label',c.label);
  if(c.kind==='select')element.append(title);
  const row=document.createElement('div');row.className='choice-row';element.append(row);
  for(const [value,label] of c.kind==='check'?[['true',c.label]]:c.options!){
   const button=document.createElement('button');button.type='button';button.className='choice';button.textContent=label;button.dataset.value=value;button.setAttribute('aria-pressed','false');
   button.onclick=()=>change(c.kind==='check'?button.getAttribute('aria-pressed')!=='true':value);
   choices.push(button);row.append(button);
  }
 }else{
  input=document.createElement('input');input.type=c.kind;input.setAttribute('aria-label',c.label);
  for(const attr of ['min','max','step'] as const)if(c[attr]!==undefined)input[attr]=String(c[attr]);
  if(c.kind==='range'){
   const head=document.createElement('div');head.className='ruler-head';
   const name=document.createElement('span');name.className='ruler-name';name.textContent=c.label;
   valEl=document.createElement('span');valEl.className='ruler-value';
   head.append(name,valEl);
   const bar=document.createElement('div');bar.className='value-bar';
   const rail=document.createElement('div');rail.className='ruler-rail';
   const fill=document.createElement('div');fill.className='ruler-fill';
   const ticks=document.createElement('div');ticks.className='ruler-ticks';ticks.setAttribute('aria-hidden','true');
   for(let i=0;i<9;i++)ticks.append(document.createElement('i'));
   rail.append(fill,ticks);
   const thumb=document.createElement('div');thumb.className='ruler-thumb';thumb.setAttribute('aria-hidden','true');
   bar.append(rail,thumb,input);
   element.append(head,bar);
  }else{const label=document.createElement('label');label.append(title,input);element.append(label);}
  if(c.kind==='range')input.addEventListener('input',()=>paint(input!.value));
  input.addEventListener(c.kind==='range'&&!c.commitOnChange?'input':'change',()=>change(Number(input!.value)));
 }
 if(c.help)element.title=c.help;
 function paint(value:string|number|boolean){
  if(!valEl)return;
  const v=Number(value),text=c.key==='frontSurgeKm'?(v>=101?'不限':v+' 公里'):c.key==='frontSpeed'?v.toFixed(2)+'×':c.key==='sourceStrength'?Math.round(v*100)+'%':c.key==='regionYear'?`公元 ${Math.round(v)} 年`:c.key==='boundaryYear'||c.key==='boundaryScale'?String(v):v.toFixed(2);
  valEl.textContent=text;
  const min=Number(input!.min),max=Number(input!.max);
  element.style.setProperty('--fill',(max===min?100:Math.max(0,Math.min(100,(v-min)/(max-min)*100)))+'%');
 }
 return {element,sync(value:string|number|boolean,disabled=false,max?:number){
  for(const b of choices){b.setAttribute('aria-pressed',String(c.kind==='check'?!!value:b.dataset.value===String(value)));b.disabled=disabled;}
  if(input){input.disabled=disabled;if(max!==undefined)input.max=String(max);if(max!==undefined||document.activeElement!==input||c.key==='frontSpeed')input.value=String(value);paint(input.value);}
  element.classList.toggle('is-disabled',disabled);
 }};
}
