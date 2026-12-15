/* eslint-disable react-refresh/only-export-components -- Static multi-page entry, not an HMR module. */
import { useEffect,useState,useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { GameView } from '../host/GameView.jsx';
import { createPlatformApi } from '../host/platformApi.js';
import AsyncGameFrame from '../../../shell-async/src/frame/AsyncGameFrame.jsx';
import { createAsyncMessageRouter } from '../../../shell-async/src/bridge/AsyncMessageRouter.js';
import { startMatchWatcher,stopMatchWatcher } from '../../../shell-async/src/session/matchWatcher.js';
import { useDevEvents } from './events.js';
import { networkTools } from './networkTools.js';
import '../host/host.css';
import './style.css';

function AsyncPane({game}) {
  useEffect(()=>{const router=createAsyncMessageRouter();router.start();startMatchWatcher();return()=>{stopMatchWatcher();router.stop();};},[]);
  return <AsyncGameFrame gameId={game.gameId} frameUrl={game.url} title={game.name}/>;
}
function Player() {
  const [state,setState]=useState(null),[failure,setFailure]=useState('');
  const [api]=useState(()=>networkTools.wrapApi(createPlatformApi()));
  const [latency,setLatency]=useState(0),[networkStatus,setNetworkStatus]=useState('');
  const buildError=useDevEvents();
  useEffect(()=>{
    let active=true;
    (async()=>{
      const config=await fetch('/__dev/config.json').then(r=>r.json());
      const slot=config.slots.find(s=>s.slot===Number(new URLSearchParams(location.search).get('slot')));
      if(!slot)throw new Error('Unknown player slot');
      if(sessionStorage.getItem('devkit.run')!==config.runId)sessionStorage.removeItem('devkit.room');
      sessionStorage.setItem('devkit.run',config.runId);
      const user=await api.devLogin(slot.name);
      localStorage.setItem('shell.transport','websocket');
      const game={gameId:config.gameId,name:config.displayName,url:config.frameUrl};
      if(active)setState({config,slot,user,game,room:sessionStorage.getItem('devkit.room')});
    })().catch(e=>active&&setFailure(e.message));
    return()=>{active=false;};
  },[api]);
  const rememberRoom=useCallback(code=>{if(code)sessionStorage.setItem('devkit.room',code);else sessionStorage.removeItem('devkit.room');},[]);
  if(failure)return <p role="alert">{failure}</p>;
  if(!state)return <p>Starting player…</p>;
  return <main className="dev-player">
    <div className="player-label" title={state.user.id}>
      {state.slot.name} · Player {state.slot.slot}
      {state.config.executionModel==='async'&&<span> · ID: <code>{state.user.id}</code></span>}
    </div>
    <div className="network-tools">
      <label>One-way delay <select value={latency} onChange={event=>{const value=Number(event.target.value);networkTools.setLatency(value);setLatency(value);}}>
        {[0,100,300,1000].map(ms=><option key={ms} value={ms}>{ms} ms</option>)}
      </select></label>
      {state.config.executionModel==='sync_state'&&<button onClick={()=>setNetworkStatus(networkTools.dropConnection()?'Connection dropped; waiting for reconnect…':'Join a room first')}>Drop connection</button>}
      <span role="status">{networkStatus}</span>
    </div>
    {buildError&&<pre role="alert">{buildError}</pre>}
    {state.config.executionModel==='async'?<AsyncPane game={state.game}/>:<GameView game={state.game} user={state.user} api={api}
      roomCode={state.room} resumeRoomCode={state.room} onRoomBound={rememberRoom} socketFactory={networkTools.createSocket}/>}
  </main>;
}
createRoot(document.getElementById('root')).render(<Player/>);
