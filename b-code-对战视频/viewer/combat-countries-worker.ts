import {packCountryBatches,packCountrySlice} from '../../../2026-052-NomosCore/b-code-图引擎/src/country-geometry.js';
import {packedCountryBuffers} from '../../../2026-052-NomosCore/b-code-图引擎/src/country-pack.js';
import {buildCombatCoalition,buildCombatPair,decodeCombatCountriesBinary,loadCombatFootprint} from './combat-builder.js';
import {NomosDecorateFront} from './frontline-model.js';
import {loadEuropeCities,loadHistoricalCities} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import {currentTrafficRevision} from './front-field.js';
import {attachCombatCountryGeometry} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/country-directory.js';

let countries:any,fractal:any,historicalYear:number|null=null;
const send=(value:any)=>self.postMessage(value);
function loadCitiesForWorker(){
 return historicalYear!==null
  ?loadHistoricalCities(historicalYear).then(data=>data.cities).catch(()=>[])
  :loadEuropeCities().then(data=>data.cities).catch(()=>[]);
}

self.onmessage=async e=>{const m=e.data;try{
 if(m.type==='packWorldSlice'){
  const decoded=decodeCombatCountriesBinary(m.buffer);
  const packed=packCountrySlice(decoded.countries||[],m.start,m.end);
  self.postMessage({id:m.id,packed},{transfer:packedCountryBuffers(packed)});
  return;
 }
 if(m.type==='detail'){
  const countries=JSON.parse(new TextDecoder().decode(m.buffer)).countries;
  const packed=packCountryBatches(countries||[]);
  self.postMessage({type:'detail',id:m.id,packed},{transfer:packedCountryBuffers(packed)});
  return;
 }
 if(m.type==='init'||m.type==='initCompact'){
  countries=m.type==='initCompact'?attachCombatCountryGeometry(m.data):m.data;
  historicalYear=typeof m.historicalYear==='number'?m.historicalYear:(typeof countries?.year==='number'?countries.year:null);
  return;
 }
 if(m.type==='initBin'){countries=decodeCombatCountriesBinary(m.buffer);historicalYear=typeof m.historicalYear==='number'?m.historicalYear:(typeof countries?.year==='number'?countries.year:null);if(countries&&typeof countries==='object'&&historicalYear!==null)countries.year=historicalYear;return;}
 if(m.type==='year'){
  historicalYear=m.historicalYear;
  if(countries)countries.year=historicalYear??undefined;
  return;
 }
 if(m.type==='build'){
  const a=countries.countries.find((c:any)=>c.id===m.a),b=countries.countries.find((c:any)=>c.id===m.b);
  if(!a||!b)throw Error('国家数据不存在');
  const [cities,first,second,trafficRevision]=await Promise.all([loadCitiesForWorker(),loadCombatFootprint(countries,a),loadCombatFootprint(countries,b),currentTrafficRevision()]);
  send({type:'built',id:m.id,...await buildCombatPair(countries,null,cities,first,second,{trafficRevision,historicalYear,...m.options})});
  return;
 }
 if(m.type==='buildCoalition'){
  const redIds:string[]=m.red||[],blueIds:string[]=m.blue||[];
  const redEntries=redIds.map((id:string)=>countries.countries.find((c:any)=>c.id===id));
  const blueEntries=blueIds.map((id:string)=>countries.countries.find((c:any)=>c.id===id));
  if(redEntries.some((c:any)=>!c)||blueEntries.some((c:any)=>!c))throw Error('部分选中的参战国家数据不存在');
  const [trafficRevision,cities,...loaded]=await Promise.all([
   currentTrafficRevision(),
   loadCitiesForWorker(),
   ...[...redEntries,...blueEntries].map((entry:any)=>loadCombatFootprint(countries,entry))
  ]);
  const rCount=redEntries.length;
  send({type:'built',id:m.id,...await buildCombatCoalition(countries,cities,loaded.slice(0,rCount),loaded.slice(rCount),{trafficRevision,historicalYear,...m.options},m.baseBorders)});
  return;
 }
 if(m.type==='render'){
  fractal=m.fractal;const rows=[];
  for(const c of countries.countries){
   const b=c.bounds,v=m.view.bounds;
   if(b[2]<v[0]-m.pad||b[0]>v[2]+m.pad||b[3]<v[1]-m.pad||b[1]>v[3]+m.pad)continue;
   rows.push({id:c.id,rings:NomosDecorateFront(c.rings,fractal,false,m.view)});
  }
  send({type:'rendered',key:m.key,rows});
 }
}catch(error){send({type:'error',id:m.id,key:m.key,error:(error as Error).message});}};
