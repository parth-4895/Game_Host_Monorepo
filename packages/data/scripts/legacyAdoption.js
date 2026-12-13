import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PostgresUserRepo } from '../postgres/PostgresUserRepo.js';
import { PostgresFriendGraphRepo } from '../postgres/PostgresFriendGraphRepo.js';
import { PostgresInviteRepo } from '../postgres/PostgresInviteRepo.js';
import { PostgresGameRepo } from '../postgres/PostgresGameRepo.js';
import { PostgresReleaseRepository } from '../releases/PostgresReleaseRepository.js';

export const ADOPTION_SCHEMA = 'legacy_adoption_v1';
export const MIGRATION_LOCK = 482133907;
const legacy = {
  users: ['id:text','email:text','username:text','password:text','energy_max:bigint','energy_current:bigint','status:text','created_at:timestamp with time zone'],
  games: ['gameId:text','name:text','min_players:integer','max_players:integer','settings:json'],
  friendships: ['id:text','user_id_a:text','user_id_b:text','status:text','created_at:timestamp with time zone'],
  invites: ['id:text','user_id_a:text','user_id_b:text','status:text','created_at:timestamp with time zone'],
  rooms: ['room_id:text','game_id:text','host_user_id:text','status:text','created_at:timestamp with time zone'],
  room_players: ['id:text','room_id:text','user_id:text','ready:boolean','joined_at:timestamp with time zone'],
  matches: ['match_id:text','room_id:text','game_id:text','status:text','started_at:timestamp with time zone','ended_at:text','metadata:text'],
  match_players: ['match_id:text','user_id:text'],
};
const moved = ['users','games','friendships','invites'];
const identifier = name => '"' + name.replaceAll('"','""') + '"';
const sha = value => createHash('sha256').update(value).digest('hex');
const ensure = (condition, message) => { if (!condition) throw new Error(message); };

async function verifyRepositoryReads(client,plan,resetLegacyData) {
  const pool={query:(...args)=>client.query(...args),connect:async()=>({query:(...args)=>client.query(...args),release(){}})};
  // No production Redis/cache writes during schema verification.
  const redis={get:async()=>null,mget:async(...keys)=>keys.map(()=>null),exists:async()=>0,sadd:async()=>0,expire:async()=>0,set:async()=>{},setex:async()=>{},
    pipeline(){const pipeline={set(){return pipeline;},exec:async()=>[]};return pipeline;}};
  const users=new PostgresUserRepo(pool,redis),friends=new PostgresFriendGraphRepo(pool,redis),invites=new PostgresInviteRepo(pool);
  const ids=(await client.query(`SELECT id::uuid AS id FROM ${ADOPTION_SCHEMA}.users ORDER BY id`)).rows.map(row=>row.id);
  const profiles=await users.findManyByIds(ids);
  ensure(profiles.length===plan.data.users.count&&profiles.every(profile=>resetLegacyData?profile===null:profile&&typeof profile.isGuest==='boolean'),'User repository batch/profile contract failed');
  let edges=0;
  for(const id of ids){const energy=await users.getEnergy(id);ensure(resetLegacyData?energy===null:!!energy,'Energy repository read failed');edges+=(await friends.fetchFriendIds(id)).length;ensure((await invites.fetchAll(id)).length===0,'Legacy invite unexpectedly became active');}
  ensure(edges===(resetLegacyData?0:2*plan.acceptedFriendships),'Friend repository adjacency contract failed');
  ensure((await new PostgresGameRepo(pool,redis).getGameList()).length===0,'Empty catalog repository contract failed');
  ensure(!await new PostgresReleaseRepository(pool).get('00000000-0000-4000-8000-000000000000'),'Release repository contract failed');
  return {profileLookups:profiles.length,liveProfiles:profiles.filter(Boolean).length,energyReads:ids.length,friendshipEdges:edges,inviteAndCatalogReads:true,releaseRead:true};
}

