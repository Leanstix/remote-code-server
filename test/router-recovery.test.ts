import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebSocket } from 'ws';
import { tokenHash } from '../src/store.js';
import { openTestStore, databaseOptions, dropDatabase } from './support/database.js';
import { authenticate, send } from '../src/connections.js';
import { createSources } from '../src/sources.js';
import { messageSchema } from '../src/protocol.js';

async function fixture() {
 const options=databaseOptions(); const db=await openTestStore(options);
 await db.query('INSERT INTO users VALUES ($1,$2,$3)',['owner','owner@example.com','routing fixture']);
 await db.query('INSERT INTO sessions VALUES ($1,$2,$3)',[tokenHash('account-token'),'owner',Date.now()+60_000]);
 await db.query('INSERT INTO devices (id,user_id,name,token_hash) VALUES ($1,$2,$3,$4)',['device','owner','Office',tokenHash('device-token')]);
 const connections=new Set<Awaited<ReturnType<typeof authenticate>>>();
 async function connection(role:'agent'|'client'){
  const messages:any[]=[];const closes:any[]=[];
  const socket={readyState:1,bufferedAmount:0,ping:()=>{},send:(raw:string)=>messages.push(JSON.parse(raw)),close:(...args:any[])=>{closes.push(args);socket.readyState=3;}};
  const item=await authenticate(db,socket as unknown as WebSocket,role,role==='agent'?'device-token':'account-token');connections.add(item);
  return {item,socket,messages,closes};
 }
 const agent=await connection('agent');const client=await connection('client');const router=createSources(connections,db);
 const handle=(peer:Awaited<ReturnType<typeof connection>>,message:object)=>router.handle(peer.item,messageSchema.parse(message));
 const source={id:'window',name:'Editor',kind:'window',interactive:true};
 await handle(agent,{type:'sources',sources:[source]});await handle(client,{type:'subscribe',deviceId:'device',sourceId:'window'});
 agent.messages.length=0;client.messages.length=0;
 return {db,agent,client,connection,router,handle,close:async()=>{for(const item of [...connections]){connections.delete(item);await router.forget(item);}await db.close();await dropDatabase(options);}};
}

test('ROUTER-TIMEOUT reports unknown delivery once and ignores late acknowledgments',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
 try{
  await f.handle(f.client,{type:'key',requestId:'original',key:'Enter'});const routed=f.agent.messages.at(-1);
  t.mock.timers.tick(60_000);
  const failures=f.client.messages.filter(m=>m.type==='result');assert.equal(failures.length,1);assert.equal(failures[0].requestId,'original');assert.equal(failures[0].ok,false);assert.match(failures[0].error,/unknown/);
  await f.handle(f.agent,{type:'result',requestId:routed.requestId,ok:true});assert.equal(f.client.messages.filter(m=>m.type==='result').length,1);
 }finally{await f.close();}
});

test('ROUTER-CAP pending requests are bounded and capacity recovers after timeout',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
 try{
  for(let i=0;i<16;i++)await f.handle(f.client,{type:'key',requestId:`input-${i}`,key:'Enter'});
  assert.equal(f.agent.messages.length,16);
  await assert.rejects(()=>f.handle(f.client,{type:'key',requestId:'overflow',key:'Enter'}));
  assert.equal(f.agent.messages.length,16);
  t.mock.timers.tick(60_000);assert.equal(f.client.messages.filter(m=>m.type==='result').length,16);
  await f.handle(f.client,{type:'key',requestId:'recovered',key:'Enter'});assert.equal(f.agent.messages.length,17);
 }finally{await f.close();}
});

test('ROUTER-CORRELATION two clients may reuse request IDs without receiving each other’s acknowledgments',async()=>{
 const f=await fixture();try{
  const second=await f.connection('client');await f.handle(second,{type:'subscribe',deviceId:'device',sourceId:'window'});second.messages.length=0;
  for(const client of [f.client,second])await f.handle(client,{type:'key',requestId:'same-id',key:'Enter'});
  const [a,b]=f.agent.messages;assert.notEqual(a.requestId,b.requestId);
  await f.handle(f.agent,{type:'result',requestId:b.requestId,ok:false,error:'Refused'});
  assert.equal(f.client.messages.length,0);assert.equal(second.messages.at(-1).error,'Refused');
  await f.handle(f.agent,{type:'result',requestId:a.requestId,ok:true});assert.deepEqual(f.client.messages,[{type:'result',requestId:'same-id',ok:true}]);
 }finally{await f.close();}
});

