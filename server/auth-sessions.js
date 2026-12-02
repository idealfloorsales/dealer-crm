'use strict';
// Missing version is the pre-migration generation, 0. Existing logins keep
// working until a password change, block or explicit administrator revocation.
function sessionVersion(value){
    return value==null?0:Number.isSafeInteger(value)&&value>=0?value:null;
}
function sessionMatches(user,claims){
    if(!user||!claims||user.isBlocked)return false;
    const actual=sessionVersion(user.sessionVersion),issued=sessionVersion(claims.sv);
    return actual!==null&&issued!==null&&actual===issued;
}
function validLogin(username,password){
    // Preserve old passwords (including passwords longer than bcrypt's
    // effective 72 bytes) at login; apply the stronger policy to new ones.
    return typeof username==='string'&&username.trim().length>0&&username.length<=160&&
        typeof password==='string'&&password.length>0&&Buffer.byteLength(password,'utf8')<=4096;
}
function validNewPassword(value){
    return typeof value==='string'&&[...value].length>=12&&value.trim().length>0&&Buffer.byteLength(value,'utf8')<=72;
}
function installSessionRevocation({app,User,requireAdmin}){
    app.post('/api/admin/users/:id/revoke-sessions',requireAdmin,async(req,res)=>{
        const id=req.params.id;
        if(typeof id!=='string'||!/^[a-f0-9]{24}$/i.test(id))return res.status(400).json({error:'Некорректный сотрудник'});
        try{
            const changed=await User.updateOne({_id:id},{$inc:{sessionVersion:1}});
            if(!changed.matchedCount)return res.status(404).json({error:'Сотрудник не найден'});
            return res.json({ok:true,self:String(req.user.id)===id});
        }catch(error){
            console.warn('CRM session revocation failed',error.name);
            return res.status(503).json({error:'Не удалось завершить сессии. Повторите позже.'});
        }
    });
}
module.exports={sessionVersion,sessionMatches,validLogin,validNewPassword,installSessionRevocation};
