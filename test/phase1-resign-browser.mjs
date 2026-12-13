// Requires the local dev-kit runner on :PHASE1_PORT (default :4300) and chess client on :PORT+11.
// Exercises the resign confirmation and result delivery in a real browser.
import {launchChrome,until} from './helpers/chrome.mjs';

const browser=await launchChrome();
const base=Number(process.env.PHASE1_PORT??4300),client=base+11;
try{
  const page=await browser.page(`http://127.0.0.1:${base}`);
  await page.command('Page.bringToFront');
  const game=(slot,expression)=>page.evaluate(expression,`http://127.0.0.1:${client}`,`http://127.0.0.1:${base+slot}`);
  await until(async()=>await game(1,'!!window.chessDebug')&&await game(2,'!!window.chessDebug'),'both nested game frames');
  await game(1,"document.getElementById('createRoom').click()");
  const code=await until(()=>game(1,"document.getElementById('roomCode').textContent"),'room code');
  await game(2,`(()=>{const form=document.getElementById('joinForm');form.code.value=${JSON.stringify(code)};form.requestSubmit();})()`);
  await until(()=>game(1,"!document.getElementById('startMatch').hidden"),'opponent joined');
  await game(1,"document.getElementById('startMatch').click()");
  await until(async()=>await game(1,'!!chessDebug.view()?.you')&&await game(2,'!!chessDebug.view()?.you'),'both boards');

  await game(1,"document.getElementById('resign').click()");
  await until(()=>game(1,"!document.getElementById('resignConfirm').hidden"),'resign confirmation appears');
  const dialogOpen=await game(1,'!document.getElementById("resignConfirm").hidden');
  if(!dialogOpen||!await game(1,'!!document.getElementById("cancelResign")'))throw Error('Confirmation did not show its cancel action');
  await game(1,"document.getElementById('resignConfirm').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  if(await game(1,"document.getElementById('resignConfirm').hidden")!==true)throw Error('Cancel did not close resign confirmation');
  if(await game(1,'!!chessDebug.game().ended'))throw Error('Cancel ended the match');

  await game(1,"document.getElementById('resign').click()");
  await game(1,"document.getElementById('confirmResign').click()");
  await until(async()=>await game(1,'!!chessDebug.game().ended')&&await game(2,'!!chessDebug.game().ended'),'resignation result on both boards');
  const result=await Promise.all([game(1,"[document.getElementById('overlayTitle').textContent,document.getElementById('overlayText').textContent]"),game(2,"[document.getElementById('overlayTitle').textContent,document.getElementById('overlayText').textContent]")]);
  if(result[0][0]!=='You lose'||result[0][1]!=='Resignation.'||result[1][0]!=='You win!'||result[1][1]!=='Resignation.')throw Error(`Unexpected resignation outcomes: ${JSON.stringify(result)}`);
  console.log(JSON.stringify({passed:true,checks:['confirmation shows cancel and resign actions','Escape cancels and keeps match active','confirmed resignation ends match','winner and loser see correct result']},null,2));
}finally{await browser.close();}
