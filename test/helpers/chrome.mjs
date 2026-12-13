// Opt-in browser-test helper. Uses a fresh profile and the normal Chrome sandbox.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
const {WebSocket}=createRequire(new URL('../../apps/game-server/package.json',import.meta.url))('ws');
export const wait=ms=>new Promise(r=>setTimeout(r,ms));
export async function until(fn,label,timeout=15000){let last;for(const end=Date.now()+timeout;Date.now()<end;){try{const value=await fn();if(value)return value;}catch(e){last=e;}await wait(50);}throw Error(`Timeout: ${label}${last?' ('+last.message+')':''}`);}
export async function launchChrome(){
  let executable=process.env.CHROME;
  if(!executable)for(const candidate of ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium'])if(await fs.access(candidate).then(()=>true,()=>false)){executable=candidate;break;}
  if(!executable)throw Error('Set CHROME to an installed Chrome/Chromium executable');
  const tempRoot=await fs.realpath(os.tmpdir());
  const profile=await fs.mkdtemp(path.join(tempRoot,'phase1-chrome-'));
  const child=spawn(executable,['--headless=new','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--window-size=1400,1000','about:blank'],{stdio:'ignore',windowsHide:true});
  let ws;
  async function close(){ws?.terminate?.();child.kill();await new Promise(resolve=>{if(child.exitCode!==null)return resolve();const timer=setTimeout(resolve,5000);child.once('exit',()=>{clearTimeout(timer);resolve();});});
    const resolved=await fs.realpath(profile);if(path.dirname(resolved)!==tempRoot||!path.basename(resolved).startsWith('phase1-chrome-'))throw Error('Refusing unowned browser profile cleanup');
    await fs.rm(resolved,{recursive:true,force:true,maxRetries:10,retryDelay:300});}
  try{
    const [port,route]=await until(async()=>{const text=await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8');return text.trim().split('\n');},'Chrome debug port');
    ws=new WebSocket(`ws://127.0.0.1:${port}${route}`);await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
    let next=0;const pending=new Map(),listeners=[];
    ws.on('message',raw=>{const message=JSON.parse(raw);if(message.id){const item=pending.get(message.id);if(!item)return;pending.delete(message.id);clearTimeout(item.timer);message.error?item.reject(Error(message.error.message)):item.resolve(message.result);}else for(const listener of listeners)listener(message);});
    const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++next;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params,sessionId}));});
    async function page(url){
      const {targetId}=await send('Target.createTarget',{url:'about:blank'}),{sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
      const contexts=new Map();
      listeners.push(message=>{
        if(message.sessionId!==sessionId)return;
        if(message.method==='Page.frameNavigated'){
          const frameId=message.params.frame.id;
          for(const [id,context] of contexts)if(context.auxData?.frameId===frameId)contexts.delete(id);
        }
        if(message.method==='Runtime.executionContextCreated'){const context=message.params.context;if(context.auxData?.isDefault)contexts.set(context.id,context);}
        if(message.method==='Runtime.executionContextDestroyed')contexts.delete(message.params.executionContextId);
        if(message.method==='Runtime.executionContextsCleared')contexts.clear();
      });
      const command=(method,params)=>send(method,params,sessionId);
      await command('Runtime.enable');await command('Page.enable');await command('Page.navigate',{url});
      return {command,async evaluate(expression,origin,parentOrigin){
        let contextId;
        if(origin){
          const {frameTree}=await command('Page.getFrameTree');let frame;
          function find(node,parent){if(new URL(node.frame.url).origin===origin&&(!parentOrigin||parent&&new URL(parent.url).origin===parentOrigin))frame=node.frame;for(const child of node.childFrames??[])find(child,node.frame);}
          find(frameTree);if(!frame)throw Error('Frame not ready: '+origin);
          contextId=[...contexts].find(([,c])=>c.auxData.frameId===frame.id)?.[0];if(!contextId)throw Error('Context not ready: '+origin);
        }
        const result=await command('Runtime.evaluate',{expression,contextId,returnByValue:true,awaitPromise:true});
        if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
        return result.result.value;
      }};
    }
    return {page,close};
  }catch(error){await close();throw error;}
}