export async function adoptionMigrations() {
  const directory = new URL('../migrations/',import.meta.url);
  const files = (await fs.readdir(directory)).filter(file=>/^\d+_[\w-]+\.sql$/.test(file)).sort();
  const migrations = await Promise.all(files.map(async file=>{
    const sql=await fs.readFile(new URL(file,directory),'utf8');
    return {file,version:Number(file.split('_')[0]),sql,sha256:sha(sql)};
  }));
  ensure(migrations.length===19&&migrations.every((m,i)=>m.version===i+1),'This adoption is reviewed only for baseline migrations 001–019');
  return migrations;
}

// No records/credentials leave PostgreSQL: inspection returns schema, counts and digests.
export async function inspectLegacy(client,{resetLegacyData=false}={}) {
  const migrations=await adoptionMigrations();
  const ledger=(await client.query('SELECT version,name FROM public.schema_version ORDER BY version')).rows;
  ensure(ledger.length===1&&ledger[0].version===1&&ledger[0].name===migrations[0].file,'Expected only migration 001 applied; use the normal runner after successful adoption');
  const columns=(await client.query(`SELECT table_name,column_name,data_type FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position`)).rows;
  for(const [table,expected] of Object.entries(legacy)) {
    const actual=columns.filter(c=>c.table_name===table).map(c=>`${c.column_name}:${c.data_type}`);
    ensure(JSON.stringify(actual)===JSON.stringify(expected),`Unreviewed legacy shape: ${table}`);
  }
  const tables=(await client.query(`SELECT c.oid::text AS oid,c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relacl::text,pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname`)).rows;
  ensure(tables.map(t=>t.relname).sort().join(',')===[...Object.keys(legacy),'developers','schema_version'].sort().join(','),'Unexpected public tables require review');
  const dependencies=(await client.query(`SELECT
    (SELECT count(*) FROM pg_policies WHERE schemaname='public') AS policies,
    (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal) AS triggers,
    (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND c.contype<>'p') AS non_primary_constraints,
    (SELECT count(*) FROM pg_depend d JOIN pg_rewrite r ON r.oid=d.objid JOIN pg_class v ON v.oid=r.ev_class JOIN pg_class t ON t.oid=d.refobjid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname=ANY($1) AND v.oid<>t.oid) AS views,
    (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typtype='e') AS enums,
    (SELECT count(*) FROM pg_namespace WHERE nspname IN ($2,'chess')) AS reserved_schemas`,[Object.keys(legacy),ADOPTION_SCHEMA])).rows[0];
  ensure(Object.values(dependencies).every(value=>Number(value)===0),'Unreviewed policies, constraints, triggers, views, enums or reserved schemas');
  const uuid="'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'";
  const invalid=(await client.query(`SELECT
    (SELECT count(*) FROM public.users WHERE id !~* ${uuid} OR username IS NULL OR btrim(username)='' OR created_at IS NULL OR energy_max IS NULL OR energy_current IS NULL OR energy_max NOT BETWEEN 1 AND 2147483647 OR energy_current NOT BETWEEN 0 AND 2147483647) AS invalid_users,
    (SELECT count(*) FROM (SELECT id FROM public.users GROUP BY id HAVING count(*)>1) x) AS duplicate_users,
    (SELECT count(*) FROM (SELECT lower(username) FROM public.users GROUP BY 1 HAVING count(*)>1) x) AS duplicate_names,
    (SELECT count(*) FROM (SELECT email FROM public.users GROUP BY 1 HAVING count(*)>1) x) AS duplicate_emails,
    (SELECT count(*) FROM public.games) AS games_needing_mapping,
    (SELECT count(*) FROM public.friendships f LEFT JOIN public.users a ON a.id=f.user_id_a LEFT JOIN public.users b ON b.id=f.user_id_b WHERE f.id !~* ${uuid} OR a.id IS NULL OR b.id IS NULL OR a.id=b.id OR f.status IS NULL OR f.status NOT IN ('accepted','pending')) AS invalid_friendships,
    (SELECT count(*) FROM (SELECT least(user_id_a,user_id_b),greatest(user_id_a,user_id_b) FROM public.friendships GROUP BY 1,2 HAVING count(*)>1) x) AS duplicate_pairs
  `)).rows[0];
  ensure(Object.values(invalid).every(value=>Number(value)===0),'Legacy data violates reviewed identity/energy/friendship mappings or games are nonempty');
  const data={};
  for(const table of Object.keys(legacy)) data[table]=(await client.query(`SELECT count(*)::int AS count,md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'[]')) AS digest FROM public.${identifier(table)} t`)).rows[0];
  const accepted=Number((await client.query("SELECT count(*) AS count FROM public.friendships WHERE status='accepted'")).rows[0].count);
  const authUnmatched=Number((await client.query('SELECT count(*) AS count FROM public.users u LEFT JOIN auth.users a ON a.id=u.id::uuid WHERE a.id IS NULL')).rows[0].count);
  const fingerprint=sha(JSON.stringify({ledger,columns,tables,data,resetLegacyData,migrations:migrations.map(({file,sha256})=>({file,sha256}))}));
  return {fingerprint,data,acceptedFriendships:accepted,pendingFriendships:data.friendships.count-accepted,archivedInvites:data.invites.count,unmatchedAuthIdentities:authUnmatched,
    mapping:resetLegacyData?'User-authorized empty application baseline; retain private rollback originals; clear legacy room/match rows; do not alter auth.users':'Preserve UUIDs/email/name/energy/creation time; accepted -> friends; unknown initiators remain null; pending friendships and all invites quarantined; legacy rooms/matches untouched',
    migrations: migrations.map(({version,file,sha256})=>({version,file,sha256})),tableOids:tables.map(t=>t.oid)};
}

