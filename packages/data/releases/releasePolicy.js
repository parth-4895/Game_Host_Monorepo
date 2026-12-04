export const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export function deletionBlock(release, { now = Date.now(), published = false, references = false, activeAsync = false } = {}) {
  if (published) return "published";
  if (release.rollbackProtected) return "rollback";
  if (references || activeAsync) return "referenced";
  if (release.supersededAt === null || release.supersededAt === undefined) return "never-superseded";
  if (now < release.supersededAt + RETENTION_MS) return "retention";
  return null;
}
export function validateDeprecation({ sdkMajor, announcedAt, effectiveAt, emergency = false, reason }, now = Date.now()) {
  if(typeof emergency!=='boolean')throw new Error('Emergency must be an explicit boolean');
  if (!Number.isInteger(sdkMajor) || sdkMajor < 1 || typeof reason !== "string" || !reason.trim()) throw new Error("SDK major and reason required");
  if (!Number.isFinite(announcedAt) || !Number.isFinite(effectiveAt) || announcedAt < now || effectiveAt < announcedAt)
    throw new Error("Deprecation cannot be backdated");
  if (!emergency && effectiveAt < announcedAt + RETENTION_MS) throw new Error("Breaking SDK changes require at least 90 days notice");
  return { sdkMajor, announcedAt, effectiveAt, emergency, reason };
}
export function publicRelease(release) {
  const d = release.descriptor;
  return { descriptorVersion: 1, releaseId: release.id, gameId: release.gameId, version: release.version,
    releaseHash: release.releaseHash, executionModel: d.manifest.executionModel, sdkVersion: d.manifest.sdkVersion,
    client: { entryUrl: d.client.entryUrl, sha256: d.client.sha256 },
    sandboxPermissions: d.manifest.sandboxPermissions };
}
