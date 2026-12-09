import type {Point} from '../../b-code-对战宿主/contracts/index.js';
import type {Claim} from './settlement.js';

export type Polygons=Point[][][];
export interface TerritoryAtlas {
 arcs:Point[][];
 original?:Record<string,number[][][]>;
 faces:number[][];
 samples:[number,number,number][];
 members:Record<string,number[]>;
 regions:Record<string,{point:Point;name:string;area:number}>;
 seams?:Record<string,Point[][]>;
 highlights?:Record<string,Point[][]>;
}
export interface AtlasRequest {
 codes:string[];
 layers:string[];
 scopes?:[string,string][];
 differences?:[string,string,string[]][];
 overrides?:Record<string,Polygons>;
 dividers?:[string,string,number][];
 cuts?:{key:string;region:string;from:string;cut:NonNullable<Claim['cut']>;owners:Record<string,string>;before:Transfer[]}[];
}
export type Transfer=[from:string,to:string,regions:string[]|null];

function contains(ring:Point[],[x,y]:Point){
 let inside=false;
 for(let i=1;i<ring.length;i++){
  const [ax,ay]=ring[i-1],[bx,by]=ring[i];
  if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)inside=!inside;
 }
 return inside;
}
type Boundary=Set<number>;
type Bounds=[number,number,number,number];
function toggle(boundary:Boundary,arc:number){
 if(!boundary.delete(-arc))boundary.add(arc);
}

