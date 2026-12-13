// Cloudflare Worker. Bind ONLY the public client bucket as PUBLIC_GAME_ASSETS.
// Keep the bucket's r2.dev/direct public URLs disabled so CSP cannot be bypassed.
export default {
  async fetch(request,env) {
    if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405});
    const url=new URL(request.url);let key;
    try{key=decodeURIComponent(url.pathname.slice(1));}catch{return new Response(null,{status:400});}
    const parts=key.split('/');
    if(!/^[a-f0-9-]{36}$/.test(parts[0]??'') || !/^[a-f0-9]{64}$/.test(parts[2]??'') || parts[3]!=='client' ||
      parts.some(p=>!p||p==='.'||p==='..') || key.includes('\\') ||
      url.hostname!==`${parts[0]}.${env.GAME_ASSETS_DOMAIN}`)return new Response(null,{status:404});
    const object=await env.PUBLIC_GAME_ASSETS.get(key);
    if(!object)return new Response(null,{status:404});
    const origins=env.GAME_SHELL_ORIGINS.split(',').map(s=>new URL(s.trim())).map(u=>{
      if(u.protocol!=='https:')throw new Error('Production shell origins require HTTPS');return u.origin;
    }).join(' ');
    const headers=new Headers();object.writeHttpMetadata(headers);
    headers.set('Cache-Control','public,max-age=31536000,immutable');headers.set('X-Content-Type-Options','nosniff');
    headers.set('Content-Security-Policy',`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'none'; frame-ancestors ${origins}`);
    return new Response(request.method==='HEAD'?null:object.body,{headers});
  }
};
