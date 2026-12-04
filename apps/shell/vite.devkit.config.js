import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const asyncClient=fileURLToPath(new URL('../shell-async/src/api/clients.js',import.meta.url));
const localClient=fileURLToPath(new URL('./src/devkit/asyncClient.js',import.meta.url));
export default defineConfig({
  root:fileURLToPath(new URL('.',import.meta.url)),base:'/',envFile:false,
  plugins:[{name:'local-async-api',enforce:'pre',resolveId(source,importer){
    if(importer&&source.startsWith('.')&&path.resolve(path.dirname(importer),source)===asyncClient)return localClient;
    return null;
  }},react()],
  define:{'process.env.NODE_ENV':JSON.stringify('development')},
  build:{outDir:'dist-devkit',emptyOutDir:true,rollupOptions:{input:{layout:fileURLToPath(new URL('./devkit.html',import.meta.url)),player:fileURLToPath(new URL('./player.html',import.meta.url))}}},
});
