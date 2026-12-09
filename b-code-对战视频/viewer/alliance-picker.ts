import type {WarFactions} from '../contracts/settlement.js';

type Side=keyof WarFactions;
export type AllianceSelection=WarFactions&{declaration?:Side};
export interface AllianceCountry {id:string;name:string;side?:Side}

/** Only mounted while editing. Geometry stays in the map and never enters the form. */
export function alliancePicker(countries:AllianceCountry[],active:boolean,submit:(value:AllianceSelection)=>void,cancel:()=>void){
 const form=document.createElement('form'),search=document.createElement('input'),list=document.createElement('div');
 const pending=document.createElement('p'),actions=document.createElement('div'),apply=document.createElement('button'),dismiss=document.createElement('button');
 const declaration=document.createElement('select');
 form.className='alliance-editor';form.setAttribute('aria-label','编辑联盟');
 search.type='search';search.placeholder='搜索国家';search.setAttribute('aria-label','搜索国家');
 list.className='alliance-list';actions.className='choice-row';
 const selected=new Map<string,Side>();
 const labels={red:'红方',blue:'蓝方'};
 const names=new Map(countries.map(country=>[country.id,country.name]));
 const refresh=()=>{
  const sides:WarFactions={red:[],blue:[]};
  for(const [id,side] of selected)sides[side].push(names.get(id)!);
  pending.textContent=(['red','blue'] as const).map(side=>labels[side]+' · '+(sides[side].join('、')||'未选择')).join('\n');
  apply.disabled=!selected.size||!!declaration.value&&(!sides.red.length||!sides.blue.length);
 };
 const render=()=>{
  const query=search.value.trim().toLowerCase(),rows=document.createDocumentFragment();
  for(const country of countries){
   if(query&&!(country.name+' '+country.id).toLowerCase().includes(query))continue;
   const row=document.createElement('div'),name=document.createElement('span');
   row.className='alliance-country';name.textContent=country.name+(country.side?' · '+labels[country.side]:'');row.append(name);
   const buttons:HTMLButtonElement[]=[];
   for(const side of ['red','blue'] as const){
    const button=document.createElement('button');button.type='button';button.textContent=labels[side];
    button.setAttribute('aria-label',country.name+'分配至'+labels[side]);button.setAttribute('aria-pressed',String(selected.get(country.id)===side));
    button.onclick=()=>{
     if(selected.get(country.id)===side)selected.delete(country.id);else selected.set(country.id,side);
     buttons.forEach((b,i)=>b.setAttribute('aria-pressed',String(selected.get(country.id)===(i===0?'red':'blue'))));refresh();
    };
    buttons.push(button);row.append(button);
   }
   rows.append(row);
  }
  if(!rows.childElementCount)rows.append('未找到匹配的国家');
  list.replaceChildren(rows);
 };
 declaration.setAttribute('aria-label','宣战方');declaration.append(new Option('仅调整联盟',''),new Option('红方对蓝方宣战','red'),new Option('蓝方对红方宣战','blue'));
 declaration.onchange=refresh;
 apply.textContent='应用联盟';apply.type='submit';dismiss.textContent='取消';dismiss.type='button';dismiss.onclick=cancel;
 search.oninput=render;actions.append(apply,dismiss);form.append(search,list,pending);if(active)form.append(declaration);form.append(actions);
 form.onsubmit=e=>{
  e.preventDefault();if(apply.disabled)return;
  const value:AllianceSelection={red:[],blue:[]};
  for(const [id,side] of selected)value[side].push(id);
  if(active&&declaration.value)value.declaration=declaration.value as Side;
  submit(value);
 };
 render();refresh();return form;
}
