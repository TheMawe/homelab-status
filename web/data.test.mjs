import test from 'node:test';
import assert from 'node:assert/strict';
const data = await import('./data.js').catch(() => ({}));
const epoch=Date.parse('2026-10-08T18:00:00.000Z');
const beatAt=(seconds,status=1,ping=10)=>({time:new Date(epoch+seconds*1000).toISOString().replace('T',' ').replace('Z',''),status,ping});
const range=(start,end)=>({start:epoch+start*1000,end:epoch+end*1000});
test('builds real monitor records without counting aggregate checks twice', () => {
  assert.equal(typeof data.buildModel, 'function', 'model builder is not implemented');
  const now = Date.parse('2026-10-08T18:00:00Z');
  const config = {publicGroupList:[{id:1,name:'Tests',monitorList:[{id:1,name:'INT Test',type:'ping'},{id:2,name:'HTTP Access',type:'group'}]}]};
  const beats = {heartbeatList:{1:[{time:'2026-10-08 17:59:30',status:1,ping:0}],2:[{time:'2026-10-08 17:59:30',status:1,ping:null}]},uptimeList:{'1_24':0.99}};
  const result=data.buildModel(config,beats,now);
  assert.equal(result.checks.length,1);
  assert.equal(result.aggregates.length,1);
  assert.equal(result.checks[0].state,'up');
  assert.equal(result.checks[0].ping,0);
  assert.equal(result.checks[0].uptime,0.99);
});
test('uses all Kuma states and never marks missing or stale data healthy', () => {
  const now=Date.parse('2026-10-08T18:00:00Z');
  const monitors=[0,1,2,3,null,7].map((status,id)=>({id,name:`Check ${id}`,type:'ping'}));
  const config={publicGroupList:[{id:1,name:'Tests',monitorList:monitors}]};
  const heartbeatList=Object.fromEntries([0,1,2,3,null,7].map((status,id)=>[id,[{status,time:'2026-10-08 17:59:30',ping:null}]]));
  assert.deepEqual(data.buildModel(config,{heartbeatList},now).checks.map(m=>m.state),['down','up','pending','maintenance','unknown','unknown']);
  heartbeatList[1][0].time='2026-10-08 17:00:00';
  assert.equal(data.buildModel(config,{heartbeatList},now).checks[1].state,'unknown');
  assert.equal(data.buildModel(config,{heartbeatList},now).checks[1].stale,true);
});
test('pairs INT and EXT only within their published group, aggregates stay separate', () => {
  assert.equal(typeof data.buildServices,'function');
  const services=data.buildServices([{id:1,name:'Apps',monitors:[{id:1,name:'INT Nextcloud',type:'ping'},{id:2,name:'EXT Nextcloud',type:'http'},{id:3,name:'HTTP Access',type:'group'}]},{id:2,name:'Other',monitors:[{id:4,name:'INT Nextcloud',type:'ping'}]}]);
  assert.equal(services.length,3);
  assert.equal(services[0].name,'Nextcloud');
  assert.deepEqual(services[0].checks.map(m=>m.id),[1,2]);
  assert.equal(services[1].aggregate,true);
});
test('rollup uses semantic severity rather than healthy majority', () => {
  assert.equal(typeof data.rollup,'function','rollup is not implemented');
  assert.equal(data.rollup([]),'unknown');
  const priority=['down','pending','unknown','maintenance','up'];
  for (let index=0;index<priority.length;index++) {
    const monitors=priority.slice(index).reverse().map(state=>({state}));
    assert.equal(data.rollup(monitors),priority[index]);
    assert.equal(data.rollup(monitors.reverse()),priority[index]);
  }
  assert.equal(data.rollup([{state:'up'}, {}, null, {state:'invalid'}]),'unknown');
});
test('fixed windows end at model.now, independent of wall clock', () => {
  assert.equal(typeof data.windowFor,'function','windowFor is not implemented');
  const now=Date.parse('2026-10-08T18:00:00.000Z');
  const model={now,monitors:[]};
  assert.deepEqual(data.windowFor(model,'15'),{start:now-900000,end:now});
  assert.deepEqual(data.windowFor(model,'60'),{start:now-3600000,end:now});
  assert.deepEqual(model,{now,monitors:[]});
});
test('all window uses only the earliest finite nonfuture observation', () => {
  const now=Date.parse('2026-10-08T18:00:00.000Z');
  const model={now,monitors:[
    {history:[{time:'2026-10-08 17:58:00.000'},null,{time:'bad'},{time:'2026-10-08 18:01:00.000'}]},
    {history:[{time:'2026-10-08 17:55:00.125'},{time:'2026-10-08 17:59:00.000'}]},
    {history:'invalid'}, {},
  ]};
  const original=structuredClone(model);
  assert.deepEqual(data.windowFor(model,'all'),{start:Date.parse('2026-10-08T17:55:00.125Z'),end:now});
  assert.deepEqual(model,original);
  for (const monitors of [[],[{history:[null,{time:'invalid'},{time:'2026-10-08 18:00:00.001'}]}]]) {
    assert.deepEqual(data.windowFor({now,monitors},'all'),{start:now-60000,end:now});
  }
  assert.deepEqual(data.windowFor({now,monitors:[{history:[{time:'2026-10-08 18:00:00.000'}]}]},'all'),{start:now,end:now});
});
test('historyFor sorts UTC observations and keeps the last duplicate without mutation', () => {
  assert.equal(typeof data.historyFor,'function','historyFor is not implemented');
  const history=[beatAt(60,1,20),beatAt(0,1,0),beatAt(30,1,10),beatAt(30,0,null),
    null,{time:'invalid'},beatAt(-0.001),beatAt(60.001),{...beatAt(45),t:-1}];
  const original=structuredClone(history);
  for (const beat of history) if (beat) Object.freeze(beat);
  Object.freeze(history);
  const result=data.historyFor({history},range(0,60));
  assert.deepEqual(result,[
    {...history[1],t:epoch},
    {...history[3],t:epoch+30000},
    {...history[8],t:epoch+45000},
    {...history[0],t:epoch+60000},
  ]);
  assert.deepEqual(history,original);
  assert.notEqual(result[0],history[1]);
  for (const monitor of [undefined,{}, {history:'invalid'}]) assert.deepEqual(data.historyFor(monitor,range(0,60)),[]);
  for (const window of [undefined,{},range(60,0),{start:NaN,end:epoch},{start:epoch,end:Infinity}]) {
    assert.deepEqual(data.historyFor({history},window),[]);
  }
});
test('timelineSegments projects observed states without covering absent spans', () => {
  assert.equal(typeof data.timelineSegments,'function','timelineSegments is not implemented');
  const monitor={history:[beatAt(420,7),beatAt(30),beatAt(90,0),beatAt(180,2),beatAt(300,3),beatAt(600)]};
  const original=structuredClone(monitor);
  assert.deepEqual(data.timelineSegments(monitor,range(0,600)),[
    {x0:30/600,x1:90/600,state:'up'},
    {x0:90/600,x1:180/600,state:'down'},
    {x0:180/600,x1:240/600,state:'pending'},
    {x0:300/600,x1:360/600,state:'maintenance'},
    {x0:420/600,x1:480/600,state:'unknown'},
  ]);
  assert.deepEqual(monitor,original);
  assert.deepEqual(data.timelineSegments({history:[beatAt(50)]},range(0,60)),[{x0:50/60,x1:1,state:'up'}]);
  assert.deepEqual(data.timelineSegments({history:[beatAt(0),beatAt(90.001)]},range(0,180)),[
    {x0:0,x1:60/180,state:'up'},
    {x0:90001/180000,x1:150001/180000,state:'up'},
  ]);
  for (const window of [range(0,0),range(60,0),{},undefined]) assert.deepEqual(data.timelineSegments(monitor,window),[]);
  assert.deepEqual(data.timelineSegments({},range(0,600)),[]);
});
test('sparkGeometry scales only measured healthy pings with zero valid', () => {
  assert.equal(typeof data.sparkGeometry,'function','sparkGeometry is not implemented');
  const monitor={history:[beatAt(120,1,30),beatAt(0,1,0),beatAt(60,1,10),
    ...[0,2,3,7].map((status,index)=>beatAt(40+index,status,1000)),
    ...[null,-1,NaN,Infinity,'123'].map((ping,index)=>beatAt(44+index,1,ping)),
    beatAt(-1,1,1000),beatAt(121,1,1000)]};
  const original=structuredClone(monitor);
  const result=data.sparkGeometry(monitor,range(0,120));
  assert.equal(result.min,0);
  assert.equal(result.max,30);
  assert.deepEqual(result.points,[
    {x:0,y:60,beat:{...monitor.history[1],t:epoch}},
    {x:180,y:4+(30-10)/30*56,beat:{...monitor.history[2],t:epoch+60000}},
    {x:360,y:4,beat:{...monitor.history[0],t:epoch+120000}},
  ]);
  assert.ok(result.paths.length>0);
  assert.ok(result.paths.every(path=>/^M[\d.,eE+\- ]+(?:L[\d.,eE+\- ]+)*$/.test(path)));
  assert.deepEqual(monitor,original);
  assert.deepEqual(data.sparkGeometry({history:[beatAt(60,1,0)]},range(0,120),200,40),{
    paths:['M100,20'],points:[{x:100,y:20,beat:{...beatAt(60,1,0),t:epoch+60000}}],min:0,max:0,
  });
  assert.deepEqual(data.sparkGeometry({},range(0,120)),{paths:[],points:[],min:null,max:null});
});
test('sparkGeometry breaks paths at unhealthy or unmeasured observations', () => {
  const blockers=[...[0,2,3,7].map(status=>beatAt(30,status,10)),
    ...[null,undefined,-1,NaN,Infinity,'10'].map(ping=>({...beatAt(30),ping}))];
  for (const blocker of blockers) {
    const monitor={history:[beatAt(60),beatAt(30),blocker,beatAt(0)]};
    assert.deepEqual(data.sparkGeometry(monitor,range(0,120),120).paths,['M0,32','M60,32']);
  }
});
test('sparkGeometry splits missing time strictly above 90 seconds', () => {
  const monitor={history:[beatAt(240),beatAt(90),beatAt(180.001),beatAt(0)]};
  const result=data.sparkGeometry(monitor,range(0,240),240);
  const [a,b,c,d]=result.points;
  assert.deepEqual(result.paths,[`M${a.x},${a.y} L${b.x},${b.y}`,`M${c.x},${c.y} L${d.x},${d.y}`]);
  assert.equal(result.points.length,4,'only original observations are plotted');
});
test('sparkGeometry rejects collapsed windows or unusable dimensions', () => {
  const monitor={history:[beatAt(0)]};
  const empty={paths:[],points:[],min:null,max:null};
  for (const window of [range(0,0),range(60,0),{},undefined,{start:epoch,end:Infinity}]) {
    assert.deepEqual(data.sparkGeometry(monitor,window),empty);
  }
  for (const [width,height] of [[0,64],[-1,64],[NaN,64],[Infinity,64],[360,7],[360,NaN],[360,Infinity]]) {
    assert.deepEqual(data.sparkGeometry(monitor,range(0,120),width,height),empty);
  }
});
test('nearestBeat returns real closest observations only within 90 seconds', () => {
  assert.equal(typeof data.nearestBeat,'function','nearestBeat is not implemented');
  const monitor={history:[beatAt(240),beatAt(60,7),beatAt(0),beatAt(60,0,null),beatAt(-1),beatAt(241)]};
  const original=structuredClone(monitor);
  assert.deepEqual(data.nearestBeat(monitor,range(0,240),0.25),{...beatAt(60,0,null),t:epoch+60000});
  assert.deepEqual(data.nearestBeat(monitor,range(0,240),0.75),{...beatAt(240),t:epoch+240000});
  assert.deepEqual(data.nearestBeat(monitor,range(0,240),0.125),{...beatAt(0),t:epoch});
  assert.deepEqual(data.nearestBeat({history:[beatAt(0)]},range(0,180),0.5),{...beatAt(0),t:epoch});
  assert.equal(data.nearestBeat({history:[beatAt(0)]},range(0,180),90001/180000),null);
  assert.equal(data.nearestBeat({history:[beatAt(0),beatAt(240)]},range(0,240),0.5),null);
  assert.deepEqual(data.nearestBeat(monitor,range(0,0),0),{...beatAt(0),t:epoch});
  assert.deepEqual(monitor,original);
  assert.equal(data.nearestBeat({},range(0,240),0.5),null);
  for (const fraction of [NaN,Infinity,undefined,null,'0.5',-0.1,1.1]) assert.equal(data.nearestBeat(monitor,range(0,240),fraction),null);
  for (const window of [range(60,0),{},undefined]) assert.equal(data.nearestBeat(monitor,window,0.5),null);
});
test('buildModel uses the latest valid deduplicated observation, not payload order', () => {
  const config={publicGroupList:[{id:1,name:'Tests',monitorList:[{id:1,name:'INT Test',type:'ping'},{id:2,name:'Missing',type:'http'}]}]};
  const payload={heartbeatList:{1:[beatAt(-30),beatAt(-60),beatAt(-30,0,null),null,{time:'invalid'}],2:'invalid'},uptimeList:{'1_24':0.9876}};
  const original=structuredClone(payload);
  const model=data.buildModel(config,payload,epoch);
  assert.deepEqual(model.checks[0].history,[{...beatAt(-60),t:epoch-60000},{...beatAt(-30,0,null),t:epoch-30000}]);
  assert.deepEqual(model.checks[0].last,{...beatAt(-30,0,null),t:epoch-30000});
  assert.equal(model.checks[0].state,'down');
  assert.equal(model.checks[0].uptime,0.9876);
  assert.equal(model.checks[1].state,'unknown');
  assert.deepEqual(model.checks[1].history,[]);
  data.historyFor(model.checks[0],data.windowFor(model,'15'));
  data.historyFor(model.checks[0],data.windowFor(model,'all'));
  assert.equal(model.checks[0].uptime,0.9876,'Kuma 24-hour uptime is independent of the displayed window');
  assert.deepEqual(payload,original);
});
test('stateOf accepts only numeric Kuma states and rejects inherited object keys', () => {
  assert.deepEqual([0,1,2,3].map(status=>data.stateOf({status})),['down','up','pending','maintenance']);
  for (const status of ['1','0','toString','constructor','__proto__',true,[],null,undefined,NaN,Infinity,-1,4]) {
    assert.equal(data.stateOf({status}),'unknown');
  }
  assert.equal(data.stateOf(null),'unknown');
});
test('rollup treats malformed or sparse monitor lists as unknown', () => {
  for (const monitors of [undefined,null,'up',{length:1},new Array(1),[...new Array(1),{state:'up'}]]) {
    assert.equal(data.rollup(monitors),'unknown');
  }
});
test('median averages the middle pair, accepts zero, excludes nonmeasurements', () => {
  assert.equal(typeof data.medianOf,'function');
  assert.equal(data.medianOf([1,9,3,7]),5);
  assert.equal(data.medianOf([0,null,-1,NaN,Infinity,'3']),0);
  assert.equal(data.medianOf([null]),null);
});
