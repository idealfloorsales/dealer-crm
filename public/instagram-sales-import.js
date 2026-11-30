'use strict';
(function () {
    function parse(text) {
        const lines=String(text).replace(/^\uFEFF/,'').trim().split(/\r?\n/);
        if(lines.shift()?.trim()!=='Дата;Дилер;Артикул;м²') throw Error('Используйте заголовки из шаблона CSV.');
        const rows=lines.filter(line=>line.trim()).map(line=>line.split(';').map(cell=>{
            const value=cell.trim();
            return /^"[^"\r\n]*"$/.test(value) ? value.slice(1,-1) : value;
        }));
        if(!rows.length || rows.length>10000) throw Error('В файле должно быть от 1 до 10 000 строк.');
        const keys=new Set();
        rows.forEach((row,index)=>{
            const [day,dealer,sku,quantity]=row;
            const validDate=/^20\d\d-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day;
            if(row.length!==4 || !validDate || !dealer || !sku || !/^-?\d+(?:[.,]\d+)?$/.test(quantity) || !Number.isFinite(Number(quantity.replace(',','.')))) throw Error('Проверьте дату, дилера, артикул и м² в строке '+(index+2)+'.');
            const key=[day,dealer.toUpperCase(),sku.toUpperCase()].join('/');
            if(keys.has(key)) throw Error('Повтор продажи в строке '+(index+2)+'. Оставьте один итог по дате, дилеру и артикулу.');
            keys.add(key);
        });
        return rows;
    }
    if(typeof module!=='undefined' && module.exports) {module.exports={parse};return;}
    function bind(onImported) {
        const el=key=>document.getElementById('ig-'+key);
        const dialog=el('import-dialog');
        let rows=[],busy=false,selection=0;
        el('import-box').onclick=()=>dialog.showModal();
        for(const key of ['import-close','import-cancel']) el(key).onclick=()=>{if(!busy) dialog.close();};
        dialog.addEventListener('cancel',event=>{if(busy) event.preventDefault();});
        el('template').onclick=()=>{
            const url=URL.createObjectURL(new Blob(['\uFEFFДата;Дилер;Артикул;м²\r\n'],{type:'text/csv;charset=utf-8'}));
            const link=document.createElement('a');link.href=url;link.download='Продажи-по-артикулам.csv';link.click();
            setTimeout(()=>URL.revokeObjectURL(url),1000);
        };
        el('file').onchange=async()=>{
            const run=++selection;
            rows=[];el('import').disabled=true;el('preview').hidden=true;el('import-status').textContent='';
            const file=el('file').files[0];
            el('file-name').textContent=file?.name || 'Выбрать файл';
            if(!file) return;
            try {
                if(file.size>10*1024*1024) throw Error('Размер файла должен быть до 10 МБ.');
                const parsed=parse(await file.text());
                if(run!==selection) return;
                rows=parsed;
                el('preview-title').textContent='Строк к загрузке · '+rows.length;
                el('preview-rows').replaceChildren(...rows.slice(0,3).map(row=>{
                    const tr=document.createElement('tr');
                    for(const value of row) {const td=document.createElement('td');td.textContent=value;tr.append(td);}
                    return tr;
                }));
                el('preview').hidden=false;el('import').disabled=false;
                el('file-hint').textContent='Файл проверен · '+rows.length+' строк';
            } catch(error) {if(run===selection) el('import-status').textContent=error.message;}
        };
        el('import').onclick=async()=>{
            if(!rows.length || busy) return;
            busy=true;el('import').disabled=true;el('file').disabled=true;el('import-status').textContent='Загружаем продажи…';
            try {
                const response=await fetch('/api/instagram/report/daily-sales',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rows})});
                const result=await response.json();
                if(!response.ok) throw Error(result.error || 'Не удалось загрузить продажи.');
                el('import-status').textContent='Сохранено строк · '+result.count;
                rows=[];el('file').value='';await onImported(true);
            } catch(error) {el('import-status').textContent=error.message;}
            finally {busy=false;el('file').disabled=false;el('import').disabled=!rows.length;}
        };
    }
    window.InstagramSalesImport={bind};
})();
