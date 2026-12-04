import { useEffect,useState } from 'react';
export function useDevEvents() {
  const [error,setError]=useState('');
  useEffect(()=>{
    const events=new EventSource('/__dev/events');
    events.addEventListener('reload',()=>window.location.reload());
    events.addEventListener('build-error',event=>setError(JSON.parse(event.data).message));
    events.addEventListener('building',()=>setError(''));
    events.onerror=()=>setError('Waiting for the local developer server…');
    events.onopen=()=>setError('');
    return ()=>events.close();
  },[]);
  return error;
}
