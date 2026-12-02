'use strict';
const months=['2026-06','2026-07','2026-08','2026-09','2026-10','2026-11'];
function fixture(){
    const dealers=[],rows=[];let n=0;
    function add(name,previous,recent,city='Астана'){
        const id=(++n).toString(16).padStart(24,'0');
        dealers.push({id,name,city,region_sector:'Центр',responsible:'Тестовый менеджер',dealer_id:'IF'+n,status:'active',visits:[],products:[]});
        if(previous!==null)for(const [i,month] of months.entries())rows.push({dealerId:id,month,fact:i<3?previous:recent});
        return id;
    }
    for(let i=1;i<=4;i++)add('Критический '+i,100,50);
    for(let i=1;i<=3;i++)add('Снижение '+i,100,70);
    for(let i=1;i<=10;i++)add('Рост '+i,100,150,'Алматы');
    for(let i=1;i<=3;i++)add('Стабильный '+i,100,100,'Алматы');
    for(let i=1;i<=2;i++)add('Наблюдение '+i,100,85,'Алматы');
    add('Нулевая база',0,0);
    add('Возвраты в базе',-10,20);
    const sparse=add('Мало истории',null,null);rows.push({dealerId:sparse,month:'2026-11',fact:10});
    add('Нет истории',null,null);
    const archived=add('Архивный',100,0);dealers.find(d=>d.id===archived).status='archive';
    const potential=add('Потенциальный',100,0);dealers.find(d=>d.id===potential).status='potential';
    return {dealers,rows};
}
module.exports={fixture,months};
