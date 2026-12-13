import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebSocket } from 'ws';
import { openStore, tokenHash } from '../src/store.js';
import { authenticate, send } from '../src/connections.js';
import { createSources } from '../src/sources.js';
import { messageSchema } from '../src/protocol.js';

function fixture() {
 const db=openStore(':memory:');
 db.prepare('INSERT INTO users VALUES (?,?,?)').run('owner','owner@example.com','routing fixture');
 db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(tokenHash('account-token'),'owner',Date.now()+60_000);
 db.prepare('INSERT INTO devices (id,user_id,name,token_hash) VALUES (?,?,?,?)').run('device','owner','Office',tokenHash('device-token'));
 const connections=new Set<ReturnType<typeof authenticate>>();
 function connection(role:'agent'|'client'){
  const messages:any[]=[];const closes:any[]=[];
  const socket={readyState:1,bufferedAmount:0,send:(raw:string)=>messages.push(JSON.parse(raw)),close:(...args:any[])=>{closes.push(args);socket.readyState=3;}};
  const item=authenticate(db,socket as unknown as WebSocket,role,role==='agent'?'device-token':'account-token');connections.add(item);
  return {item,socket,messages,closes};
 }
 const agent=connection('agent');const client=connection('client');const router=createSources(connections,db);
 const handle=(peer:ReturnType<typeof connection>,message:object)=>router.handle(peer.item,messageSchema.parse(message));
 const source={id:'window',name:'Editor',kind:'window',interactive:true};
 handle(agent,{type:'sources',sources:[source]});handle(client,{type:'subscribe',deviceId:'device',sourceId:'window'});
 agent.messages.length=0;client.messages.length=0;
 return {db,agent,client,connection,router,handle,close:()=>{for(const item of [...connections]){connections.delete(item);router.forget(item);}db.close();}};
}

test('ROUTER-TIMEOUT reports unknown delivery once and ignores late acknowledgments',t=>{
 t.mock.timers.enable({apis:['setTimeout']});const f=fixture();
 try{
  f.handle(f.client,{type:'key',requestId:'original',key:'Enter'});const routed=f.agent.messages.at(-1);
  t.mock.timers.tick(30_000);
  const failures=f.client.messages.filter(m=>m.type==='result');assert.equal(failures.length,1);assert.equal(failures[0].requestId,'original');assert.equal(failures[0].ok,false);assert.match(failures[0].error,/unknown/);
  f.handle(f.agent,{type:'result',requestId:routed.requestId,ok:true});assert.equal(f.client.messages.filter(m=>m.type==='result').length,1);
 }finally{f.close();}
});

test('ROUTER-CAP pending requests are bounded and capacity recovers after timeout',t=>{
 t.mock.timers.enable({apis:['setTimeout']});const f=fixture();
 try{
  for(let i=0;i<16;i++)f.handle(f.client,{type:'key',requestId:`input-${i}`,key:'Enter'});
  assert.equal(f.agent.messages.length,16);
  assert.throws(()=>f.handle(f.client,{type:'key',requestId:'overflow',key:'Enter'}));
  assert.equal(f.agent.messages.length,16);
  t.mock.timers.tick(30_000);assert.equal(f.client.messages.filter(m=>m.type==='result').length,16);
  f.handle(f.client,{type:'key',requestId:'recovered',key:'Enter'});assert.equal(f.agent.messages.length,17);
 }finally{f.close();}
});

test('ROUTER-CORRELATION two clients may reuse request IDs without receiving each other’s acknowledgments',()=>{
 const f=fixture();try{
  const second=f.connection('client');f.handle(second,{type:'subscribe',deviceId:'device',sourceId:'window'});second.messages.length=0;
  for(const client of [f.client,second])f.handle(client,{type:'key',requestId:'same-id',key:'Enter'});
  const [a,b]=f.agent.messages;assert.notEqual(a.requestId,b.requestId);
  f.handle(f.agent,{type:'result',requestId:b.requestId,ok:false,error:'Refused'});
  assert.equal(f.client.messages.length,0);assert.equal(second.messages.at(-1).error,'Refused');
  f.handle(f.agent,{type:'result',requestId:a.requestId,ok:true});assert.deepEqual(f.client.messages,[{type:'result',requestId:'same-id',ok:true}]);
 }finally{f.close();}
});

test('ROUTER-BACKPRESSURE drops live frames but retains the latest snapshot for resubscription',()=>{
 const f=fixture();try{
  f.client.socket.bufferedAmount=256_000;
  const frame={type:'frame',sourceId:'window',frameId:3,width:100,height:80,jpeg:'/9j/2Q=='};
  f.handle(f.agent,frame);assert.equal(f.client.messages.length,0);
  f.client.socket.bufferedAmount=0;f.handle(f.client,{type:'subscribe',deviceId:'device',sourceId:'window'});
  assert.deepEqual(f.client.messages.at(-1),frame);
  f.client.socket.bufferedAmount=1_000_001;send(f.client.item.socket,{type:'ready'});
  assert.deepEqual(f.client.closes,[[1013,'Slow connection']]);
 }finally{f.close();}
});

test('ROUTER-CACHE source withdrawal removes cached pixels and closes the subscription',()=>{
 const f=fixture();try{
  f.handle(f.agent,{type:'frame',sourceId:'window',frameId:3,width:100,height:80,jpeg:'/9j/2Q=='});
  f.client.messages.length=0;f.handle(f.agent,{type:'sources',sources:[]});
  assert.equal(f.agent.item.frames.size,0);assert.equal(f.client.item.subscription,undefined);
  assert.ok(f.client.messages.some(m=>m.type==='source.closed'));
  f.agent.messages.length=0;f.handle(f.client,{type:'key',requestId:'late',key:'Enter'});
  assert.deepEqual(f.client.messages.at(-1),{type:'result',requestId:'late',ok:false,error:'The shared source closed. Nothing was sent.'});assert.equal(f.agent.messages.length,0);
 }finally{f.close();}
});

test('ROUTER-KIND a source changing type cannot expose old media or accept pointer input as a terminal',()=>{
 const f=fixture();try{
  f.handle(f.agent,{type:'frame',sourceId:'window',frameId:1,width:100,height:80,jpeg:'/9j/2Q=='});
  f.handle(f.agent,{type:'sources',sources:[{id:'window',name:'Terminal',kind:'terminal',interactive:true}]});
  assert.equal(f.agent.item.frames.size,0);
  assert.throws(()=>f.handle(f.client,{type:'pointer',requestId:'tap',frameId:1,x:.5,y:.5,button:'left'}));
  assert.throws(()=>f.handle(f.agent,{type:'frame',sourceId:'window',frameId:2,width:100,height:80,jpeg:'/9j/2Q=='}));
 }finally{f.close();}
});

test('ROUTER-SOURCES duplicate source IDs and unpublished output are rejected',()=>{
 const f=fixture();try{
  assert.throws(()=>f.handle(f.agent,{type:'sources',sources:[...f.agent.item.sources,...f.agent.item.sources]}));
  assert.throws(()=>f.handle(f.agent,{type:'screen',sourceId:'unknown',text:'Secret'}));
  assert.throws(()=>f.handle(f.agent,{type:'key',requestId:'agent-input',key:'Enter'}));
 }finally{f.close();}
});
