// packages/dev-kit/src/devApi/fakeUsers.js
//
// Eight fixed dev-kit slots. The slot index (1-8) maps to a well-known name.
// Each user has a stable UUID so tests can hard-code "Alice" as a roomId owner
// across restarts without state serialisation.

export const FAKE_USERS = [
  { id: "00000000-0000-4000-8000-000000000001", name: "Alice",   email: "alice@devkit.local"   },
  { id: "00000000-0000-4000-8000-000000000002", name: "Bob",     email: "bob@devkit.local"     },
  { id: "00000000-0000-4000-8000-000000000003", name: "Carol",   email: "carol@devkit.local"   },
  { id: "00000000-0000-4000-8000-000000000004", name: "Dave",    email: "dave@devkit.local"    },
  { id: "00000000-0000-4000-8000-000000000005", name: "Eve",     email: "eve@devkit.local"     },
  { id: "00000000-0000-4000-8000-000000000006", name: "Frank",   email: "frank@devkit.local"   },
  { id: "00000000-0000-4000-8000-000000000007", name: "Grace",   email: "grace@devkit.local"   },
  { id: "00000000-0000-4000-8000-000000000008", name: "Heidi",   email: "heidi@devkit.local"   },
];

/**
 * Look up a fake user by name (case-insensitive).
 * Returns the user object or null.
 */
export function findFakeUser(name) {
  if (!name) return null;
  const lower = name.toLowerCase();
  return FAKE_USERS.find((u) => u.name.toLowerCase() === lower) ?? null;
}
