import {buildHealth,buildPiHealth,gauge} from './health.js';
const number=(n,d=1)=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('de-DE',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const bytes=n=>n===null?'—':`${number(n/1073741824)} GiB`;
const date=n=>Number.isFinite(n)?new Date(n).toLocaleString('de-DE',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'Kein Erfolg nachgewiesen';
const time=n=>new Date(n).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'});
function shortDate(n,now=Date.now()){
 if(!Number.isFinite(n))return 'kein Erfolg';
 const day=d=>new Date(d).toDateString();
 if(day(n)===day(now))return `heute ${time(n)}`;
 if(day(n)===day(now-86400000))return `gestern ${time(n)}`;
 return new Date(n).toLocaleString('de-DE',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
}
// Last offsite copy is not measured by the collector; it is maintained by hand from the handbook.
const OFFSITE={date:'16.11.2026',note:'laut Doku'};
const descriptors={temp:['Temperatur · CPU-Package','Die Randbereiche sind eigene Warnschwellen ab 70 und 85 °C, keine Herstellergrenzen. Die gemeldete kritische Hardwaregrenze steht separat daneben. Eine einzelne Messung sagt nichts über Tageshöchstwerte aus.'],cpu:['CPU · Auslastung aller Kerne','Die Auslastung wird über eine Sekunde aus CPU-Zählern gemessen. Hohe Nutzung ist nicht automatisch ein Defekt. Farbige Bereiche markieren hohe Nutzung; für eine Überlastungsdiagnose sind Dauer und Wartedruck relevant.'],ram:['RAM · verfügbare Reserve','Die Skala verwendet 1 − MemAvailable / MemTotal. Zurückgewinnbarer Cache zählt damit nicht unnötig als knapper Speicher. Belegter Swap allein beweist keinen aktuellen Engpass.']};
const statusLabels={ok:'Job erfolgreich',error:'Fehlgeschlagen',running:'Läuft gerade',unknown:'Unbekannt',stale:'Erfolg über 30 h alt',warning:'Gesichert, HA nicht eingefroren'};
export function mountHealth(root){
 if(!root)return; // Older cached HTML must keep its service dashboard functional.
 let payload=null,failed=false,busy=false,detail=null,signature='',lastAttempt=0;
 function render(force=false){
  const h=buildHealth(payload,Date.now(),failed),s=JSON.stringify(h)+detail;
  if(!force&&s===signature)return;signature=s;
  const focus=root.contains(document.activeElement)?document.activeElement.dataset.whDetail:null;
  const more=root.querySelector('.wh-more')?.open||false;
  const instrument=(id,title,value,max,unit,warn,critical,foot)=>`<button class="wh-mini${id==='temp'&&value!==null&&value>=85?' wh-critical':''}" type="button" data-wh-detail="${id}" aria-expanded="${detail===id}" aria-controls="wh-inspector" title="${title}: Einordnung anzeigen"><span class="wh-dial">${gauge(id,value,max,unit,title,warn,critical,'')}</span><span class="wh-mini-label">${title}<small>${foot}</small></span></button>`;
  const storageNames={pool:['Gäste-Pool','Container & VM-Disks'],root:['System','Proxmox OS'],data:['Daten-SSD','Fotos & Nextcloud'],backup:['Backup-HDD','Sicherungen']};
  const storage=h.storage.map(d=>{
   const [name,sub]=storageNames[d.id],mount=['data','backup'].includes(d.id),known=d.state==='ok'&&d.usedPercent!==null;
   const state=d.state==='missing'?'nicht eingehängt':d.state==='unknown'?'unbekannt':mount?'eingehängt':'gemessen';
   return `<div class="wh-disk${d.state==='missing'?' wh-fault':''}" title="${sub} · ${known?bytes(d.available)+' frei':'keine bestätigte Kapazität'} · ${state}"><span class="wh-disk-name">${name}</span><span class="wh-bar${known&&d.usedPercent>=90?' wh-bar-high':''}" role="meter" aria-label="${name} belegt" aria-valuemin="0" aria-valuemax="100" ${known?`aria-valuenow="${d.usedPercent.toFixed(1)}"`:'aria-valuetext="Unbekannt"'}><span style="width:${known?d.usedPercent:0}%"></span></span><span class="wh-disk-value">${known?number(d.usedPercent,0)+' %':d.state==='missing'?'fehlt':'—'}</span></div>`;
  }).join('');
  const backup=(id,title,extra='')=>{const b=h.backups[id];return `<div class="wh-job wh-backup-${b.state}" title="${statusLabels[b.state]} · ${date(b.last)}${b.state==='warning'?' · alle Archive geschrieben, nur das Einfrieren der HA-VM hat nicht geklappt':''}"><span class="wh-job-symbol" aria-hidden="true">${b.state==='ok'?'✓':b.state==='error'||b.state==='warning'?'!':'?'}</span><span class="wh-job-name">${title}</span><span class="wh-job-time">${b.state==='ok'||b.state==='warning'?shortDate(b.last):statusLabels[b.state]}${b.state==='ok'||b.state==='warning'?extra:''}${b.state==='warning'?' · Hinweis':''}</span></div>`;};
  const guests=h.backups.guests,guestCount=guests.completed!==null&&guests.expected!==null?` · ${guests.completed}/${guests.expected}`:'';
  root.classList.toggle('wh-stale',!h.fresh);
  root.innerHTML=`<section class="wh-card"><div class="wh-row">
  <div class="wh-host"><h2>Wyse 5070</h2><p>Proxmox-Host</p><p class="wh-stamp"><span id="wh-freshness">${h.fresh?'Messung aktuell':'Keine frischen Messdaten'}</span> <time id="wh-collected" ${Number.isFinite(h.time)?`datetime="${new Date(h.time).toISOString()}"`:''}>${Number.isFinite(h.time)?time(h.time):'—'}</time></p></div>
  <div class="wh-instruments">${instrument('temp','Temperatur',h.temperature,110,'°C',70,85,h.temperature===null?'Sensor unbekannt':h.temperature>=85?'kritisch':h.temperature>=70?'erhöht':'CPU-Package')}${instrument('cpu','CPU',h.cpu,100,'%',80,95,'4 Kerne')}${instrument('ram','RAM',h.memoryPercent,100,'%',80,90,h.memoryAvailable===null?'—':bytes(h.memoryAvailable)+' frei')}</div>
  <div class="wh-block"><h3>Speicher</h3>${storage}</div>
  <div class="wh-block"><h3>Sicherungen</h3>${backup('restic','Fotos &amp; Nextcloud')}${backup('guests','Container &amp; HA',guestCount)}<div class="wh-job wh-backup-unknown" title="Wird nicht automatisch gemessen"><span class="wh-job-symbol" aria-hidden="true">↗</span><span class="wh-job-name">Außer Haus</span><span class="wh-job-time">${OFFSITE.date.slice(0,6)} · ${OFFSITE.note}</span></div></div>
  </div>
  <div id="wh-inspector" class="wh-inspector" ${detail?'':'hidden'}><h3>${detail?descriptors[detail][0]:''}</h3><p>${detail?descriptors[detail][1]:''}${detail==='temp'?` Hardwaregrenze: ${number(h.critical,0)} °C.`:''}</p></div>
  <details class="wh-more"${more?' open':''}><summary>Mehr zum Wyse</summary><div class="wh-context"><span>Laufzeit <b>${h.uptime===null?'—':Math.floor(h.uptime/86400)+' Tage'}</b></span><span>RAM-Wartedruck <b>${number(h.memoryPressure,2)} %</b></span><span>I/O-Wartedruck <b>${number(h.ioPressure,2)} %</b></span><span>Swap belegt <b>${bytes(h.swap)}</b></span><span>Pool-Metadaten <b>${number(h.storage[0].metadata,2)} %</b></span><span>Interne SSD <b>${h.smart==='passed'?'SMART bestanden':h.smart==='failed'?'SMART auffällig':'SMART unbekannt'}</b></span><span>Messdaten <b>${Number.isFinite(h.time)?date(h.time):'—'}</b></span></div><p>Freier Platz je Laufwerk steht im Tooltip. Temperatur-Warnbereiche ab 70 / 85 °C sind eigene vorsorgliche Schwellen; hohe CPU- oder RAM-Nutzung allein ist kein Defekt. Ohne frische Messung (maximal drei Minuten) gibt es keine aktuelle Gesundheitsbewertung. Ein Backup-Erfolg über 30 Stunden gilt als veraltet; erfolgreicher Job ≠ getestete Wiederherstellung. Die Kopie außer Haus wird nicht automatisch gemessen. Laufwerke werden anhand Dateisystemtyp und erwarteter Kennung geprüft, SMART ist keine Lebensdauerprognose. Keine automatischen Reparaturen. Prüfungen und diese Seite laufen auf dem homelabpi; der Weg von außen führt aber über den Proxy auf dem Wyse. Fällt der Wyse ganz aus, ist die Seite nur noch im Heimnetz direkt am homelabpi erreichbar.</p></details></section>`;
  if(focus)root.querySelector(`[data-wh-detail="${focus}"]`)?.focus({preventScroll:true});
 }
 root.addEventListener('click',event=>{const button=event.target.closest('[data-wh-detail]');if(button){detail=detail===button.dataset.whDetail?null:button.dataset.whDetail;render(true);}});
 async function refresh(){
  if(busy)return;busy=true;lastAttempt=Date.now();const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);
  try{const response=await fetch('/_status-ui/wyse-health.json',{signal:controller.signal,cache:'no-store',credentials:'omit'});if(!response.ok)throw new Error('unavailable');const next=await response.json();if(next?.schema!==1||!next.host||!Array.isArray(next.storage)||!Number.isFinite(buildHealth(next).time))throw new Error('invalid');payload=next;failed=false;}catch{failed=true;}finally{clearTimeout(timeout);busy=false;render();}
 }
 render();refresh();setInterval(()=>{render();if(!document.hidden&&Date.now()-lastAttempt>=30000)refresh();},5000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();refresh();}});
 window.addEventListener('wyse-health-refresh',refresh);
}

