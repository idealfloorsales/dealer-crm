'use strict';
// Local process coordination: a reserved backup drains the current visual
// batch, then has priority. Neither operation cancels or deletes CRM data.
function createHeavyGate(){
    let visual=false,backup=null;
    function tryVisual(){
        if(visual||backup)return null;
        visual=true;
        let released=false;
        return ()=>{
            if(released)return;
            released=true;visual=false;
            backup?.wake();
        };
    }
    function reserveBackup(){
        if(backup)return null;
        let wake;
        const drained=new Promise(resolve=>wake=resolve);
        const ticket={wake,released:false};
        backup=ticket;
        if(!visual)wake();
        return {
            async wait(timeoutMs=125000){
                if(ticket.released)throw Error('BACKUP_BUSY');
                let timer;
                try{
                    await Promise.race([drained,new Promise((_,reject)=>{
                        timer=setTimeout(()=>reject(Error('BACKUP_VISUAL_WAIT')),timeoutMs);
                    })]);
                    if(ticket.released)throw Error('BACKUP_BUSY');
                }finally{clearTimeout(timer);}
            },
            release(){
                if(ticket.released)return;
                ticket.released=true;
                if(backup===ticket)backup=null;
                wake();
            }
        };
    }
    return {tryVisual,reserveBackup,status:()=>({visual,backup:Boolean(backup)})};
}
module.exports={createHeavyGate,heavyGate:createHeavyGate()};
