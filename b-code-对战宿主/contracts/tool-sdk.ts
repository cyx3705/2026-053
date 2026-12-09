/** Public contract for video modules that contribute tools to the host. */
import type {VideoHost} from './video-mode.js';
export type {VideoHost,VideoProject,VideoRenderAPI} from './video-mode.js';
export type {HostMap,MapFeatureKind,MapFeature,MapBounds,MapAreaQuery,MapArea,PackedMapArea,MapPoint,MapQueryOptions,MapPage,MapBoundary,PackedMapBoundary,MapField,MapRaster} from '../../../2026-052-NomosCore/b-code-底座服务/contracts/host-map.js';

export const TOOL_HOST_MAJOR=1;
export type ToolSchema=Record<string,unknown>;
export type Schema=ToolSchema;
export interface ToolContext {readonly host:VideoHost}
export interface ToolExample{
 /** The runner matches the declared object fields and the exact length of arrays. */
 id:string;label:string;args:Record<string,unknown>;expect:unknown;
 binding?:string;expectError?:boolean;
}
export interface ToolWireDefinition {name:string;description:string;inputSchema:ToolSchema}
export interface ToolBinding extends ToolWireDefinition{
 /** Retained wire aliases are callable but omitted from discovery, including a module's operation list. */
 listed?:false;
 run:(args:any,context:ToolContext)=>unknown;
}
export interface ToolMethod{
 id:string;group:string;label:string;description:string;version:string;
 map?:string;panel?:string;contextual?:boolean;
 ai?:readonly string[];aiHint?:string;sdk?:string;signature?:string;typescriptImport?:string;
 inputSchema?:ToolSchema;outputSchema?:ToolSchema;notes?:readonly string[];examples?:readonly ToolExample[];
 /** For new methods, declare the MCP name, schema and implementation together. */
 mcp?:string;run?:(args:any,context:ToolContext)=>unknown;
}
export interface ToolModule{
 id:string;label:string;version:string;hostMajor:number;groups:Record<string,string>;
 /** Advertise this entry in tools/list and expose the module's bindings as expandable operations. */
 mcpTool?:Pick<ToolWireDefinition,'name'|'description'>;
 methods:readonly ToolMethod[];bindings:readonly ToolBinding[];requires?:readonly string[];
}
export interface ToolModuleSummary {id:string;label:string;version:string;groups:Record<string,string>;mcpTool?:string}
export interface ToolSummary{
 module:string;id:string;group:string;label:string;description:string;version:string;
 map?:string;panel?:string;contextual?:boolean;ai:readonly string[];sdk?:string;
}
export interface ToolDetail extends ToolSummary{
 mcpTool?:string;
 aiHint?:string;signature?:string;typescriptImport?:string;inputSchema?:ToolSchema;outputSchema?:ToolSchema;
 notes?:readonly string[];examples?:readonly ToolExample[];bindings:readonly ToolWireDefinition[];
}
export interface ToolCatalogQuery {module?:string;group?:string;query?:string}
export interface ToolCatalog {modules:ToolModuleSummary[];methods:ToolSummary[]}
export interface ToolDiagnostic {module:string;method?:string;message:string;file?:string}

export function defineToolModule(spec:Omit<ToolModule,'bindings'>&{bindings?:readonly ToolBinding[]}):ToolModule{
 const bindings=[...(spec.bindings??[])];
 const methods=spec.methods.map(method=>{
  if(!method.mcp)return method;
  // An incomplete declaration remains visible to the contract checker.
  if(method.run&&method.inputSchema){
   const {run}=method;
   bindings.push({
    name:method.mcp,description:method.description,inputSchema:method.inputSchema,
    async run(args,context){
     const value=await run(args,context);
     return {content:[{type:'text',text:JSON.stringify(value??null)}]};
    },
   });
  }
  return {...method,ai:[...new Set([method.mcp,...(method.ai??[])])]};
 });
 return {...spec,methods,bindings};
}
