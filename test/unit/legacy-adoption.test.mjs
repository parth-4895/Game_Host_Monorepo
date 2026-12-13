import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectLegacy,reconcileLegacy} from '../../packages/data/scripts/legacyAdoption.js';

test('legacy adoption refuses an already migrated or unfamiliar ledger',async()=>{
  for(const ledger of [[],[{version:1,name:'wrong.sql'}],[{version:1,name:'001_createDevelopers.sql'},{version:2,name:'002_createUsers.sql'}]]){
    const client={query:async()=>({rows:ledger})};
    await assert.rejects(inspectLegacy(client),/only migration 001/);
  }
});

test('unreviewed legacy shapes roll back before creating archives or applying SQL',async()=>{
  const statements=[];
  const client={query:async sql=>{
    statements.push(sql);
    if(sql.startsWith('SELECT version,name'))return {rows:[{version:1,name:'001_createDevelopers.sql'}]};
    return {rows:[]};
  }};
  await assert.rejects(reconcileLegacy(client,{apply:true,resetLegacyData:true,expectedPlan:'unreviewed'}),/Unreviewed legacy shape/);
  assert.equal(statements[0],'BEGIN');assert.equal(statements.at(-1),'ROLLBACK');
  assert.equal(statements.some(sql=>/CREATE SCHEMA|INSERT INTO|DELETE FROM|SET SCHEMA/.test(sql)),false);
});
