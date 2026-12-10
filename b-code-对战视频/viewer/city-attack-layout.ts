import type {CityAttackPath,Drive,GridModel,Point} from '../contracts/battle-types.js';
import {analyzeFrontlineComponents,propagateFrontlineComponents} from './front-components.js';

type RoutePoints=Omit<CityAttackPath,'start'>&{launchDelay?:number;goal?:Point};
const neighbors=[[-1,0],[1,0],[0,-1],[0,1]] as const;
const CITY_ATTACK_SPAWN_WIDTH_SCALE=2;

/** Share one live front scan across the independent branches of an order. */
export function createCityAttackPlanner(grid:GridModel,phi:Float32Array,drive:Drive,actor:number,scope?:Uint8Array){
 const {width:w,height:h,bounds:b,domain,sea}=grid;
 const dx=(b[2]-b[0])/(w-1),dy=(b[3]-b[1])/(h-1);
 const cell=Math.max(dx,dy),step=Math.min(dx,dy)*.5;
 const tx=drive.x,ty=drive.y,ox=drive.launchX??tx,oy=drive.launchY??ty;
 const vx=tx-ox,vy=ty-oy,initialDistance=Math.hypot(vx,vy);
 const ux=vx/(initialDistance||1),uy=vy/(initialDistance||1);
 const {layout:[halfWidth,spacing],fullFront}=drive.cityAttack!;
 const components=fullFront?analyzeFrontlineComponents({width:w,height:h,bounds:b,domain,phiAt:i=>phi[i]}).frontCompId:undefined;
 const owns=(i:number)=>phi[i]*actor<0;
 const blocks=(i:number)=>!domain[i]||Boolean(sea?.[i])||!owns(i);
 const acrossAt=(x:number,y:number)=>(y-oy)*ux-(x-ox)*uy;
 let localHalfWidth=halfWidth*CITY_ATTACK_SPAWN_WIDTH_SCALE;
 let localRadius=Math.hypot(initialDistance,localHalfWidth)+cell*.5;
 const withinRange=(x:number,y:number)=>Math.hypot(x-tx,y-ty)<=localRadius;
 const pointAt=(gx:number,gy:number):Point=>[b[0]+gx*dx,b[3]-gy*dy];
 const pointIndex=([x,y]:Point)=>Math.round((b[3]-y)/dy)*w+Math.round((x-b[0])/dx);
 const nearFront:{index:number;from:Point;across:number;distance:number;forward:boolean;component:number}[]=[];
 for(let gy=0;gy<h;gy++){
  const y=b[3]-gy*dy;
  for(let gx=0;gx<w;gx++){
   const i=gy*w+gx;
   if(!domain[i]||!owns(i)||(scope&&!scope[i])||(components?components[i]<0:sea?.[i]))continue;
   const x=b[0]+gx*dx;
   if(!fullFront&&!withinRange(x,y))continue;
   const across=acrossAt(x,y);
   const left=gx>0&&blocks(i-1),right=gx<w-1&&blocks(i+1);
   const up=gy>0&&blocks(i-w),down=gy<h-1&&blocks(i+w);
   if(!left&&!right&&!up&&!down)continue;
   const forward=(left&&x>tx)||(right&&x<tx)||(up&&y<ty)||(down&&y>ty);
   nearFront.push({index:i,from:[x,y],across,distance:Math.hypot(tx-x,ty-y),forward,component:components?.[i]??-1});
  }
 }

 // At a turning front the next enemy cell can be beside the route, without being closer to the city.
 function flankEndpoint([x,y]:Point,[goalX,goalY]:Point,available:(to:Point)=>boolean):Point|undefined{
  const gx=Math.round((x-b[0])/dx),gy=Math.round((b[3]-y)/dy);
  const vx=goalX-x,vy=goalY-y,distance=Math.hypot(vx,vy);
  let best:Point|undefined,bestAlignment=-Infinity;
  for(const [ix,iy] of neighbors){
   const alignment=(vx*ix-vy*iy)/(distance||1);
   if(alignment<-.2||alignment<bestAlignment)continue;
   let to:Point|undefined;
   for(let n=1;n<=3;n++){
    const nx=gx+n*ix,ny=gy+n*iy,i=ny*w+nx;
    if(nx<0||nx>=w||ny<0||ny>=h||!domain[i]||sea?.[i]||owns(i)||(scope&&!scope[i]))break;
    const next=pointAt(nx,ny);
    if((!fullFront&&!withinRange(...next))||Math.hypot(goalX-next[0],goalY-next[1])>distance+cell*.75)break;
    if(available(next))to=next;
   }
   if(to){best=to;bestAlignment=alignment;}
  }
  return best;
 }
 nearFront.sort((a,b)=>a.distance-b.distance||Math.abs(a.across)-Math.abs(b.across));

 function endpoint(from:Point,[goalX,goalY]:Point,turn:number,reachLimit=70000):Point|undefined{
  const [x,y]=from,distance=Math.hypot(goalX-x,goalY-y);
  if(distance<1)return;
  const reach=Math.min(distance,Math.max(cell*4,Math.min(reachLimit,distance*.65)));
  const crossingLimit=Math.min(distance,Math.max(reach,180000,cell*9));
  const heading=Math.atan2(goalY-y,goalX-x)+turn;
  const cos=Math.cos(heading),sin=Math.sin(heading);
  let to:Point|undefined,lastIndex=-1,crossing=false;
  for(let s=step;s<=crossingLimit+step;s+=step){
   const travel=Math.min(s,crossingLimit);
   if(travel>reach&&(to||!crossing))break;
   const gx=Math.round((x+cos*travel-b[0])/dx),gy=Math.round((b[3]-y-sin*travel)/dy);
   if(gx<0||gx>=w||gy<0||gy>=h)break;
   const i=gy*w+gx;
   if(!domain[i]||(scope&&!scope[i]))break;
   if(!turn&&!sea?.[i]&&!owns(i)&&distance-travel<=step)return [goalX,goalY];
   if(i!==lastIndex){
    lastIndex=i;
    if(sea?.[i]){
     if(to)break;
     crossing=true;
    }else if(!owns(i)){
     const next=pointAt(gx,gy);
     if(!fullFront&&!withinRange(...next))break;
     if(Math.hypot(goalX-next[0],goalY-next[1])<distance-cell*.25)to=next;
    }else if(to||(!crossing&&travel>cell*2.5))break;
   }
   if(travel===crossingLimit)break;
  }
  return to;
 }

 const target:Point=[tx,ty];
 const turns=[0,-Math.PI/6,Math.PI/6,-Math.PI/3,Math.PI/3];
 const samePoint=(a:Point,b:Point)=>Math.hypot(a[0]-b[0],a[1]-b[1])<cell*.25;
 let detours:{parent:Int32Array;distance:Int32Array;front:number[]}|undefined;
 function findLandDetours(){
  const parent=new Int32Array(w*h).fill(-1),distance=new Int32Array(w*h);
  const front:number[]=[];
  const root=pointIndex(target);
  if(!domain[root]||sea?.[root]||owns(root))return {parent,distance,front};
  // Search backward from the goal. Friendly cells are possible launch points, never transit cells.
  const queue=new Int32Array(w*h);
  let head=0,tail=0;
  parent[root]=root;
  queue[tail++]=root;
  while(head<tail){
   const i=queue[head++],x=i%w,y=(i-x)/w;
   for(const [sx,sy] of neighbors){
    const nx=x+sx,ny=y+sy,ni=ny*w+nx;
    if(nx<0||nx>=w||ny<0||ny>=h||parent[ni]>=0||!domain[ni]||sea?.[ni])continue;
    parent[ni]=i;
    distance[ni]=distance[i]+1;
    if(owns(ni))front.push(ni);
    else queue[tail++]=ni;
   }
  }
  return {parent,distance,front};
 }
 function landDetour(anchor:Point,available:(path:RoutePoints)=>boolean):RoutePoints|undefined{
  const {parent,distance,front}=detours??=findLandDetours();
  let best:RoutePoints|undefined,bestScore=Infinity;
  for(const i of front){
   const from=pointAt(i%w,Math.floor(i/w));
   const score=distance[i]+Math.hypot(from[0]-anchor[0],from[1]-anchor[1])/(cell*3);
   if(score>=bestScore)continue;
   let end=parent[i];
   const direction=end-i;
   // Advance one straight segment at a time, stopping at the next bend.
   for(let steps=1;steps<6&&parent[end]-end===direction;steps++)end=parent[end];
   const to=pointAt(end%w,Math.floor(end/w));
   const path:RoutePoints={from,to,detour:true};
   if(available(path)){best=path;bestScore=score;}
  }
  return best;
 }
 function addInitialDetours(paths:RoutePoints[],maxPaths:number,spacingMetres:number){
  if(!paths.length){
   const first=landDetour([ox,oy],()=>true);
   if(!first)return paths;
   paths.push(first);
  }
  const anchor=paths[0].from;
  while(paths.length<maxPaths){
   const path=landDetour(anchor,({from,to})=>
    Math.hypot(from[0]-anchor[0],from[1]-anchor[1])<=localHalfWidth+cell*.5
    &&!paths.some(p=>Math.hypot(from[0]-p.from[0],from[1]-p.from[1])<spacingMetres
     ||(!samePoint(to,target)&&samePoint(to,p.to))));
   if(!path)break;
   paths.push(path);
  }
  return paths;
 }
 const spacingAt=(remaining:number)=>{
  const depth=Math.min(1,Math.max(0,(remaining-65000)/150000));
  return Math.max(cell*2,spacing*(1-.5*depth))*1.25;
 };
 function forwardFromFront([x,y]:Point,available:(to:Point)=>boolean):Point|undefined{
  const gx=Math.round((x-b[0])/dx),gy=Math.round((b[3]-y)/dy);
  let best:Point|undefined,bestScore=-Infinity;
  for(const [ix,iy] of neighbors){
   for(let n=1;n<=6;n++){
    const nx=gx+n*ix,ny=gy+n*iy,i=ny*w+nx;
    if(nx<0||nx>=w||ny<0||ny>=h||!domain[i]||sea?.[i]||owns(i)||(scope&&!scope[i]))break;
    const to=pointAt(nx,ny);
    const towardCity=(tx-x)*ix-(ty-y)*iy;
    const score=n+Math.sign(towardCity)*.5;
    if(score>bestScore&&available(to)){bestScore=score;best=to;}
   }
  }
  return best;
 }
 function designedEndpoint(from:Point,available:(to:Point)=>boolean):Point|undefined{
  const [x,y]=from,distance=Math.hypot(tx-x,ty-y);
  // Side segments use short steps so they can turn with the changing map contour.
  const reach=Math.max(35000,70000-Math.hypot(x-ox,y-oy)*.16);
  let best:Point|undefined,bestScore=0;
  for(const turn of turns){
   const to=endpoint(from,target,turn,reach);
   if(!to||!available(to))continue;
   const progress=distance-Math.hypot(tx-to[0],ty-to[1]);
   const score=progress+Math.hypot(to[0]-x,to[1]-y)*.15;
   if(score>bestScore){best=to;bestScore=score;}
  }
  return best??flankEndpoint(from,target,available)??forwardFromFront(from,available);
 }
 function setScope(component:number){
  if(components&&!scope){
   const assigned=new Int32Array(w*h);
   propagateFrontlineComponents(w,h,domain,components,assigned);
   scope=Uint8Array.from(assigned,id=>id===component?1:0);
  }
 }
 function closestAnchor(){
  return nearFront.reduce((a,c)=>Math.hypot(c.from[0]-ox,c.from[1]-oy)<Math.hypot(a.from[0]-ox,a.from[1]-oy)?c:a);
 }
 function routeEndpoint(from:Point,goal:Point,available:(to:Point)=>boolean){
  for(const turn of turns){
   const to=endpoint(from,goal,turn);
   if(to&&available(to))return to;
  }
  return flankEndpoint(from,goal,available);
 }
 function localEndpoint(p:typeof nearFront[number],available:(to:Point)=>boolean){
  return p.forward?routeEndpoint(p.from,target,available):flankEndpoint(p.from,target,available);
 }
 function labelNearbyRuns(){
  if(!scope){
   const closest=nearFront.find(p=>localEndpoint(p,()=>true));
   if(!closest)return;
   const distance=closest.distance;
   const scaledWidth=Math.max(cell*2,halfWidth*distance/Math.max(cell,initialDistance*.85));
   localHalfWidth=Math.min(halfWidth,scaledWidth)*CITY_ATTACK_SPAWN_WIDTH_SCALE;
   localRadius=Math.hypot(distance,localHalfWidth)+cell*.5;
   scope=new Uint8Array(w*h);
   for(let gy=0;gy<h;gy++)for(let gx=0;gx<w;gx++){
    if(withinRange(b[0]+gx*dx,b[3]-gy*dy))scope[gy*w+gx]=1;
   }
  }
  // Clip before finding connected runs: a distant bend must not join two nearby arms.
  const cells=new Map<number,typeof nearFront[number]>();
  for(const p of nearFront)if(scope[p.index])cells.set(p.index,p);
  for(const p of cells.values()){
   if(p.component>=0)continue;
   p.component=p.index;
   const queue=[p];
   for(let k=0;k<queue.length;k++){
    const i=queue[k].index,x=i%w;
    for(let row=-1;row<=1;row++)for(let col=-1;col<=1;col++){
     if(x+col<0||x+col>=w)continue;
     const adjacent=cells.get(i+row*w+col);
     if(adjacent&&adjacent.component<0){adjacent.component=p.component;queue.push(adjacent);}
    }
   }
  }
 }
 if(!fullFront)labelNearbyRuns();
 function wholeFrontPaths():RoutePoints[]{
  if(!nearFront.length)return [];
  const anchor=closestAnchor();
  setScope(anchor.component);
  const candidates=nearFront.filter(p=>p.component===anchor.component).map(({from})=>({from,to:designedEndpoint(from,()=>true)}));
  const routes=candidates.filter((p):p is {from:Point;to:Point}=>!!p.to);
  const chosen:RoutePoints[]=[];
  if(!routes.length)return chosen;
  const nearestDistances=new Float64Array(routes.length).fill(Infinity);
  const nearestArrows=new Int32Array(routes.length);
  const coverageSpacing=Math.max(cell*4,drive.sectorMetres*grid.metric);
  let next=routes.findIndex(route=>route.from===anchor.from);
  if(next<0)next=0;
  while(chosen.length<24){
   const choice=routes[next];
   chosen.push({...choice});
   let farthest=0;
   for(const [i,route] of routes.entries()){
    const distance=Math.hypot(choice.from[0]-route.from[0],choice.from[1]-route.from[1]);
    if(distance<nearestDistances[i]){
     nearestDistances[i]=distance;
     nearestArrows[i]=chosen.length-1;
    }
    if(nearestDistances[i]>nearestDistances[farthest])farthest=i;
   }
   if(nearestDistances[farthest]<coverageSpacing)break;
   next=farthest;
  }
  for(const [i,distance] of nearestDistances.entries()){
   const route=chosen[nearestArrows[i]];
   // Keep a continuous band even when the front needs more arrows than the display budget.
   route.coverageMetres=Math.max(route.coverageMetres??0,distance*1.2);
  }
  const byGoal=[...chosen].sort((a,b)=>Math.hypot(a.to[0]-tx,a.to[1]-ty)-Math.hypot(b.to[0]-tx,b.to[1]-ty));
  const batchSize=Math.ceil(byGoal.length/3);
  for(const [i,route] of byGoal.entries())route.launchDelay=Math.floor(i/batchSize)*.9;
  return chosen;
 }
 function initialPaths(){
  const maxPaths=(initialDistance>120000?8:5)*CITY_ATTACK_SPAWN_WIDTH_SCALE;
  // A newly close section may inherit spacing from a much more distant launch point.
  const activeSpacing=Math.min(spacingAt(nearFront[0]?.distance??initialDistance),Math.max(cell*2.5,localHalfWidth));
  if(fullFront){
   const paths=wholeFrontPaths();
   return paths.length?paths:addInitialDetours(paths,maxPaths,activeSpacing);
  }
  const paths:RoutePoints[]=[],represented=new Set<number>();
  const add=(candidate:typeof nearFront[number])=>{
   const available=(to:Point)=>!represented.has(candidate.component)||samePoint(to,target)||!paths.some(path=>samePoint(to,path.to));
   const to=localEndpoint(candidate,available);
   if(!to)return false;
   paths.push({from:candidate.from,to});
   return true;
  };
  for(const p of nearFront){
   if(p.component>=0&&!represented.has(p.component)&&add(p))represented.add(p.component);
  }
  for(const p of nearFront){
   if(paths.length>=maxPaths)break;
   if(p.component<0||paths.some(({from})=>Math.hypot(from[0]-p.from[0],from[1]-p.from[1])<activeSpacing-cell*.5))continue;
   add(p);
  }
  return paths.length>1?paths:addInitialDetours(paths,maxPaths,activeSpacing);
 }
 function nextPath(previous:RoutePoints,anchor:Point,goal:Point,reserved:RoutePoints[],retries:number):RoutePoints|undefined{
  const [ax,ay]=anchor,[gx,gy]=goal;
  const remaining=Math.hypot(gx-ax,gy-ay),across=acrossAt(ax,ay);
  const laneWidth=Math.max(cell*3,spacingAt(remaining)*.7)*(1+Math.min(2,retries*.25));
  const searchRadius=Math.max(cell*8,Math.min(200000,laneWidth*1.8));
  const separation=Math.max(cell*1.25,Math.min(spacingAt(remaining)*.65,remaining*.35));
  const aroundObstacle=()=>landDetour(anchor,({from,to})=>
   !(samePoint(from,previous.from)&&samePoint(to,previous.to))
   &&!reserved.some(path=>samePoint(to,path.to)||Math.hypot(from[0]-path.from[0],from[1]-path.from[1])<separation));
  if(previous.detour)return aroundObstacle();
  const candidates=nearFront.flatMap(candidate=>{
   const [x,y]=candidate.from;
   const gap=Math.hypot(x-ax,y-ay);
   if(gap>searchRadius||candidate.component<0)return [];
   const score=gap+Math.hypot(x-gx,y-gy)*.65+Math.abs(candidate.across-across)*.4;
   return [{from:candidate.from,score,gap,component:candidate.component}];
  }).sort((a,b)=>a.score-b.score);
  const selectedComponent=candidates.length?candidates.reduce((a,b)=>a.gap<=b.gap?a:b).component:undefined;
  for(const {from,component} of candidates){
   if(selectedComponent!==undefined&&component!==selectedComponent)continue;
   if(reserved.some(path=>Math.hypot(from[0]-path.from[0],from[1]-path.from[1])<separation))continue;
   const available=(to:Point)=>!(samePoint(from,previous.from)&&samePoint(to,previous.to))
    &&(samePoint(to,goal)||!reserved.some(path=>samePoint(to,path.to)));
   if(fullFront&&samePoint(goal,target)&&Math.hypot(gx-from[0],gy-from[1])>cell*7){
    const to=designedEndpoint(from,available);
    if(to)return {from,to,coverageMetres:previous.coverageMetres};
    continue;
   }
   const to=routeEndpoint(from,goal,available);
   if(to)return {from,to,coverageMetres:previous.coverageMetres};
  }
  return aroundObstacle();
 }
 return {initialPaths,nextPath,
  get scope(){return scope;}};
}

export function planCityAttackPaths(grid:GridModel,phi:Float32Array,drive:Drive,actor:number){
 return createCityAttackPlanner(grid,phi,drive,actor).initialPaths();
}
