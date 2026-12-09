import {apiFetch} from '../../../2026-052-NomosCore/b-code-图引擎/src/api.js';
import {TerritoryTopology,type AtlasRequest} from '../contracts/territory-topology.js';

const clients=new WeakMap<typeof apiFetch,Map<string,Promise<TerritoryTopology>>>();
async function fetchAtlas(body:string,fetcher:typeof apiFetch){
 const response=await fetcher('/territory-atlas',{method:'POST',headers:{'Content-Type':'application/json'},
  body,signal:AbortSignal.timeout(200000)});
 if(!response.ok)throw Error('行政拓扑载入失败 '+await response.text());
 return new TerritoryTopology(await response.json());
}
export function loadLiveTerritoryAtlas(spec:AtlasRequest){
 return fetchAtlas(JSON.stringify(spec),apiFetch);
}
export function loadTerritoryAtlas(spec:AtlasRequest,fetcher=apiFetch){
 let cache=clients.get(fetcher);
 if(!cache)clients.set(fetcher,cache=new Map());
 const key=JSON.stringify(spec),found=cache.get(key);
 if(found)return found;
 const pending=fetchAtlas(key,fetcher);
 if(cache.size>=4)cache.delete(cache.keys().next().value!);
 cache.set(key,pending);
 pending.catch(()=>{if(cache.get(key)===pending)cache.delete(key);});
 return pending;
}
