import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayFixture } from './support/relay.js';

test('AI transcripts and follow-ups are routed only to the selected owner and survive resubscription', async () => {
  const f = await relayFixture();
  try {
    const device = await f.device();
    const agent = await f.peer('agent', device.token);
    const client = await f.peer('client', f.account.token);
    const foreign = await f.peer('client', f.foreign.token);
    const source = { id: 'conversation', name: 'Codex · task', kind: 'chat', interactive: true };
    agent.send({ type: 'sources', sources: [source] });
    await client.next('sources', message => message.sources.length === 1);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: source.id });
    await client.next('subscribed');
    agent.send({ type: 'screen', sourceId: source.id, text: 'Codex\nReady for a follow-up' });
    assert.equal((await client.next('screen', message => !!message.text)).text, 'Codex\nReady for a follow-up');
    client.send({ type: 'input', requestId: 'follow', text: 'Continue', enter: true });
    const input = await agent.next('input');
    assert.equal(input.sourceId, source.id);
    agent.send({ type: 'result', requestId: input.requestId, ok: true });
    assert.equal((await client.next('result')).ok, true);
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: source.id });
    await client.next('subscribed');
    assert.equal((await client.next('screen', message => !!message.text)).text, 'Codex\nReady for a follow-up');
    foreign.send({ type: 'subscribe', deviceId: device.id, sourceId: source.id });
    await foreign.next('source.closed');
    assert.equal(foreign.messages.some(message => message.type === 'screen'), false);
  } finally { await f.close(); }
});

test('workspace catalogs and new-conversation results survive subscription and remain account scoped', async()=>{
 const f=await relayFixture();
 try{
  const device=await f.device();const agent=await f.peer('agent',device.token);
  const client=await f.peer('client',f.account.token);const foreign=await f.peer('client',f.foreign.token);
  const workspace={id:'workspace',name:'Project AI',kind:'chat',interactive:true,aiWorkspace:true};
  agent.send({type:'sources',sources:[workspace]});
  await client.next('sources',m=>m.sources[0]?.aiWorkspace);
  const catalog={type:'screen',sourceId:workspace.id,text:'Choose a conversation',sessions:[{provider:'claude',id:'old',name:'Previous task'}]};
  agent.send(catalog);
  client.send({type:'subscribe',deviceId:device.id,sourceId:workspace.id});
  await client.next('subscribed');assert.deepEqual((await client.next('screen',m=>!!m.sessions)).sessions,catalog.sessions);
  client.send({type:'input',requestId:'create',text:'/new claude',enter:true});
  const input=await agent.next('input');assert.equal(input.sourceId,workspace.id);
  const child={id:'new-chat',name:'Claude Code',kind:'chat',interactive:true,workspaceId:workspace.id,provider:'claude',sessionId:'new-session'};
  agent.send({type:'sources',sources:[workspace,child]});
  agent.send({type:'result',requestId:input.requestId,ok:true,openedSourceId:child.id});
  assert.equal((await client.next('result')).openedSourceId,child.id);
  foreign.send({type:'subscribe',deviceId:device.id,sourceId:workspace.id});await foreign.next('source.closed');
  assert.equal(foreign.messages.some(m=>m.sessions),false);
  client.send({type:'input',requestId:'forged',text:'/new codex',enter:true});
  const forged=await agent.next('input');
  agent.send({type:'result',requestId:forged.requestId,ok:true,openedSourceId:'unrelated'});
  assert.equal((await client.next('result')).ok,false);
 }finally{await f.close();}
});

test('what an assistant uses and can be changed to reaches its owner, and malformed settings are refused', async () => {
  const f = await relayFixture();
  try {
    const device = await f.device(), agent = await f.peer('agent', device.token), client = await f.peer('client', f.account.token);
    const settings = [{ id: 'permissions', value: 'default', options: [{ value: 'default', label: 'Ask first', about: 'Asks before it changes files.' }, { value: 'auto', label: 'Auto' }] }, { id: 'model', options: [{ value: 'big', label: 'Big' }] }];
    const source = { id: 'conversation', name: 'Claude', kind: 'chat', interactive: true, settings };
    agent.send({ type: 'sources', sources: [source] });
    assert.deepEqual((await client.next('sources', message => message.sources.length === 1)).sources[0].settings, settings);
    const { sourceSchema } = await import('../src/protocol.js');
    for (const wrong of [[{ id: 'sandbox', options: settings[0].options }], [{ id: 'model', options: [] }], [{ id: 'model', options: [{ value: 'x'.repeat(101), label: 'Long' }] }]]) assert.equal(sourceSchema.safeParse({ ...source, settings: wrong }).success, false);
  } finally { await f.close(); }
});

test('where a conversation is open on the computer reaches its owner, and anything oversized is refused', async () => {
  const f = await relayFixture();
  try {
    const device = await f.device(), agent = await f.peer('agent', device.token), client = await f.peer('client', f.account.token);
    const workspace = { id: 'workspace', name: 'Project AI', kind: 'chat', interactive: true, aiWorkspace: true };
    const child = { id: 'chat', name: 'Claude Code', kind: 'chat', interactive: true, workspaceId: 'workspace', provider: 'claude', sessionId: 'live', status: 'working', openIn: 'VS Code' };
    const sessions = [{ provider: 'claude', id: 'live', name: 'Weekly planning', status: 'working', openIn: 'VS Code' }, { provider: 'codex', id: 'old', name: 'Older task' }];
    agent.send({ type: 'sources', sources: [workspace, child] });
    assert.equal((await client.next('sources', message => message.sources.length === 2)).sources[1].openIn, 'VS Code');
    agent.send({ type: 'screen', sourceId: 'workspace', text: 'Choose', sessions });
    client.send({ type: 'subscribe', deviceId: device.id, sourceId: 'workspace' });
    assert.deepEqual((await client.next('screen', message => !!message.sessions)).sessions, sessions);
    const { screenSchema, sourceSchema } = await import('../src/protocol.js');
    assert.equal(sourceSchema.safeParse({ ...child, openIn: 'x'.repeat(41) }).success, false);
    assert.equal(screenSchema.safeParse({ type: 'screen', sourceId: 'workspace', text: '', sessions: [{ ...sessions[0], status: 'asleep' }] }).success, false);
  } finally { await f.close(); }
});
