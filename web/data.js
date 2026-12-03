export function medianOf(values) {
  const sorted=values.filter(value=>Number.isFinite(value) && value>=0).sort((a,b)=>a-b);
  if (!sorted.length) return null;
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
}
export function parseTime(value) {
  if (typeof value !== 'string') return NaN;
  let time=value.replace(' ', 'T');
  if (!/(Z|[+-]\d\d:\d\d)$/.test(time)) time+='Z';
  return Date.parse(time);
}
export function stateOf(beat) {
  switch (beat?.status) {
    case 0: return 'down';
    case 1: return 'up';
    case 2: return 'pending';
    case 3: return 'maintenance';
    default: return 'unknown';
  }
}
export function rollup(monitors) {
  if (!Array.isArray(monitors) || !monitors.length) return 'unknown';
  const priority=['down','pending','unknown','maintenance','up'];
  const states=Array.from(monitors,monitor=>priority.includes(monitor?.state) ? monitor.state : 'unknown');
  return priority.find(state=>states.includes(state));
}
export function windowFor(model, period) {
  const end=model.now;
  if (period !== 'all') return {start:end-Number(period)*60000,end};
  let earliest=Infinity;
  for (const monitor of model.monitors || []) {
    for (const beat of Array.isArray(monitor?.history) ? monitor.history : []) {
      const t=parseTime(beat?.time);
      if (Number.isFinite(t) && t<=end) earliest=Math.min(earliest,t);
    }
  }
  return {start:Number.isFinite(earliest) ? earliest : end-60000,end};
}
function normalizedHistory(history) {
  const beats=new Map();
  for (const beat of Array.isArray(history) ? history : []) {
    const t=parseTime(beat?.time);
    if (Number.isFinite(t)) beats.set(t,{...beat,t});
  }
  return [...beats.values()].sort((a,b)=>a.t-b.t);
}
export function historyFor(monitor, window) {
  if (!Number.isFinite(window?.start) || !Number.isFinite(window?.end) || window.start>window.end) return [];
  return normalizedHistory(monitor?.history).filter(beat=>beat.t>=window.start && beat.t<=window.end);
}
export function timelineSegments(monitor, window) {
  const history=historyFor(monitor,window);
  if (!history.length || window.end<=window.start) return [];
  const span=window.end-window.start;
  const segments=[];
  for (let index=0;index<history.length;index++) {
    const beat=history[index], next=history[index+1];
    const end=Math.min(window.end,next && next.t-beat.t<=90000 ? next.t : beat.t+60000);
    if (end>beat.t) segments.push({x0:(beat.t-window.start)/span,x1:(end-window.start)/span,state:stateOf(beat)});
  }
  return segments;
}
export function sparkGeometry(monitor, window, width=360, height=64) {
  const history=historyFor(monitor,window);
  if (!history.length || window.end<=window.start || !Number.isFinite(width) || width<=0 || !Number.isFinite(height) || height<8) return {paths:[],points:[],min:null,max:null};
  const measured=history.filter(beat=>stateOf(beat)==='up' && Number.isFinite(beat.ping) && beat.ping>=0);
  if (!measured.length) return {paths:[],points:[],min:null,max:null};
  const min=Math.min(...measured.map(beat=>beat.ping)), max=Math.max(...measured.map(beat=>beat.ping));
  const points=measured.map(beat=>({
    x:(beat.t-window.start)/(window.end-window.start)*width,
    y:max===min ? height/2 : 4+(max-beat.ping)/(max-min)*(height-8),
    beat,
  }));
  const byTime=new Map(points.map(point=>[point.beat.t,point]));
  const paths=[];
  let previous=null;
  for (const beat of history) {
    const point=byTime.get(beat.t);
    if (!point) {previous=null; continue;}
    if (!previous || beat.t-previous.t>90000) paths.push(`M${point.x},${point.y}`);
    else paths[paths.length-1]+=` L${point.x},${point.y}`;
    previous=beat;
  }
  return {paths,points,min,max};
}
export function nearestBeat(monitor, window, fraction) {
  if (!Number.isFinite(fraction) || fraction<0 || fraction>1) return null;
  const history=historyFor(monitor,window);
  if (!history.length) return null;
  const target=window.start+(window.end-window.start)*fraction;
  let nearest=null, distance=Infinity;
  for (const beat of history) {
    const delta=Math.abs(beat.t-target);
    if (delta<distance) {nearest=beat; distance=delta;}
  }
  return distance<=90000 ? nearest : null;
}
export function buildModel(config, data, now = Date.now()) {
  const groups = (config.publicGroupList || []).map(group => ({...group, monitors:group.monitorList.map(monitor => {
    const history = normalizedHistory(data.heartbeatList?.[monitor.id]);
    const last = history.at(-1);
    const age=now-parseTime(last?.time);
    const stale=!Number.isFinite(age) || age>180000 || age < -60000;
    return {...monitor, history, last, stale, state:stale ? 'unknown' : stateOf(last), ping:last?.ping ?? null, uptime:data.uptimeList?.[`${monitor.id}_24`] ?? null, groupId:group.id};
  })}));
  const monitors = groups.flatMap(group => group.monitors);
  return {groups, monitors, checks:monitors.filter(m=>m.type !== 'group'), aggregates:monitors.filter(m=>m.type === 'group'), now};
}
export function buildServices(groups) {
  const services=[];
  for (const group of groups) {
    const grouped=new Map();
    for (const monitor of group.monitors) {
      const name=monitor.type === 'group' ? monitor.name : monitor.name.replace(/^(INT|EXT)\s+/,'');
      const key=monitor.type === 'group' ? `aggregate-${monitor.id}` : name;
      if (!grouped.has(key)) grouped.set(key,{id:`${group.id}-${monitor.id}`,name,groupId:group.id,groupName:group.name,aggregate:monitor.type==='group',checks:[]});
      grouped.get(key).checks.push(monitor);
    }
    services.push(...grouped.values());
  }
  return services;
}
