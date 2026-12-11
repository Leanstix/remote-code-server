import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayFixture } from './support/relay.js';

for(const [name,message] of [
 ['invalid JSON','{broken'],['missing authentication',JSON.stringify({type:'key',requestId:'x',key:'Enter'})],
 ['unknown role',JSON.stringify({type:'auth',role:'admin',token:'x'})],
 ['unknown token',JSON.stringify({type:'auth',role:'agent',token:'x'})],
] as const) {
 test(`WS-AUTH closes ${name} without affecting the relay`,async()=>{
  const f=await relayFixture();try{const peer=await f.peer();peer.socket.send(message);assert.equal((await peer.closed)[0],1008);assert.equal((await f.app.inject('/health')).statusCode,200);}finally{await f.close();}
 });
}

test('WS-TOKEN account and device credentials cannot exchange roles',async()=>{
 const f=await relayFixture();try {
  const device=await f.device();
  for(const [role,token] of [['agent',f.account.token],['client',device.token]]){
   const peer=await f.peer();peer.send({type:'auth',role,token});assert.equal((await peer.closed)[0],1008);
  }
 }finally{await f.close();}
});

test('WS-LIMIT rejects oversized frames and excessive message bursts',async()=>{
 const f=await relayFixture();try {
  const oversized=await f.peer();oversized.socket.on('error',()=>{});
  oversized.socket.send('x'.repeat(1_100_001));assert.equal((await oversized.closed)[0],1009);
  const agent=await f.peer('agent',(await f.device()).token);
  for(let i=0;i<101;i++)agent.send({type:'sources',sources:[]});
  assert.equal((await agent.closed)[0],1008);
 }finally{await f.close();}
});

test('WS-FORGERY another workstation cannot acknowledge an input or reuse its routing identifier',async()=>{
 const f=await relayFixture();try {
  const first=await f.device();const second=await f.device();
  const agent=await f.peer('agent',first.token);const forger=await f.peer('agent',second.token);const client=await f.peer('client',f.account.token);
  agent.send({type:'sources',sources:[{id:'pane',name:'Target',kind:'terminal',interactive:true}]});
  await client.next('sources',m=>m.sources.length===1);
  client.send({type:'subscribe',deviceId:first.id,sourceId:'pane'});await client.next('subscribed');
  client.send({type:'input',requestId:'phone-request',text:'answer',enter:true});const input=await agent.next('input');
  assert.notEqual(input.requestId,'phone-request');
  forger.send({type:'result',requestId:input.requestId,ok:true});
  forger.send({type:'sources',sources:[{id:'barrier',name:'Other source',kind:'terminal',interactive:false}]});
  await client.next('sources',m=>m.sources.length===2);
  assert.equal(client.messages.some(m=>m.type==='result'),false);
  agent.send({type:'result',requestId:input.requestId,ok:false,error:'Application refused input'});
  assert.deepEqual(await client.next('result'),{type:'result',requestId:'phone-request',ok:false,error:'Application refused input'});
 }finally{await f.close();}
});

test('WS-DISCONNECT pending input is unknown on agent loss and is never replayed after replacement',async()=>{
 const f=await relayFixture();try {
  const device=await f.device();const agent=await f.peer('agent',device.token);const client=await f.peer('client',f.account.token);
  const source={id:'session',name:'Editor',kind:'window',interactive:true};
  agent.send({type:'sources',sources:[source]});await client.next('sources',m=>m.sources.length===1);
  client.send({type:'subscribe',deviceId:device.id,sourceId:source.id});await client.next('subscribed');
  client.send({type:'key',requestId:'pending',key:'Enter'});await agent.next('key');
  const replacement=await f.peer('agent',device.token);assert.equal((await agent.closed)[0],1008);
  const result=await client.next('result');assert.equal(result.ok,false);assert.match(result.error,/unknown/);assert.equal(result.requestId,'pending');
  replacement.send({type:'sources',sources:[source]});await client.next('sources',m=>m.sources.length===1);
  assert.equal(replacement.messages.some(m=>m.type==='key'),false);
 }finally{await f.close();}
});

for(const kind of ['terminal','window'] as const) {
 test(`WS-VIEWONLY rejects keyboard input to a view-only ${kind}`,async()=>{
  const f=await relayFixture();try{
   const d=await f.device();const agent=await f.peer('agent',d.token);const client=await f.peer('client',f.account.token);
   agent.send({type:'sources',sources:[{id:'readonly',name:'Read only',kind,interactive:false}]});await client.next('sources',m=>m.sources.length===1);
   client.send({type:'subscribe',deviceId:d.id,sourceId:'readonly'});await client.next('subscribed');
   client.send({type:'key',requestId:'attempt',key:'Enter'});assert.equal((await client.closed)[0],1008);
   assert.equal(agent.messages.some(m=>m.type==='key'),false);
  }finally{await f.close();}
 });
}

test('WS-REVOKE a logged-out account loses access on its next live message',async()=>{
 const f=await relayFixture();try{
  const client=await f.peer('client',f.account.token);
  await f.post('auth/logout',{},f.account.token);
  client.send({type:'subscribe',deviceId:'anything',sourceId:'anything'});
  assert.equal((await client.closed)[0],1008);
 }finally{await f.close();}
});
