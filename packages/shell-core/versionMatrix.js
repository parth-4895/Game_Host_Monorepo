import { SDK_VERSION, SDKErrorCode } from "@parthgoyal123/console-sdk-shared";

// Which SDK versions a game may be built against. Compared on the major
// version: a game built with the current major is fine, one major behind
// still works but is told to upgrade, anything else is refused.
const CURRENT_MAJOR = Number(SDK_VERSION.split(".")[0]);
const DEPRECATED_MAJORS = new Set([CURRENT_MAJOR - 1].filter((m) => m >= 0));

/** → { ok: boolean, code: string|null } */
export function checkSdkVersion(version) {
  const match = /^(\d+)\./.exec(String(version ?? ""));
  if (!match) return { ok: false, code: SDKErrorCode.VERSION_UNSUPPORTED };
  const major = Number(match[1]);
  if (major === CURRENT_MAJOR) return { ok: true, code: null };
  if (DEPRECATED_MAJORS.has(major)) return { ok: true, code: SDKErrorCode.VERSION_DEPRECATED };
  return { ok: false, code: SDKErrorCode.VERSION_UNSUPPORTED };
}
