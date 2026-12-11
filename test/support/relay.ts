import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { createApp } from '../../src/app.js';
import WebSocket from 'ws';

export async function relayFixture() {
 const app=createApp();const url=await app.listen({host:'127.0.0.1',port:0});const sockets:WebSocket[]=[];
 const post=async(path:string,payload:object,token?:string)=>{
  const response=await app.inject({method:'POST',url:'/v1/'+path,payload,headers:token?{authorization:`Bearer ${token}`}:{}});
  if(response.statusCode>=400)throw new Error(response.body);
  return response.statusCode===204?undefined:response.json();
 };
 const account=await post('auth/register',{email:'owner@example.com',password:'operational test password'});
 const foreign=await post('auth/register',{email:'foreign@example.com',password:'operational test password'});
 async function device(token=account.token,name='Workstation') {
  const pairing=await post('pairings',{name});const approved=await post('pairings/approve',{code:pairing.code},token);
  return {...approved.device,token:pairing.pairingToken};
 }
 async function peer(role?:'agent'|'client',token?:string,options:{autoPong?:boolean}={}) {
  const socket=new WebSocket(url.replace('http:','ws:')+'/v1/connect',options);sockets.push(socket);
  const messages:any[]=[];socket.on('message',raw=>messages.push(JSON.parse(String(raw))));
  const closed=once(socket,'close');
  await once(socket,'open');
  const next=async(type:string,predicate=(value:any)=>true)=>{
   for(let i=0;i<150;i++) {const index=messages.findIndex(m=>m.type===type&&predicate(m));if(index>=0)return messages.splice(index,1)[0];await setTimeout(10);}
   throw new Error(`Missing ${type}; received ${JSON.stringify(messages)}`);
  };
  const send=(message:object)=>socket.send(JSON.stringify(message));
  if(role){send({type:'auth',role,token});await next('ready');}
  return {socket,messages,next,send,closed};
 }
 return {app,account,foreign,device,peer,post,close:async()=>{for(const socket of sockets)socket.terminate();await app.close();}};
}
