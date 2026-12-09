import type {Camera,Point} from '../../b-code-对战宿主/contracts/index.js';
import {EARTH_R,GlobeCamera,lonLatToMercator,mercatorToLonLat,wrapLon} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import type {BattleChronicleEvent} from '../contracts/battle-script.js';

export type DeclarationViewport={width:number;height:number;globe:boolean;pitch?:number;bearing?:number};
export type DeclarationOutline=(country:string,time:number)=>readonly (readonly Point[])[]|undefined;
type Atlas={countries?:readonly {id:string;name?:string;rings?:Point[][]}[];aliases?:Record<string,string>};
type CountryShape={type:'Polygon';coordinates:Point[][]}|{type:'MultiPolygon';coordinates:Point[][][]};
type Route={from:Point;to:Point;distance:number;at(t:number):Point};
const GLOBE_MAX_SCALE=38000;
const PADDING=.08;

export function declarationOutline(atlas:Atlas|undefined,id:string,borders?:Record<string,Point[][][]>,sceneCountries?:Record<string,CountryShape>){
 const country=atlas?.countries?.find(entry=>entry.id===id||entry.name===id||entry.id===atlas?.aliases?.[id]);
 const key=country?.id??id;
 const updated=borders?.[id]??borders?.[key];
 if(updated)return updated.flat();
 const shape=sceneCountries?.[key];
 if(shape)return shape.type==='MultiPolygon'?shape.coordinates.flat():shape.coordinates;
 return country?.rings;
}

export function buildWarArcPairs<T>(from:T[],to:T[],distance:(a:T,b:T)=>number):[T,T][]{
 if(!from.length||!to.length)return [];
 if(from.length===1||to.length===1||from.length*to.length<=6)return from.flatMap(a=>to.map((b):[T,T]=>[a,b]));
 const nearest=(point:T,options:T[])=>options.reduce((best,item)=>distance(point,item)<distance(point,best)?item:best);
 const pairs=from.map(a=>[a,nearest(a,to)] as [T,T]);
 const covered=new Set(pairs.map(([,b])=>b));
 for(const b of to)if(!covered.has(b))pairs.push([from.reduce((best,a)=>distance(a,b)<distance(best,b)?a:best),b]);
 return pairs;
}

const routePointsCache=new WeakMap<Route,Point[]>();
export function declarationRoutePoints(route:Route):Point[]{
 let points=routePointsCache.get(route);
 if(!points)routePointsCache.set(route,points=Array.from({length:65},(_,i)=>route.at(i/64)));
 return points;
}

type Vector=[number,number,number];
const dot=(a:Vector,b:Vector)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit=(lon:number,lat:number):Vector=>[Math.cos(lon)*Math.cos(lat),Math.sin(lon)*Math.cos(lat),Math.sin(lat)];
const toPoint=(v:Vector):Point=>{
 const p=lonLatToMercator(Math.atan2(v[1],v[0]),Math.atan2(v[2],Math.hypot(v[0],v[1])));
 return [p.x,p.y];
};
const spherical=(point:Point)=>{const {lon,lat}=mercatorToLonLat(...point);return unit(lon,lat);};

function globeRoute(from:Point,to:Point):Route{
 const a=spherical(from),b=spherical(to),projection=dot(a,b);
 const angle=Math.acos(Math.max(-1,Math.min(1,projection)));
 let tangent=b.map((n,i)=>n-projection*a[i]) as Vector;
 if(Math.hypot(...tangent)<1e-9)tangent=Math.abs(a[2])<.9?[-a[1],a[0],0]:[0,-a[2],a[1]];
 const norm=Math.hypot(...tangent);
 return {from,to,distance:angle*EARTH_R,at(t){
  if(t<=0)return from;
  if(t>=1)return to;
  const u=Math.cos(angle*t),v=Math.sin(angle*t)/norm;
  return toPoint(a.map((n,i)=>n*u+tangent[i]*v) as Vector);
 }};
}

const routeCache=new WeakMap<BattleChronicleEvent,{flat?:Route[];globe?:Route[]}>();
export function declarationRoutes(event:BattleChronicleEvent,globe:boolean):Route[]{
 const key=globe?'globe':'flat';
 let cached=routeCache.get(event);
 if(!cached)routeCache.set(event,cached={});
 return cached[key]??=(buildWarArcPairs(event.origins??(event.point?[event.point]:[]),event.targets??(event.to?[event.to]:[]),
  (a,b)=>globe?Math.acos(Math.max(-1,Math.min(1,dot(spherical(a),spherical(b))))):Math.hypot(a[0]-b[0],a[1]-b[1]))
  .filter(([a,b])=>a[0]!==b[0]||a[1]!==b[1]).map(([a,b])=>{
   if(globe)return globeRoute(a,b);
   const dx=b[0]-a[0],dy=b[1]-a[1];
   return {from:a,to:b,distance:Math.hypot(dx,dy),at:t=>[a[0]+dx*t,a[1]+dy*t]};
  }));
}

export function fitDeclarationOutlines(points:readonly Point[],view:DeclarationViewport,minSpan=120000,preferBoundsCenter=false):Camera|undefined{
 if(!points.length)return;
 const width=view.width*(1-2*PADDING),height=view.height*(1-2*PADDING);
 if(!view.globe){
  let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity;
  for(const [x,y] of points){west=Math.min(west,x);east=Math.max(east,x);south=Math.min(south,y);north=Math.max(north,y);}
  return {x:(west+east)/2,y:(south+north)/2,scale:Math.max(minSpan/Math.min(width,height),(east-west)/width,(north-south)/height)};
 }

 const coordinates=points.map(p=>mercatorToLonLat(...p));
 const sum:Vector=[0,0,0];
 const longitudes:number[]=[];
 let south=Infinity,north=-Infinity;
 for(const {lon,lat} of coordinates){
  const v=unit(lon,lat);
  sum[0]+=v[0];sum[1]+=v[1];sum[2]+=v[2];
  longitudes.push(lon);south=Math.min(south,lat);north=Math.max(north,lat);
 }
 longitudes.sort((a,b)=>a-b);
 let gap=0,west=longitudes[0],span=0;
 for(let i=0;i<longitudes.length;i++){
  const next=longitudes[i+1]??(longitudes[0]+2*Math.PI),difference=next-longitudes[i];
  if(difference>gap){gap=difference;west=next;span=2*Math.PI-difference;}
 }
 const center=lonLatToMercator(wrapLon(west+span/2),(south+north)/2);
 const [x,y]=toPoint(sum);
 const globe=new GlobeCamera();globe.pitch=view.pitch??0;globe.bearing=view.bearing??0;
 let best:Camera|undefined;
 for(const candidate of [center,{x,y}]){
  const fits=(scale:number)=>{
   globe.syncFromMercator({...candidate,scale});
   const frame=globe.frame(view.width,view.height);
   return coordinates.every(({lon,lat})=>{
    const p=globe.projectLonLat(lon,lat,frame);
    return p.visible&&p.limb>.02&&Math.abs(p.x-view.width/2)<=width/2&&Math.abs(p.y-view.height/2)<=height/2;
   });
  };
  let hi=best?.scale??GLOBE_MAX_SCALE,lo=minSpan/Math.min(width,height);
  if(!fits(hi))continue;
  for(let i=0;i<14;i++){
   const mid=(lo+hi)/2;
   if(fits(mid))hi=mid;else lo=mid;
  }
  best={...candidate,scale:hi};
  if(preferBoundsCenter)return best;
 }
 return best;
}
