'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../../public');
function fixture(){
 const source=fs.readFileSync(path.join(root,'script.js'),'utf8');
 const functions=source.slice(source.indexOf('    let dealerRouteToolsBound'),source.indexOf('    function applyDealerAvatar'));
 if(!functions||!functions.includes('function openDealerRouteIn2Gis'))throw new Error('Production route extraction failed');
 const dealers=Array.from({length:14},(_,i)=>({id:'route-'+i,name:'Дилер '+i,city:'Астана',address:'Длинное название улицы и номер дома '+i,...(i%4===0?{}:{latitude:51+i*.001,longitude:71+(14-i)*.002})}));
 dealers[1].name='<img src=x onerror=alert(1)> & Тест';
 return `(()=>{
 let allDealers=${JSON.stringify(dealers)},dealerRouteIds=allDealers.map(d=>d.id);
 const isWorkingDealer=()=>true,normalizeDisplayValue=v=>v||'';
 const safeText = (text) => (text || '').toString().replace(/</g, "&lt;").replace(/>/g, "&gt;");
 const safeAttr = (text) => (text || '').toString().replace(/"/g, '&quot;');
 const dealerRouteBar=null,dealerRouteModalEl=document.getElementById('dealer-route-modal'),dealerRouteList=document.getElementById('dealer-route-list'),dealerRouteOpen=document.getElementById('dealer-route-open');
 window.showToast=()=>{};
 ${functions}
 bindDealerRouteTools();bindDealerRouteTools();
 document.getElementById('dealer-route-clear-modal').onclick=clearDealerRouteSelection;
 dealerRouteOpen.onclick=openDealerRouteIn2Gis;
 window.routeFixture={ids:()=>dealerRouteIds.slice(),reset:()=>{changeDealerRoute();dealerRouteIds=allDealers.map(d=>d.id);renderDealerRouteModal();},render:renderDealerRouteModal};
 renderDealerRouteModal();new bootstrap.Modal(dealerRouteModalEl).show();
 })();`;
}
function html(){
 let text=fs.readFileSync(path.join(root,'index.html'),'utf8');
 text=text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
 return text.replace('</head>','<link rel="stylesheet" href="/ui-motion.css"></head>').replace('</body>','<script src="/fixture-bootstrap.js"></script><script src="/dealer-route-core.js"></script><script src="/fixture-route.js"></script></body>');
}
module.exports={fixture,html,root};
