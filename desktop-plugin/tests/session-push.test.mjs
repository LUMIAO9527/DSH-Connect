import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SessionPush, notice} from '../lib/mobile-access/session-push.mjs';
import {WebSocketServer} from 'ws';
import {once} from 'node:events';
const route='da3f14ba-0942-4c83-bcc0-602ea100680c';
const auth={deviceId:'a',sessionKey:'s',expiresAt:Date.now()+60000};
const data={session:'sid',route,token:'test',background:true};
test('push identity and click route are stable without conversation content',()=>{
 const a=notice(route,'end:42','本轮已完成');
 assert.equal(a.appMessageId,'dsh-'+a.notifyId);
 assert.deepEqual(a.clickAction.data,{dshRoute:route});
 assert.notEqual(a.notifyId,notice(route,'end:43','本轮已完成').notifyId);
});
test('push disabled, invalid and unsubscribe requests',()=>{
 const p=new SessionPush({});
 assert.equal(p.register(auth,data),503);
 assert.equal(p.register(auth,{...data,session:'../bad'}),400);
 assert.equal(p.register(auth,{}),200);
});
test('follow survives mobile close, suppresses duplicates, stops at revoke',async t=>{
 const wss=new WebSocketServer({host:'127.0.0.1',port:0}); await once(wss,'listening');
 const deliveries=[];
 const gateway={hostCookie:async()=>undefined,webSockets:new Set(),config:{upstreamOrigin:new URL('http://127.0.0.1:'+wss.address().port)}};
 const p=new SessionPush(gateway,async (_,n)=>deliveries.push(n));
 t.after(()=>{p.close();wss.close()});
 const opening=once(wss,'connection'); assert.equal(p.register(auth,data),200);
 const [ws]=await opening;
 const [open]=await once(ws,'message'); assert.equal(JSON.parse(open).endpoint,'session/follow');
 for(const [seq,kind] of [[1,'completed'],[1,'completed'],[2,'cancelled']])ws.send(JSON.stringify({streamId:'push',type:'item',value:{type:'event',event:{type:'turn/end',seq,data:{reason:{kind}}}}}));
 await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{clearInterval(timer);reject(Error('delivery timeout'))},2000);const timer=setInterval(()=>{if(deliveries.length>=2){clearTimeout(timeout);clearInterval(timer);resolve()}},10)});
 assert.deepEqual(deliveries.map(n=>n.body),['本轮已完成','本轮已中断']);
 p.remove(auth);assert.equal(p.subscriptions.size,0);
});

test('foreground events are not marked delivered and background delivery ignores unrelated sockets', async () => {
  const deliveries=[];
  const gateway={webSockets:new Set([{deviceId:auth.deviceId}]),hostCookie:async()=>{throw Error('offline fixture')}};
  const push=new SessionPush(gateway,async (_,notice)=>deliveries.push(notice));
  try {
    assert.equal(push.register(auth,{...data,background:false}),200);
    const item=push.subscriptions.get(auth.deviceId);
    push.emit(item,'end:7','complete');
    await new Promise(setImmediate);
    assert.equal(deliveries.length,0);
    assert.equal(push.register(auth,data),200);
    push.emit(item,'end:7','complete');
    await new Promise(setImmediate);
    assert.equal(deliveries.length,1);
  } finally { push.close(); }
});

test('registration outlives the web session and deduplicates replay after unsubscribe', async () => {
  const deliveries=[];
  const push=new SessionPush({hostCookie:async()=>{throw Error('offline fixture')}},
    async (_,notice)=>deliveries.push(notice));
  const deviceAuth={...auth,expiresAt:Date.now()-1,deviceExpiresAt:Date.now()+60_000};
  try {
    assert.equal(push.register(deviceAuth,data),200);
    push.emit(push.subscriptions.get(auth.deviceId),'end:9','complete');
    await new Promise(setImmediate);
    assert.equal(deliveries.length,1);
    push.register(auth,{});
    push.register({...deviceAuth,sessionKey:'new'},data);
    push.emit(push.subscriptions.get(auth.deviceId),'end:9','complete');
    await new Promise(setImmediate);
    assert.equal(deliveries.length,1);
    push.forget(auth.deviceId);
    assert.equal(push.subscriptions.size,0);
    assert.equal(push.deliveries.size,0);
  } finally { push.close(); }
});