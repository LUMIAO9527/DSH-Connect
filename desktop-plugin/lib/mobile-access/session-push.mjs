import { constants, createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, isAbsolute } from 'node:path';
import WebSocket from 'ws';

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

export function configuredSender(stateFile) {
  const config = join(dirname(stateFile), 'push-directory.txt');
  try {
    const dir = process.env.DSH_PUSH_DIR || (existsSync(config) ? readFileSync(config, 'utf8').trim() : '');
    if (!dir || !isAbsolute(dir)) return undefined;
    return huaweiSender(dir);
  }
  catch { console.warn('DSH Push credentials unavailable'); return undefined; }
}

export function huaweiSender(dir, transport = fetch) {
  const account = JSON.parse(readFileSync(join(dir, 'account.json'), 'utf8'));
  if (!/^\d+$/.test(account.project_id) || !account.key_id || !account.sub_account) throw Error('Invalid Push Kit account');
  const key = createPrivateKey(readFileSync(join(dir, 'push.pem')));
  const url = 'https://push-api.cloud.huawei.com/v3/' + account.project_id + '/messages:send';
  let bearer, refreshAt = 0;
  return async (token, notification, signal) => {
    const iat = Math.floor(Date.now() / 1000);
    if (iat >= refreshAt) {
      const content = encode({alg:'PS256',typ:'JWT',kid:account.key_id}) + '.' +
        encode({iss:account.sub_account, aud:'https://oauth-login.cloud.huawei.com/oauth2/v3/token', iat, exp:iat+3600});
      const signature = sign('sha256', Buffer.from(content), { key, padding:constants.RSA_PKCS1_PSS_PADDING, saltLength:32 });
      bearer = content + '.' + signature.toString('base64url');
      refreshAt = iat + 3300;
    }
    const res = await transport(url, { method:'POST', redirect:'error',
      headers:{Authorization:'Bearer '+bearer,'push-type':'0','Content-Type':'application/json'},
      body:JSON.stringify({target:{token:[token]}, payload:{notification}}),
      signal:AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
    const result = await res.json();
    if (!res.ok || String(result.code) !== '80000000') throw Error('Push Kit rejected ' + String(result.code).replace(/\D/g,'').slice(0,10));
  };
}

export function notice(route, event, body) {
  let id = 0;
  const key = route + ':' + event;
  for (let i=0; i<key.length; i++) id = (id*31+key.charCodeAt(i))|0;
  const notifyId = id & 0x7fffffff;
  return {category:'WORK', title:'DSH Connect', body, notifyId, appMessageId:'dsh-'+notifyId,
    clickAction:{actionType:0,data:{dshRoute:route}}};
}

export class SessionPush {
  subscriptions = new Map();
  deliveries = new Map();
  constructor(gateway, send) { this.gateway = gateway; this.send = send; }
  remove(auth) {
    const item = this.subscriptions.get(auth.deviceId);
    if (!item || (auth.sessionKey && auth.sessionKey !== item.auth.sessionKey)) return;
    this.subscriptions.delete(auth.deviceId);
    clearTimeout(item.retry); clearTimeout(item.expiry);
    item.controller.abort(); item.ws?.terminate();
  }
  forget(deviceId) {
    this.remove({deviceId});
    this.deliveries.delete(deviceId);
  }
  close() {
    for (const deviceId of this.subscriptions.keys()) this.remove({deviceId});
    this.deliveries.clear();
  }
  armExpiry(item) {
    const remaining = item.expiresAt - Date.now();
    if (remaining <= 0) return this.forget(item.auth.deviceId);
    item.expiry = setTimeout(() => this.armExpiry(item), Math.min(remaining, 2147483647));
    item.expiry.unref();
  }
  register(auth, data) {
    const {session,token,route,background} = data;
    if (!Object.keys(data).length) { this.remove({deviceId:auth.deviceId}); return 200; }
    if (typeof session !== 'string' || !/^[\w.:-]{1,200}$/.test(session) ||
        typeof token !== 'string' || !token.length || token.length > 4096 ||
        typeof route !== 'string' || !/^[a-f0-9-]{36}$/i.test(route) || typeof background !== 'boolean') return 400;
    if (!this.send) return 503;
    const expiresAt = auth.deviceExpiresAt ?? auth.expiresAt;
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return 401;
    const current = this.subscriptions.get(auth.deviceId);
    if (current && current.session === session && current.route === route) {
      clearTimeout(current.expiry);
      Object.assign(current, {auth, token, background, expiresAt});
      this.armExpiry(current);
      return 200;
    }
    this.remove({deviceId:auth.deviceId});
    const item = {auth,session,token,route,background,expiresAt,controller:new AbortController(),delay:1000};
    this.subscriptions.set(auth.deviceId,item);
    this.armExpiry(item);
    void this.connect(item);
    return 200;
  }
  async connect(item) {
    const signal = item.controller.signal;
    const retry = () => {
      if (signal.aborted) return;
      item.retry = setTimeout(()=>this.connect(item),item.delay);
      item.delay = Math.min(30000,item.delay*2); item.retry.unref();
    };
    try {
      const cookie = await this.gateway.hostCookie(signal);
      if (signal.aborted) return;
      const origin = this.gateway.config.upstreamOrigin.origin;
      const ws = item.ws = new WebSocket(origin.replace(/^http/, 'ws')+'/api/remote.mux',
        {origin, headers:cookie ? {cookie} : {}, handshakeTimeout:10000});
      ws.on('error',()=>ws.terminate()); ws.once('close',retry);
      ws.once('open',()=>ws.send(JSON.stringify({type:'open',streamId:'push',endpoint:'session/follow',
        payload:{args:{request:{address:{kind:'session',sessionId:item.session},assistantStream:false,maxMessages:1}}}})));
      ws.on('message', bytes=>{
        if (item.ws !== ws || signal.aborted) return;
        let frame;
        try { frame=JSON.parse(bytes.toString()); } catch { return; }
        if (frame?.streamId !== 'push') return;
        if (frame.type==='end'||frame.type==='error') return ws.terminate();
        if (frame.type !== 'item') return;
        item.delay=1000;
        const packet=frame.value;
        if (packet?.type==='event' && packet.event?.type==='turn/end') {
          const {seq,data}=packet.event;
          if (Number.isSafeInteger(seq) && data?.reason?.kind) this.emit(item,'end:'+seq,data.reason.kind==='completed'?'本轮已完成':'本轮已中断');
        } else if (packet?.type==='projection'||packet?.type==='snapshot') void this.questions(item);
      });
    } catch { retry(); }
  }
  async questions(item) {
    item.dirty=true;
    if (item.loading) return;
    item.loading=true;
    const signal=item.controller.signal;
    try {
      while (item.dirty && !signal.aborted) {
        item.dirty=false;
        const origin=this.gateway.config.upstreamOrigin.origin;
        const cookie=await this.gateway.hostCookie(signal);
        const rpcId=randomUUID();
        const response=await fetch(origin+'/api/session/projections',{method:'POST',redirect:'error',
          headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{})},
          signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),
          body:JSON.stringify({type:'client-request',rpcId,method:'session/projections',payload:{args:{request:{sessionId:item.session}}}})});
        const rpc=await response.json();
        if (rpc.rpcId!==rpcId || !rpc.result?.ok) continue;
        for (const call of rpc.result.value?.values?.userQuestions?.active ?? []) {
          if (call.callId && call.questions?.length) this.emit(item,'ask:'+call.callId,
            call.questions.length===1 && call.questions[0]?.intent?.kind==='approval'?'等待你授权':'等待你选择');
        }
      }
    } catch { if (!signal.aborted) console.warn('DSH Push projection unavailable'); }
    finally { item.loading=false; }
  }
  emit(item, event, body) {
    const signal = item.controller.signal;
    if (signal.aborted || Date.now() >= item.expiresAt || !item.background) return;
    const device = item.auth.deviceId;
    const key = JSON.stringify([item.session, item.route, event]);
    let ledger = this.deliveries.get(device);
    if (!ledger) {
      ledger = { pending: new Set(), delivered: new Set() };
      this.deliveries.set(device, ledger);
    }
    if (ledger.pending.has(key) || ledger.delivered.has(key)) return;
    ledger.pending.add(key);
    Promise.resolve().then(() => {
      if (signal.aborted || !item.background) return false;
      return this.send(item.token, notice(item.route, event, body), signal).then(() => true);
    }).then(sent => {
      if (!sent) return;
      ledger.delivered.add(key);
      if (ledger.delivered.size > 256) ledger.delivered.delete(ledger.delivered.values().next().value);
    }).catch(() => {
      if (!signal.aborted) console.warn('DSH Push delivery failed');
    }).finally(() => ledger.pending.delete(key));
  }
}
