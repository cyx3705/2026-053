// The epoch origin is needed to reconstruct the control window after a rewind.
// Sequential export only needs nearby grid pairs. Older cuts have disk checkpoints.
export function trimExportHistory<T>(history:Map<number,T>,origin:number,tick:number){
 for(const saved of history.keys()){
  if(saved!==origin&&(saved<=tick-200||saved>tick))history.delete(saved);
 }
}