export async function reconcileLegacy(client,{apply=false,expectedPlan,quarantineAmbiguous=false,resetLegacyData=false}={}) {
  let finished=false;
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s'; SET LOCAL search_path=public,pg_catalog");
    await client.query('SELECT pg_advisory_xact_lock($1)',[MIGRATION_LOCK]);
    await client.query(`LOCK TABLE ${[...Object.keys(legacy),'developers','schema_version'].map(t=>'public.'+identifier(t)).join(',')} IN ACCESS EXCLUSIVE MODE`);
    const plan=await inspectLegacy(client,{resetLegacyData});
    ensure(!(quarantineAmbiguous&&resetLegacyData),'Choose one reviewed adoption mode');
    if(apply){ensure(quarantineAmbiguous||resetLegacyData,'Applying requires an explicit legacy-data handling decision');ensure(expectedPlan===plan.fingerprint,'Plan changed; inspect and rehearse again before applying');}
    await client.query(`CREATE SCHEMA ${ADOPTION_SCHEMA}; REVOKE ALL ON SCHEMA ${ADOPTION_SCHEMA} FROM PUBLIC`);
    // Move exact original objects, keeping original columns/PKs/data and not just a projection.
    for(const table of moved)await client.query(`ALTER TABLE public.${identifier(table)} SET SCHEMA ${ADOPTION_SCHEMA}`);
    for(const table of [...Object.keys(legacy).filter(t=>!moved.includes(t)),'developers','schema_version']){
      await client.query(`CREATE TABLE ${ADOPTION_SCHEMA}.${identifier(table)} (LIKE public.${identifier(table)} INCLUDING ALL)`);
      await client.query(`INSERT INTO ${ADOPTION_SCHEMA}.${identifier(table)} SELECT * FROM public.${identifier(table)}`);
    }
    const roles=(await client.query("SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')")).rows.map(r=>identifier(r.rolname));
    const deny=['PUBLIC',...roles].join(',');
    await client.query(`REVOKE ALL ON SCHEMA ${ADOPTION_SCHEMA} FROM ${deny}; REVOKE ALL ON ALL TABLES IN SCHEMA ${ADOPTION_SCHEMA} FROM ${deny}; REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${ADOPTION_SCHEMA} FROM ${deny}`);
    for(const migration of (await adoptionMigrations()).slice(1)){
      await client.query(migration.sql);
      await client.query('INSERT INTO public.schema_version(version,name) VALUES($1,$2)',[migration.version,migration.file]);
    }
    if(!resetLegacyData){
      await client.query(`INSERT INTO public.users(id,email,username,current_energy,max_energy,created_at)
      SELECT id::uuid,email,username,energy_current::int,energy_max::int,created_at FROM ${ADOPTION_SCHEMA}.users`);
      await client.query(`INSERT INTO public.friendships(id,user_first_id,user_second_id,type,initiator,created_at)
      SELECT id::uuid,least(user_id_a::uuid,user_id_b::uuid),greatest(user_id_a::uuid,user_id_b::uuid),'friends',NULL,created_at FROM ${ADOPTION_SCHEMA}.friendships WHERE status='accepted'`);
    }else{
      for(const table of ['match_players','matches','room_players','rooms'])await client.query(`DELETE FROM public.${identifier(table)}`);
    }
    // API/worker repositories use direct DB connections. Do not expose new tables
    // through Supabase's anon/authenticated Data API as a side effect of adoption.
    const modern=(await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND NOT(c.oid::text=ANY($1))`,[plan.tableOids])).rows;
    const browserRoles=roles.filter(r=>r!=='"service_role"');
    for(const {relname}of modern){
      await client.query(`ALTER TABLE public.${identifier(relname)} ENABLE ROW LEVEL SECURITY`);
      await client.query(`REVOKE ALL ON public.${identifier(relname)} FROM PUBLIC${browserRoles.length?','+browserRoles.join(','):''}`);
    }
    const counts={};
    for(const table of Object.keys(legacy)){
      const saved=(await client.query(`SELECT count(*)::int AS count,md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'[]')) AS digest FROM ${ADOPTION_SCHEMA}.${identifier(table)} t`)).rows[0];
      ensure(JSON.stringify(saved)===JSON.stringify(plan.data[table]),`Archive verification failed: ${table}`);
      if(!moved.includes(table)){
        const live=(await client.query(`SELECT count(*)::int AS count,md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'[]')) AS digest FROM public.${identifier(table)} t`)).rows[0];
        ensure(resetLegacyData?live.count===0:JSON.stringify(live)===JSON.stringify(saved),`Legacy ${table} verification failed`);
      }
      counts[table]=saved.count;
    }
    const differences=Number((await client.query(resetLegacyData?'SELECT count(*) AS count FROM public.users':`SELECT count(*) AS count FROM ${ADOPTION_SCHEMA}.users old FULL JOIN public.users live ON live.id=old.id::uuid WHERE old.id IS NULL OR live.id IS NULL OR live.email IS DISTINCT FROM old.email OR live.username IS DISTINCT FROM old.username OR live.current_energy IS DISTINCT FROM old.energy_current OR live.max_energy IS DISTINCT FROM old.energy_max OR live.created_at IS DISTINCT FROM old.created_at`)).rows[0].count);
    ensure(differences===0,'Adopted users differ from original identities/profiles/energy');
    ensure(Number((await client.query('SELECT count(*) AS count FROM public.friendships')).rows[0].count)===(resetLegacyData?0:plan.acceptedFriendships),'Friendship copy mismatch');
    ensure(Number((await client.query('SELECT count(*) AS count FROM public.schema_version')).rows[0].count)===19,'Migration ledger mismatch');
    const repositoryChecks=await verifyRepositoryReads(client,plan,resetLegacyData);
    await client.query(`CREATE TABLE ${ADOPTION_SCHEMA}.adoption_audit (id integer PRIMARY KEY CHECK(id=1),adopted_at timestamptz NOT NULL DEFAULT now(),plan jsonb NOT NULL)`);
    await client.query(`INSERT INTO ${ADOPTION_SCHEMA}.adoption_audit(id,plan) VALUES(1,$1::jsonb)`,[JSON.stringify(plan)]);
    await client.query(`REVOKE ALL ON ${ADOPTION_SCHEMA}.adoption_audit FROM ${deny}`);
    const report={fingerprint:plan.fingerprint,applied:apply,resetLegacyData,archiveSchema:ADOPTION_SCHEMA,preservedRows:counts,users:resetLegacyData?0:counts.users,friendships:resetLegacyData?0:plan.acceptedFriendships,quarantinedFriendships:resetLegacyData?counts.friendships:plan.pendingFriendships,quarantinedInvites:plan.archivedInvites,unmatchedAuthIdentities:plan.unmatchedAuthIdentities,migrationsApplied:18,repositoryChecks};
    await client.query(apply?'COMMIT':'ROLLBACK');finished=true;return report;
  } finally {if(!finished)await client.query('ROLLBACK');}
}
