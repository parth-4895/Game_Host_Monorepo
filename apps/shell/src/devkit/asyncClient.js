import { createHttpClient } from '@console/shell-core';
import { networkTools } from './networkTools.js';
// This module replaces only the dev-kit build's async API client. No Supabase bundle.
export const api=createHttpClient(window.location.origin);
api.interceptors.request.use(async config=>{
  await networkTools.delay();
  const session=JSON.parse(sessionStorage.getItem('shell.session')??'null');
  if(session?.session)config.headers['x-session']=session.session;
  return config;
});
api.interceptors.response.use(async response=>{await networkTools.delay();return response;});