/** The signed arc points around a face with its interior on the left. */
export class TerritoryTopology {
 private ends:number[]=[];
 private starts:number[]=[];
 private angles:number[]=[];
 private backAngles:number[]=[];
 private areas:number[]=[];
 private arcBounds:Bounds[]=[];
 private maskBoundaries=new Map<string,Boundary>();
 private initialGeometry=new Map<string,Polygons>();
 private vertices?:Point[];
 constructor(readonly atlas:TerritoryAtlas){
  const nodes=new Map<string,number>();
  const node=(p:Point)=>{
   const key=p[0]+','+p[1];
   const existing=nodes.get(key);
   if(existing!==undefined)return existing;
   nodes.set(key,nodes.size);
   return nodes.size-1;
  };
  for(const arc of atlas.arcs){
   const first=arc[0],last=arc.at(-1)!,next=arc[1],prev=arc.at(-2)!;
   this.starts.push(node(first));this.ends.push(node(last));
   this.angles.push(Math.atan2(next[1]-first[1],next[0]-first[0]));
   this.backAngles.push(Math.atan2(prev[1]-last[1],prev[0]-last[0]));
   let west=first[0],south=first[1],east=west,north=south;
   let area=0;
   for(let i=1;i<arc.length;i++){
    const [x,y]=arc[i],[px,py]=arc[i-1];
    area+=(px-first[0])*(y-first[1])-(x-first[0])*(py-first[1]);
    west=Math.min(west,x);south=Math.min(south,y);east=Math.max(east,x);north=Math.max(north,y);
   }
   this.areas.push(area);
   this.arcBounds.push([west,south,east,north]);
  }
 }
 sourceGeometry(key:string){
  let polys=this.initialGeometry.get(key);
  if(!polys){
   const source=this.atlas.original?.[key];
   if(source){
    const vertices=this.vertices??=this.atlas.arcs.flat();
    polys=source.map(poly=>poly.map(r=>r.map(i=>vertices[i])));
   }else polys=this.paths(this.mask(key));
   this.initialGeometry.set(key,polys);
  }
  return polys;
 }
 /** Map a refined atlas back onto this atlas using interior samples. The
  * refined atlas retains the original masks, so an old face cannot be split
  * across two different old owners. */
 sourceFaces(samples:TerritoryAtlas['samples'],occupied:ReadonlySet<number>){
  const boxes=new Map<number,Bounds>();
  let west=Infinity,east=-Infinity;
  for(const face of occupied){
   const bounds:Bounds=[Infinity,Infinity,-Infinity,-Infinity];
   for(const arc of this.atlas.faces[face]){
    const b=this.arcBounds[Math.abs(arc)-1];
    bounds[0]=Math.min(bounds[0],b[0]);bounds[1]=Math.min(bounds[1],b[1]);
    bounds[2]=Math.max(bounds[2],b[2]);bounds[3]=Math.max(bounds[3],b[3]);
   }
   boxes.set(face,bounds);
   west=Math.min(west,bounds[0]);east=Math.max(east,bounds[2]);
  }
  const result=new Int32Array(samples.length).fill(-1);
  if(!boxes.size)return result;
  const count=Math.min(128,Math.ceil(Math.sqrt(boxes.size)));
  const bands=Array.from({length:count},()=>[] as number[]);
  const band=(x:number)=>Math.min(count-1,Math.floor((x-west)/(east-west)*count));
  for(const [face,[x0,,x1]] of boxes)for(let i=band(x0);i<=band(x1);i++)bands[i].push(face);
  for(const [id,[x,y]] of samples.entries()){
   if(x<west||x>east)continue;
   for(const face of bands[band(x)]){
    const [x0,y0,x1,y1]=boxes.get(face)!;
    if(x<x0||x>x1||y<y0||y>y1)continue;
    const point:Point=[x,y];
    let inside=false;
    for(const signed of this.atlas.faces[face]){
     const arc=Math.abs(signed)-1,bounds=this.arcBounds[arc];
     if(y>=bounds[1]&&y<bounds[3]&&x<bounds[2]&&contains(this.atlas.arcs[arc],point))inside=!inside;
    }
    if(inside){result[id]=face;break;}
   }
  }
  return result;
 }
 boundary(faces:Iterable<number>){
  const result:Boundary=new Set();
  for(const face of faces)for(const arc of this.atlas.faces[face])toggle(result,arc);
  return result;
 }
 mask(key:string){
  let value=this.maskBoundaries.get(key);
  if(!value){value=this.boundary(this.atlas.members[key]??[]);this.maskBoundaries.set(key,value);}
  return value;
 }
 paths(edges:Boundary):Polygons{
  const outer:{poly:Point[][];area:number;bounds:Bounds}[]=[],holes:Point[][]=[];
  const outgoing=new Map<number,number[]>();
  for(const edge of edges){
   const i=Math.abs(edge)-1,start=edge>0?this.starts[i]:this.ends[i];
   let list=outgoing.get(start);
   if(!list)outgoing.set(start,list=[]);
   list.push(edge);
  }
  const used=new Set<number>();
  for(const initial of edges){
   if(used.has(initial))continue;
   const ring:Point[]=[];
   let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
   let e=initial,area=0;
   do{
    if(used.has(e))throw Error('拓扑弧段未闭合');
    used.add(e);
    const i=Math.abs(e)-1,arc=this.atlas.arcs[i],last=arc.length-1;
    const [minX,minY,maxX,maxY]=this.arcBounds[i];
    west=Math.min(west,minX);south=Math.min(south,minY);east=Math.max(east,maxX);north=Math.max(north,maxY);
    const a=arc[e>0?0:last],b=arc[e>0?last:0],origin=ring[0]??a;
    area+=(e>0?1:-1)*this.areas[i]+(a[0]-origin[0])*(b[1]-origin[1])-(b[0]-origin[0])*(a[1]-origin[1]);
    if(!ring.length)ring.push(a);
    if(e>0)for(let j=1;j<=last;j++)ring.push(arc[j]);
    else for(let j=last-1;j>=0;j--)ring.push(arc[j]);
    const choices=outgoing.get(e>0?this.ends[i]:this.starts[i]);
    if(!choices?.length)throw Error('拓扑弧段端点缺失');
    if(choices.length===1){e=choices[0];continue;}
    const back=e>0?this.backAngles[i]:this.angles[i];
    let best=Infinity;
    for(const candidate of choices){
     const k=Math.abs(candidate)-1,angle=candidate>0?this.angles[k]:this.backAngles[k];
     const turn=(back-angle+2*Math.PI)%(2*Math.PI);
     if(turn<best){best=turn;e=candidate;}
    }
   }while(e!==initial);
   // GEOS overlays expose clockwise shells to the legacy line renderer.
   ring.reverse();
   if(area>0)outer.push({poly:[ring],area,bounds:[west,south,east,north]});
   else if(area<0)holes.push(ring);
  }
  if(holes.length){
   const byArea=[...outer].sort((a,b)=>a.area-b.area);
   for(const ring of holes){
    const [x,y]=ring[0];
    const parent=byArea.find(({poly,bounds:[west,south,east,north]})=>
     x>=west&&x<=east&&y>=south&&y<=north&&(contains(poly[0],ring[0])||contains(poly[0],ring[1])));
    if(!parent)throw Error('拓扑内环缺少外轮廓');
    parent.poly.push(ring);
   }
  }
  return outer.map(o=>o.poly);
 }
}

