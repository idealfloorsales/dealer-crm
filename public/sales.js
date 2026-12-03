document.addEventListener('DOMContentLoaded', () => {
    
    const API_DEALERS = '/api/dealers';
    const API_SALES = '/api/sales';
    const API_SECTORS = '/api/sectors';
    
    // Элементы
    const monthPicker = document.getElementById('month-picker');
    const container = document.getElementById('sales-container');
    const summaryList = document.getElementById('summary-list');
    const saveBtn = document.getElementById('save-btn');
    const printBtn = document.getElementById('print-btn');
    const summaryCol = document.getElementById('summary-col');
    const lastUpdateInfo = document.getElementById('last-update-info');
    const searchInput = document.getElementById('sales-search');
    const areaFilter = document.getElementById('sales-area-filter');
    const collapseBtn = document.getElementById('collapse-groups-btn');
    const monthPrevBtn = document.getElementById('month-prev');
    const monthNextBtn = document.getElementById('month-next');
    const monthCurrentBtn = document.getElementById('month-current');
    const noResults = document.getElementById('sales-no-results');
    const customModalEl = document.getElementById('sales-custom-modal');
    const customNameInput = document.getElementById('custom-sale-name');
    const customGroupLabel = document.getElementById('custom-sale-group-label');
    const customSaveBtn = document.getElementById('custom-sale-save');
    const performanceCards = document.getElementById('sales-performance-cards');
    const salesIntelligenceKpis = document.getElementById('sales-intelligence-kpis');
    const salesIntelligenceRegions = document.getElementById('sales-intelligence-regions');
    const salesIntelligenceList = document.getElementById('sales-intelligence-list');
    const salesIntelligenceRefresh = document.getElementById('sales-intelligence-refresh');
    const printReport = document.getElementById('sales-print-report');
    const printPeriod = document.getElementById('print-period');
    const printGenerated = document.getElementById('print-generated');
    const printOverview = document.getElementById('print-overview');
    const printSalesBody = document.getElementById('print-sales-body');
    const customModal = customModalEl ? new bootstrap.Modal(customModalEl) : null;
    
    // Табы
    const tabInputBtn = document.getElementById('tab-input-btn');
    const tabSummaryBtn = document.getElementById('tab-summary-btn');
    const colInput = document.getElementById('sales-container-col');
    const colSummary = document.getElementById('summary-col');

    const now = new Date();
    monthPicker.value = salesIntelligenceToday().month;

    // КОНФИГУРАЦИЯ ГРУПП
    let groupsConfig = [
        { key: 'vip', title: 'Индивидуальные планы', isSystem: true, type: 'vip' }
    ];

    let allDealers = [];
    let currentSales = [];
    let salesBaseline = [];
    let saveConflict = false;
    let allSectors = [];
    let canEditFact = false;
    let canEditPlan = false;
    let isDirty = false;
    let loadedMonth = '';
    let loadRequest = 0;
    let isLoading = false;
    let pendingCustomGroup = '';
    let groupsCollapsed = false;
    let currentScope = 'all';
    let autoSaveTimer = null;
    let autoSaveInFlight = false;
    let autoSaveQueued = false;
    let autoSaveRevision = 0;
    let salesIntelligenceRows = [];
    let salesIntelligenceLoaded = false;
    let salesIntelligenceDirty = false;
    let salesIntelligencePromise = null;
    let salesIntelligenceTimer = null;
    let salesIntelligencePeriod = '';
    let salesIntelligencePendingPeriod = '';
    let salesIntelligenceRequest = 0;
    let salesIntelligenceAbort = null;
    let salesRadarFilter = 'all';
    let salesRadarQuery = '';
    let salesRadarRegion = '';
    let salesRadarReport = null;
    
    // Загрузка настроек видимости планов
    let planVisibility = CRMUI.readStoredJSON('sales_plan_config', {}, value => value !== null && typeof value === 'object' && !Array.isArray(value));


    function salesMonthOffset(month, offset) {
        const parts=String(month||'').split('-').map(Number);
        if(parts.length!==2||!parts[0]||!parts[1])return '';
        const date=new Date(Date.UTC(parts[0],parts[1]-1+offset,1));
        return date.getUTCFullYear()+'-'+String(date.getUTCMonth()+1).padStart(2,'0');
    }

    function salesIntelligenceToday() {
        const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Almaty',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(part=>[part.type,part.value]));
        return {month:parts.year+'-'+parts.month,day:Number(parts.day)||1};
    }

    function loadSalesIntelligence(force) {
        if(!salesIntelligenceKpis||!salesIntelligenceList)return Promise.resolve();
        if(window.CRMAuth&&!CRMAuth.can('can_view_sales')) {
            document.getElementById('sales-intelligence')?.setAttribute('hidden','');
            return Promise.resolve();
        }
        const current=salesIntelligenceToday();
        if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(monthPicker.value))return Promise.resolve();
        const range=CRMSalesRadar.period(monthPicker.value,current.month),key=range.from+':'+range.to;
        if(salesIntelligencePromise&&salesIntelligencePendingPeriod===key&&!force)return salesIntelligencePromise;
        if(salesIntelligenceLoaded&&salesIntelligencePeriod===key&&!force&&!salesIntelligenceDirty){
            renderSalesIntelligence(salesIntelligenceRows);return Promise.resolve();
        }
        const request=++salesIntelligenceRequest;
        salesIntelligenceAbort?.abort();salesIntelligenceAbort=new AbortController();
        salesIntelligencePendingPeriod=key;salesIntelligenceLoaded=false;salesIntelligenceDirty=false;
        salesRadarReport=null;
        const periodNode=document.getElementById('sales-radar-period');if(periodNode)periodNode.textContent='Загружаем историю для выбранного периода…';
        document.getElementById('sales-radar-method')?.remove();
        salesIntelligenceKpis.innerHTML='<div class="sales-intelligence-empty"><span class="spinner-border spinner-border-sm me-2"></span>Сверяем продажи по периодам…</div>';
        salesIntelligenceRegions.innerHTML='';salesIntelligenceList.innerHTML='';
        const results=document.getElementById('sales-radar-results');if(results)results.textContent='Загрузка анализа…';
        salesIntelligencePromise=fetch(API_SALES+'?'+new URLSearchParams({fromMonth:range.from,toMonth:range.to,context:'sales'}),{signal:salesIntelligenceAbort.signal})
            .then(response=>{if(!response.ok)throw new Error('Не удалось получить историю продаж');return response.json();})
            .then(rows=>{
                if(request!==salesIntelligenceRequest)return;
                if(!Array.isArray(rows))throw new Error('Сервер вернул неверный формат продаж');
                salesIntelligenceRows=rows;salesIntelligencePeriod=key;salesIntelligenceLoaded=true;
                renderSalesIntelligence(rows);
                if(salesIntelligenceDirty)scheduleSalesIntelligenceRefresh();
            })
            .catch(error=>{
                if(request!==salesIntelligenceRequest||error.name==='AbortError')return;
                salesIntelligenceLoaded=false;
                salesIntelligenceKpis.innerHTML='<div class="sales-intelligence-empty"><i class="bi bi-exclamation-circle me-2"></i>'+escapeHtml(error.message||'Не удалось рассчитать аналитику')+'</div>';
                salesIntelligenceRegions.innerHTML='';salesIntelligenceList.innerHTML='';
                if(results)results.textContent='Анализ не загружен. Нажмите «Обновить анализ».';
            })
            .finally(()=>{if(request===salesIntelligenceRequest)salesIntelligencePromise=null;});
        return salesIntelligencePromise;
    }

    function salesRadarIsActive() {
        return Boolean(document.getElementById('sales-radar-pane')?.classList.contains('active'));
    }

    function scheduleSalesIntelligenceRefresh() {
        salesIntelligenceDirty=true;
        if(!salesIntelligenceLoaded||!salesRadarIsActive())return;
        if(salesIntelligenceTimer)clearTimeout(salesIntelligenceTimer);
        salesIntelligenceTimer=setTimeout(()=>{salesIntelligenceTimer=null;loadSalesIntelligence(true);},1800);
    }

    function renderSalesIntelligence(rows) {
        if(!salesIntelligenceKpis||!salesIntelligenceList)return;
        const current=salesIntelligenceToday();
        salesRadarReport=CRMSalesRadar.analyze(allDealers,rows,{month:monthPicker.value||current.month,currentMonth:current.month,day:current.day});
        renderSalesRadarView();
    }

    function renderSalesRadarView() {
        const report=salesRadarReport;if(!report)return;
        const titles=CRMSalesRadar.filters;
        if(!Object.hasOwn(titles,salesRadarFilter))salesRadarFilter='all';
        const cards=[['all',''],['compared',''],['decline','is-critical'],['critical','is-critical'],['growth','is-growth'],['unavailable','']];
        salesIntelligenceKpis.innerHTML=cards.map(([key,tone])=>'<button type="button" class="sales-intelligence-kpi '+tone+'" data-radar-filter="'+key+'" aria-controls="sales-intelligence-list" aria-pressed="'+(salesRadarFilter===key&&!salesRadarRegion)+'"><span>'+titles[key]+'</span><strong>'+report.counts[key]+'</strong><small>'+(key==='decline'?'Включая критическое снижение':key==='unavailable'?'История, нулевая или отрицательная база':'Показать список')+'</small></button>').join('');
        const p=report.period;
        const monthLabel=m=>new Intl.DateTimeFormat('ru-RU',{timeZone:'UTC',month:'long',year:'numeric'}).format(new Date(m+'-01T12:00:00Z'));
        const range=keys=>monthLabel(keys[0])+' — '+monthLabel(keys.at(-1));
        const periodNode=document.getElementById('sales-radar-period');
        if(periodNode)periodNode.textContent=(p.future?'Выбран будущий месяц. Анализ доступен по последним завершённым периодам. ':'')+'Сравнение: '+range(p.recent)+' против '+range(p.previous)+'. Вся рабочая сеть: '+report.counts.all+'; в сравнении: '+report.counts.compared+'; без сравнения: '+report.counts.unavailable+'. Потенциальные и архивные дилеры не включены.';
        salesIntelligenceRegions.innerHTML=report.regions.map(r=>'<button type="button" class="sales-intelligence-region" data-radar-region="'+escapeHtml(r.key)+'" aria-controls="sales-intelligence-list" aria-pressed="'+(salesRadarRegion===r.key)+'"><strong><i class="bi bi-geo-alt me-1"></i>'+escapeHtml(r.label)+': '+r.count+' с падением от 20%</strong><span>Показать этих дилеров. Общий сигнал территории не доказывает единую причину.</span></button>').join('');
        const base=CRMSalesRadar.select(report,salesRadarFilter,'',salesRadarRegion),visible=CRMSalesRadar.select(report,salesRadarFilter,salesRadarQuery,salesRadarRegion);
        const results=document.getElementById('sales-radar-results'),region=report.regions.find(r=>r.key===salesRadarRegion);
        if(results)results.textContent=(region?region.label+' — ':titles[salesRadarFilter]+' — ')+'показано '+visible.length+' из '+base.length;
        const picker=document.getElementById('sales-radar-filter');if(picker)picker.value=salesRadarFilter;
        const area=value=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(value);
        const canMakeTask=Boolean(window.CRMAuth?.can('can_manage_visits')&&window.CRMAuth?.can('can_view_dealers')&&window.CRMAuth?.user?.role!=='guest');
        salesIntelligenceList.innerHTML=visible.map(item=>{
            const dealer=item.dealer;
            const label=!item.comparable?'Без сравнения':item.severity>=3?'Критично':item.severity===2?'Падение':item.growth?'Рост':item.severity===1?'Наблюдение':'Без значимых изменений';
            const tone=!item.comparable||item.severity===1?'is-watch':item.growth?'is-growth':item.severity===0?'is-stable':'';
            const preliminary=item.comparable&&(item.recentCoverage<3||item.previousCoverage<3);
            const link='dealer.html?id='+encodeURIComponent(item.id);
            const actions=item.actions.map((action,index)=>(index+1)+'. '+escapeHtml(action)).join('<br>');
            const detail=(item.reason?'<p class="sales-intelligence-reason">'+escapeHtml(item.reason)+'</p>':'')+
                (item.clues.length?'<div class="sales-intelligence-clues">'+item.clues.map(clue=>'<span>'+escapeHtml(clue)+'</span>').join('')+'</div>':'')+
                '<details class="sales-radar-details"><summary>Факты и план действий</summary><div class="sales-intelligence-meta">'+actions+'</div>'+
                (canMakeTask?'<button type="button" class="sales-intelligence-action" data-radar-task="'+escapeHtml(item.id)+'" data-radar-title="'+escapeHtml(item.actions.slice(0,2).join(' ').slice(0,500))+'"><i class="bi bi-check2-square"></i> Создать задачу</button>':'')+'</details>';
            return '<article class="sales-intelligence-dealer '+(item.severity>=3?'is-critical':'')+'" data-radar-dealer="'+escapeHtml(item.id)+'"><div class="sales-intelligence-dealer-main">'+
                '<div class="sales-intelligence-dealer-title"><a href="'+link+'">'+escapeHtml(dealer.name||'Дилер')+'</a><span class="sales-intelligence-badge '+tone+'">'+label+'</span>'+(preliminary?'<span class="sales-intelligence-badge is-watch">Предварительно</span>':'')+'</div>'+
                '<div class="sales-intelligence-meta">'+escapeHtml([dealer.city,dealer.region_sector,dealer.responsible?CRMDisplay.responsible(dealer.responsible):''].filter(Boolean).join(' · '))+'</div>'+
                '<div class="sales-intelligence-stats"><span>Последние 3 мес.: '+(item.recentCoverage?area(item.recentTotal)+' м²':'нет записей')+'</span><span>Предыдущие 3 мес.: '+(item.previousCoverage?area(item.previousTotal)+' м²':'нет записей')+'</span><span>Динамика: '+CRMSalesRadar.percent(item.change)+'</span><span>Записи: '+item.recentCoverage+'/3 и '+item.previousCoverage+'/3 мес.</span>'+(item.yearChange!==null?'<span>К тому же периоду год назад: '+CRMSalesRadar.percent(item.yearChange)+'</span>':'')+'</div>'+detail+'</div>'+
                '<div class="sales-intelligence-task-actions"><a class="sales-intelligence-action" href="'+link+'">Открыть дилера</a></div></article>';
        }).join('')||'<div class="sales-intelligence-empty">'+(report.counts.all?'Нет дилеров по выбранным условиям. Сбросьте поиск или выберите другую карточку.':'Рабочих дилеров в доступной сети нет.')+'</div>';
        if(periodNode){
            const note=document.createElement('details');note.className='sales-intelligence-note sales-radar-method';
            note.innerHTML='<summary>Как считаются показатели</summary><p>Отсутствие строки продаж трактуется как 0, как в сводке. Для процента нужно хотя бы 2 месяца с записями в каждом периоде и положительная база. При покрытии 2/3 результат предварительный. Каждый рабочий дилер есть в общем списке; причина отсутствия процента указана в его карточке.</p><p>«Критическое от 40%» входит в «Снижение от 20%». Это пересекающиеся выборки, их нельзя складывать. Текущий темп — отдельный предварительный сигнал; причина снижения требует проверки у дилера.</p>';
            document.getElementById('sales-radar-method')?.remove();note.id='sales-radar-method';salesIntelligenceList.after(note);
        }
    }

    function setSalesRadarFilter(key,{region='',clearSearch=false,focus=false}={}) {
        if(!Object.hasOwn(CRMSalesRadar.filters,key))return;
        salesRadarFilter=key;salesRadarRegion=region;
        if(clearSearch){salesRadarQuery='';const input=document.getElementById('sales-radar-search');if(input)input.value='';}
        renderSalesRadarView();
        if(focus)salesIntelligenceKpis.querySelector('[data-radar-filter="'+key+'"]')?.focus({preventScroll:true});
    }

    async function init() {
        try {
            if (window.CRMAuth && CRMAuth.ready) await CRMAuth.ready;
            canEditFact = window.CRMAuth ? CRMAuth.can('can_edit_sales_fact') : false;
            canEditPlan = window.CRMAuth ? CRMAuth.can('can_edit_sales_plan') : false;
            currentScope = 'all';

            if (saveBtn && !canEditFact && !canEditPlan) {
                setSaveButtonState('readonly');
            } else {
                setSaveButtonState('saved');
            }
        } catch (e) { console.error(e); }

        await loadSectors();
        if(salesIntelligenceRefresh)salesIntelligenceRefresh.addEventListener('click',()=>loadSalesIntelligence(true));
        salesIntelligenceKpis?.addEventListener('click',event=>{
            const button=event.target.closest('[data-radar-filter]');if(button)setSalesRadarFilter(button.dataset.radarFilter,{clearSearch:true,focus:true});
        });
        salesIntelligenceRegions?.addEventListener('click',event=>{
            const button=event.target.closest('[data-radar-region]');if(button)setSalesRadarFilter('decline',{region:button.dataset.radarRegion,clearSearch:true});
        });
        document.getElementById('sales-radar-search')?.addEventListener('input',event=>{salesRadarQuery=event.target.value;renderSalesRadarView();});
        document.getElementById('sales-radar-filter')?.addEventListener('change',event=>setSalesRadarFilter(event.target.value));
        document.getElementById('sales-radar-reset')?.addEventListener('click',()=>setSalesRadarFilter('all',{clearSearch:true}));
        document.querySelectorAll('[data-sales-module-tab]').forEach(tab=>tab.addEventListener('shown.bs.tab',event=>{
            if(event.target?.getAttribute('data-bs-target')==='#sales-radar-pane')loadSalesIntelligence(false);
        }));
        loadData();
        setupMobileTabs();
    }

    async function loadSectors() {
        try {
            const res = await fetch(API_SECTORS);
            if (res.ok) {
                allSectors = await res.json();
                
                // АСТАНА
                const astanaSectors = allSectors.filter(s => s.type === 'astana');
                astanaSectors.forEach(s => {
                    const key = 'astana_' + s.name.replace(/\s+/g, '_').toLowerCase();
                    if (!groupsConfig.find(g => g.key === key)) {
                        groupsConfig.push({ key: key, title: `Астана — ${s.name}`, sectorName: s.name, type: 'astana' });
                    }
                });
                if (!groupsConfig.find(g => g.key === 'regional_astana')) {
                    groupsConfig.push({ key: 'regional_astana', title: 'Астана — без сектора', isSystem: true, type: 'astana' });
                }

                // РЕГИОНЫ
                const regionSectors = allSectors.filter(s => s.type === 'region');
                regionSectors.forEach(s => {
                    const key = 'sector_' + s.name.replace(/\s+/g, '_').toLowerCase();
                    if (!groupsConfig.find(g => g.key === key)) {
                        groupsConfig.push({ key: key, title: `Регион ${s.name}`, sectorName: s.name, type: 'region' });
                    }
                });

                groupsConfig.push({ key: 'regional_regions', title: 'Регионы (Без сектора)', isSystem: true, type: 'region' });
                groupsConfig.push({ key: 'other', title: 'Без ответственного / Прочие', isSystem: true });
            }
        } catch (e) { console.error("Ошибка секторов", e); }
    }

    function setupMobileTabs() {
        if(!tabInputBtn || !tabSummaryBtn) return;
        const showInput = () => {
            tabInputBtn.classList.add('active');
            tabSummaryBtn.classList.remove('active');
            colInput.classList.remove('mobile-hidden');
            colSummary.classList.add('mobile-hidden');
        };
        const showSummary = () => {
            tabSummaryBtn.classList.add('active');
            tabInputBtn.classList.remove('active');
            colSummary.classList.remove('mobile-hidden');
            colInput.classList.add('mobile-hidden');
        };
        tabInputBtn.onclick = showInput;
        tabSummaryBtn.onclick = showSummary;
    }

    function setSaveButtonState(state) {
        if (!saveBtn) return;

        if (!canEditFact && !canEditPlan) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = '<i class="bi bi-lock"></i><span>Только чтение</span>';
            return;
        }

        saveBtn.disabled = state === 'saving';

        if (state === 'saving') {
            saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm"></span><span>Сохраняем…</span>';
        } else if (state === 'dirty') {
            saveBtn.innerHTML = '<i class="bi bi-cloud-arrow-up"></i><span>Есть изменения</span>';
        } else if (state === 'error') {
            saveBtn.innerHTML = '<i class="bi bi-exclamation-triangle"></i><span>Сохранить снова</span>';
        } else {
            saveBtn.innerHTML = '<i class="bi bi-cloud-check"></i><span>Сохранено</span>';
        }
    }

    function setAutoSaveInfo(state) {
        if (!lastUpdateInfo) return;
        lastUpdateInfo.classList.toggle('is-dirty', state === 'dirty' || state === 'error');

        if (state === 'saving') {
            lastUpdateInfo.innerHTML = '<i class="bi bi-arrow-repeat me-1"></i>Автосохранение…';
        } else if (state === 'dirty') {
            lastUpdateInfo.innerHTML = '<i class="bi bi-circle-fill"></i> Изменения сохранятся автоматически';
        } else if (state === 'error') {
            lastUpdateInfo.innerHTML = '<i class="bi bi-exclamation-triangle me-1"></i>Не удалось сохранить. Изменения остаются на странице';
        } else {
            const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
            lastUpdateInfo.innerHTML = '<i class="bi bi-cloud-check me-1"></i>Сохранено автоматически · ' + time;
        }
    }

    function cancelScheduledAutoSave() {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
    }

    function scheduleAutoSave(delay = 900) {
        if ((!canEditFact && !canEditPlan) || saveConflict) return;
        cancelScheduledAutoSave();
        autoSaveTimer = setTimeout(() => {
            autoSaveTimer = null;
            persistSales(false);
        }, delay);
    }

    function markDirty() {
        if (!canEditFact && !canEditPlan) return;
        isDirty = true;
        autoSaveRevision += 1;
        setSaveButtonState(saveConflict ? 'error' : 'dirty');
        if (!saveConflict) setAutoSaveInfo('dirty');
        scheduleAutoSave();
    }

    function clearDirty() {
        isDirty = false;
        if (lastUpdateInfo) lastUpdateInfo.classList.remove('is-dirty');
    }

    function canLeaveCurrentMonth() {
        if (autoSaveInFlight) {
            window.showToast?.('Дождитесь сохранения продаж перед сменой месяца', 'warning');
            return false;
        }
        return !isDirty || confirm('Есть несохранённые изменения. Перейти к другому месяцу без сохранения?');
    }

    function shiftMonth(delta) {
        if (!canLeaveCurrentMonth()) return;
        const [year, month] = monthPicker.value.split('-').map(Number);
        const d = new Date(year, month - 1 + delta, 1);
        monthPicker.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        cancelScheduledAutoSave();
        isDirty = false;
        loadData();
    }

    function goToCurrentMonth() {
        if (!canLeaveCurrentMonth()) return;
        monthPicker.value = salesIntelligenceToday().month;
        cancelScheduledAutoSave();
        isDirty = false;
        loadData();
    }

    async function loadData() {
        const request = ++loadRequest;
        const month = monthPicker.value;
        isLoading = true;
        cancelScheduledAutoSave();
        if (saveBtn) saveBtn.disabled = true;
        if (printBtn) printBtn.disabled = true;
        if (summaryList) summaryList.innerHTML = '';
        if (performanceCards) performanceCards.innerHTML = '';
        try {
            container.innerHTML = '<div class="text-center py-5"><div class="spinner-border text-primary"></div></div>';
            const [dealersRes, salesRes] = await Promise.all([
                fetch(API_DEALERS + '?context=sales'),
                fetch(`${API_SALES}?month=${month}&context=sales`)
            ]);
            if (!dealersRes.ok || !salesRes.ok) throw new Error('Не удалось загрузить продажи');
            const [dealers, sales] = await Promise.all([dealersRes.json(), salesRes.json()]);
            if (request !== loadRequest) return;
            if (!Array.isArray(dealers) || !Array.isArray(sales)) throw new Error('Некорректный ответ сервера');
            allDealers = dealers;
            currentSales = sales.filter(row => !String(row.dealerId || '').startsWith('PLAN_manager_'));
            salesBaseline = JSON.parse(JSON.stringify(currentSales));
            saveConflict = false;
            loadedMonth = month;
            isLoading = false;
            clearDirty();
            renderAll();
            if(salesIntelligenceLoaded||salesRadarIsActive())void loadSalesIntelligence(false);
            updateLastModifiedText();
            setSaveButtonState(canEditFact || canEditPlan ? 'saved' : 'readonly');
        } catch (e) {
            if (request !== loadRequest) return;
            loadedMonth = '';
            container.innerHTML = `<div class="alert alert-danger">Ошибка: ${escapeHtml(e.message)}</div>`;
        } finally {
            if (request === loadRequest) {
                isLoading = false;
                if (saveBtn) saveBtn.disabled = !loadedMonth || (!canEditFact && !canEditPlan);
                if (printBtn) printBtn.disabled = !loadedMonth;
            }
        }
    }

    function updateLastModifiedText() {
        if (!lastUpdateInfo) return;
        lastUpdateInfo.classList.remove('is-dirty');
        if (!currentSales || currentSales.length === 0) {
            lastUpdateInfo.innerHTML = '<i class="bi bi-clock-history me-1"></i>Нет данных';
            return;
        }
        let maxDate = null;
        currentSales.forEach(item => {
            if (item.updatedAt) {
                const d = new Date(item.updatedAt);
                if (!maxDate || d > maxDate) maxDate = d;
            }
        });
        if (maxDate) {
            const str = maxDate.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
            lastUpdateInfo.innerHTML = `<i class="bi bi-clock-history me-1"></i>Обновлено: ${str}`;
        } else {
            lastUpdateInfo.innerHTML = '<i class="bi bi-cloud-check me-1"></i>Автосохранение включено';
        }
    }

    // Переключение плана
    window.toggleGroupPlan = (groupKey) => {
        const current = planVisibility[groupKey] !== false;
        planVisibility[groupKey] = !current;
        localStorage.setItem('sales_plan_config', JSON.stringify(planVisibility));
        renderAll(); 
    };

    function getDealerGroup(d) {
        if (d.hasPersonalPlan) return 'vip';
        const sectorName = d.region_sector || '';
        const secLower = sectorName.toLowerCase().trim();

        if (d.responsible === 'regional_astana') {
            const group = groupsConfig.find(g => g.type === 'astana' && g.sectorName === sectorName);
            if (group) return group.key;
            const fuzzy = groupsConfig.find(g => g.type === 'astana' && g.title.toLowerCase().includes(secLower));
            if (fuzzy && secLower) return fuzzy.key;
            return 'regional_astana'; 
        }
        
        if (d.responsible === 'regional_regions') {
            const group = groupsConfig.find(g => g.type === 'region' && g.sectorName === sectorName);
            if (group) return group.key;
            const fuzzy = groupsConfig.find(g => g.type === 'region' && g.title.toLowerCase().includes(secLower));
            if (fuzzy && secLower) return fuzzy.key;
            return 'regional_regions';
        }
        return 'other';
    }

    function getGroupArea(grp) {
        if (grp.key === 'vip') return 'vip';
        if (grp.key === 'other') return 'other';
        if (grp.type === 'astana') return 'astana';
        if (grp.type === 'region') return 'regions';
        return 'other';
    }

    function applyViewFilters() {
        const query = (searchInput?.value || '').trim().toLowerCase();
        const area = areaFilter?.value || 'all';
        let visibleCards = 0;

        document.querySelectorAll('#sales-container .region-card').forEach(card => {
            const areaMatch = area === 'all' || card.dataset.area === area;
            let visibleRows = 0;

            card.querySelectorAll('.sales-row').forEach(row => {
                const name = (row.dataset.search || '').toLowerCase();
                const show = areaMatch && (!query || name.includes(query));
                row.classList.toggle('d-none', !show);
                if (show) visibleRows++;
            });

            const showCard = areaMatch && visibleRows > 0;
            card.classList.toggle('d-none', !showCard);
            if (showCard) visibleCards++;
        });

        if (noResults) noResults.classList.toggle('d-none', visibleCards > 0);
    }

    function setGroupsCollapsed(collapsed) {
        groupsCollapsed = collapsed;
        document.querySelectorAll('#sales-container .region-card').forEach(card => {
            card.classList.toggle('is-collapsed', collapsed);
        });
        if (collapseBtn) {
            collapseBtn.innerHTML = collapsed
                ? '<i class="bi bi-arrows-expand"></i> Развернуть группы'
                : '<i class="bi bi-arrows-collapse"></i> Свернуть группы';
        }
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function escapeAttr(value) {
        return escapeHtml(value);
    }

    function fmt(num) {
        if (typeof num !== 'number' || isNaN(num)) return 0;
        return Math.round(num * 100) / 100;
    }

    function calculateProgress(plan, fact, daysInMonth, currentDay) {
        plan = parseFloat(plan) || 0;
        fact = parseFloat(fact) || 0;
        let forecast = 0;
        if (currentDay > 0) { forecast = (fact / currentDay) * daysInMonth; }
        const percent = plan > 0 ? (fact / plan) * 100 : (fact > 0 ? 100 : 0);
        const diff = fact - plan; 
        return { diff, forecast, percent };
    }

    function formatSigned(value, suffix = '') {
        const numeric = Number(value) || 0;
        const normalized = Math.abs(numeric) < 0.005 ? 0 : numeric;
        const sign = normalized > 0 ? '+' : normalized < 0 ? '−' : '';
        return sign + fmt(Math.abs(normalized)) + suffix;
    }

    function deviationTone(value) {
        const numeric = Number(value) || 0;
        if (numeric > 0.005) return 'positive';
        if (numeric < -0.005) return 'negative';
        return 'neutral';
    }

    function isCurrentSelectedMonth() {
        const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Almaty',year:'numeric',month:'2-digit'}).format(new Date());
        return monthPicker.value===parts;
    }

    function buildDeviationCell(plan, fact, daysInMonth, currentDay, stableScreenLayout = false) {
        const planValue = Number(plan) || 0;
        const factValue = Number(fact) || 0;

        const emptyRow = label => '<div class="summary-deviation-row is-neutral"><span>' + label + '</span><strong>—</strong><em>—</em></div>';
        const isCurrent = isCurrentSelectedMonth();
        const isFuture = !isCurrent && monthPicker.value>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Almaty',year:'numeric',month:'2-digit'}).format(new Date());
        const comparisonLabel = !isCurrent && !isFuture ? 'Итог месяца к плану' : 'Прогноз к плану';

        if (!(planValue > 0)) {
            return '<div class="summary-deviation-cell">' +
                '<div class="summary-deviation-main"><span>Осталось до плана</span><strong class="is-neutral">—</strong></div>' +
                (stableScreenLayout ? '<div class="summary-deviation-lines">' + emptyRow('Темп к дате') + emptyRow(comparisonLabel) + '</div>' : '') +
                '<small class="summary-deviation-note">Задайте месячный план, чтобы рассчитать темп и прогноз.</small>' +
            '</div>';
        }

        const progress = calculateProgress(planValue, factValue, daysInMonth, currentDay);
        const monthlyDiff = progress.forecast - planValue;
        const monthlyPct = (monthlyDiff / planValue) * 100;
        const row = (label, diff, pct) => '<div class="summary-deviation-row is-' + deviationTone(diff) + '">' +
            '<span>' + label + '</span>' +
            '<strong>' + formatSigned(diff, ' м²') + '</strong>' +
            '<em>' + formatSigned(pct, '%') + '</em>' +
        '</div>';

        if (!isCurrent) {
            const resultDiff = factValue - planValue;
            const resultPct = (resultDiff / planValue) * 100;
            if (stableScreenLayout) {
                const label = resultDiff < -0.005 ? (isFuture ? 'Осталось до плана' : 'Недобор до плана') : resultDiff > 0.005 ? 'План перевыполнен на' : 'План выполнен';
                return '<div class="summary-deviation-cell">' +
                    '<div class="summary-deviation-main"><span>' + label + '</span><strong class="is-' + deviationTone(resultDiff) + '">' + fmt(Math.abs(resultDiff)) + ' м²</strong></div>' +
                    '<div class="summary-deviation-lines">' + emptyRow('Темп к дате') +
                        (isFuture ? emptyRow('Прогноз к плану') : row('Итог месяца к плану', resultDiff, resultPct)) + '</div>' +
                    '<small class="summary-deviation-note">' + (isFuture ? 'Месяц ещё не начался. Темп и прогноз пока недоступны.' : 'Месяц завершён. Итог рассчитан по фактическим продажам.') + '</small>' +
                    '</div>';
            }
            if(isFuture)return '<div class="summary-deviation-cell"><div class="summary-deviation-main"><span>Месяц ещё не начался</span><strong class="is-neutral">—</strong></div><small class="summary-deviation-note">Прогноз пока недоступен.</small></div>';
            return '<div class="summary-deviation-cell">' +
                '<div class="summary-deviation-main">' +
                    '<span>Итог месяца к плану</span>' +
                    '<strong class="is-' + deviationTone(resultDiff) + '">' + formatSigned(resultDiff, ' м²') + '</strong>' +
                '</div>' +
                '<small class="summary-deviation-note">Факт: ' + fmt(factValue) + ' м² из плана ' + fmt(planValue) + ' м² · ' + formatSigned(resultPct, '%') + '</small>' +
            '</div>';
        }

        const planToDate = planValue * (Math.max(0, Math.min(currentDay, daysInMonth)) / Math.max(1, daysInMonth));
        const todayDiff = factValue - planToDate;
        const todayPct = planToDate > 0 ? (todayDiff / planToDate) * 100 : 0;
        const remaining = planValue - factValue;
        const remainingLabel = remaining > 0.005 ? 'Осталось до плана' : remaining < -0.005 ? 'План перевыполнен на' : 'План выполнен';
        const remainingTone = remaining > 0.005 ? 'negative' : remaining < -0.005 ? 'positive' : 'neutral';

        return '<div class="summary-deviation-cell">' +
            '<div class="summary-deviation-main">' +
                '<span>' + remainingLabel + '</span>' +
                '<strong class="is-' + remainingTone + '">' + fmt(Math.abs(remaining)) + ' м²</strong>' +
            '</div>' +
            '<div class="summary-deviation-lines">' +
                row('Темп к дате', todayDiff, todayPct) +
                row('Прогноз к плану', monthlyDiff, monthlyPct) +
            '</div>' +
            '<small class="summary-deviation-note">Прогноз: ' + fmt(progress.forecast) + ' м² при текущем темпе</small>' +
        '</div>';
    }

    function captureState() {
        if (canEditFact) document.querySelectorAll('.sales-input.inp-fact').forEach(inp => {
            if(inp.validity?.badInput||inp.validity?.rangeUnderflow||inp.validity?.rangeOverflow)return;
            const row = inp.closest('.sales-row');
            const dealerId = row.dataset.id === "null" ? null : row.dataset.id;
            const dealerName = row.dataset.name;
            const isCustom = row.dataset.custom === 'true';
            const group = row.closest('.region-card').dataset.group;
            const val = parseFloat(inp.value.replace(',', '.')) || 0;

            let record = currentSales.find(s => (isCustom && s.isCustom && s.group === group && s.dealerName === dealerName) || (!isCustom && !s.isCustom && s.dealerId === dealerId));
            if (record) { record.fact = val; } 
            else if (val !== 0) { currentSales.push({ month: monthPicker.value, group, dealerId, dealerName, isCustom, plan: 0, fact: val }); }
        });
        
        if (canEditPlan) document.querySelectorAll('.plan-input').forEach(inp => {
            if(inp.validity?.badInput||inp.validity?.rangeUnderflow||inp.validity?.rangeOverflow)return;
            const planKey = inp.dataset.planKey;
            const val = parseFloat(inp.value.replace(',', '.')) || 0;
            let record = currentSales.find(s => s.dealerId === `PLAN_${planKey}`);
            if (record) { record.plan = val; } 
            else if (val !== 0) {
                currentSales.push({ month: monthPicker.value, group: 'PLAN', dealerId: `PLAN_${planKey}`, dealerName: `Plan ${planKey}`, isCustom: false, plan: val, fact: 0 });
            }
        });
    }

    async function persistSales(manual = false) {
        if (isLoading || loadedMonth !== monthPicker.value) {
            if (manual) window.showToast?.('Дождитесь загрузки выбранного месяца', 'warning');
            return false;
        }
        if (!canEditFact && !canEditPlan) return true;

        cancelScheduledAutoSave();

        if (autoSaveInFlight) {
            autoSaveQueued = true;
            return false;
        }

        if (!isDirty && !manual) return true;
        if (!isDirty && manual) {
            setSaveButtonState('saved');
            setAutoSaveInfo('saved');
            return true;
        }

        if(saveConflict){if(manual)window.showToast?.('Сначала скопируйте несохранённые значения и обновите месяц.','warning');return false;}
        const invalidInput=[...document.querySelectorAll('.plan-input,.sales-input.inp-fact')].find(input=>!input.disabled&&(input.validity.badInput||input.validity.rangeUnderflow||input.validity.rangeOverflow));
        if(invalidInput){setSaveButtonState('error');window.showToast?.('Проверьте введённые значения продаж.','warning');invalidInput.reportValidity?.();return false;}
        captureState();

        const revisionAtStart = autoSaveRevision;
        const monthAtStart = monthPicker.value;
        const payload = JSON.parse(JSON.stringify(currentSales.filter(row => !String(row.dealerId || '').startsWith('PLAN_manager_'))));

        let changes;
        try{changes=CRMSalesChanges.changes(salesBaseline,payload,{canFact:canEditFact,canPlan:canEditPlan});}
        catch(error){setSaveButtonState('error');setAutoSaveInfo('error');window.showToast?.(error.message,'error');return false;}
        if(!changes.length){clearDirty();setSaveButtonState('saved');setAutoSaveInfo('saved');return true;}
        autoSaveInFlight = true;
        autoSaveQueued = false;
        setSaveButtonState('saving');
        setAutoSaveInfo('saving');

        try {
            const res = await fetch(API_SALES + '?context=sales', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ month: monthAtStart, mode:'changes-v1', changes })
            });

            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw Object.assign(new Error(data.error || 'Ошибка при сохранении'),{status:res.status});
            }

            salesBaseline=payload;
            document.dispatchEvent(new CustomEvent('crm:sales-saved',{detail:{month:monthAtStart}}));
            scheduleSalesIntelligenceRefresh();
            const noNewChanges = revisionAtStart === autoSaveRevision && monthAtStart === monthPicker.value;
            if (noNewChanges) {
                clearDirty();
                setSaveButtonState('saved');
                setAutoSaveInfo('saved');
            } else {
                setSaveButtonState('dirty');
                setAutoSaveInfo('dirty');
                autoSaveQueued = true;
            }

            return true;
        } catch (e) {
            console.error('Sales autosave error', e);
            isDirty = true;
            setSaveButtonState('error');
            setAutoSaveInfo('error');

            if(e.status===409){saveConflict=true;autoSaveQueued=false;window.showToast?.(e.message,'error');if(lastUpdateInfo)lastUpdateInfo.textContent=e.message;}
            else if (manual || e.status===400 || e.status===403) {
                if (window.showToast) window.showToast(e.message || 'Не удалось сохранить продажи', 'error');
                else alert(e.message || 'Не удалось сохранить продажи');
            } else {
                scheduleAutoSave(5000);
            }

            return false;
        } finally {
            autoSaveInFlight = false;

            if (!saveConflict && (autoSaveQueued || isDirty && revisionAtStart !== autoSaveRevision)) {
                autoSaveQueued = false;
                scheduleAutoSave(250);
            }
        }
    }

    function getProgressLevel(percent, hasPlan = true) {
        if (!hasPlan) return 'none';
        if (percent >= 90) return 'good';
        if (percent >= 70) return 'mid';
        return 'low';
    }

    function buildPerformanceCard(title, fact, plan, meta = '') {
        const hasPlan = Number(plan) > 0;
        const percent = hasPlan ? (Number(fact) / Number(plan)) * 100 : 0;
        const level = getProgressLevel(percent, hasPlan);
        const shownPercent = hasPlan ? Math.round(percent) + '%' : 'Без плана';
        const width = hasPlan ? Math.max(0,Math.min(percent,100)) : 0;

        return `<article class="sales-performance-card is-${level}">
            <div class="sales-performance-card-top">
                <div class="sales-performance-card-title">${escapeHtml(title)}</div>
                <div class="sales-performance-card-percent">${shownPercent}</div>
            </div>
            <div class="sales-performance-card-values">
                <div><span>Факт</span><strong>${fmt(Number(fact) || 0)} м²</strong></div>
                <div><span>План</span><strong>${hasPlan ? fmt(Number(plan)) + ' м²' : '—'}</strong></div>
            </div>
            <div class="sales-performance-bar"><span style="width:${width}%"></span></div>
            ${meta ? `<div class="sales-performance-card-meta">${escapeHtml(meta)}</div>` : ''}
        </article>`;
    }

    function renderPerformanceCards(facts, plans, totalRegionsFact, totalAstanaFact, totalVipFact, totalOtherFact) {
        if (!performanceCards) return;

        const cards = [];
        const totalFactAll = totalRegionsFact + totalAstanaFact + totalVipFact + totalOtherFact;
        if (currentScope === 'all') {
            cards.push({ title: 'Вся компания', fact: totalFactAll, plan: plans.total_all || 0, meta: 'Общий результат' });
            cards.push({ title: 'Астана', fact: totalAstanaFact, plan: plans.astana_all || 0, meta: 'Итого по Астане' });
            cards.push({ title: 'Регионы', fact: totalRegionsFact, plan: plans.regions_all || 0, meta: 'Итого по регионам' });
        } else if (currentScope === 'astana') {
            cards.push({ title: 'Астана', fact: totalAstanaFact, plan: plans.astana_all || 0, meta: 'Моя зона' });
        } else if (currentScope === 'regions') {
            cards.push({ title: 'Регионы', fact: totalRegionsFact, plan: plans.regions_all || 0, meta: 'Моя зона' });
        }

        facts.vip
            .slice()
            .sort((a,b) => {
                const pa = Number(plans[`vip_${a.id}`]) || 0;
                const pb = Number(plans[`vip_${b.id}`]) || 0;
                const aa = pa > 0 ? a.fact / pa : 0;
                const ab = pb > 0 ? b.fact / pb : 0;
                return ab - aa;
            })
            .forEach(v => {
                cards.push({
                    title: v.name,
                    fact: v.fact,
                    plan: plans[`vip_${v.id}`] || 0,
                    meta: 'Индивидуальный план'
                });
            });

        performanceCards.innerHTML = cards.length
            ? cards.map(card => buildPerformanceCard(card.title, card.fact, card.plan, card.meta)).join('')
            : '<div class="cc-empty">Нет данных для отображения</div>';
    }

    function renderPrintReport(facts, plans, totalRegionsFact, totalAstanaFact, totalVipFact, totalOtherFact, daysInMonth, currentDay) {
        if (!printSalesBody || !printOverview) return;

        const selected = new Date(monthPicker.value + '-01T00:00:00');
        const monthTitle = selected.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
        if (printPeriod) printPeriod.textContent = monthTitle.charAt(0).toUpperCase() + monthTitle.slice(1);
        if (printGenerated) printGenerated.textContent = new Date().toLocaleString('ru-RU', {
            day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit'
        });

        const totalFactAll = totalRegionsFact + totalAstanaFact + totalVipFact + totalOtherFact;
        const levelFor = (fact, plan) => {
            if (!(Number(plan) > 0)) return 'none';
            const pct = Number(fact) / Number(plan) * 100;
            if (pct >= 90) return 'good';
            if (pct >= 70) return 'mid';
            return 'low';
        };

        const overview = [];
        if (currentScope === 'all') {
            overview.push(['Вся компания', totalFactAll, plans.total_all || 0]);
            overview.push(['Астана', totalAstanaFact, plans.astana_all || 0]);
            overview.push(['Регионы', totalRegionsFact, plans.regions_all || 0]);
        } else if (currentScope === 'astana') {
            overview.push(['Астана', totalAstanaFact, plans.astana_all || 0]);
        } else {
            overview.push(['Регионы', totalRegionsFact, plans.regions_all || 0]);
        }

        printOverview.innerHTML = overview.map(([title, fact, plan]) => {
            const hasPlan = Number(plan) > 0;
            const pct = hasPlan ? Math.round(Number(fact) / Number(plan) * 100) : null;
            const level = levelFor(fact, plan);
            const width = pct === null ? 0 : Math.min(pct, 100);
            return `<article class="sales-print-overview-card is-${level}">
                <div class="sales-print-overview-top">
                    <span>${escapeHtml(title)}</span>
                    <strong>${pct === null ? 'Без плана' : pct + '%'}</strong>
                </div>
                <div class="sales-print-overview-values">
                    <span>Факт <b>${fmt(fact)} м²</b></span>
                    <span>План <b>${hasPlan ? fmt(plan) + ' м²' : '—'}</b></span>
                </div>
                <div class="sales-print-overview-bar"><i style="width:${width}%"></i></div>
            </article>`;
        }).join('');

        const rows = [];
        const addRow = (section, title, fact, plan, isTotal = false) => {
            const hasPlan = Number(plan) > 0;
            const progress = calculateProgress(plan, fact, daysInMonth, currentDay);
            rows.push({
                section,
                title,
                fact: Number(fact) || 0,
                plan: Number(plan) || 0,
                percent: hasPlan ? progress.percent : null,
                forecast: isCurrentSelectedMonth()?progress.forecast:null,
                isTotal,
                level: hasPlan ? getProgressLevel(progress.percent, true) : 'none'
            });
        };

        if (currentScope === 'all') {
            addRow('Компания', 'Вся компания', totalFactAll, plans.total_all || 0, true);
        }

        if (currentScope !== 'regions') {
            addRow('Астана', 'Астана — всего', totalAstanaFact, plans.astana_all || 0, true);
            groupsConfig.forEach(g => {
                if (g.type === 'astana') {
                    addRow('Астана', g.title.replace('Астана — ', ''), facts[g.key] || 0, plans[g.key] || 0);
                }
            });
        }

        facts.vip.forEach(v => {
            addRow('Индивидуальные планы', v.name, v.fact, plans[`vip_${v.id}`] || 0);
        });

        if (currentScope !== 'astana') {
            addRow('Регионы', 'Регионы — всего', totalRegionsFact, plans.regions_all || 0, true);
            groupsConfig.forEach(g => {
                if (g.type === 'region') {
                    addRow('Регионы', g.title.replace('Регион ', ''), facts[g.key] || 0, plans[g.key] || 0);
                }
            });
        }

        if (totalOtherFact > 0) {
            addRow('Без категории', 'Не распределено', totalOtherFact, 0);
        }

        const grouped = new Map();
        rows.forEach(row => {
            if (!grouped.has(row.section)) grouped.set(row.section, []);
            grouped.get(row.section).push(row);
        });

        printSalesBody.innerHTML = [...grouped.entries()].map(([section, sectionRows]) => {
            const items = sectionRows.map(row => {
                const pctText = row.percent === null ? 'Без плана' : Math.round(row.percent) + '%';
                const barWidth = row.percent === null ? 0 : Math.max(0,Math.min(row.percent,100));
                const planText = row.plan > 0 ? fmt(row.plan) + ' м²' : '—';

                return `<article class="sales-print-item is-${row.level} ${row.isTotal ? 'is-total' : ''}">
                    <div class="sales-print-item-head">
                        <div class="sales-print-item-title">${escapeHtml(row.title)}</div>
                        <div class="sales-print-item-percent">${pctText}</div>
                    </div>
                    <div class="sales-print-item-metrics">
                        <div><span>План</span><strong>${planText}</strong></div>
                        <div><span>Факт</span><strong>${fmt(row.fact)} м²</strong></div>
                        <div><span>Прогноз</span><strong>${row.forecast===null?'—':fmt(row.forecast)+' м²'}</strong></div>
                    </div>
                    ${buildDeviationCell(row.plan, row.fact, daysInMonth, currentDay)}
                    <div class="sales-print-item-progress"><span style="width:${barWidth}%"></span></div>
                </article>`;
            }).join('');

            return `<section class="sales-print-section">
                <div class="sales-print-section-title">${escapeHtml(section)}</div>
                <div class="sales-print-section-items">${items}</div>
            </section>`;
        }).join('');
    }

    function renderAll(options = {}) {
        const summaryOnly = Boolean(options.summaryOnly);
        const summaryScrollTop = Number.isFinite(options.summaryScrollTop)
            ? options.summaryScrollTop
            : (summaryList?.scrollTop || 0);
        const [year,monthNumber]=monthPicker.value.split('-').map(Number);
        const daysInMonth=new Date(Date.UTC(year,monthNumber,0)).getUTCDate();
        const local=salesIntelligenceToday();
        const currentDay=monthPicker.value===local.month?local.day:monthPicker.value>local.month?0:daysInMonth;

        if (!summaryOnly) container.innerHTML = '';
        summaryList.innerHTML = '';

        const facts = {};
        groupsConfig.forEach(g => facts[g.key] = 0);
        facts.vip = []; 

        groupsConfig.forEach(grp => {
            const groupDealers = allDealers.filter(d => {
                const isReal = d.status !== 'potential' && d.status !== 'archive';
                const matchGroup = getDealerGroup(d) === grp.key;
                return isReal && matchGroup;
            });
            
            const customSales = currentSales.filter(s => s.isCustom && s.group === grp.key);

            if (groupDealers.length === 0 && customSales.length === 0 && grp.key !== 'other') return;

            let rowsHtml = '';
            let groupFact = 0;
            const items = [
                ...groupDealers.map(d => ({ id: d.id, name: d.name, isCustom: false })),
                ...customSales.map(s => ({ id: null, name: s.dealerName, isCustom: true }))
            ];
            items.sort((a,b) => a.name.localeCompare(b.name));

            items.forEach(item => {
                const sale = currentSales.find(s => (item.isCustom && s.isCustom && s.group === grp.key && s.dealerName === item.name) || (!item.isCustom && !s.isCustom && s.dealerId === item.id)) || {};
                const fact = parseFloat(sale.fact) || 0;
                groupFact += fact;
                
                if (grp.key === 'vip') {
                    facts.vip.push({ id: item.id || item.name, name: item.name, fact });
                } else {
                    facts[grp.key] = (facts[grp.key] || 0) + fact;
                }

                rowsHtml += `
                    <div class="sales-row" data-id="${item.id || ''}" data-name="${escapeAttr(item.name)}" data-search="${escapeAttr(item.name)}" data-custom="${item.isCustom}">
                        <div class="sales-dealer-name">
                            <span>${escapeHtml(item.name)}</span>
                            ${item.isCustom ? '<small>Разовая запись</small>' : ''}
                        </div>
                        <div class="sales-row-actions">
                            <div class="sales-input-group">
                                <input type="number" step="0.01" inputmode="decimal" class="sales-input inp-fact" value="${fact!==0?fact:''}" placeholder="0" ${canEditFact ? '' : 'disabled'}>
                                <span>м²</span>
                            </div>
                            ${item.isCustom && canEditFact ? `<button class="sales-delete-row btn-del-row" type="button" title="Удалить"><i class="bi bi-x-lg"></i></button>` : ''}
                        </div>
                    </div>`;
            });
            
            const isPlanVisible = planVisibility[grp.key] !== false;
            const planControl = grp.key === 'vip'
                ? '<span class="sales-plan-state is-personal"><i class="bi bi-person-check"></i> Индивидуально</span>'
                : `<button class="sales-plan-state ${isPlanVisible ? 'is-on' : ''}" type="button" data-toggle-plan="${escapeAttr(grp.key)}">
                    <i class="bi bi-${isPlanVisible ? 'bullseye' : 'dash-circle'}"></i>
                    ${isPlanVisible ? 'План включён' : 'Без плана'}
                   </button>`;

            if (!summaryOnly) {
                container.innerHTML += `
                    <div class="region-card" data-group="${escapeAttr(grp.key)}" data-area="${getGroupArea(grp)}">
                        <div class="region-header">
                            <button class="sales-group-toggle" type="button" aria-label="Свернуть группу"><i class="bi bi-chevron-down"></i></button>
                            <div class="sales-group-title-wrap">
                                <span class="region-title">${escapeHtml(grp.title)}</span>
                                <span class="sales-group-meta">${items.length} дил. · ${fmt(groupFact)} м²</span>
                            </div>
                            <div class="sales-group-actions">
                                ${planControl}
                                ${canEditFact && grp.key !== 'vip' ? `<button class="sales-add-row btn-add-custom" type="button" data-group="${escapeAttr(grp.key)}" data-title="${escapeAttr(grp.title)}"><i class="bi bi-plus-lg"></i> Добавить</button>` : ''}
                            </div>
                        </div>
                        <div class="region-body">${rowsHtml || '<div class="cc-empty">Нет записей</div>'}</div>
                    </div>`;
            }
        });

        // --- СВОДКА ---
        const plans = {};
        const allPlanKeys = ['total_all', 'astana_all', 'regions_all'];
        groupsConfig.forEach(g => allPlanKeys.push(g.key));
        facts.vip.forEach(v => allPlanKeys.push(`vip_${v.id}`));

        allPlanKeys.forEach(k => {
            const p = currentSales.find(s => s.dealerId === `PLAN_${k}`) || {};
            plans[k] = parseFloat(p.plan) || 0;
        });

        let totalRegionsFact = 0;
        let totalAstanaFact = 0;
        let totalOtherFact = facts.other || 0;

        groupsConfig.forEach(g => {
            if (g.type === 'region') totalRegionsFact += (facts[g.key] || 0);
            if (g.type === 'astana') totalAstanaFact += (facts[g.key] || 0);
        });

        let totalVipFact = 0; facts.vip.forEach(v => totalVipFact += v.fact);
        const totalFactAll = totalRegionsFact + totalAstanaFact + totalVipFact + totalOtherFact;

        renderPerformanceCards(facts, plans, totalRegionsFact, totalAstanaFact, totalVipFact, totalOtherFact);
        renderPrintReport(facts, plans, totalRegionsFact, totalAstanaFact, totalVipFact, totalOtherFact, daysInMonth, currentDay);
        
        const renderSumItem = (title, planKey, factVal, isSubItem = false, forcePlan = false) => {
            const isVisible = forcePlan || (planVisibility[planKey] !== false);

            if (!isVisible) {
                return `<div class="summary-item ${isSubItem ? 'is-sub' : ''}">
                    <div class="summary-header">
                        <span class="summary-title">${escapeHtml(title)}</span>
                        <span class="sales-no-plan">Без плана</span>
                    </div>
                    <div class="summary-values single">
                        <div><span>Факт</span><strong>${fmt(factVal)} м²</strong></div>
                    </div>
                </div>`;
            }

            const plan = plans[planKey] || 0;
            const { percent, forecast } = calculateProgress(plan, factVal, daysInMonth, currentDay);
            const level = percent >= 90 ? 'good' : percent >= 70 ? 'mid' : 'low';
            const planVal = plan !== 0 ? plan : '';
            const width = Math.max(0,Math.min(percent,100));
            const deviationCell = buildDeviationCell(plan, factVal, daysInMonth, currentDay, true);

            return `<div class="summary-item ${isSubItem ? 'is-sub' : ''}">
                <div class="summary-header">
                    <span class="summary-title">${escapeHtml(title)}</span>
                    <span class="summary-percent is-${level}">${plan > 0 ? fmt(percent) + '%' : '—'}</span>
                </div>
                <div class="summary-values">
                    <label>
                        <span>План, м²</span>
                        <input type="number" min="0" step="0.01" inputmode="decimal" class="plan-input" data-plan-key="${planKey}" value="${planVal}" placeholder="0" ${canEditPlan ? '' : 'disabled'}>
                    </label>
                    <div><span>Факт, м²</span><strong>${fmt(factVal)}</strong></div>
                    <div><span>Прогноз, м²</span><strong>${isCurrentSelectedMonth()&&plan>0?fmt(forecast):'—'}</strong></div>
                    ${deviationCell}
                </div>
                <div class="sales-summary-progress"><span class="is-${level}" style="width:${width}%"></span></div>
            </div>`;
        };

        const rootPlanKey = currentScope === 'astana'
            ? 'astana_all'
            : currentScope === 'regions'
                ? 'regions_all'
                : 'total_all';
        const rootTitle = currentScope === 'astana'
            ? 'Астана'
            : currentScope === 'regions'
                ? 'Регионы'
                : 'Вся компания';
        const rootFact = currentScope === 'astana'
            ? totalAstanaFact
            : currentScope === 'regions'
                ? totalRegionsFact
                : totalFactAll;

        let summaryHtml = '';
        summaryHtml += `<div class="sales-summary-group is-company"><div class="sales-summary-group-title">${currentScope === 'all' ? 'Компания' : 'Моя зона'}</div>${renderSumItem(rootTitle, rootPlanKey, rootFact, false, true)}</div>`;

        if (currentScope !== 'regions') {
            summaryHtml += `<div class="sales-summary-group"><div class="sales-summary-group-title">Астана</div>`;
            summaryHtml += renderSumItem("Астана — всего", "astana_all", totalAstanaFact, false, true);
            groupsConfig.forEach(g => {
                if (g.type === 'astana') {
                    summaryHtml += renderSumItem(g.title.replace('Астана — ', ''), g.key, facts[g.key] || 0, true, true);
                }
            });
            summaryHtml += '</div>';
        }

        if (facts.vip.length > 0) {
            summaryHtml += '<div class="sales-summary-group"><div class="sales-summary-group-title">Индивидуальные планы</div>';
            facts.vip.forEach(v => summaryHtml += renderSumItem(v.name, `vip_${v.id}`, v.fact, false, true));
            summaryHtml += '</div>';
        }

        if (currentScope !== 'astana') {
            summaryHtml += '<div class="sales-summary-group"><div class="sales-summary-group-title">Регионы</div>';
            summaryHtml += renderSumItem("Регионы — всего", "regions_all", totalRegionsFact, false, true);
            groupsConfig.forEach(g => {
                if (g.type === 'region') {
                    summaryHtml += renderSumItem(g.title.replace('Регион ', ''), g.key, facts[g.key] || 0, true, true);
                }
            });
            summaryHtml += '</div>';
        }
        
        if (facts.other && facts.other !== 0) {
            summaryHtml += `<div class="sales-summary-group"><div class="sales-summary-group-title">Без категории</div>
                <div class="summary-item"><div class="summary-header"><span class="summary-title">Не распределено</span></div>
                <div class="summary-values single"><div><span>Факт</span><strong>${fmt(facts.other)} м²</strong></div></div></div></div>`;
        }

        summaryList.innerHTML = summaryHtml;
        summaryList.scrollTop = summaryScrollTop;
        if (!summaryOnly) {
            setupEventListeners();
            applyViewFilters();
            if (groupsCollapsed) setGroupsCollapsed(true);
        }
    }

    function setupEventListeners() {
        document.querySelectorAll('[data-toggle-plan]').forEach(btn => {
            btn.onclick = () => window.toggleGroupPlan(btn.dataset.togglePlan);
        });
        document.querySelectorAll('.btn-add-custom').forEach(btn => {
            btn.onclick = () => {
                captureState();
                pendingCustomGroup = btn.dataset.group;
                if (customGroupLabel) customGroupLabel.textContent = btn.dataset.title || '';
                if (customNameInput) customNameInput.value = '';
                customModal?.show();
                setTimeout(() => customNameInput?.focus(), 150);
            };
        });

        document.querySelectorAll('.btn-del-row').forEach(btn => {
            btn.onclick = (e) => {
                if(confirm('Удалить эту разовую запись?')) {
                    captureState();
                    const row = e.target.closest('.sales-row');
                    if(!canEditFact)return;
                    const name = row.dataset.name;
                    const group = row.closest('.region-card')?.dataset.group;
                    currentSales = currentSales.filter(s => !(s.isCustom && s.group === group && s.dealerName === name));
                    markDirty();
                    renderAll();
                    scheduleAutoSave(180);
                }
            };
        });

        document.querySelectorAll('.sales-group-toggle').forEach(btn => {
            btn.onclick = () => {
                const card = btn.closest('.region-card');
                card.classList.toggle('is-collapsed');
            };
        });
    }

    function openSalesPrintWindow() {
        if (!printReport) return;

        const printWindow = window.open('', '_blank', 'width=1050,height=900');
        if (!printWindow) {
            alert('Браузер заблокировал окно печати. Разрешите всплывающие окна для CRM.');
            return;
        }

        const reportHtml = printReport.innerHTML;
        const printCss = `
            @page { size: A4 portrait; margin: 5mm; }
            * { box-sizing: border-box; }
            html, body {
                margin: 0;
                padding: 0;
                width: 100%;
                background: #fff;
                color: #25262a;
                font-family: Arial, Helvetica, sans-serif;
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
            }
            body { font-size: 9pt; line-height: 1.2; }
            .sales-print-report {
                width: 100%;
                max-width: 200mm;
                margin: 0 auto;
                color: #25262a;
            }
            .sales-print-report::before {
                content: "";
                display: block;
                height: 2.2mm;
                margin-bottom: 3mm;
                border-radius: 2mm;
                background: linear-gradient(90deg,#b9040a,#8d0207 72%,#3a2023);
            }
            .sales-print-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8mm;
                padding: 0 0 3mm;
                border-bottom: .7pt solid #eadadc;
            }
            .sales-print-header > div:first-child {
                display: flex;
                align-items: center;
                gap: 4mm;
            }
            .sales-print-header img {
                width: 28mm;
                max-height: 11mm;
                object-fit: contain;
            }
            .sales-print-header h1 {
                margin: 0 0 .8mm;
                font-size: 19pt;
                line-height: 1;
                font-weight: 800;
            }
            #print-period {
                color: #b9040a;
                font-size: 9pt;
                font-weight: 700;
            }
            .sales-print-meta {
                text-align: right;
                white-space: nowrap;
                color: #96989e;
                font-size: 6.8pt;
            }
            .sales-print-meta span,
            .sales-print-meta strong { display: block; }
            .sales-print-meta strong {
                margin-top: .5mm;
                color: #55575c;
                font-size: 8pt;
            }
            .sales-print-overview {
                display: grid;
                grid-template-columns: repeat(3,minmax(0,1fr));
                gap: 2mm;
                margin: 3mm 0 3.2mm;
            }
            .sales-print-overview-card {
                position: relative;
                overflow: hidden;
                padding: 2.3mm 2.6mm 2.1mm;
                border: .7pt solid #e2d7d8;
                border-radius: 2.2mm;
                background: #fffafa;
                break-inside: avoid;
            }
            .sales-print-overview-card.is-good { border-color:#b7dccb; background:#f2fbf6; }
            .sales-print-overview-card.is-mid { border-color:#ead3a7; background:#fff9ee; }
            .sales-print-overview-card.is-low { border-color:#e6b4b7; background:#fff5f5; }
            .sales-print-overview-card.is-none { border-color:#d9dadd; background:#f8f8f8; }
            .sales-print-overview-top {
                display: flex;
                align-items: baseline;
                justify-content: space-between;
                gap: 2mm;
            }
            .sales-print-overview-top > span {
                min-width: 0;
                color: #44464b;
                font-size: 8.2pt;
                font-weight: 700;
            }
            .sales-print-overview-top > strong {
                flex: 0 0 auto;
                color: #b9040a;
                font-size: 14pt;
                line-height: 1;
                font-weight: 800;
            }
            .sales-print-overview-card.is-good .sales-print-overview-top > strong { color:#177452; }
            .sales-print-overview-card.is-mid .sales-print-overview-top > strong { color:#a16b0b; }
            .sales-print-overview-card.is-none .sales-print-overview-top > strong { color:#85878c; font-size:7.5pt; }
            .sales-print-overview-values {
                display: flex;
                gap: 3mm;
                margin-top: 1.4mm;
                color: #74767c;
                font-size: 7pt;
            }
            .sales-print-overview-values b { color:#303136; font-weight:800; }
            .sales-print-overview-bar,
            .sales-print-item-progress {
                overflow: hidden;
                border-radius: 99mm;
                background: #e9e6e2;
            }
            .sales-print-overview-bar { height: 1.6mm; margin-top: 1.5mm; }
            .sales-print-overview-bar i,
            .sales-print-item-progress span {
                display:block;
                height:100%;
                border-radius:inherit;
                background:#b9040a;
            }
            .is-good .sales-print-overview-bar i,
            .sales-print-item.is-good .sales-print-item-progress span { background:#178256; }
            .is-mid .sales-print-overview-bar i,
            .sales-print-item.is-mid .sales-print-item-progress span { background:#d89526; }
            .sales-print-section {
                margin-bottom: 3mm;
                padding: 2mm;
                border: .9pt solid #c9babc;
                border-radius: 2mm;
                background: #fff;
                break-inside: avoid;
                page-break-inside: avoid;
            }
            .sales-print-section-title {
                margin-bottom: 1.3mm;
                padding: 1.2mm 2mm;
                border-left: 1.8mm solid #b9040a;
                border-radius: 1mm;
                background: #f9eeee;
                color: #7f0308;
                font-size: 8.3pt;
                font-weight: 800;
                letter-spacing: .35pt;
                text-transform: uppercase;
                break-after: avoid;
            }
            .sales-print-section-items {
                display: grid;
                grid-template-columns: repeat(2,minmax(0,1fr));
                gap: 1.4mm;
            }
            .sales-print-item {
                padding: 1.7mm 2mm 1.6mm;
                border: .6pt solid #e3e0dc;
                border-radius: 1.7mm;
                background: #fff;
                break-inside: avoid;
            }
            .sales-print-item.is-total {
                grid-column: 1 / -1;
                border-color: #d9a8aa;
                background: #fff7f7;
            }
            .sales-print-item.is-good { border-top:1.7pt solid #178256; }
            .sales-print-item.is-mid { border-top:1.7pt solid #d89526; }
            .sales-print-item.is-low { border-top:1.7pt solid #b9040a; }
            .sales-print-item.is-none { border-top:1.7pt solid #a5a7ac; }
            .sales-print-item-head {
                display:flex;
                align-items:center;
                justify-content:space-between;
                gap:2mm;
                margin-bottom:1.2mm;
            }
            .sales-print-item-title {
                min-width:0;
                color:#303136;
                font-size:8.5pt;
                font-weight:800;
                line-height:1.1;
            }
            .sales-print-item-percent {
                flex:0 0 auto;
                padding:.65mm 1.3mm;
                border-radius:99mm;
                background:#f9eeee;
                color:#b9040a;
                font-size:8pt;
                font-weight:800;
                line-height:1;
            }
            .sales-print-item.is-good .sales-print-item-percent { background:#eaf6f0; color:#177452; }
            .sales-print-item.is-mid .sales-print-item-percent { background:#fff4de; color:#95620b; }
            .sales-print-item.is-none .sales-print-item-percent { background:#f0f0f1; color:#7d7f84; font-size:6.6pt; }
            .sales-print-item-metrics {
                display:grid;
                grid-template-columns:repeat(3,minmax(0,1fr));
                gap:1mm;
            }
            .sales-print-item-metrics > div {
                min-width:0;
                padding:1mm 1.3mm;
                border-radius:1.2mm;
                background:#f7f6f4;
            }
            .sales-print-item-metrics span {
                display:block;
                margin-bottom:.25mm;
                color:#8d8f94;
                font-size:6.1pt;
                font-weight:700;
            }
            .sales-print-item-metrics strong {
                display:block;
                overflow:hidden;
                color:#2f3034;
                font-size:8.1pt;
                font-weight:800;
                text-overflow:ellipsis;
                white-space:nowrap;
            }

            .sales-print-item .summary-deviation-cell { margin-top:1.5mm; padding-top:1.2mm; border-top:.5pt solid #ddd; }
            .sales-print-item .summary-deviation-cell > span { display:block; margin-bottom:.8mm; color:#64666c; font-size:6.5pt; font-weight:700; }
            .sales-print-item .summary-deviation-row { display:grid; grid-template-columns:minmax(0,1fr) auto auto; gap:1.5mm; align-items:baseline; margin-top:.6mm; font-size:7.2pt; }
            .sales-print-item .summary-deviation-row > span { color:#55575d; }
            .sales-print-item .summary-deviation-row strong,
            .sales-print-item .summary-deviation-row em { white-space:nowrap; font-weight:700; font-style:normal; }
            .sales-print-item .summary-deviation-row.is-positive { color:#177452; }
            .sales-print-item .summary-deviation-row.is-negative { color:#b9040a; }
            .sales-print-item .summary-deviation-row.is-neutral,
            .sales-print-item .summary-deviation-empty { color:#64666c; font-size:7.2pt; }
            .sales-print-item-progress { height:1.55mm; margin-top:1.2mm; }
            .sales-print-footer {
                display:flex;
                align-items:center;
                justify-content:space-between;
                gap:6mm;
                margin-top:2.5mm;
                padding-top:1.5mm;
                border-top:.7pt solid #eadadc;
                color:#8e9095;
                font-size:6.5pt;
            }
            @media print {
                html, body { width:auto; height:auto; }
            }
        `;

        printWindow.document.open();
        printWindow.document.write(`<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<base href="${location.origin}/">
<title>Продажи · IDEAL FLOOR CRM</title>
<style>${printCss}</style>
</head>
<body>
<section class="sales-print-report">${reportHtml}</section>
<script>
window.addEventListener('load',()=>setTimeout(()=>window.print(),250));
window.addEventListener('afterprint',()=>window.close());
<\/script>
</body>
</html>`);
        printWindow.document.close();
    }

    if (printBtn) {
        printBtn.onclick = () => {
            if (isLoading || loadedMonth !== monthPicker.value) return;
            captureState();
            renderAll();
            openSalesPrintWindow();
        };
    }

    if (customSaveBtn) {
        customSaveBtn.onclick = () => {
            const name = (customNameInput?.value || '').trim();
            if (!name || !pendingCustomGroup || !canEditFact) return;
            if(currentSales.some(s=>s.isCustom&&s.group===pendingCustomGroup&&s.dealerName===name)){window.showToast?.('Разовая продажа с этим названием уже есть в группе.','warning');return;}
            currentSales.push({
                month: monthPicker.value,
                group: pendingCustomGroup,
                dealerName: name,
                isCustom: true,
                plan: 0,
                fact: 0
            });
            markDirty();
            customModal?.hide();
            renderAll();
            scheduleAutoSave(180);
        };
    }

    if (customNameInput) {
        customNameInput.addEventListener('keydown', e => {
            if (e.key === 'Enter') customSaveBtn?.click();
        });
    }

    if (saveBtn) {
        saveBtn.onclick = () => persistSales(true);
    }

    monthPicker.addEventListener('change', () => {
        if (!canLeaveCurrentMonth()) {
            monthPicker.value = loadedMonth;
            return;
        }
        cancelScheduledAutoSave();
        isDirty = false;
        loadData();
    });

    monthPrevBtn?.addEventListener('click', () => shiftMonth(-1));
    monthNextBtn?.addEventListener('click', () => shiftMonth(1));
    monthCurrentBtn?.addEventListener('click', goToCurrentMonth);

    searchInput?.addEventListener('input', applyViewFilters);
    areaFilter?.addEventListener('change', applyViewFilters);
    collapseBtn?.addEventListener('click', () => setGroupsCollapsed(!groupsCollapsed));

    document.addEventListener('input', e => {
        if (e.target.matches('.sales-input, .plan-input')) markDirty();
    });

    document.addEventListener('change', e => {
        if (!e.target.matches('.sales-input, .plan-input')) return;
        if(e.target.validity.badInput||e.target.validity.rangeUnderflow||e.target.validity.rangeOverflow){e.target.reportValidity();return;}

        const isPlanInput = e.target.matches('.plan-input');
        const planKey = isPlanInput ? e.target.dataset.planKey : '';
        const summaryScrollTop = summaryList?.scrollTop || 0;

        captureState();
        renderAll({ summaryOnly: true, summaryScrollTop });

        if (isPlanInput && planKey) {
            const replacement = document.querySelector(`.plan-input[data-plan-key="${CSS.escape(planKey)}"]`);
            if (replacement && document.activeElement === document.body) {
                replacement.focus({ preventScroll: true });
            }
        }

        scheduleAutoSave(180);
    });

    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            if (!saveBtn?.disabled) saveBtn?.click();
        }
    });

    window.addEventListener('beforeunload', e => {
        if (!isDirty) return;
        e.preventDefault();
        e.returnValue = '';
    });

    salesIntelligenceList?.addEventListener('click',event=>{
        const button=event.target.closest('[data-radar-task]');if(!button)return;
        if(!window.CRMAuth?.can('can_manage_visits')||!window.CRMAuth?.can('can_view_dealers'))return;
        if(!window.__idealWorkbench){window.showToast?.('Рабочий план ещё не загрузился. Повторите действие.','warning');return;}
        window.dispatchEvent(new CustomEvent('ideal-workbench-radar-task',{detail:{dealerId:button.dataset.radarTask,title:button.dataset.radarTitle}}));
    });
    init();
});
