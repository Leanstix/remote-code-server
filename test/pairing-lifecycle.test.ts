import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from './support/database.js';
import { tokenHash } from '../src/store.js';
import { openTestStore, testDatabase } from './support/database.js';

for(const [name,value] of [['missing',undefined],['null',null],['blank','  '],['wrong type',123],['too long','x'.repeat(81)]] as const) {
 test(`PAIR-NAME rejects ${name} workstation names`,async()=>{
  const app=createApp();
  try {assert.equal((await app.inject({method:'POST',url:'/v1/pairings',payload:{name:value}})).statusCode,400);}
  finally {await app.close();}
 });
}

test('PAIR-LIFECYCLE approval races, normalization, token separation, and owner-only revocation',async()=>{
 const app=createApp();
 const post=async(url:string,payload:object,token?:string)=>app.inject({method:'POST',url:'/v1/'+url,payload,headers:token?{authorization:`Bearer ${token}`}:{}});
 try {
  const alice=(await post('auth/register',{email:'a@example.com',password:'operational test password'})).json();
  const bob=(await post('auth/register',{email:'b@example.com',password:'operational test password'})).json();
  const pairing=(await post('pairings',{name:'  Office  '})).json();
  assert.equal(pairing.name,'Office');assert.match(pairing.code,/^[A-F0-9]{10}$/);
  assert.ok(pairing.expiresAt>Date.now()+590_000 && pairing.expiresAt<=Date.now()+600_000);
  assert.equal((await post('pairings/status',{pairingToken:'unknown'})).statusCode,410);
  assert.equal((await post('pairings/status',{})).statusCode,400);
  const raced=await Promise.all([post('pairings/approve',{code:` ${pairing.code.toLowerCase()} `},alice.token),post('pairings/approve',{code:pairing.code},bob.token)]);
  assert.deepEqual(raced.map(response=>response.statusCode).sort(),[200,404]);
  const owner=raced[0].statusCode===200?alice:bob;
  const stranger=owner===alice?bob:alice;
  const approved=(await post('pairings/status',{pairingToken:pairing.pairingToken})).json();
  assert.equal(approved.status,'approved');
  const auth=(token:string)=>({authorization:`Bearer ${token}`});
  assert.equal((await app.inject({url:'/v1/me',headers:auth(pairing.pairingToken)})).statusCode,401,'A device token cannot act as an account session');
  assert.equal((await post('pairings/status',{pairingToken:owner.token})).statusCode,410,'An account token cannot poll a device pairing');
  const revoke=(token:string)=>app.inject({method:'DELETE',url:'/v1/devices/'+approved.device.id,headers:auth(token)});
  assert.equal((await revoke(stranger.token)).statusCode,204);
  assert.equal((await app.inject({url:'/v1/devices',headers:auth(owner.token)})).json().devices.length,1);
  assert.equal((await revoke(owner.token)).statusCode,204);
  assert.equal((await revoke(owner.token)).statusCode,204);
  assert.equal((await post('pairings/status',{pairingToken:pairing.pairingToken})).statusCode,410);
 } finally {await app.close();}
});

test('PAIR-EXPIRY expired approvals cannot be used or replayed after a server restart',async t=>{
 const options=testDatabase(t);
 let app=createApp(options);
 try {
  const account=(await app.inject({method:'POST',url:'/v1/auth/register',payload:{email:'expiry@example.com',password:'operational test password'}})).json();
  const pairing=(await app.inject({method:'POST',url:'/v1/pairings',payload:{name:'x'.repeat(80)}})).json();
  await app.close();
  const db=await openTestStore(options);
  const stored=(await db.query('SELECT hash FROM pairings')).rows[0];assert.equal(stored.hash,tokenHash(pairing.pairingToken));
  await db.query('UPDATE pairings SET expires = $1',[Date.now()-1]);await db.close();
  app=createApp(options);
  assert.equal((await app.inject({method:'POST',url:'/v1/pairings/status',payload:{pairingToken:pairing.pairingToken}})).statusCode,410);
  assert.equal((await app.inject({method:'POST',url:'/v1/pairings/approve',headers:{authorization:`Bearer ${account.token}`},payload:{code:pairing.code}})).statusCode,404);
  assert.deepEqual((await app.inject({url:'/v1/devices',headers:{authorization:`Bearer ${account.token}`}})).json().devices,[]);
 } finally {await app.close();}
});
