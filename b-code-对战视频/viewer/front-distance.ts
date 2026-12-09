import type {Bounds,Point} from '../contracts/battle-types.js';
import {computeGeographicDistanceMetres,geographicLatitudeScale} from '../contracts/battle-script.js';

type Node={bounds:Bounds}&({points:Point[]}|{children:[Node,Node]});

function build(points:Point[]):Node{
 const bounds:Bounds=[Infinity,Infinity,-Infinity,-Infinity];
 for(const [x,y] of points){
  bounds[0]=Math.min(bounds[0],x);
  bounds[1]=Math.min(bounds[1],y);
  bounds[2]=Math.max(bounds[2],x);
  bounds[3]=Math.max(bounds[3],y);
 }
 if(points.length<=16)return {bounds,points};
 const axis=bounds[2]-bounds[0]>=bounds[3]-bounds[1]?0:1;
 points.sort((a,b)=>a[axis]-b[axis]);
 const mid=points.length>>>1;
 return {bounds,children:[build(points.slice(0,mid)),build(points.slice(mid))]};
}

function lowerBound([x,y]:Point,[x0,y0,x1,y1]:Bounds):number{
 const dx=Math.max(x0-x,0,x-x1),dy=Math.max(y0-y,0,y-y1);
 // The metric scales the projected distance at the average latitude.
 // Its smallest scale over this box is at the most extreme average Y.
 const midY=Math.max(Math.abs((y0+y)*.5),Math.abs((y1+y)*.5));
 return Math.hypot(dx,dy)*geographicLatitudeScale(midY);
}

/** Index the current grid's contact points for exact nearest-front queries. */
export function indexFrontDistance(points:readonly Point[]){
 const root=build([...points]);
 return (point:Point,limit=Infinity)=>{
  let best=Infinity;
  function visit(node:Node,bound:number){
   // Leave a rounding margin before pruning an equal-distance candidate.
   if(bound*(1-1e-12)>Math.min(best,limit))return;
   if('points' in node){
    for(const front of node.points){
     const distance=computeGeographicDistanceMetres(front,point);
     if(distance<=limit&&distance<best)best=distance;
    }
    return;
   }
   const [left,right]=node.children;
   const l=lowerBound(point,left.bounds),r=lowerBound(point,right.bounds);
   if(l<=r){visit(left,l);visit(right,r);}
   else {visit(right,r);visit(left,l);}
  }
  visit(root,0);
  return best;
 };
}
