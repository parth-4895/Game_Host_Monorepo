import pg from 'pg';
import {env} from '@game-portal/config';
import {inspectLegacy,reconcileLegacy} from './legacyAdoption.js';

try {
  const args=process.argv.slice(2);
  const mode=args[0]??'--plan';
  if(!['--plan','--rehearse','--apply'].includes(mode)||args.slice(1).some(a=>!['--quarantine-ambiguous','--reset-legacy-data'].includes(a)&&!a.startsWith('--expected-plan=')))
    throw new Error('Usage: reconcileLegacy.js --plan | --rehearse | --apply --expected-plan=SHA256 [--quarantine-ambiguous | --reset-legacy-data]');
  const resetLegacyData=args.includes('--reset-legacy-data');
  if(!env.DATABASE_URL)throw new Error('DATABASE_URL is required');
  const host=new URL(env.DATABASE_URL).hostname;
  const pool=new pg.Pool({connectionString:env.DATABASE_URL,ssl:['localhost','127.0.0.1','::1'].includes(host)?false:{rejectUnauthorized:false},connectionTimeoutMillis:15000});
  let client;
  try{
    client=await pool.connect();
    let report;
    if(mode==='--plan'){
      await client.query('BEGIN READ ONLY');
      try{report=await inspectLegacy(client,{resetLegacyData});}finally{await client.query('ROLLBACK');}
    }else{
      report=await reconcileLegacy(client,{apply:mode==='--apply',expectedPlan:args.find(a=>a.startsWith('--expected-plan='))?.split('=')[1],quarantineAmbiguous:args.includes('--quarantine-ambiguous'),resetLegacyData});
      if(mode==='--rehearse'){
        const after=await inspectLegacy(client,{resetLegacyData});
        if(after.fingerprint!==report.fingerprint)throw new Error('Database state changed after rehearsal; inspect again');
        report.rollbackVerified=true;
      }
    }
    console.log(JSON.stringify(report,null,2));
  }finally{client?.release();await pool.end();}
}catch(error){console.error(error.message);process.exitCode=1;}
