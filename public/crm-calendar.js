/* Business dates use Kazakhstan time, independent of browser/server timezone. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.CRMCalendar=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const format=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Almaty',year:'numeric',month:'2-digit',day:'2-digit'});
 function day(value=new Date()){
  if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value))return value;
  const date=new Date(value);if(!Number.isFinite(+date))return '';
  const parts=Object.fromEntries(format.formatToParts(date).map(p=>[p.type,p.value]));return parts.year+'-'+parts.month+'-'+parts.day;
 }
 function month(value=new Date()){return day(value).slice(0,7);}
 function offsetMonth(value,offset){
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(value))return '';
  const date=new Date(value+'-01T12:00:00Z');date.setUTCMonth(date.getUTCMonth()+offset);return date.toISOString().slice(0,7);
 }
 return{day,month,offsetMonth};
});
