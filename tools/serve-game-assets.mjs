import '../packages/config/env.js';
import http from 'node:http';
import { LocalArtifactStorage } from '../packages/data/releases/LocalArtifactStorage.js';
import { mimeType } from '../packages/data/releases/artifactKeys.js';
const port=Number(process.env.GAME_ASSETS_PORT??4309);
const storage=new LocalArtifactStorage({root:process.env.ARTIFACT_LOCAL_ROOT??'.artifacts',publicBaseUrl:`http://127.0.0.1:${port}`});
const ancestors=(process.env.GAME_SHELL_ORIGINS??'http://localhost:5173,http://localhost:5174').split(',').map(s=>new URL(s.trim()).origin).join(' ');
const server=http.createServer(async(req,res)=>{
  try {
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end();}
    const key=decodeURIComponent(new URL(req.url,'http://localhost').pathname.slice(1));
    if(!/^[a-f0-9-]{36}\/[^/]+\/[a-f0-9]{64}\/client\//.test(key))throw new Error('Not a client asset');
    const bytes=await storage.get({visibility:'public',key});
    res.writeHead(200,{'Content-Type':mimeType(key),'Content-Length':bytes.length,'X-Content-Type-Options':'nosniff',
      'Cache-Control':'public,max-age=31536000,immutable',
      'Content-Security-Policy':`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'none'; frame-ancestors ${ancestors}`});
    res.end(req.method==='HEAD'?undefined:bytes);
  } catch {res.writeHead(404);res.end();}
});
server.listen(port,'127.0.0.1',()=>console.log(`Public game assets: http://127.0.0.1:${port}`));
process.once('SIGINT',()=>server.close());process.once('SIGTERM',()=>server.close());
