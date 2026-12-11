import assert from 'node:assert/strict';
import {test} from 'node:test';
import {messageSchema,sourceSchema,frameSchema} from '../src/protocol.js';

const frame={type:'frame',sourceId:'source',frameId:0,width:1,height:1,jpeg:'/9j/2Q=='};
for(const [label,change] of [
 ['negative frame ID',{frameId:-1}],['fractional frame ID',{frameId:1.5}],['unsafe frame ID',{frameId:Number.MAX_SAFE_INTEGER+1}],
 ['zero width',{width:0}],['oversized width',{width:4097}],['fractional height',{height:1.5}],['nonfinite dimension',{width:Infinity}],
 ['empty source',{sourceId:''}],['invalid JPEG encoding',{jpeg:'<script>'}],['oversized encoded image',{jpeg:'/9j/'+ 'a'.repeat(1_000_001)}],
] as const){test(`PROTO-FRAME rejects ${label}`,()=>{assert.equal(frameSchema.safeParse({...frame,...change}).success,false);});}
for(const dimension of [1,4096])test(`PROTO-FRAME accepts supported dimension ${dimension}`,()=>{assert.ok(frameSchema.safeParse({...frame,width:dimension,height:dimension}).success);});
for(const [label,message] of [
 ['empty input',{type:'input',requestId:'r',text:'',enter:true}],['oversized input',{type:'input',requestId:'r',text:'a'.repeat(8001),enter:true}],
 ['missing enter choice',{type:'input',requestId:'r',text:'answer'}],['oversized request ID',{type:'key',requestId:'a'.repeat(101),key:'Enter'}],
 ['unknown key',{type:'key',requestId:'r',key:'run-shell'}],['unknown modifier',{type:'key',requestId:'r',key:'A',modifiers:['Root']}],
 ['too many modifiers',{type:'key',requestId:'r',key:'A',modifiers:Array(6).fill('Control')}],
 ['NaN point',{type:'pointer',requestId:'r',frameId:0,x:NaN,y:0,button:'left'}],
 ['outside point',{type:'pointer',requestId:'r',frameId:0,x:1.01,y:0,button:'left'}],
 ['unsupported button',{type:'pointer',requestId:'r',frameId:0,x:0,y:0,button:'middle'}],
 ['zero scrolling',{type:'scroll',requestId:'r',frameId:0,x:0,y:0}],
 ['fractional scrolling',{type:'scroll',requestId:'r',frameId:0,x:0,y:0,deltaY:.1}],
 ['excess scrolling',{type:'scroll',requestId:'r',frameId:0,x:0,y:0,deltaY:-21}],
 ['too short drag',{type:'drag',requestId:'r',frameId:0,points:[{x:0,y:0}]}],
 ['too many drag points',{type:'drag',requestId:'r',frameId:0,points:Array(65).fill({x:0,y:0})}],
 ['unbounded drag',{type:'drag',requestId:'r',frameId:0,points:[{x:0,y:0},{x:1,y:1}],durationMs:3001}],
 ['unknown message type',{type:'execute',command:'anything'}],
 ['too many sources',{type:'sources',sources:Array(33).fill({id:'s',name:'n',kind:'window',interactive:true})}],
] as const){test(`PROTO-INPUT rejects ${label}`,()=>{assert.equal(messageSchema.safeParse(message).success,false);});}

test('PROTO-BOUNDARIES accepts maximum text, drag length/duration, and both scroll limits',()=>{
 for(const text of ['x','x'.repeat(8000),'First\n\tSecond café 😀'])assert.ok(messageSchema.safeParse({type:'input',requestId:'r',text,enter:false}).success);
 for(const durationMs of [100,3000])assert.ok(messageSchema.safeParse({type:'drag',requestId:'r',frameId:0,points:Array(64).fill({x:1,y:0}),durationMs}).success);
 for(const delta of [-20,20])assert.ok(messageSchema.safeParse({type:'scroll',requestId:'r',frameId:0,x:0,y:1,deltaX:delta,deltaY:delta}).success);
 assert.ok(sourceSchema.safeParse({id:'i'.repeat(100),name:'n'.repeat(160),kind:'window',interactive:false}).success);
 assert.equal(sourceSchema.safeParse({id:'i'.repeat(101),name:'n',kind:'window',interactive:true}).success,false);
});
