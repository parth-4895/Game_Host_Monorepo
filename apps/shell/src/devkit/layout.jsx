/* eslint-disable react-refresh/only-export-components -- Static multi-page entry, not an HMR module. */
import { useEffect,useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useDevEvents } from './events.js';
import './style.css';
function Layout() {
  const [config,setConfig]=useState(null),[refresh,setRefresh]=useState(0);
  const error=useDevEvents();
  useEffect(()=>{let active=true;fetch('/__dev/config.json').then(r=>r.json()).then(c=>active&&setConfig(c));return()=>{active=false;};},[]);
  return <main className="dev-layout">
    <header><div><h1>{config?.displayName??'Game developer kit'}</h1><span>{config?`${config.version} · ${config.executionModel} · local memory`:'Starting…'}</span></div><button onClick={()=>setRefresh(n=>n+1)}>Reload all players</button></header>
    {error&&<pre role="alert">{error}</pre>}
    <div className="panes">{config?.slots.map(slot=><section key={slot.slot}><h2>{slot.name} · Player {slot.slot}</h2><iframe title={`Player ${slot.slot}`} src={`${slot.origin}/player.html?slot=${slot.slot}&refresh=${refresh}`}/></section>)}</div>
  </main>;
}
createRoot(document.getElementById('root')).render(<Layout/>);