const piDescriptors={temp:['Temperatur · Raspberry Pi','Eigene Warnschwellen ab 70 und 80 °C. Der Pi 2 drosselt sich erst bei 85 °C selbst; im Gehäuse im Rack sind 40–55 °C normal.'],cpu:['CPU · Auslastung aller 4 Kerne','Mittelwert über die letzten 30 Sekunden. Kurze Spitzen beim Laden der AdGuard-Filter sind normal.'],ram:['RAM · verfügbare Reserve','1 GB gesamt. AdGuard (rund 160 MB) und Gatus teilen sich den Speicher; Cache zählt nicht als belegt.']};
export function mountPiHealth(root){
 if(!root)return;
 let payload=null,failed=false,busy=false,detail=null,signature='',lastAttempt=0;
 function render(force=false){
  const h=buildPiHealth(payload,Date.now(),failed),s=JSON.stringify(h)+detail;
  if(!force&&s===signature)return;signature=s;
  const focus=root.contains(document.activeElement)?document.activeElement.dataset.whDetail:null;
  const instrument=(id,title,value,max,unit,warn,critical,foot)=>`<button class="wh-mini${id==='temp'&&value!==null&&value>=80?' wh-critical':''}" type="button" data-wh-detail="${id}" aria-expanded="${detail===id}" aria-controls="pi-inspector" title="${title}: Einordnung anzeigen"><span class="wh-dial">${gauge(id,value,max,unit,title,warn,critical,'')}</span><span class="wh-mini-label">${title}<small>${foot}</small></span></button>`;
  const known=h.sdPercent!==null;
  const sd=`<div class="wh-disk" title="${known?bytes(h.sdAvailable)+' frei':'keine Messung'}"><span class="wh-disk-name">SD-Karte</span><span class="wh-bar${known&&h.sdPercent>=90?' wh-bar-high':''}" role="meter" aria-label="SD-Karte belegt" aria-valuemin="0" aria-valuemax="100" ${known?`aria-valuenow="${h.sdPercent.toFixed(1)}"`:'aria-valuetext="Unbekannt"'}><span style="width:${known?h.sdPercent:0}%"></span></span><span class="wh-disk-value">${known?number(h.sdPercent,0)+' %':'—'}</span></div>`;
  const row=(state,name,text,title)=>`<div class="wh-job wh-backup-${state==='ok'?'ok':state==='unknown'?'unknown':'error'}" title="${title}"><span class="wh-job-symbol" aria-hidden="true">${state==='ok'?'✓':state==='unknown'?'?':'!'}</span><span class="wh-job-name">${name}</span><span class="wh-job-time">${text}</span></div>`;
  const powerText=h.power==='ok'?(h.undervoltageSeen?'jetzt ok':'stabil'):h.power==='undervoltage'?'Unterspannung':'unbekannt';
  const powerTitle=h.undervoltageSeen?`Unterspannung zuletzt ${date(h.undervoltageSeen)} (seit Dienststart)`:'Keine Unterspannung seit Dienststart';
  const powerState=h.power==='ok'&&h.undervoltageSeen?'unknown':h.power==='undervoltage'?'down':h.power;
  const svc=(id,name,what)=>row(h.services[id],name,h.services[id]==='ok'?'läuft':h.services[id]==='down'?'gestört':'unbekannt',what);
  root.classList.toggle('wh-stale',!h.fresh);
  root.innerHTML=`<section class="wh-card"><div class="wh-row">
  <div class="wh-host"><h2>homelabpi</h2><p>Raspberry Pi 2 · Prüfungen &amp; DNS</p><p class="wh-stamp"><span>${h.fresh?'Messung aktuell':'Keine frischen Messdaten'}</span> <time ${Number.isFinite(h.time)?`datetime="${new Date(h.time).toISOString()}"`:''}>${Number.isFinite(h.time)?time(h.time):'—'}</time></p></div>
  <div class="wh-instruments">${instrument('temp','Temperatur',h.temperature,100,'°C',70,80,h.temperature===null?'Sensor unbekannt':h.temperature>=80?'kritisch':h.temperature>=70?'erhöht':'SoC')}${instrument('cpu','CPU',h.cpu,100,'%',80,95,'4 Kerne')}${instrument('ram','RAM',h.memoryPercent,100,'%',80,90,h.memoryAvailable===null?'—':bytes(h.memoryAvailable)+' frei')}</div>
  <div class="wh-block"><h3>System</h3>${sd}${row(powerState,'Stromversorgung',powerText,powerTitle)}<div class="wh-job wh-backup-unknown"><span class="wh-job-symbol" aria-hidden="true">⏱</span><span class="wh-job-name">Laufzeit</span><span class="wh-job-time">${h.uptime===null?'—':h.uptime<3600?Math.floor(h.uptime/60)+' min':h.uptime<86400?Math.floor(h.uptime/3600)+' h':Math.floor(h.uptime/86400)+' Tage'}</span></div></div>
  <div class="wh-block"><h3>Dienste</h3>${svc('gatus','Gatus','Prüft alle Dienste, liefert diese Seite')}${svc('adguard','AdGuard','Zweiter DNS mit Werbefilter')}${svc('tailscale','Tailscale','Zugang von unterwegs, zweiter DNS im Tailnet')}</div>
  </div>
  <div id="pi-inspector" class="wh-inspector" ${detail?'':'hidden'}><h3>${detail?piDescriptors[detail][0]:''}</h3><p>${detail?piDescriptors[detail][1]:''}</p></div></section>`;
  if(focus)root.querySelector(`[data-wh-detail="${focus}"]`)?.focus({preventScroll:true});
 }
 root.addEventListener('click',event=>{const button=event.target.closest('[data-wh-detail]');if(button){detail=detail===button.dataset.whDetail?null:button.dataset.whDetail;render(true);}});
 async function refresh(){
  if(busy)return;busy=true;lastAttempt=Date.now();const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);
  try{const response=await fetch('/_status-ui/pi-health.json',{signal:controller.signal,cache:'no-store',credentials:'omit'});if(!response.ok)throw new Error('unavailable');const next=await response.json();if(next?.schema!==1||!next.host||!Number.isFinite(buildPiHealth(next).time))throw new Error('invalid');payload=next;failed=false;}catch{failed=true;}finally{clearTimeout(timeout);busy=false;render();}
 }
 render();refresh();setInterval(()=>{render();if(!document.hidden&&Date.now()-lastAttempt>=30000)refresh();},5000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden){render();refresh();}});
 window.addEventListener('wyse-health-refresh',refresh);
}
