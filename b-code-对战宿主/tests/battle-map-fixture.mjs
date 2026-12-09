// Small GIS fixture for viewport queries of packed administrative polygons.
export function fixtureMap(groups,requests=[]){
 const map=new Map();
 const radius=6378137,rad=Math.PI/180;
 for(const [group,features] of Object.entries(groups)){
  const [country,level]=group.split("-");
  map.set(group,features.map(({geometry,properties})=>{
   const polygons=(geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates).map(polygon=>polygon.map(ring=>
    Float64Array.from(ring.flatMap(([lon,lat])=>[radius*lon*rad,radius*Math.asinh(Math.tan(lat*rad))]))));
   const bounds=[Infinity,Infinity,-Infinity,-Infinity];
   for(const polygon of polygons)for(const ring of polygon)for(let j=0;j<ring.length;j+=2){
    bounds[0]=Math.min(bounds[0],ring[j]);bounds[1]=Math.min(bounds[1],ring[j+1]);
    bounds[2]=Math.max(bounds[2],ring[j]);bounds[3]=Math.max(bounds[3],ring[j+1]);
   }
   return {country,level:+level,name:properties?.name,bounds,polygons};
  }));
 }
 return {
  async queryAreas({country,level,bounds:[west,south,east,north]},options){
   if(options.packed!==true)throw Error('Expected a packed geometry request');
   const group=country+'-'+level;
   requests.push('areas '+group);
   return (map.get(group)??[]).filter(({bounds:b})=>b[0]<=east&&b[2]>=west&&b[1]<=north&&b[3]>=south);
  }
 };
}
