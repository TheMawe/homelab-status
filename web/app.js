import {buildModel, buildServices, rollup, parseTime, stateOf, windowFor, historyFor, timelineSegments, sparkGeometry, nearestBeat, medianOf} from './data.js';
import {mountHealth,mountPiHealth} from './health-view.js?v=pi-1';
mountHealth(document.querySelector('#host-health'));
mountPiHealth(document.querySelector('#pi-health'));

const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const labels = {up:'Erreichbar', down:'Ausgefallen', pending:'Prüfung ausstehend', maintenance:'Wartung', unknown:'Unbekannt'};
const shortLabels = {up:'ok', down:'Ausfall', pending:'ausstehend', maintenance:'Wartung', unknown:'unbekannt'};
const stamp = time => Number.isFinite(time) ? new Date(time).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '—';
const ms = value => typeof value==='number' && Number.isFinite(value) && value>=0 ? `${value.toLocaleString('de-DE',{maximumFractionDigits:value<1?3:1})} <small>ms</small>` : '—';
const shortMs = value => typeof value==='number' && Number.isFinite(value) && value>=0 ? `${value<1?'<1':Math.round(value).toLocaleString('de-DE')} <small>ms</small>` : '';
const pct = value => typeof value==='number' && Number.isFinite(value) && value>=0 && value<=1 ? `${(value*100).toLocaleString('de-DE',{minimumFractionDigits:2,maximumFractionDigits:2})} %` : '—';
const shortPct = value => typeof value==='number' && Number.isFinite(value) && value>=0 && value<=1 ? `${(value*100).toLocaleString('de-DE',{minimumFractionDigits:value>=.9995?0:1,maximumFractionDigits:1})} %` : '—';
const stored = key => {try {return localStorage.getItem(`signal-${key}`);} catch {return null;}};
const store = (key,value) => {try {localStorage.setItem(`signal-${key}`,value);} catch { /* Storage is optional. */ }};
const ui = {filter:'all', search:'', period:'60', detail:null};
let config=null, beats=null, model=null, services=[], failed=false, busy=false, lastFetch=null;
let lastTimes=new Map(), newChecks=new Set(), intro=true, nextRefreshAt=Date.now()+30000;
const REFRESH_MS=30000;

