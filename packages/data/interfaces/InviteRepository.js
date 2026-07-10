class InviteRepository {
  // Create an invite definition (private or public)
  async createInvite({ type, creatorUserId, targetUserId, maxUses }) {}

  // Atomically claim a multi‑use invite (private invites can also use this)
  // Returns the acceptance record or throws if limit reached / already accepted.
  async acceptInvite(inviteCode, acceptedByUserId) {
    // 1. Check invite exists, is active, not expired.
    // 2. For private: if invite has a targetUserId, ensure it matches acceptedByUserId.
    // 3. Atomically increment used_count if used_count < maxUses (or maxUses is null).
    // 4. Insert a row into invite_acceptances with status='pending'.
    // All in one transaction.
  }

  // Fetch pending acceptance events for processing
  async getPendingAcceptanceEvents(limit) {
    // SELECT * FROM invite_acceptances WHERE status = 'pending' AND processed_at IS NULL
    // ORDER BY accepted_at LIMIT $1 FOR UPDATE SKIP LOCKED
  }

  // Mark an acceptance event as processed
  async markAcceptanceProcessed(acceptanceId) {}

  // Expire invites that passed their expiration
  async expireOldInvites() {}

  // Resolve invite by code (for displaying UI)
  async getByCode(code) {}
}

/**
 * The current design – a single invite row that transitions from `pending` to `accepted` – is **perfect for one‑time, targeted invites** (friend requests, game challenges to a specific user, circle invites to a known person).  
But it **cannot directly handle multi‑use public invites** because the row can only be accepted once.

However, the same architectural principles (table as event source, polling worker, idempotent processing) can be extended elegantly to support both modes. You don’t need a separate outbox *table* in the generic sense; you just need a place to record **individual acceptances** for a shared link.

---

### The clean solution: a tiny `invite_acceptances` table

Keep the `invites` table as the **definition** of an invite, with fields like:

| Column | Role |
|--------|------|
| `id` / `code` | Unique identifier |
| `type` | `'friend_request'`, `'circle_invite'`, `'game_invite'`, `'public_link'` |
| `creator_user_id` | Who created it |
| `target_user_id` | Nullable; set for private invites |
| `circle_id` / `game_id` | Context |
| `max_uses` | `1` for private, `null` for unlimited, `N` for capped |
| `used_count` | Incremented atomically on each acceptance |
| `expires_at` | Optional |
| `status` | `'active'`, `'expired'`, `'revoked'` – multi‑use invites never become `'accepted'` |

Now introduce a **lightweight `invite_acceptances` table** that records every time someone uses a multi‑use invite:

| Column | Role |
|--------|------|
| `id` | Primary key |
| `invite_id` | FK to `invites` |
| `accepted_by_user_id` | Who claimed it (nullable for unregistered) |
| `accepted_at` | Timestamp |
| `status` | `'pending'` (needs processing) → `'processed'` |
| `processed_at` | `NULL` → filled by poller |

For **one‑time invites**, you can still use the original pattern (the `invites` row itself becomes the event).  
But you could also unify everything by inserting an acceptance row for *every* acceptance, private or public. That would mean dropping the status field from `invites` entirely and always having a 1:1 acceptance row even for private invites. That’s even cleaner: the `invites` table is just the invite definition, and `invite_acceptances` is the event log. Then the interface becomes completely uniform.

---

### Revised `InviteRepository` interface (handles both models)

```js
class InviteRepository {
  // Create an invite definition (private or public)
  async createInvite({ type, creatorUserId, targetUserId, maxUses, ... }) {}

  // Atomically claim a multi‑use invite (private invites can also use this)
  // Returns the acceptance record or throws if limit reached / already accepted.
  async acceptInvite(inviteCode, acceptedByUserId) {
    // 1. Check invite exists, is active, not expired.
    // 2. For private: if invite has a targetUserId, ensure it matches acceptedByUserId.
    // 3. Atomically increment used_count if used_count < maxUses (or maxUses is null).
    // 4. Insert a row into invite_acceptances with status='pending'.
    // All in one transaction.
  }

  // Fetch pending acceptance events for processing
  async getPendingAcceptanceEvents(limit) {
    // SELECT * FROM invite_acceptances WHERE status = 'pending' AND processed_at IS NULL
    // ORDER BY accepted_at LIMIT $1 FOR UPDATE SKIP LOCKED
  }

  // Mark an acceptance event as processed
  async markAcceptanceProcessed(acceptanceId) {}

  // Expire invites that passed their expiration
  async expireOldInvites() {}

  // Resolve invite by code (for displaying UI)
  async getByCode(code) {}
}
```

**Why this works perfectly for your platform**

- **Durability** – The acceptance row is the event. If the worker fails after inserting the friend relationship but before marking it processed, it will be retried. Idempotency (e.g., `ON CONFLICT DO NOTHING` for friend inserts) ensures safety.
- **Single‑table polling still applies** – The poller now targets `invite_acceptances` instead of `invites`. Same SQL pattern, same `SKIP LOCKED`, same horizontal scaling.
- **No “outbox table” overhead** – This is a natural domain table, not a generic messaging outbox. It contains exactly the data needed for audit trails and retry logic.
- **Public invites with many uses** – Handled cleanly: one invite definition, many acceptances, each processed independently.
- **Unregistered users** – The `accepted_by_user_id` can be `NULL`, and you can store a claim token. When they register, you update the acceptance row (and re‑trigger processing if needed).

---

### Would this scale?

Yes. You index `(status, processed_at)` on the acceptances table. The poller fetches batches of unprocessed rows. Even if a public link is used thousands of times, each acceptance is a separate row, processed individually. The table can become large, but it’s append‑only and can be partitioned by date; old processed rows can be archived.

---

### Summary

Your original single‑table idea was brilliant for private invites.  
To support public/multi‑use invites, you just need to **separate the invite definition from the acceptance events** by adding a tiny `invite_acceptances` table.  
The architecture, polling worker, and idempotent downstream processing remain identical.  
This gives you a robust, scalable invite system without introducing a message broker or a separate outbox service.
 */