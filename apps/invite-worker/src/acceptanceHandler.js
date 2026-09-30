// apps/invite-worker/src/acceptanceHandler.js
// What an accepted invite does. InviteService.acceptInvite (apps/api) only claims the invite and
// records an invite_acceptances row; this worker applies it afterwards. Every branch is safe to
// run twice: a crash between the side effect and the row being marked processed replays it.

/** Thrown for an acceptance that can never succeed: the row is marked failed, not retried. */
export class PermanentAcceptanceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PermanentAcceptanceError';
    this.permanent = true;
  }
}

const UNIQUE_VIOLATION = '23505';

export function createAcceptanceHandler({ friendGraphRepo, circleRepo }) {
  const handlers = {
    // the two players become friends (an upsert: already friends is fine)
    friend_request: (e) => friendGraphRepo.createFriendship(e.invite_creator_id, e.claimed_by, e.invite_creator_id),

    circle_invite: async (e) => {
      if (!e.invite_circle_id) throw new PermanentAcceptanceError('circle invite without a circle');
      try {
        await circleRepo.addMember(e.invite_circle_id, e.claimed_by, 'member');
      } catch (error) {
        if (error?.code === UNIQUE_VIOLATION) return; // already a member
        if (error?.code === '23503') throw new PermanentAcceptanceError('the circle no longer exists');
        throw error;
      }
    },

    // joining happens in the client: it gets a ws ticket for invite_room_code like for any room
    room_invite: async () => {},
  };

  return async function handleAcceptance(event) {
    const handler = handlers[event.invite_type];
    if (!handler) throw new PermanentAcceptanceError(`${event.invite_type} invites are not supported`);
    await handler(event);
  };
}
