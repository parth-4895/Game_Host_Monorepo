// Requires the local dev-kit runner on :PHASE1_PORT (default :4300), with its built chess client on :PORT+11.
// Opt-in real-browser acceptance; no production login or stored browser profile.
import fs from 'node:fs/promises';
import path from 'node:path';
import {launchChrome,until,wait} from './helpers/chrome.mjs';
const browser=await launchChrome();
const checks=[];
const base=Number(process.env.PHASE1_PORT??4300),client=base+11;
let sourceFile,original,edited;
try{
  const page=await browser.page(`http://127.0.0.1:${base}`);
  const pane=(slot,expression)=>page.evaluate(expression,`http://127.0.0.1:${base+slot}`);
  const game=(slot,expression)=>page.evaluate(expression,`http://127.0.0.1:${client}`,`http://127.0.0.1:${base+slot}`);
  await until(async()=>await game(1,'!!window.chessDebug')&&await game(2,'!!window.chessDebug'),'both nested game frames');
  await game(1,"document.getElementById('createRoom').click()");
  const code=await until(()=>game(1,"document.getElementById('roomCode').textContent"),'room code');
  await game(2,`(()=>{const form=document.getElementById('joinForm');form.code.value=${JSON.stringify(code)};form.requestSubmit();})()`);
  await until(()=>game(1,"!document.getElementById('startMatch').hidden"),'opponent joined');
  await game(1,"document.getElementById('startMatch').click()");
  await until(async()=>await game(1,'!!chessDebug.view()?.you')&&await game(2,'!!chessDebug.view()?.you'),'both boards');
  checks.push('two nested player panes create/join/start');
  console.log('browser gate: room setup passed');
  async function move(slot,from,to,count){
    console.log(`browser gate: selecting ${slot} ${from}->${to}`);
    await game(slot,`document.querySelector('[data-sq=${from}]').click()`);
    await until(()=>game(slot,`!!document.querySelector('[data-sq=${from}].sel')`),'selected square');
    console.log(`browser gate: selected ${slot} ${from}`);
    await game(slot,`document.querySelector('[data-sq=${to}]').click()`);
    await until(async()=>await game(1,'chessDebug.view().moveCount')===count&&await game(2,'chessDebug.view().moveCount')===count,'move on both boards');
    console.log(`browser gate: completed move ${count}`);
  }
  await move(1,'f2','f3',1);checks.push('authoritative move on both boards');console.log('browser gate: first move passed');
  await pane(2,"document.querySelector('button').click()");
  console.log('browser gate: drop control clicked');
  await until(()=>pane(2,"document.getElementById('netBadge').textContent.includes('reconnecting')"),'drop enters reconnect');
  await until(()=>pane(2,"document.getElementById('netBadge').textContent.includes('WebSocket')"),'drop resumes');
  await until(()=>game(2,'chessDebug.view()?.moveCount===1'),'reconnect snapshot');checks.push('connection drop and resume');console.log('browser gate: reconnect passed');
  await pane(2,"(()=>{const select=document.querySelector('select');select.value='300';select.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await move(2,'e7','e5',2);checks.push('300 ms one-way delay preserves gameplay');console.log('browser gate: latency move passed');
  await move(1,'g2','g4',3);await move(2,'d8','h4',4);
  await until(()=>game(1,'!!chessDebug.game().ended'),'checkmate');checks.push('complete checkmate through UI');
  await pane(2,'location.reload()');
  try { await until(()=>game(2,'chessDebug.view()?.moveCount===4&&!!chessDebug.game().ended'),'refresh snapshot'); }
  catch(error) {
    const paneState=await pane(2,'({url:location.href,text:document.body.innerText,room:sessionStorage.getItem("devkit.room"),run:sessionStorage.getItem("devkit.run")})').catch(e=>String(e));
    const gameState=await game(2,'({url:location.href,ready:!!window.chessDebug,view:window.chessDebug?.view(),game:window.chessDebug?.game()})').catch(e=>String(e));
    console.error('refresh diagnostics',JSON.stringify({paneState,gameState}));
    throw error;
  }
  checks.push('player refresh restores completed snapshot');console.log('browser gate: refresh passed');
  const image=await page.command('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
  await fs.writeFile('.artifacts/phase1-browser.png',Buffer.from(image.data,'base64'));
  if(process.env.PHASE1_GAME_DIR){
    const directory=await fs.realpath(process.env.PHASE1_GAME_DIR),workspace=await fs.realpath('.artifacts');
    if(path.dirname(directory)!==workspace||!/^phase1_browser_[a-f0-9]{12}$/.test(path.basename(directory)))throw Error('Rebuild tests require an owned disposable game fixture');
    sourceFile=path.join(directory,'server/index.js');original=await fs.readFile(sourceFile,'utf8');
    const before=await fetch(`http://127.0.0.1:${base}/__dev/config.json`).then(r=>r.json());
    edited='Deliberately invalid phase1 rebuild !!!';await fs.writeFile(sourceFile,edited);
    await until(()=>page.evaluate("!!document.querySelector('pre[role=alert]')"),'build-error visible');
    if((await fetch(`http://127.0.0.1:${base}/__dev/config.json`).then(r=>r.json())).runId!==before.runId)throw Error('Broken build replaced the runtime');
    if(await game(1,'chessDebug.view().moveCount')!==4)throw Error('Broken build lost game state');checks.push('broken rebuild preserves live game');
    edited=original+'\n// successful acceptance reload\n';await fs.writeFile(sourceFile,edited);
    await until(async()=>await game(1,'!chessDebug.game().room')&&await game(2,'!chessDebug.game().room'),'successful rebuild resets player panes');
    if((await fetch(`http://127.0.0.1:${base}/__dev/config.json`).then(r=>r.json())).runId===before.runId)throw Error('Successful build did not replace runtime');
    checks.push('successful rebuild reloads and resets both panes');
  }
  console.log(JSON.stringify({passed:true,checks},null,2));
}finally{
  if(sourceFile&&await fs.readFile(sourceFile,'utf8')===edited)await fs.writeFile(sourceFile,original);
  await browser.close();
}
process.exit(0);
