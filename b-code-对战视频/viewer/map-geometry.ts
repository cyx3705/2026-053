import {createHostMap,type HostMap,type MapBounds,type PackedMapArea} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/host-map.js';
import {apiFetch} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';

const clients=new WeakMap<typeof apiFetch,HostMap>();
export function bindBattleMap(map:HostMap,fetcher=apiFetch){
 clients.set(fetcher,map);
}
export function battleMap(fetcher=apiFetch){
 let client=clients.get(fetcher);
 if(!client){client=createHostMap(fetcher);clients.set(fetcher,client);}
 return client;
}

const halfWorld=Math.PI*6378137;
const wholeMap:MapBounds=[-halfWorld,-halfWorld,halfWorld,halfWorld];
const byteBudget=128*1024*1024;
type Group={work:Promise<PackedMapArea[]>;bytes?:number};
type AreaCache={groups:Map<string,Group>;bytes:number};
const caches=new WeakMap<HostMap,AreaCache>();

export function administrativeAreas(map:HostMap,country:string,level:number,bounds:MapBounds=wholeMap){
 if(level!==1&&level!==2)throw Error('无效的行政层级');
 let cache=caches.get(map);
 if(!cache){cache={groups:new Map(),bytes:0};caches.set(map,cache);}
 const key=JSON.stringify([country,level,bounds]);
 let group=cache.groups.get(key);
 if(!group){
  const current:Group={work:map.queryAreas({country,level,bounds},{packed:true}).then(areas=>{
   if(cache.groups.get(key)===current){
    current.bytes=0;
    for(const area of areas)for(const polygon of area.polygons)for(const ring of polygon)current.bytes+=ring.byteLength;
    cache.bytes+=current.bytes;
    for(const [oldKey,old] of cache.groups){
     if(cache.bytes<=byteBudget&&cache.groups.size<=64)break;
     if(old.bytes!==undefined){cache.bytes-=old.bytes;cache.groups.delete(oldKey);}
    }
   }
   return areas;
  },error=>{cache.groups.delete(key);throw error;})};
  group=current;
 }
 cache.groups.delete(key);cache.groups.set(key,group);
 return group.work;
}
