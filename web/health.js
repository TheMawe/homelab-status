// Read-only host health model and view. No commands or control endpoints.
const finite=value=>typeof value==='number' && Number.isFinite(value) && value>=0 ? value : null;
const fmt=(value,d=1)=>finite(value)===null?'—':value.toLocaleString('de-DE',{maximumFractionDigits:d,minimumFractionDigits:d});
function point(r,a){const v=a*Math.PI/180;return {x:150+r*Math.cos(v),y:150+r*Math.sin(v)};}
function arc(r,a,b){const p=point(r,a),q=point(r,b);return `M ${p.x.toFixed(3)} ${p.y.toFixed(3)} A ${r} ${r} 0 ${b-a>180?1:0} 1 ${q.x.toFixed(3)} ${q.y.toFixed(3)}`;}
export function gauge(id,value,max,unit,label,warn,high,caption){
 const known=finite(value)!==null,angle=140+260*Math.min(1,(known?value:0)/max);
 let ticks='';for(let i=0;i<=40;i++){const a=140+260*i/40,p=point(112,a),q=point(i%10?108:104,a);ticks+=`<path d="M ${p.x} ${p.y} L ${q.x} ${q.y}" class="wh-tick${i%10?'':' wh-major'}"/>`;}
 const end=point(123,angle);
 const marks=known?`<path d="${arc(123,140,Math.max(140.01,angle))}" class="wh-value-arc"/><circle cx="${end.x}" cy="${end.y}" r="4" class="wh-end"/>`:'';
 return `<svg viewBox="0 0 300 275" aria-hidden="true"><path d="${arc(136,140,400)}" class="wh-rim"/><path d="${arc(135,140+260*warn/max,140+260*high/max)}" class="wh-zone wh-yellow"/><path d="${arc(135,140+260*high/max,400)}" class="wh-zone wh-red"/><path d="${arc(123,140,400)}" class="wh-base"/>${marks}${ticks}<circle cx="150" cy="150" r="82" class="wh-dotted"/></svg><div class="wh-readout"><strong>${known?fmt(value,value%1?1:0):'—'}<span>${unit}</span></strong><small>${label}</small></div><div class="wh-range"><span>0${unit}</span><span>${max}${unit}</span></div><div class="wh-caption">${known?caption:'Keine aktuelle Messung'}</div>`;
}
const bounded=(value,max)=>finite(value)!==null && value<=max ? value : null;
const parsedTime=value=>typeof value==='string'?Date.parse(value):NaN;
const ageValid=(value,now,age=600000)=>Number.isFinite(parsedTime(value)) && now-parsedTime(value)<=age && now-parsedTime(value)>=-60000;
export function buildHealth(raw,now=Date.now(),failed=false) {
  const time=parsedTime(raw?.collected_at);
  const fresh=!failed && raw?.schema===1 && ageValid(raw?.collected_at,now,180000);
  const h=raw?.host || {}, m=h.memory || {};
  const total=finite(m.total_bytes), available=finite(m.available_bytes);
  const backup=(id)=>{
    const b=raw?.backups?.[id] || {};
    let state=fresh && ageValid(b.checked_at,now) && ['ok','warning','error','running'].includes(b.state) ? b.state : 'unknown';
    const last=parsedTime(b.last_success_at);
    const done=state==='ok'||state==='warning';
    if(done && (!Number.isFinite(last) || last>now+60000)) state='unknown';
    else if(done && now-last>30*3600000) state='stale';
    if(id==='guests' && (state==='ok'||state==='warning') && (!Number.isInteger(b.expected_count) || b.expected_count<=0 || b.completed_count!==b.expected_count))state='unknown';
    return {state,last:Number.isFinite(last)&&last<=now+60000?last:null,expected:Number.isInteger(b.expected_count)&&b.expected_count>0?b.expected_count:null,completed:Number.isInteger(b.completed_count)&&b.completed_count>=0?b.completed_count:null};
  };
  const storage=['pool','root','data','backup'].map(id=>{
    const s=Array.isArray(raw?.storage)?raw.storage.find(s=>s?.id===id):null;
    const state=fresh && ['ok','missing'].includes(s?.state) ? s.state : 'unknown';
    return {id,state,usedPercent:state==='ok'?bounded(s.used_percent,100):null,total:state==='ok'?finite(s.total_bytes):null,available:state==='ok'?finite(s.available_bytes):null,metadata:state==='ok'?bounded(s.metadata_percent,100):null};
  });
  const smart=fresh && ageValid(raw?.smart?.checked_at,now) && ['passed','failed'].includes(raw?.smart?.state) ? raw.smart.state : 'unknown';
  return {fresh,time,temperature:fresh?bounded(h.temperature_c,150):null,critical:fresh?bounded(h.temperature_critical_c,150):null,cpu:fresh?bounded(h.cpu_percent,100):null,memoryPercent:fresh && total>0 && available!==null && available<=total ? (1-available/total)*100 : null,memoryAvailable:fresh?available:null,swap:fresh?finite(m.swap_used_bytes):null,uptime:fresh?finite(h.uptime_seconds):null,memoryPressure:fresh?bounded(h.pressure?.memory_some_avg10,100):null,ioPressure:fresh?bounded(h.pressure?.io_some_avg10,100):null,storage,backups:{restic:backup('restic'),guests:backup('guests')},smart};
}

// homelabpi (Raspberry Pi 2): kleinere Variante, gleiche Regeln (nur frische Daten zählen).
export function buildPiHealth(raw,now=Date.now(),failed=false) {
  const time=parsedTime(raw?.collected_at);
  const fresh=!failed && raw?.schema===1 && ageValid(raw?.collected_at,now,180000);
  const h=raw?.host || {}, m=h.memory || {}, sd=raw?.sd || {};
  const total=finite(m.total_bytes), available=finite(m.available_bytes);
  const service=id=>fresh && ['ok','down'].includes(raw?.services?.[id]) ? raw.services[id] : 'unknown';
  const seen=parsedTime(raw?.power?.undervoltage_seen_at);
  return {fresh,time,
    temperature:fresh?bounded(h.temperature_c,150):null,
    cpu:fresh?bounded(h.cpu_percent,100):null,
    memoryPercent:fresh && total>0 && available!==null && available<=total ? (1-available/total)*100 : null,
    memoryAvailable:fresh?available:null,
    uptime:fresh?finite(h.uptime_seconds):null,
    sdPercent:fresh?bounded(sd.used_percent,100):null, sdAvailable:fresh?finite(sd.available_bytes):null,
    power:fresh && ['ok','undervoltage'].includes(raw?.power?.state) ? raw.power.state : 'unknown',
    undervoltageSeen:fresh && Number.isFinite(seen) ? seen : null,
    services:{adguard:service('adguard'),gatus:service('gatus'),tailscale:service('tailscale')}};
}
