import test from 'node:test';
import assert from 'node:assert/strict';
import * as health from './health.js';
import {mountHealth} from './health-view.js';
const now=Date.parse('2026-10-30T17:00:00Z');
const sample=()=>({schema:1,collected_at:new Date(now).toISOString(),host:{temperature_c:43,temperature_critical_c:105,cpu_percent:0,uptime_seconds:100,memory:{total_bytes:1000,available_bytes:400,swap_used_bytes:20},pressure:{memory_some_avg10:0,io_some_avg10:.1}},storage:[{id:'data',state:'ok',used_percent:10,total_bytes:100,available_bytes:90}],backups:{restic:{state:'ok',last_success_at:new Date(now-3600000).toISOString(),checked_at:new Date(now).toISOString()},guests:{state:'ok',last_success_at:new Date(now-3600000).toISOString(),checked_at:new Date(now).toISOString(),expected_count:13,completed_count:13}},smart:{state:'passed',checked_at:new Date(now).toISOString()}});
test('cached old HTML without host root does not break the service dashboard',()=>{assert.doesNotThrow(()=>mountHealth(null));});
test('object timestamps cannot throw or preserve a falsely green model',()=>{
 const s=sample();s.collected_at={toString:null};assert.equal(health.buildHealth(s,now).fresh,false);
 const b=sample();b.backups.restic.checked_at={toString:null};b.backups.guests.last_success_at={toString:null};
 const r=health.buildHealth(b,now);assert.equal(r.backups.restic.state,'unknown');assert.equal(r.backups.guests.state,'unknown');
});
test('real zero stays known and MemAvailable determines RAM usage',()=>{
 assert.equal(typeof health.buildHealth,'function');
 const r=health.buildHealth(sample(),now);assert.equal(r.fresh,true);assert.equal(r.cpu,0);assert.equal(r.memoryPercent,60);assert.equal(r.temperature,43);
});
test('missing stale future and failed responses hide all current metrics',()=>{
 for(const raw of [null,{}, {...sample(),schema:2},{...sample(),collected_at:'invalid'},{...sample(),collected_at:new Date(now-180001).toISOString()},{...sample(),collected_at:new Date(now+60001).toISOString()}]){
  const r=health.buildHealth(raw,now);assert.equal(r.fresh,false);assert.equal(r.temperature,null);assert.equal(r.memoryPercent,null);
 }
 assert.equal(health.buildHealth(sample(),now,true).cpu,null);
});
test('storage does not show capacity of a missing or mismatched mount',()=>{
 const s=sample();s.storage=[{id:'data',state:'missing',used_percent:7,total_bytes:100,available_bytes:90},{id:'backup',state:'ok',used_percent:29,total_bytes:100,available_bytes:71}];
 const r=health.buildHealth(s,now);assert.equal(r.storage[2].state,'missing');assert.equal(r.storage[2].usedPercent,null);assert.equal(r.storage[3].usedPercent,29);
});
test('guest backup with only a failed HA freeze is a yellow warning, not an error',()=>{
 const s=sample();s.backups.guests.state='warning';
 assert.equal(health.buildHealth(s,now).backups.guests.state,'warning');
 s.backups.guests.completed_count=12;assert.equal(health.buildHealth(s,now).backups.guests.state,'unknown');
 const t=sample();t.backups.guests.state='warning';t.backups.guests.last_success_at=new Date(now-31*3600000).toISOString();
 assert.equal(health.buildHealth(t,now).backups.guests.state,'stale');
});
test('expired backup success and mismatched guest coverage never appear green',()=>{
 const s=sample();s.backups.restic.last_success_at=new Date(now-31*3600000).toISOString();s.backups.guests.completed_count=12;
 const r=health.buildHealth(s,now);assert.equal(r.backups.restic.state,'stale');assert.equal(r.backups.guests.state,'unknown');
});
test('stale slow metrics remain unknown while current host readings stay valid',()=>{
 const s=sample();s.backups.restic.checked_at=new Date(now-601000).toISOString();s.smart.checked_at=new Date(now-601000).toISOString();
 const r=health.buildHealth(s,now);assert.equal(r.fresh,true);assert.equal(r.backups.restic.state,'unknown');assert.equal(r.smart,'unknown');
});
test('unexpected CPU or temperature values do not enter a gauge',()=>{
 const s=sample();s.host.cpu_percent=1000;s.host.temperature_c='43';
 const r=health.buildHealth(s,now);assert.equal(r.cpu,null);assert.equal(r.temperature,null);
});
test('round gauges hide missing values and clamp the painted arc without NaN',()=>{
 assert.equal(typeof health.gauge,'function');
 const zero=health.gauge('zero',0,100,'%','CPU',80,95,'Nutzung');assert.match(zero,/0<span>%/);
 const absent=health.gauge('missing',null,100,'%','CPU',80,95,'Unbekannt');assert.match(absent,/—<span>%/);assert.doesNotMatch(absent,/NaN|undefined/);
 const high=health.gauge('high',110,100,'%','CPU',80,95,'Nutzung');assert.doesNotMatch(high,/NaN|undefined/);
});


test('pi health: fresh values, power and services; stale hides everything',()=>{
 const raw={schema:1,collected_at:new Date(now).toISOString(),host:{temperature_c:47.1,cpu_percent:3.2,uptime_seconds:7200,memory:{total_bytes:1000,available_bytes:600}},sd:{used_percent:4,available_bytes:10},power:{state:'ok',undervoltage_seen_at:null},services:{adguard:'ok',gatus:'ok',tailscale:'down'}};
 const r=health.buildPiHealth(raw,now);
 assert.equal(r.fresh,true);assert.equal(r.temperature,47.1);assert.equal(r.memoryPercent,40);assert.equal(r.power,'ok');assert.equal(r.services.tailscale,'down');assert.equal(r.undervoltageSeen,null);
 const old=health.buildPiHealth({...raw,collected_at:new Date(now-180001).toISOString()},now);
 assert.equal(old.fresh,false);assert.equal(old.temperature,null);assert.equal(old.power,'unknown');assert.equal(old.services.gatus,'unknown');
 assert.equal(health.buildPiHealth({...raw,power:{state:'kaputt'}},now).power,'unknown');
});
