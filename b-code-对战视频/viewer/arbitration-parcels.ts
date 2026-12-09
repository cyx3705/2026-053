import type {AdministrativeLevel,ArbitrationState,Settlement} from '../contracts/settlement.js';
import {administrativeAreas,battleMap} from './map-geometry.js';
import {EARTH_R,globeVectorView,lonLatToMercator,MERCATOR_WORLD_WIDTH} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';
import type {Camera,MapState,Point} from '../contracts/battle-types.js';

type Parcel={from:string;rings:Point[][];bounds:number[];flatPath?:Path2D;clip?:Parcel};
type Source={code:string;from:string;base?:Point[][][]};

function parcel(from:string,rings:Point[][]):Parcel {
 let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
 for(const ring of rings)for(const [x,y] of ring){
  x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
 }
 return {from,rings,bounds:[x0,y0,x1,y1]};
}

export async function loadParcels(level:AdministrativeLevel,sources:Source[],map=battleMap()){
 const clips=new Map<string,Parcel>();
 const groups=await Promise.all(sources.map(async({code,from,base})=>{
  if(base&&!base.length)return [];
  if(base&&!clips.has(from))clips.set(from,parcel(from,base.flat()));
  const clip=clips.get(from);
  let areas=await administrativeAreas(map,code,level);
  if(level===1&&!areas.length)areas=await administrativeAreas(map,code,2);
  return areas.map(area=>{
   const rings=area.polygons.flatMap(polygon=>polygon.map(packed=>{
    const ring:Point[]=new Array(packed.length/2);
    for(let i=0;i<packed.length;i+=2)ring[i/2]=[packed[i],packed[i+1]];
    return ring;
   }));
   return {from,rings,bounds:area.bounds,clip};
  });
 }));
 return groups.flat();
}

function awarded(s:Settlement){
 return s.claims.flatMap(c=>c.geometry?.length?[parcel(c.from,c.geometry.flat())]:[]);
}

// Cache the rasterized outlines and awarded paths for the displayed camera.
class ParcelFrame {
 readonly surface=document.createElement('canvas');
 constructor(items:Parcel[],cam:Camera,s:MapState,dpr:number,awards:boolean){
  const {width:w,height:h,globeFrame:g}=s;
  this.surface.width=Math.round(w*dpr);this.surface.height=Math.round(h*dpr);
  const ctx=this.surface.getContext('2d')!;
  ctx.scale(dpr,dpr);ctx.lineJoin='round';
  ctx.strokeStyle=awards?'rgba(245,235,195,.85)':'rgba(56,44,24,.55)';
  if(awards)ctx.fillStyle='rgba(255,211,110,.18)';
  ctx.lineWidth=awards?1.6:1;
  const borders=new Map<Parcel|undefined,Path2D>();
  const sx=1/cam.scale,tx=w/2-cam.x*sx,ty=h/2+cam.y*sx;
  const cap=g?globeVectorView(g):undefined;
  const southLimit=cap?lonLatToMercator(0,cap.lat-cap.radius).y:cam.y-h*cam.scale/2;
  const northLimit=cap?lonLatToMercator(0,cap.lat+cap.radius).y:cam.y+h*cam.scale/2;
  const centerX=cap?cap.lon*EARTH_R:cam.x;
  const halfWidth=cap?(Math.abs(cap.lat)+cap.radius>=Math.PI/2?Math.PI:
   Math.asin(Math.min(1,Math.sin(cap.radius)/Math.cos(cap.lat))))*EARTH_R:w*cam.scale/2;
  const project=(item:Parcel)=>{
   const [west,south,east,north]=item.bounds;
   const shift=Math.round((centerX-(west+east)/2)/MERCATOR_WORLD_WIDTH)*MERCATOR_WORLD_WIDTH;
   if(east+shift<centerX-halfWidth||west+shift>centerX+halfWidth||south>northLimit||north<southLimit)return;
   const path=new Path2D();
   let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
   if(!g){
    if(!item.flatPath){
     const world=new Path2D();
     for(const ring of item.rings){
      if(!ring.length)continue;
      world.moveTo(...ring[0]);
      for(let i=1;i<ring.length;i++)world.lineTo(...ring[i]);
      world.closePath();
     }
     item.flatPath=world;
    }
    path.addPath(item.flatPath,new DOMMatrix([sx,0,0,-sx,tx+shift*sx,ty]));
    x0=(west+shift)*sx+tx;x1=(east+shift)*sx+tx;y0=ty-north*sx;y1=ty-south*sx;
   }else for(const ring of item.rings){
    if(ring.length<3)continue;
    let start=true;
    const vertex=(x:number,y:number)=>{
     if(start){path.moveTo(x,y);start=false;}else path.lineTo(x,y);
     x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
    };
    let last=ring[ring.length-1],prev=s.globe.projectMercator(...last,g);
    for(const pt of ring){
     const p=s.globe.projectMercator(...pt,g);
     if(prev.visible!==p.visible){
      // Include the visible part of edges crossing the limb, even when only one vertex is in view.
      let a=last,b=pt,edge=prev.visible?prev:p;
      for(let step=0;step<16;step++){
       const mid:Point=[(a[0]+b[0])/2,(a[1]+b[1])/2],q=s.globe.projectMercator(...mid,g);
       if(q.visible)edge=q;
       if(q.visible===prev.visible)a=mid;else b=mid;
      }
      vertex(edge.x,edge.y);
     }
     if(p.visible)vertex(p.x,p.y);
     last=pt;prev=p;
    }
    if(!start)path.closePath();
   }
   if(x0<=w&&y0<=h&&x1>=0&&y1>=0)return path;
  };
  for(const item of items){
   const path=project(item);
   if(!path)continue;
   if(awards)ctx.fill(path,'evenodd');
   let border=borders.get(item.clip);
   if(!border){border=new Path2D();borders.set(item.clip,border);}
   border.addPath(path);
  }
  for(const [clip,border] of borders){
   if(!clip){ctx.stroke(border);continue;}
   const mask=project(clip);
   if(!mask)continue;
   ctx.save();
   ctx.clip(mask,'evenodd');
   ctx.stroke(border);
   ctx.restore();
  }
 }

}

export class ArbitrationParcelLayer {
 private items?:Parcel[];
 private pose='';
 private base?:ParcelFrame;
 private awards?:ParcelFrame;
 private revision=-1;
 owners?:string[];
 set(items?:Parcel[]){
  this.items=items;this.base=undefined;this.awards=undefined;this.pose='';this.revision=-1;
  this.owners=items?.length?[...new Set(items.map(item=>item.from))]:undefined;
 }
 draw(ctx:CanvasRenderingContext2D,cam:Camera,s:MapState,draft:ArbitrationState){
  if(!this.items)return;
  const g=s.globeFrame,dpr=ctx.canvas.width/s.width;
  const pose=[s.width,s.height,dpr,...(g?[g.lon,g.lat,g.scale,g.pitch,g.bearing]:[cam.x,cam.y,cam.scale])].join('/');
  const moved=pose!==this.pose;
  if(moved||!this.base)this.base=new ParcelFrame(this.items,cam,s,dpr,false);
  if(moved||draft.revision!==this.revision){
   const items=awarded(draft.preview);
   this.awards=items.length?new ParcelFrame(items,cam,s,dpr,true):undefined;
   this.revision=draft.revision;
  }
  this.pose=pose;
  ctx.drawImage(this.base.surface,0,0,s.width,s.height);
  if(this.awards)ctx.drawImage(this.awards.surface,0,0,s.width,s.height);
 }
}
