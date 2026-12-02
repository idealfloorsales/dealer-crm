/* Proximity ordering uses straight-line distances; navigation remains in 2GIS. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.DealerRouteCore=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 function point(value){
  if(!value||value.latitude==null||value.longitude==null)return null;
  if(!['number','string'].includes(typeof value.latitude)||!['number','string'].includes(typeof value.longitude))return null;
  if(String(value.latitude).trim()===''||String(value.longitude).trim()==='')return null;
  const latitude=Number(value.latitude),longitude=Number(value.longitude);
  if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180||(latitude===0&&longitude===0))return null;
  return {latitude,longitude};
 }
 function distance(a,b){
  a=point(a);b=point(b);if(!a||!b)return null;
  const rad=Math.PI/180,lat=(b.latitude-a.latitude)*rad,lng=(b.longitude-a.longitude)*rad;
  const h=Math.sin(lat/2)**2+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin(lng/2)**2;
  return 6371*2*Math.asin(Math.sqrt(Math.max(0,Math.min(1,h))));
 }
 function order(dealers,{startId,origin}={}){
  const remaining=dealers.filter(point),missing=dealers.filter(d=>!point(d)),result=[];
  let current=point(origin);
  if(!current&&remaining.length){
   let index=remaining.findIndex(d=>String(d.id)===String(startId));if(index<0)index=0;
   current=remaining.splice(index,1)[0];result.push(current);
  }
  while(remaining.length){
   let best=0,bestDistance=Infinity;
   remaining.forEach((dealer,index)=>{const km=distance(current,dealer);if(km<bestDistance){best=index;bestDistance=km;}});
   current=remaining.splice(best,1)[0];result.push(current);
  }
  return result.concat(missing);
 }
 return {point,distance,order};
});
