import type {Bounds} from '../contracts/battle-types.js';
import {computeGeographicDistanceMetres} from '../contracts/battle-script.js';

export interface FrontlineComponentInfo {
 id:number;
 minGx:number;
 maxGx:number;
 minGy:number;
 maxGy:number;
 bounds:Bounds;
 spanKm:number;
 cellCount:number;
 redCount:number;
 blueCount:number;
 cx:number;
 cy:number;
}

export interface FrontlineComponentAnalysis {
 frontCompId:Int32Array;
 components:FrontlineComponentInfo[];
}

export function analyzeFrontlineComponents(params:{
 width:number;
 height:number;
 bounds:Bounds;
 domain:ArrayLike<number>;
 phiAt:(idx:number)=>number;
}):FrontlineComponentAnalysis{
 const {width:w,height:h,bounds:b,domain,phiAt}=params;
 const n=w*h;
 const frontCompId=new Int32Array(n).fill(-1);
 if(w<2||h<2||n<=0)return {frontCompId,components:[]};

 const isFront=new Uint8Array(n);
 const frontList:number[]=[];
 for(let gy=0;gy<h;gy++){
  const row=gy*w;
  for(let gx=0;gx<w;gx++){
   const i=row+gx;
   if(!domain[i])continue;
   const neg=phiAt(i)<0;
   const touches=
    (gx>0&&domain[i-1]&&(phiAt(i-1)<0)!==neg)||
    (gx+1<w&&domain[i+1]&&(phiAt(i+1)<0)!==neg)||
    (gy>0&&domain[i-w]&&(phiAt(i-w)<0)!==neg)||
    (gy+1<h&&domain[i+w]&&(phiAt(i+w)<0)!==neg);
   if(touches){
    isFront[i]=1;
    frontList.push(i);
   }
  }
 }
 if(!frontList.length)return {frontCompId,components:[]};

 const dx=(b[2]-b[0])/Math.max(1,w-1);
 const dy=(b[3]-b[1])/Math.max(1,h-1);
 const queue=new Int32Array(frontList.length);
 const components:FrontlineComponentInfo[]=[];

 for(let k=0;k<frontList.length;k++){
  const root=frontList[k];
  if(frontCompId[root]>=0)continue;
  const cid=components.length;
  frontCompId[root]=cid;
  let qh=0,qt=0;
  queue[qt++]=root;
  let minGx=w-1,maxGx=0,minGy=h-1,maxGy=0;
  let sumX=0,sumY=0,redCount=0,blueCount=0;

  while(qh<qt){
   const cur=queue[qh++];
   const gx=cur%w,gy=(cur-gx)/w;
   const wx=b[0]+gx*dx,wy=b[3]-gy*dy;
   sumX+=wx;sumY+=wy;
   if(gx<minGx)minGx=gx;if(gx>maxGx)maxGx=gx;
   if(gy<minGy)minGy=gy;if(gy>maxGy)maxGy=gy;
   if(phiAt(cur)<0)redCount++;else blueCount++;

   for(let oy=-1;oy<=1;oy++){
    const ny=gy+oy;
    if(ny<0||ny>=h)continue;
    for(let ox=-1;ox<=1;ox++){
     if(!ox&&!oy)continue;
     const nx=gx+ox;
     if(nx<0||nx>=w)continue;
     const ni=ny*w+nx;
     if(isFront[ni]&&frontCompId[ni]<0){
      frontCompId[ni]=cid;
      queue[qt++]=ni;
     }
    }
   }
  }

  const minX=b[0]+minGx*dx,maxX=b[0]+maxGx*dx;
  const minY=b[3]-maxGy*dy,maxY=b[3]-minGy*dy;
  const spanKm=computeGeographicDistanceMetres([minX,minY],[maxX,maxY])/1000;
  components.push({
   id:cid,
   minGx,maxGx,minGy,maxGy,
   bounds:[minX,minY,maxX,maxY],
   spanKm,
   cellCount:qt,
   redCount,
   blueCount,
   cx:sumX/qt,
   cy:sumY/qt
  });
 }

 return {frontCompId,components};
}

export function propagateFrontlineComponents(
 width:number,
 height:number,
 domain:ArrayLike<number>,
 frontCompId:Int32Array,
 outCompId:Int32Array,
 queue?:Int32Array
):void{
 const n=width*height;
 outCompId.fill(-1);
 const q=queue&&queue.length>=n?queue:new Int32Array(n);
 let qh=0,qt=0;
 for(let i=0;i<n;i++){
  if(!domain[i])continue;
  const cid=frontCompId[i];
  if(cid>=0){
   outCompId[i]=cid;
   q[qt++]=i;
  }
 }
 while(qh<qt){
  const cur=q[qh++];
  const cid=outCompId[cur];
  const gx=cur%width,gy=(cur-gx)/width;
  if(gx>0){
   const ni=cur-1;
   if(domain[ni]&&outCompId[ni]<0){outCompId[ni]=cid;q[qt++]=ni;}
  }
  if(gx+1<width){
   const ni=cur+1;
   if(domain[ni]&&outCompId[ni]<0){outCompId[ni]=cid;q[qt++]=ni;}
  }
  if(gy>0){
   const ni=cur-width;
   if(domain[ni]&&outCompId[ni]<0){outCompId[ni]=cid;q[qt++]=ni;}
  }
  if(gy+1<height){
   const ni=cur+width;
   if(domain[ni]&&outCompId[ni]<0){outCompId[ni]=cid;q[qt++]=ni;}
  }
 }
}

export function findNearestFrontlineComponent(
 analysis:FrontlineComponentAnalysis,
 width:number,
 height:number,
 bounds:Bounds,
 wx:number,
 wy:number,
 preferredSide?:'red'|'blue',
 phiAt?:(i:number)=>number
):{comp:FrontlineComponentInfo;nearestCell:number;nearestWorld:[number,number];distWorld:number}|null{
 const {frontCompId,components}=analysis;
 if(!components.length||width<2||height<2)return null;
 const dx=(bounds[2]-bounds[0])/Math.max(1,width-1);
 const dy=(bounds[3]-bounds[1])/Math.max(1,height-1);

 const search=(matchSide:boolean)=>{
  let bestCell=-1,bestD2=Infinity;
  for(let i=0;i<frontCompId.length;i++){
   const cid=frontCompId[i];
   if(cid<0)continue;
   if(matchSide&&preferredSide&&phiAt){
    const isRed=phiAt(i)<0;
    if((preferredSide==='red')!==isRed)continue;
   }
   const gx=i%width,gy=(i-gx)/width;
   const fx=bounds[0]+gx*dx,fy=bounds[3]-gy*dy;
   const d2=(fx-wx)*(fx-wx)+(fy-wy)*(fy-wy);
   if(d2<bestD2){bestD2=d2;bestCell=i;}
  }
  return bestCell>=0?{bestCell,bestD2}:null;
 };

 const hit=(preferredSide&&phiAt?search(true):null)??search(false);
 if(!hit)return null;
 const gx=hit.bestCell%width,gy=(hit.bestCell-gx)/width;
 const fx=bounds[0]+gx*dx,fy=bounds[3]-gy*dy;
 return {
  comp:components[frontCompId[hit.bestCell]],
  nearestCell:hit.bestCell,
  nearestWorld:[fx,fy],
  distWorld:Math.sqrt(hit.bestD2)
 };
}
