const mapped = r => r && ({ id:r.id, gameId:r.game_id, version:r.version, releaseHash:r.release_hash,
  descriptor:r.descriptor, artifactStatus:r.artifact_status, rollbackProtected:r.rollback_protected,
  disabledAt:r.disabled_at ? +new Date(r.disabled_at):null, publishedAt:r.published_at ? +new Date(r.published_at):null,
  supersededAt:r.superseded_at ? +new Date(r.superseded_at):null, createdAt:+new Date(r.created_at) });

export class PostgresReleaseRepository {
  constructor(db) { this.db=db; }
  async transaction(fn) {
    const client=await this.db.connect();
    try { await client.query("BEGIN"); const result=await fn(new PostgresReleaseRepository(client)); await client.query("COMMIT"); return result; }
    catch(e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  }
  async registration(gameId, lock=false) {
    const {rows}=await this.db.query(`SELECT game_id,public_name,game_type,trust_level,published_release_id,disabled_at FROM games WHERE game_id=$1${lock?' FOR UPDATE':''}`,[gameId]);
    const r=rows[0]; return r && {gameId:r.game_id,publicName:r.public_name,gameType:r.game_type,trustLevel:r.trust_level,publishedReleaseId:r.published_release_id,disabledAt:r.disabled_at};
  }
  async insert(r) {
    const {rows}=await this.db.query(`INSERT INTO game_releases(id,game_id,version,release_hash,descriptor,created_at)
      VALUES($1,$2,$3,$4,$5,to_timestamp($6/1000.0)) RETURNING *`,[r.id,r.gameId,r.version,r.releaseHash,r.descriptor,r.createdAt]);
    return mapped(rows[0]);
  }
  async get(id, lock=false) { const {rows}=await this.db.query(`SELECT * FROM game_releases WHERE id=$1${lock?' FOR UPDATE':''}`,[id]); return mapped(rows[0]); }
  async version(gameId, version) { const {rows}=await this.db.query("SELECT * FROM game_releases WHERE game_id=$1 AND version=$2",[gameId,version]); return mapped(rows[0]); }
  async published(gameId) {
    const {rows}=await this.db.query(`SELECT r.* FROM games g JOIN game_releases r ON r.id=g.published_release_id
      JOIN game_catalog c ON c.game_id=g.game_id WHERE g.game_id=$1 AND g.disabled_at IS NULL AND c.is_enabled=true`,[gameId]); return mapped(rows[0]);
  }
  async patch(id, values) {
    const columns={artifactStatus:'artifact_status',rollbackProtected:'rollback_protected',disabledAt:'disabled_at',publishedAt:'published_at',supersededAt:'superseded_at',artifactsDeletedAt:'artifacts_deleted_at'};
    const args=[id], sets=[];
    for(const [key,value] of Object.entries(values)) {
      if(!columns[key]) throw new Error("Release metadata is immutable");
      args.push(key.endsWith('At')&&value!==null?new Date(value):value); sets.push(`${columns[key]}=$${args.length}`);
    }
    const {rows}=await this.db.query(`UPDATE game_releases SET ${sets.join(',')} WHERE id=$1 RETURNING *`,args); return mapped(rows[0]);
  }
  async point(gameId,id) { await this.db.query("UPDATE games SET published_release_id=$2 WHERE game_id=$1",[gameId,id]); }
  async reference(kind,referenceId,releaseId,expiresAt=null) {
    const {rows}=await this.db.query(`INSERT INTO release_references(kind,reference_id,release_id,expires_at) VALUES($1,$2,$3,$4)
      ON CONFLICT(kind,reference_id) DO UPDATE SET expires_at=EXCLUDED.expires_at
      WHERE release_references.release_id=EXCLUDED.release_id RETURNING release_id`,[kind,referenceId,releaseId,expiresAt===null?null:new Date(expiresAt)]);
    if(!rows.length) throw new Error("Reference is already pinned to a different release");
  }
  async unreference(kind,id) { await this.db.query("DELETE FROM release_references WHERE kind=$1 AND reference_id=$2",[kind,id]); }
  async protection(r,now) {
    const {rows}=await this.db.query(`SELECT
      EXISTS(SELECT 1 FROM games WHERE published_release_id=$1) AS published,
      EXISTS(SELECT 1 FROM release_references WHERE release_id=$1 AND (expires_at IS NULL OR expires_at>to_timestamp($4/1000.0))) AS "references",
      EXISTS(SELECT 1 FROM async_matches WHERE status='active' AND (release_id=$1 OR (release_id IS NULL AND game_id=$2 AND (game_version=$3 OR game_version IS NULL)))) AS "activeAsync"`,[r.id,r.gameId,r.version,now]);
    return rows[0];
  }
  async candidates(limit=100,after=null) {
    const {rows}=await this.db.query(`SELECT * FROM game_releases WHERE artifact_status<>'deleted' AND superseded_at IS NOT NULL
      ${after?'AND (superseded_at,id)>(to_timestamp($2/1000.0),$3::uuid)':''} ORDER BY superseded_at,id LIMIT $1`,
      after?[limit,after.supersededAt,after.id]:[limit]);return rows.map(mapped);
  }
  async notice(major) { const {rows}=await this.db.query("SELECT * FROM sdk_deprecations WHERE sdk_major=$1",[major]); const r=rows[0]; return r&&{sdkMajor:r.sdk_major,announcedAt:+new Date(r.announced_at),effectiveAt:+new Date(r.effective_at),emergency:r.emergency,reason:r.reason}; }
  async listNotices() {const {rows}=await this.db.query('SELECT sdk_major FROM sdk_deprecations ORDER BY announced_at');return Promise.all(rows.map(r=>this.notice(r.sdk_major)));}
  async addNotice(n) { await this.db.query("INSERT INTO sdk_deprecations VALUES($1,$2,$3,$4,$5)",[n.sdkMajor,new Date(n.announcedAt),new Date(n.effectiveAt),n.emergency,n.reason]); }
}
