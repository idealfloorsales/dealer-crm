'use strict';
const {validMonth}=require('./sales-changes');
function readPeriod(query,currentMonth){
    const {month,months,fromMonth,toMonth}=query;
    const bad=()=>{throw Object.assign(Error('Некорректный период продаж'),{status:400});};
    if(month!==undefined&&!validMonth(month)||months!==undefined&&(typeof months!=='string'||!/^\d{1,2}$/.test(months)))bad();
    if(fromMonth!==undefined||toMonth!==undefined){
        if(!validMonth(fromMonth)||!validMonth(toMonth)||month!==undefined||months!==undefined||fromMonth>toMonth)bad();
        const serial=m=>Number(m.slice(0,4))*12+Number(m.slice(5));
        if(serial(toMonth)-serial(fromMonth)>=24)bad();
        return {month:{$gte:fromMonth,$lte:toMonth}};
    }
    if(month)return {month};
    if(months){
        const count=Math.max(1,Math.min(24,Number(months)||6)),start=new Date(currentMonth+'-01T00:00:00Z');
        start.setUTCMonth(start.getUTCMonth()-(count-1));
        return {month:{$gte:start.toISOString().slice(0,7)}};
    }
    return {};
}
module.exports={readPeriod};