function setState(element,state) {
  for (const key of Object.keys(labels)) element.classList.remove(`state-${key}`);
  element.classList.add(`state-${state}`);
}
function badge(state) {return `<span class="service-state state-${state}">${labels[state]}</span>`;}
function actualState(check) {return failed ? 'unknown' : check.state;}
function effectiveChecks(checks) {return checks.map(check=>({...check,state:actualState(check)}));}
function serviceState(service) {return rollup(effectiveChecks(service.checks));}
function checkKind(check) {return check.type==='group' ? 'Sammel' : (check.name.match(/^(INT|EXT)\s/)?.[1] || check.type.toUpperCase());}
function timeline(check,window) {
  const segments=timelineSegments(check,window);
  return `<div class="history-track" title="${esc(checkKind(check))} · letzte 60 Minuten"><svg viewBox="0 0 1000 8" preserveAspectRatio="none" shape-rendering="crispEdges" aria-hidden="true"><rect width="1000" height="8" class="gap"/>${segments.map(segment=>`<rect x="${segment.x0*1000}" y="0" width="${Math.max(0,(segment.x1-segment.x0)*1000)}" height="8" class="state-${segment.state}"/>`).join('')}</svg></div>`;
}
function spark(check,window) {
  const geometry=sparkGeometry(check,window,500,140);
  if (!geometry.points.length) return '<div class="chart-empty">Keine Antwortzeitwerte in diesem Ausschnitt</div>';
  const last=geometry.points.at(-1);
  return `<svg class="sparkline" viewBox="0 0 500 140" preserveAspectRatio="none" aria-label="Antwortzeitkurve, Skala ${esc(geometry.min)} bis ${esc(geometry.max)} Millisekunden">${geometry.paths.map(path=>`<path class="sparkline-line" pathLength="1" d="${path}"/>`).join('')}<circle class="spark-pulse" cx="${last.x}" cy="${last.y}" r="2.5"/><circle cx="${last.x}" cy="${last.y}" r="2.5"/></svg>`;
}
function visibleServices() {
  const search=ui.search.trim().toLocaleLowerCase('de-DE');
  return services.filter(service=>{
    if (search && !`${service.name} ${service.groupName} ${service.checks.map(check=>check.name).join(' ')}`.toLocaleLowerCase('de-DE').includes(search)) return false;
    if (ui.filter==='down' && !['down','pending','unknown'].includes(serviceState(service))) return false;
    return true;
  });
}
// The public hostname is what users reach, so EXT leads the latency column when it exists.
function primaryCheck(service) {return service.checks.find(check=>/^EXT\s/.test(check.name)) || service.checks[0];}
function weakestUptime(service) {
  const values=service.checks.map(check=>check.uptime).filter(value=>typeof value==='number' && Number.isFinite(value) && value>=0 && value<=1);
  return values.length ? Math.min(...values) : null;
}
function row(service,window,index) {
  const state=serviceState(service), primary=primaryCheck(service);
  const fresh=service.checks.some(check=>newChecks.has(check.id))?' fresh':'';
  const reading=state==='up' ? shortMs(primary.ping) : `<span class="svc-alert">${shortLabels[state]}</span>`;
  const kinds=service.checks.map(checkKind).join(' · ');
  return `<article class="svc state-${state}${fresh}" style="--i:${Math.min(index,30)}" tabindex="0" role="button" data-service="${esc(service.id)}" aria-label="${esc(service.name)}, ${labels[state]}, Details öffnen"><span class="svc-dot" aria-hidden="true"></span><span class="svc-name">${esc(service.name)}<small>${esc(kinds)}</small></span><span class="svc-tracks" aria-hidden="true">${service.checks.map(check=>timeline(check,window)).join('')}</span><span class="svc-ms" title="Letzte Antwortzeit · ${esc(checkKind(primary))}">${reading}</span><span class="svc-up" title="Verfügbarkeit letzte 24 h (schwächste Prüfung, aus Gatus)">${shortPct(weakestUptime(service))}</span></article>`;
}
function renderSummary() {
  const state=failed?'unknown':rollup(model.monitors);
  setState($('#overall'),state);
  const titles={up:'Alles läuft',down:'Störung erkannt',pending:'Prüfungen ausstehend',maintenance:'Wartung läuft',unknown:failed?'Datenquelle nicht erreichbar':'Datenstand unvollständig'};
  $('#overall-title').textContent=titles[state];
  const counts=Object.fromEntries(Object.keys(labels).map(key=>[key,effectiveChecks(model.checks).filter(check=>check.state===key).length]));
  const affected=services.filter(service=>serviceState(service)!=='up').map(service=>service.name);
  const events=(config.incidents||[]).length+(config.maintenanceList||[]).length;
  $('#overall-detail').textContent=failed?'Letzte Messdaten bleiben sichtbar. Der aktuelle Zustand ist nicht bestätigt.'
    : state==='up' ? `${services.length} Dienste erreichbar · ${model.checks.length} von ${model.checks.length} Prüfungen ok${events?'':' · keine Meldungen'}`
    : `${counts.up} von ${model.checks.length} Prüfungen ok${affected.length?` · betroffen: ${affected.slice(0,4).join(', ')}${affected.length>4?' …':''}`:''}`;
  const connection=$('#connection-state');
  setState(connection,failed?'unknown':'up');
  connection.innerHTML=`<span class="connection-dot" aria-hidden="true"></span>${failed?'Abruf fehlgeschlagen':'Live'}`;
  const newest=Math.max(...model.monitors.map(check=>parseTime(check.last?.time)).filter(Number.isFinite));
  $('#last-updated').textContent=Number.isFinite(newest)?stamp(newest):'—';
  if (Number.isFinite(newest)) $('#last-updated').dateTime=new Date(newest).toISOString();
  $('#last-updated').title=lastFetch?`Letzter Messpunkt · Abruf ${stamp(lastFetch)}`:'';
  $('#scope-counts').textContent=`${services.length} Dienste · ${model.checks.length} Prüfungen`;
}
function renderGrid() {
  const focus=document.activeElement?.dataset?.service;
  const selected=visibleServices();
  const window=windowFor(model,ui.period);
  let index=0;
  $('#monitor-grid').innerHTML=model.groups.map(group=>{
    const entries=selected.filter(service=>service.groupId===group.id);
    if (!entries.length) return '';
    const state=failed?'unknown':rollup(group.monitors);
    return `<section class="svc-group state-${state}"><h3><span>${esc(group.name)}</span>${state==='up'?`<small>${entries.length}</small>`:`<small class="svc-group-state">${labels[state]}</small>`}</h3><div class="svc-list">${entries.map(service=>row(service,window,index++)).join('')}</div></section>`;
  }).join('');
  $('#monitor-grid').setAttribute('aria-busy','false');
  $('#empty-state').hidden=selected.length>0;
  if (focus) [...document.querySelectorAll('[data-service]')].find(element=>element.dataset.service===focus)?.focus({preventScroll:true});
}
function renderEvents() {
  const incidents=config.incidents || [];
  const maintenance=config.maintenanceList || [];
  $('#events').hidden=!incidents.length && !maintenance.length;
  $('#incidents').innerHTML=incidents.map(incident=>`<article class="incident"><h4>${esc(incident.title)}</h4><p>${esc(incident.content)}</p><small>${esc(incident.style)} · ${stamp(parseTime(incident.createdDate))}</small></article>`).join('');
  $('#maintenance').innerHTML=maintenance.map(item=>`<article class="maintenance-item"><h4>${esc(item.title)}</h4><p>${esc(item.description)}</p><small>${esc(item.status || '')}</small></article>`).join('');
}
function inspector() {
  const service=services.find(item=>item.id===ui.detail);
  if (!service) {if ($('#detail-dialog').open) $('#detail-dialog').close(); return;}
  const window=windowFor(model,ui.period);
  const cursors=new Map([...document.querySelectorAll('.time-cursor')].map(input=>[input.dataset.monitor,input.value]));
  $('#detail-title').textContent=service.name;
  $('#detail-subtitle').textContent=`${service.groupName} · ${service.aggregate?'Sammelzustand, keine zusätzliche unabhängige Prüfung':service.checks.length>1?'INT / EXT im direkten Vergleich':'Veröffentlichte Einzelprüfung'}`;
  $('#detail-body').innerHTML=`<div class="detail-summary">${badge(serviceState(service))}<p>Zeitausschnitt ${stamp(window.start)} – ${stamp(window.end)}<br>EXT wird aus dem Heimnetz geprüft.</p><label class="select-control" for="detail-period">Ausschnitt <select id="detail-period">${[['15','15 Minuten'],['60','60 Minuten'],['all','Verfügbare Historie']].map(([value,label])=>`<option value="${value}"${ui.period===value?' selected':''}>${label}</option>`).join('')}</select></label></div>${service.checks.map(check=>{
    const history=historyFor(check,window);
    const pings=history.filter(beat=>beat.status===1 && Number.isFinite(beat.ping) && beat.ping>=0).map(beat=>beat.ping).sort((a,b)=>a-b);
    const median=medianOf(pings);
    const geometry=sparkGeometry(check,window,500,140);
    return `<section class="detail-check state-${actualState(check)}" data-monitor="${check.id}"><h3>${esc(check.name)} ${badge(actualState(check))}</h3><dl class="metric-row"><div><dt>Letzte Antwortzeit</dt><dd>${actualState(check)==='up'?ms(check.ping):'—'}</dd></div><div><dt>Median im Ausschnitt</dt><dd>${ms(median)}</dd></div><div><dt>Gatus · letzte 24 h</dt><dd>${pct(check.uptime)}</dd></div></dl>${check.type!=='group'?`<div class="chart-axis"><span>Antwortzeit / ms</span><span>${geometry.points.length?`${geometry.min} – ${geometry.max} ms`:'Keine Messung'}</span></div><div class="detail-chart" data-monitor="${check.id}">${spark(check,window)}<span class="chart-cursor" hidden></span></div>`:''}<div class="detail-timeline"><h4>Gemessener Statusverlauf</h4>${timeline(check,window)}</div><div class="chart-axis"><time>${stamp(window.start)}</time><time>${stamp(window.end)}</time></div><label class="cursor-label" for="cursor-${check.id}">Zeit-Cursor · Maus, Touch oder Pfeiltasten</label><input id="cursor-${check.id}" class="time-cursor" type="range" min="0" max="1000" value="${esc(cursors.get(String(check.id))||'1000')}" data-monitor="${check.id}" aria-label="Messzeitpunkt für ${esc(check.name)} wählen"><output class="cursor-readout" id="readout-${check.id}" aria-live="polite"></output><p class="detail-note">${history.length} Messpunkte im gewählten Ausschnitt. Graue Spuren bedeuten Datenlücken. Die 24-h-Verfügbarkeit stammt unabhängig davon direkt aus Gatus.</p><details class="measurements"><summary>Einzelmessungen ansehen</summary><table class="detail-table"><thead><tr><th>Zeit</th><th>Status</th><th>Antwort</th></tr></thead><tbody>${history.slice(-20).reverse().map(beat=>`<tr><td>${stamp(beat.t)}</td><td>${labels[stateOf(beat)]}</td><td>${ms(beat.ping)}</td></tr>`).join('')}</tbody></table><p class="detail-note">Bis zu 20 letzte Punkte in diesem Ausschnitt.</p></details></section>`;
  }).join('')}`;
  for (const cursor of document.querySelectorAll('.time-cursor')) readCursor(cursor.dataset.monitor,Number(cursor.value)/1000);
}
function readCursor(id,fraction) {
  const check=model.monitors.find(check=>String(check.id)===String(id));
  if (!check) return;
  const window=windowFor(model,ui.period);
  const beat=nearestBeat(check,window,fraction);
  const time=window.start+fraction*(window.end-window.start);
  const output=$(`#readout-${id}`);
  output.textContent=beat?`${stamp(beat.t)} · ${labels[stateOf(beat)]} · ${typeof beat.ping==='number'?`${beat.ping} ms`:'Keine Antwortzeit'}${beat.msg?` · ${beat.msg}`:''}`:`${stamp(time)} · Keine Messung in der Nähe`;
  const parent=output.closest('.detail-check');
  const line=parent.querySelector('.chart-cursor');
  if (line) {line.hidden=false; line.style.left=`${fraction*100}%`;}
  parent.querySelector('.time-cursor').value=String(Math.round(fraction*1000));
}
function render() {
  model=buildModel(config,beats,Date.now());
  services=buildServices(model.groups);
  renderSummary(); renderGrid(); renderEvents();
  $('#monitor-grid').classList.toggle('intro',intro);
  if (intro) setTimeout(()=>$('#monitor-grid').classList.remove('intro'),2200);
  intro=false;
  if ($('#detail-dialog').open) inspector();
}
async function getJSON(path) {
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),10000);
  try {
    const response=await fetch(path,{signal:controller.signal,cache:'no-store',credentials:'omit'});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {clearTimeout(timeout);}
}
async function refresh() {
  if (busy) return;
  busy=true;
  $('#refresh-btn').disabled=true;
  $('#refresh-btn').setAttribute('aria-busy','true');
  try {
    // Bereinigte Gatus-Daten vom homelabpi (status-feed), im bisherigen Kuma-Format.
    const feed=await getJSON('/_status-ui/status.json');
    const nextConfig=feed, nextBeats=feed;
    if (feed?.schema!==1 || !Array.isArray(feed.publicGroupList) || !feed.heartbeatList || !feed.uptimeList) throw new Error('Ungültige Statusdaten');
    const fetchedAt=Date.now();
    // Build first: a malformed payload must not replace the last good data and must surface as failed.
    const nextModel=buildModel(nextConfig,nextBeats,fetchedAt);
    buildServices(nextModel.groups);
    config=nextConfig; beats=nextBeats; failed=false; lastFetch=fetchedAt;
    newChecks=new Set(nextModel.monitors.filter(check=>lastTimes.has(check.id) && lastTimes.get(check.id)!==check.last?.time).map(check=>check.id));
    lastTimes=new Map(nextModel.monitors.map(check=>[check.id,check.last?.time]));
    render();
  } catch {
    failed=true;
    if (model) render();
    else {
      setState($('#overall'),'unknown');
      $('#overall-title').textContent='Keine Statusdaten verfügbar';
      $('#overall-detail').textContent='Die Statusdaten konnten nicht abgerufen werden. Ein gesunder Zustand wird nicht angenommen.';
      $('#connection-state').textContent='Abruf fehlgeschlagen';
      $('#monitor-grid').innerHTML='<div class="data-warning" role="alert"><strong>Datenquelle nicht erreichbar.</strong> Bitte erneut aktualisieren.</div>';
      $('#monitor-grid').setAttribute('aria-busy','false');
      $('#events').hidden=true;
    }
  } finally {
    nextRefreshAt=Date.now()+REFRESH_MS;
    busy=false;
    $('#refresh-btn').disabled=false;
    $('#refresh-btn').setAttribute('aria-busy','false');
  }
}
function setMotion(enabled) {
  document.documentElement.dataset.motion=enabled?'on':'off';
  $('#motion-toggle').setAttribute('aria-pressed',String(enabled));
  $('#motion-toggle').setAttribute('aria-label',`Animationen ${enabled?'ausschalten':'einschalten'}`);
  $('#motion-toggle').title=`Animationen ${enabled?'ausschalten':'einschalten'}`;
}
$('#refresh-btn').addEventListener('click',()=>{refresh();window.dispatchEvent(new Event('wyse-health-refresh'));});
$('#search').addEventListener('input',event=>{ui.search=event.target.value;if (model) renderGrid();});
for (const button of document.querySelectorAll('[data-filter]')) button.addEventListener('click',()=>{
  ui.filter=button.dataset.filter;
  for (const item of document.querySelectorAll('[data-filter]')) {item.classList.toggle('is-active',item===button);item.setAttribute('aria-pressed',String(item===button));}
  if (model) renderGrid();
});
$('#motion-toggle').addEventListener('click',()=>{const enabled=document.documentElement.dataset.motion!=='on';setMotion(enabled);store('motion',enabled?'on':'off');});
function gridAction(event) {
  const card=event.target.closest('[data-service]');
  if (!card || (event.type==='keydown' && !['Enter',' '].includes(event.key))) return;
  event.preventDefault();
  ui.detail=card.dataset.service; inspector(); $('#detail-dialog').showModal();
}
$('#monitor-grid').addEventListener('click',gridAction);
$('#monitor-grid').addEventListener('keydown',gridAction);
$('#detail-close').addEventListener('click',()=>$('#detail-dialog').close());
$('#detail-dialog').addEventListener('close',()=>{ui.detail=null;});
$('#detail-dialog').addEventListener('click',event=>{
  if (event.target!==$('#detail-dialog')) return;
  const rect=event.target.getBoundingClientRect();
  if (event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom) event.target.close();
});
$('#detail-body').addEventListener('input',event=>{if (event.target.matches('.time-cursor')) readCursor(event.target.dataset.monitor,Number(event.target.value)/1000);});
$('#detail-body').addEventListener('change',event=>{if (event.target.id==='detail-period') {ui.period=event.target.value;renderGrid();inspector();$('#detail-period').focus();}});
$('#detail-body').addEventListener('pointermove',event=>{
  const chart=event.target.closest('.detail-chart');
  if (!chart) return;
  const rect=chart.getBoundingClientRect();
  readCursor(chart.dataset.monitor,Math.min(1,Math.max(0,(event.clientX-rect.left)/rect.width)));
});
document.addEventListener('keydown',event=>{
  if (event.key==='/' && !event.ctrlKey && !event.metaKey && !event.altKey && !['INPUT','SELECT','TEXTAREA'].includes(event.target.tagName) && !$('#detail-dialog').open) {event.preventDefault();$('#search').focus();}
});
setMotion(stored('motion')!=='off' && !matchMedia('(prefers-reduced-motion: reduce)').matches);
function clock() {
  const left=Math.max(0,Math.ceil((nextRefreshAt-Date.now())/1000));
  $('#next-refresh').textContent=busy?'Abruf läuft …':`Abruf in ${left} s`;
  $('#refresh-meter').style.setProperty('--progress',String(1-Math.min(1,left*1000/REFRESH_MS)));
}
clock(); setInterval(clock,1000);
// Status is aged independently of requests; sleeping/background tabs do not retain false green.
setInterval(()=>{if (model && !busy) {const next=buildModel(config,beats,Date.now());if (next.monitors.some((check,index)=>check.state!==model.monitors[index]?.state)) render();}},5000);
setInterval(()=>{if (!document.hidden && Date.now()>=nextRefreshAt) refresh();},1000);
document.addEventListener('visibilitychange',()=>{if (!document.hidden) {if (model) render();refresh();}});
refresh();
// Theme: dark by default, light stays available and is remembered.
function setTheme(theme) {
  if (theme==='light') document.documentElement.dataset.theme='light'; else delete document.documentElement.dataset.theme;
  const next=theme==='light'?'Dunkles Design':'Helles Design';
  $('#theme-toggle').setAttribute('aria-label',next); $('#theme-toggle').title=next;
  document.querySelector('meta[name="theme-color"]').content=theme==='light'?'#142238':'#060b16';
}
setTheme(stored('theme')==='light'?'light':'dark');
$('#theme-toggle').addEventListener('click',()=>{const theme=document.documentElement.dataset.theme==='light'?'dark':'light';setTheme(theme);store('theme',theme);});

