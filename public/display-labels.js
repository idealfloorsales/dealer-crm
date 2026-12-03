(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.CRMDisplay=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
    'use strict';
    const responsibleNames={regional_astana:'Астана',regional_regions:'Регионы',office:'Офис'};
    const scopeNames={all:'Вся компания',astana:'Только Астана',regions:'Только регионы'};
    const label=(names,value,empty)=>{const key=String(value??'').trim();return Object.hasOwn(names,key)?names[key]:key||empty;};
    return Object.freeze({
        responsible:value=>label(responsibleNames,value,'Ответственный не указан'),
        scope:value=>label(scopeNames,value,'Вся компания')
    });
});
