export function pageOf<T>(items:T[],args:{limit?:number;offset?:number},defaultLimit:number,maxLimit:number){
 const total=items.length;
 const offset=Math.max(0,Math.trunc(Number(args?.offset)||0));
 const limit=args?.limit===0?total:Math.max(1,Math.min(maxLimit,Math.trunc(Number(args?.limit??defaultLimit))||defaultLimit));
 const rows=items.slice(offset,offset+limit);
 const end=offset+rows.length;
 return {rows,total,count:rows.length,...(end<total?{nextOffset:end}:{})};
}
