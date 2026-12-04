import { createHttpClient } from '@console/shell-core';
// This module replaces only the dev-kit build's async API client. No Supabase bundle.
export const api=createHttpClient(window.location.origin);
api.interceptors.request.use(config=>{
  const session=JSON.parse(sessionStorage.getItem('shell.session')??'null');
  if(session?.session)config.headers['x-session']=session.session;
  return config;
});