interface Territory {
 parcels:Set<number>[];
 edges:Boundary;
 size:number;
 polys?:Polygons;
 initialKey?:string;
}

/** An annex can reassign whole parcels without visiting their interior faces. */
export class TerritoryOwners {
 private owners=new Map<string,Territory>();
 private sharedFaces=new Set<number>();
 constructor(readonly topology:TerritoryTopology,labels:Record<string,string>){
  this.initialize(labels);
 }
 private initialize(labels:Record<string,string>,memberships?:ReadonlyMap<string,Set<number>>){
  const seen=new Set<number>();
  for(const owner of this.owners.values())for(const parcel of owner.parcels)for(const face of parcel)seen.add(face);
  for(const [id,key] of Object.entries(labels)){
   const previous=memberships?.get(id);
   const faces=previous??new Set(this.topology.atlas.members[key]);
   for(const f of faces){if(seen.has(f))this.sharedFaces.add(f);else seen.add(f);}
   this.owners.set(id,{parcels:[faces],size:faces.size,
    edges:previous?this.topology.boundary(faces):new Set(this.topology.mask(key)),
    ...(!previous?{initialKey:key}:{})});
  }
 }
 /** Reuse unchanged owners and clone just the owners the next event modifies. */
 fork(labels:Record<string,string>,changed:ReadonlySet<string>){
  const copy=new TerritoryOwners(this.topology,{});
  copy.owners=new Map(this.owners);
  copy.sharedFaces=this.sharedFaces;
  const added=Object.fromEntries(Object.entries(labels).filter(([id])=>!copy.owners.has(id)));
  if(Object.keys(added).length){
   copy.sharedFaces=new Set(this.sharedFaces);
   copy.initialize(added);
  }
  for(const [id,owner] of copy.owners){
   if(!changed.has(id))continue;
   copy.owners.set(id,{...owner,parcels:owner.parcels.map(faces=>new Set(faces)),edges:new Set(owner.edges)});
  }
  return copy;
 }
 rebase(topology:TerritoryTopology,labels:Record<string,string>){
  const copy=new TerritoryOwners(topology,{}),ownersByFace=new Map<number,Set<number>[]>(),memberships=new Map<string,Set<number>>();
  for(const [id,owner] of this.owners){
   const newFaces=new Set<number>();
   memberships.set(id,newFaces);
   for(const parcel of owner.parcels)for(const face of parcel){
    let destinations=ownersByFace.get(face);
    if(!destinations)ownersByFace.set(face,destinations=[]);
    destinations.push(newFaces);
   }
  }
  const oldFaces=this.topology.sourceFaces(topology.atlas.samples,new Set(ownersByFace.keys()));
  for(const [face,source] of oldFaces.entries()){
   const destinations=ownersByFace.get(source);
   if(destinations)for(const faces of destinations)faces.add(face);
  }
  copy.initialize(labels,memberships);
  for(const [id,owner] of this.owners){
   const next=copy.owners.get(id);
   if(next){next.polys=owner.polys;next.initialKey=owner.initialKey;}
  }
  return copy;
 }
 private country(id:string){
  let owner=this.owners.get(id);
  if(!owner)this.owners.set(id,owner={parcels:[new Set()],size:0,edges:new Set()});
  return owner;
 }
 geometry(id:string){
  const owner=this.country(id);
  return owner.polys??=owner.initialKey?this.topology.sourceGeometry(owner.initialKey):this.topology.paths(owner.edges);
 }
 size(id:string){return this.country(id).size;}
 perimeter(id:string){return this.country(id).edges;}
 highlight(id:string){
  const key=this.country(id).initialKey;
  return (key&&this.topology.atlas.highlights?.[key])||this.geometry(id).flat();
 }
 annex(from:string,to:string,includeHighlight=true){
  const src=this.country(from),dst=this.country(to);
  if(from===to||!src.size)throw Error('吞并缺少有效领土 '+from);
  const highlight=includeHighlight?this.highlight(from):[];
  // Only initially overlapping footprints can still be multiply owned.
  // Subtract those faces before cancelling shared arcs in the two perimeters.
  for(const f of this.sharedFaces){
   const parcel=src.parcels.find(p=>p.has(f));
   if(parcel&&dst.parcels.some(p=>p.has(f))){
    parcel.delete(f);src.size--;
    for(const arc of this.topology.atlas.faces[f])toggle(src.edges,-arc);
   }
  }
  for(const arc of src.edges)toggle(dst.edges,arc);
  dst.parcels.push(...src.parcels);dst.size+=src.size;dst.polys=undefined;dst.initialKey=undefined;
  this.owners.set(from,{parcels:[new Set()],edges:new Set(),size:0,polys:[]});
  return highlight;
 }
 select(id:string,regions:string[]){
  const owner=this.country(id);
  const selected=new Set<number>();
  for(const region of regions){
   if(region.startsWith('ring:')){
    const [xs,ys]=region.slice(5).split(',');
    const pt:Point=[Number(xs),Number(ys)];
    if(!Number.isFinite(pt[0])||!Number.isFinite(pt[1]))throw Error('无效封闭环坐标 '+region);
    const owned=new Set<number>();
    for(const p of owner.parcels)for(const f of p)owned.add(f);
    let hitFace:number|undefined;
    let bestDist=Infinity;
    for(const face of owned){
     const polys=this.topology.paths(new Set(this.topology.atlas.faces[face]));
     if(polys.some(poly=>poly[0]&&contains(poly[0],pt)&&!poly.slice(1).some(h=>contains(h,pt)))){hitFace=face;break;}
     for(const poly of polys)for(const ring of poly)for(const v of ring){
      const d=Math.hypot(v[0]-pt[0],v[1]-pt[1]);
      if(d<bestDist){bestDist=d;hitFace=face;}
     }
    }
    if(hitFace===undefined)throw Error('未找到包含点击点的封闭环 '+region);
    const mapped=new Set<number>();
    for(const [k,fs] of Object.entries(this.topology.atlas.members)){
     if(/^[A-Z]{3}-2-/.test(k))for(const f of fs)mapped.add(f);
    }
    if(!mapped.has(hitFace)){
     const arcToFaces=new Map<number,number[]>();
     for(const f of owned){
      if(mapped.has(f))continue;
      for(const a of this.topology.atlas.faces[f]){
       const k=Math.abs(a);
       let list=arcToFaces.get(k);
       if(!list)arcToFaces.set(k,list=[]);
       list.push(f);
      }
     }
     const queue=[hitFace];
     selected.add(hitFace);
     while(queue.length){
      const cur=queue.pop()!;
      for(const a of this.topology.atlas.faces[cur]){
       for(const nb of arcToFaces.get(Math.abs(a))??[]){
        if(!selected.has(nb)){selected.add(nb);queue.push(nb);}
       }
      }
     }
    }else{
     selected.add(hitFace);
    }
    continue;
   }
   const faces=this.topology.atlas.members[region.split('@')[0]];
   if(!faces)throw Error('未知行政区 '+region);
   for(const face of faces)if(owner.parcels.some(p=>p.has(face)))selected.add(face);
  }
  return selected;
 }
 move(from:string,to:string,faces:Set<number>,boundary:Boundary){
  if(from===to||!faces.size)throw Error('领土移交缺少有效选区 '+from+' → '+to);
  const src=this.country(from),dst=this.country(to);
  // Source footprints occasionally overlap. Only the previously uncovered faces
  // add perimeter to the recipient. Ordinary disjoint transfers reuse the mask.
  const added=new Set(boundary);
  for(const face of faces){
   src.parcels.find(p=>p.has(face))!.delete(face);
   if(this.sharedFaces.has(face)&&dst.parcels.some(p=>p.has(face))){
    for(const arc of this.topology.atlas.faces[face])toggle(added,-arc);
   }else{dst.parcels[0].add(face);dst.size++;}
  }
  src.size-=faces.size;
  if(src.size===0)src.edges.clear();
  else for(const arc of boundary)toggle(src.edges,-arc);
  for(const arc of added)toggle(dst.edges,arc);
  src.polys=dst.polys=undefined;
  src.initialKey=dst.initialKey=undefined;
 }
}