test('ROUTER-BACKPRESSURE drops live frames but retains the latest snapshot for resubscription',async()=>{
 const f=await fixture();try{
  f.client.socket.bufferedAmount=256_000;
  const frame={type:'frame',sourceId:'window',frameId:3,width:100,height:80,jpeg:'/9j/2Q=='};
  await f.handle(f.agent,frame);assert.equal(f.client.messages.length,0);
  f.client.socket.bufferedAmount=0;await f.handle(f.client,{type:'subscribe',deviceId:'device',sourceId:'window'});
  assert.deepEqual(f.client.messages.at(-1),frame);
  f.client.socket.bufferedAmount=1_000_001;send(f.client.item.socket,{type:'ready'});
  assert.deepEqual(f.client.closes,[[1013,'Slow connection']]);
 }finally{await f.close();}
});

test('ROUTER-CACHE source withdrawal removes cached pixels and closes the subscription',async()=>{
 const f=await fixture();try{
  await f.handle(f.agent,{type:'frame',sourceId:'window',frameId:3,width:100,height:80,jpeg:'/9j/2Q=='});
  f.client.messages.length=0;await f.handle(f.agent,{type:'sources',sources:[]});
  assert.equal(f.agent.item.frames.size,0);assert.equal(f.client.item.subscription,undefined);
  assert.ok(f.client.messages.some(m=>m.type==='source.closed'));
  f.agent.messages.length=0;await f.handle(f.client,{type:'key',requestId:'late',key:'Enter'});
  assert.deepEqual(f.client.messages.at(-1),{type:'result',requestId:'late',ok:false,error:'The shared source closed. Nothing was sent.'});assert.equal(f.agent.messages.length,0);
 }finally{await f.close();}
});

test('ROUTER-KIND a source changing type cannot expose old media or accept pointer input as a terminal',async()=>{
 const f=await fixture();try{
  await f.handle(f.agent,{type:'frame',sourceId:'window',frameId:1,width:100,height:80,jpeg:'/9j/2Q=='});
  await f.handle(f.agent,{type:'sources',sources:[{id:'window',name:'Terminal',kind:'terminal',interactive:true}]});
  assert.equal(f.agent.item.frames.size,0);
  await assert.rejects(()=>f.handle(f.client,{type:'pointer',requestId:'tap',frameId:1,x:.5,y:.5,button:'left'}));
  await assert.rejects(()=>f.handle(f.agent,{type:'frame',sourceId:'window',frameId:2,width:100,height:80,jpeg:'/9j/2Q=='}));
 }finally{await f.close();}
});

test('ROUTER-SOURCES duplicate source IDs and unpublished output are rejected',async()=>{
 const f=await fixture();try{
  await assert.rejects(()=>f.handle(f.agent,{type:'sources',sources:[...f.agent.item.sources,...f.agent.item.sources]}));
  await assert.rejects(()=>f.handle(f.agent,{type:'screen',sourceId:'unknown',text:'Secret'}));
  await assert.rejects(()=>f.handle(f.agent,{type:'key',requestId:'agent-input',key:'Enter'}));
 }finally{await f.close();}
});

test('ROUTER-RESUME a computer that comes back while the list is being made never disappears from it',async()=>{
 const f=await fixture();try{
  const listed=f.router.publish(),back=await f.connection('agent');f.router.resume(f.agent.item,back.item);await listed;await f.router.publish();
  const lists=f.client.messages.filter(m=>m.type==='sources');assert.equal(lists.length,2);assert.deepEqual(lists.map(m=>m.sources.length),[1,1]);
  assert.equal(f.client.messages.some(m=>m.type==='source.closed'),false);
  await f.handle(f.client,{type:'key',requestId:'after',key:'Enter'});assert.equal(back.messages.at(-1).key,'Enter');
 }finally{await f.close();}
});
