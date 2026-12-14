import { PublicReleaseSchema } from '@parthgoyal123/console-sdk-shared';
import { gameFrameOrigin } from './frameRegistry.js';
export function gameForRelease(game,raw) {
  const release=PublicReleaseSchema.parse(raw);
  if(release.gameId!==game.gameId)throw new Error('Release belongs to another game');
  gameFrameOrigin(release.client.entryUrl);
  return {...game,url:release.client.entryUrl,releaseId:release.releaseId,release};
}
export function releaseSandbox(release) {
  if(!release)return 'allow-scripts allow-same-origin allow-forms allow-popups'; // internal dev host
  const p=PublicReleaseSchema.parse(release).sandboxPermissions;
  return ['allow-scripts',p.allowSameOrigin&&'allow-same-origin',p.allowForms&&'allow-forms',p.allowPopups&&'allow-popups'].filter(Boolean).join(' ');
}