// Pointer light: background grid spotlight and per-panel glow (decorative only).
const ambient=document.querySelector('.ambient');
let pointerFrame=0;
document.addEventListener('pointermove',event=>{
  if (pointerFrame) return;
  pointerFrame=requestAnimationFrame(()=>{
    pointerFrame=0;
    ambient.style.setProperty('--mx',`${event.clientX}px`); ambient.style.setProperty('--my',`${event.clientY}px`);
    const target=event.target.closest?.('.svc-group, .hero, .wh-card');
    if (target) {const rect=target.getBoundingClientRect(); target.style.setProperty('--x',`${event.clientX-rect.left}px`); target.style.setProperty('--y',`${event.clientY-rect.top}px`);}
  });
},{passive:true});

// Decorative constellation: drifting nodes linked by faint lines. Not a network diagram.
(()=>{
  const canvas=$('#constellation'); const ctx=canvas.getContext('2d');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let nodes=[], w=0, h=0, frame=0;
  const resize=()=>{
    const dpr=Math.min(2,devicePixelRatio||1); w=innerWidth; h=innerHeight;
    canvas.width=w*dpr; canvas.height=h*dpr; ctx.setTransform(dpr,0,0,dpr,0,0);
    const count=Math.round(Math.min(45,w*h/36000));
    nodes=Array.from({length:count},()=>({x:Math.random()*w,y:Math.random()*h,vx:(Math.random()-.5)*.14,vy:(Math.random()-.5)*.14}));
  };
  const draw=()=>{
    frame=0;
    const active=document.documentElement.dataset.motion==='on' && !reduced.matches && !document.hidden;
    if (!active) {ctx.clearRect(0,0,w,h); return;}
    const light=document.documentElement.dataset.theme==='light';
    ctx.clearRect(0,0,w,h);
    for (const node of nodes) {node.x=(node.x+node.vx+w)%w; node.y=(node.y+node.vy+h)%h;}
    for (let i=0;i<nodes.length;i++) for (let j=i+1;j<nodes.length;j++) {
      const dx=nodes[i].x-nodes[j].x, dy=nodes[i].y-nodes[j].y, d=Math.hypot(dx,dy);
      if (d<150) {ctx.strokeStyle=light?`rgba(36,91,215,${.08*(1-d/150)})`:`rgba(110,160,255,${.15*(1-d/150)})`; ctx.lineWidth=1; ctx.beginPath(); ctx.moveTo(nodes[i].x,nodes[i].y); ctx.lineTo(nodes[j].x,nodes[j].y); ctx.stroke();}
    }
    ctx.fillStyle=light?'rgba(36,91,215,.25)':'rgba(140,180,255,.45)';
    for (const node of nodes) {ctx.beginPath(); ctx.arc(node.x,node.y,1.2,0,Math.PI*2); ctx.fill();}
    frame=requestAnimationFrame(draw);
  };
  const start=()=>{if (!frame) frame=requestAnimationFrame(draw);};
  resize(); start();
  addEventListener('resize',()=>{resize(); start();});
  new MutationObserver(start).observe(document.documentElement,{attributes:true,attributeFilter:['data-motion','data-theme']});
  document.addEventListener('visibilitychange',start);
  reduced.addEventListener?.('change',start);
})();
