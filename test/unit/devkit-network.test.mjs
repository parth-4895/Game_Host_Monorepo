import test from 'node:test';
import assert from 'node:assert/strict';
import { createNetworkTools } from '../../apps/shell/src/devkit/networkTools.js';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('local message latency preserves order when delay changes, and disconnect cancels pending delivery',async()=>{
  let callbacks;
  const sent=[],received=[];
  const tools=createNetworkTools({createSocket:options=>{
    callbacks=options;return {send:m=>sent.push(m),disconnect(){},ws:{readyState:1,close(){}}};
  }});
  const socket=tools.createSocket({onMessage:m=>received.push(m)});
  tools.setLatency(100);socket.send('first');callbacks.onMessage('first');
  tools.setLatency(0);socket.send('second');callbacks.onMessage('second');
  assert.deepEqual(sent,[]);assert.deepEqual(received,[]);
  await wait(150);assert.deepEqual(sent,['first','second']);assert.deepEqual(received,['first','second']);
  tools.setLatency(100);socket.send('cancelled');callbacks.onMessage('cancelled');
  socket.disconnect();await wait(150);
  assert.deepEqual(sent,['first','second']);assert.deepEqual(received,['first','second']);
});

test('local connection drop uses a non-final code and keeps reconnect lifecycle in the real manager',()=>{
  let callbacks,closed;
  const tools=createNetworkTools({createSocket:options=>{
    callbacks=options;return {send(){},disconnect(){},ws:{readyState:1,close:(...args)=>{closed=args;}}};
  }});
  let state;
  const socket=tools.createSocket({onMessage(){},onStateChange:s=>{state=s;}});
  assert.equal(tools.dropConnection(),1);assert.equal(closed[0],4000);
  callbacks.onStateChange('reconnecting');assert.equal(state,'reconnecting');
  socket.disconnect();assert.equal(tools.dropConnection(),0);
});

test('zero delay cannot overtake queued messages after the event loop stalls',()=>{
  let time=0,callbacks;const jobs=new Set(),sent=[],received=[];
  const tools=createNetworkTools({now:()=>time,setTimer:callback=>{jobs.add(callback);return callback;},clearTimer:callback=>jobs.delete(callback),
    createSocket:options=>{callbacks=options;return {send:m=>sent.push(m),disconnect(){}};}});
  const socket=tools.createSocket({onMessage:m=>received.push(m)});
  tools.setLatency(100);socket.send('first');callbacks.onMessage('first');
  time=200;tools.setLatency(0);socket.send('second');callbacks.onMessage('second');
  assert.deepEqual(sent,[]);assert.deepEqual(received,[]);
  for(const callback of [...jobs]){jobs.delete(callback);callback();}
  assert.deepEqual(sent,['first','second']);assert.deepEqual(received,['first','second']);socket.disconnect();
});

test('local API delay keeps methods and getters usable without changing the API object',async()=>{
  let calls=0;
  const original={get user(){return 'Alice';},async profile(){calls++;return this.user;}};
  const tools=createNetworkTools();const api=tools.wrapApi(original);
  assert.equal(api.user,'Alice');assert.equal(await api.profile(),'Alice');assert.equal(calls,1);
  assert.throws(()=>tools.setLatency(-1));
});
