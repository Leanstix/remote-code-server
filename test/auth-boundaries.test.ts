import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from './support/database.js';
import { tokenHash } from '../src/store.js';
import { openTestStore, testDatabase } from './support/database.js';

const password = 'operational test password';
for (const [name, payload] of [
  ['missing fields', {}], ['null body', null], ['non-string email', {email:42,password}],
  ['non-string password', {email:'valid@example.com',password:123}],
  ['invalid address', {email:'broken',password}], ['whitespace address', {email:'a b@example.com',password}],
  ['short password', {email:'a@example.com',password:'12345678901'}],
  ['oversized password', {email:'a@example.com',password:'x'.repeat(257)}],
  ['oversized address', {email:'a'.repeat(244)+'@example.com',password}],
] as const) {
  test(`AUTH-VALIDATE rejects ${name} without creating an account`, async () => {
    const app=createApp();
    try {
      const response=await app.inject({method:'POST',url:'/v1/auth/register',payload});
      assert.equal(response.statusCode,400);
      assert.equal(response.json().token,undefined);
    } finally {await app.close();}
  });
}

test('AUTH-SESSIONS normalizes identity and revokes only the requested session', async () => {
  const app=createApp();
  try {
    const registered=(await app.inject({method:'POST',url:'/v1/auth/register',payload:{email:' Dev@Example.com ',password}})).json();
    const login=(await app.inject({method:'POST',url:'/v1/auth/login',payload:{email:'dev@example.COM',password}})).json();
    assert.equal(registered.user.email,'dev@example.com');
    assert.equal(login.user.id,registered.user.id);
    assert.notEqual(registered.token,login.token);
    assert.equal(registered.user.password,undefined);
    const me=(token:string)=>app.inject({url:'/v1/me',headers:{authorization:`Bearer ${token}`}});
    for(const authorization of ['Basic '+registered.token,'bearer '+registered.token,'Bearer '+registered.token+' extra']) {
      assert.equal((await app.inject({url:'/v1/me',headers:{authorization}})).statusCode,401);
    }
    const headers={authorization:`Bearer ${registered.token}`};
    assert.equal((await app.inject({method:'POST',url:'/v1/auth/logout',headers})).statusCode,204);
    assert.equal((await app.inject({method:'POST',url:'/v1/auth/logout',headers})).statusCode,204);
    assert.equal((await me(registered.token)).statusCode,401);
    assert.equal((await me(login.token)).statusCode,200);
  } finally {await app.close();}
});

test('AUTH-PERSIST credentials are hashed, expiry is enforced, and sessions survive restart', async t => {
  const options=testDatabase(t);
  let app=createApp(options);
  try {
    const session=(await app.inject({method:'POST',url:'/v1/auth/register',payload:{email:'persist@example.com',password}})).json();
    await app.close();
    const db=await openTestStore(options);
    const stored=(await db.query('SELECT * FROM sessions')).rows[0];
    assert.equal(stored.hash,tokenHash(session.token));
    assert.notEqual(stored.hash,session.token);
    const account=(await db.query('SELECT * FROM users')).rows[0];
    assert.notEqual(account.password,password);
    assert.match(String(account.password),/^[a-f0-9]{32}:[a-f0-9]{128}$/);
    await db.close();
    app=createApp(options);
    const headers={authorization:`Bearer ${session.token}`};
    assert.equal((await app.inject({url:'/v1/me',headers})).statusCode,200);
    const expired=await openTestStore(options);
    await expired.query('UPDATE sessions SET expires = $1',[Date.now()-1]);
    await expired.close();
    assert.equal((await app.inject({url:'/v1/me',headers})).statusCode,401);
  } finally {await app.close();}
});

test('AUTH-ABUSE body size and request rate limits reject excess traffic', async t => {
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const app=createApp();
  try {
    assert.equal((await app.inject({method:'POST',url:'/v1/auth/register',payload:{email:'large@example.com',password:'x'.repeat(40_000)}})).statusCode,413);
    let limited=false;
    for(let i=0;i<65;i++) {
      const response=await app.inject('/health');
      if(response.statusCode===429){limited=true;assert.ok(response.headers['retry-after']);break;}
    }
    assert.ok(limited,'Excess requests must receive an explicit rate-limit response');
    t.mock.timers.tick(60_001);
    assert.equal((await app.inject('/health')).statusCode,200,'Requests recover after the rate window expires');
  } finally {await app.close();}
});

for(const size of [12,256])test(`AUTH-BOUNDARY accepts and authenticates a ${size}-character password`,async()=>{
 const app=createApp();try{
  const payload={email:'boundary@example.com',password:'x'.repeat(size)};
  assert.equal((await app.inject({method:'POST',url:'/v1/auth/register',payload})).statusCode,201);
  assert.equal((await app.inject({method:'POST',url:'/v1/auth/login',payload})).statusCode,200);
 }finally{await app.close();}
});
test('AUTH-FAILURE unknown identity and incorrect password return the same rejection',async()=>{
 const app=createApp();try{
  await app.inject({method:'POST',url:'/v1/auth/register',payload:{email:'known@example.com',password}});
  const login=(email:string)=>app.inject({method:'POST',url:'/v1/auth/login',payload:{email,password:'incorrect password'}});
  const wrong=await login('known@example.com'),unknown=await login('missing@example.com');
  assert.equal(wrong.statusCode,401);assert.equal(unknown.statusCode,401);assert.equal(wrong.json().message,unknown.json().message);
 }finally{await app.close();}
});
