export class FriendError extends Error {
  constructor(message, code = 'FRIEND_ERROR') {
    super(message);
    this.name = 'FriendError';
    this.code = code;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class FriendService {
  constructor({ friendGraphRepo, userService }) {
    this.friendGraphRepo = friendGraphRepo;
    this.userService = userService;
  }

  /**
   * Validate a user id taken from the request and lowercase it. The repo orders
   * each pair with a JS string compare, which only matches Postgres' uuid
   * ordering (and the CHECK user_first_id < user_second_id) for lowercase ids.
   */
  _normalizeId(id) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw new FriendError('userId must be a valid uuid', 'USER_ID_INVALID');
    }
    return id.toLowerCase();
  }

  async sendRequest(userId, rawTargetUserId) {
    const targetUserId = this._normalizeId(rawTargetUserId);
    if (userId === targetUserId) {
      throw new FriendError('Cannot send a friend request to yourself', 'SELF_FRIEND_REQUEST');
    }

    const existing = await this.friendGraphRepo.getFriendshipStatus(userId, targetUserId);

    if (existing?.status === 'friends') {
      throw new FriendError('Already friends', 'ALREADY_FRIENDS');
    }
    if (existing?.status === 'pending') {
      throw new FriendError(
        existing.initiator === userId
          ? 'Request already sent'
          : 'This user already sent you a request — accept it instead',
        'REQUEST_ALREADY_PENDING',
      );
    }
    // block_first_second / block_second_first / block_both / rejected
    // states currently fall through to addFriendship — there's no
    // blocking or re-request-cooldown logic implemented yet. Revisit
    // once blocking is a real feature.

    const target = await this.userService.getPlayerProfile(targetUserId);
    if (!target) {
      throw new FriendError('User not found', 'USER_NOT_FOUND');
    }

    try {
      await this.friendGraphRepo.addFriendship(userId, targetUserId, userId);
    } catch (error) {
      if (error?.code === '23505') {
        // race: another request landed between our check and this insert
        throw new FriendError('Request already pending', 'REQUEST_ALREADY_PENDING');
      }
      throw error;
    }

    return { requested: true, targetUserId };
  }

  async acceptRequest(userId, rawRequesterId) {
    const requesterId = this._normalizeId(rawRequesterId);
    const existing = await this.friendGraphRepo.getFriendshipStatus(userId, requesterId);

    if (!existing || existing.status !== 'pending') {
      throw new FriendError('No pending request from this user', 'NO_PENDING_REQUEST');
    }
    if (existing.initiator === userId) {
      throw new FriendError('Cannot accept a request you sent yourself', 'CANNOT_ACCEPT_OWN_REQUEST');
    }

    await this.friendGraphRepo.acceptFriendship(userId, requesterId);
    return { accepted: true, friendId: requesterId };
  }

  async declineRequest(userId, rawRequesterId) {
    const requesterId = this._normalizeId(rawRequesterId);
    const existing = await this.friendGraphRepo.getFriendshipStatus(userId, requesterId);

    if (!existing || existing.status !== 'pending') {
      throw new FriendError('No pending request from this user', 'NO_PENDING_REQUEST');
    }

    await this.friendGraphRepo.removeFriendship(userId, requesterId);
    return { declined: true, friendId: requesterId };
  }

  async removeFriend(userId, rawFriendId) {
    const friendId = this._normalizeId(rawFriendId);
    const existing = await this.friendGraphRepo.getFriendshipStatus(userId, friendId);

    if (!existing || existing.status !== 'friends') {
      throw new FriendError('Not currently friends with this user', 'NOT_FRIENDS');
    }

    await this.friendGraphRepo.removeFriendship(userId, friendId);
    return { removed: true, friendId };
  }

  async listFriends(userId) {
    return this.friendGraphRepo.getFriends(userId);
  }

  async listPendingRequests(userId) {
    const all = await this.friendGraphRepo.getPendingRequests(userId);
    return {
      incoming: all.filter((r) => r.direction === 'incoming'),
      outgoing: all.filter((r) => r.direction === 'outgoing'),
    };
  }

  async getMutualFriends(userA, userB) {
    return this.friendGraphRepo.getMutualFriends(userA, this._normalizeId(userB));
  }

  async getFriendshipStatus(userA, userB) {
    const existing = await this.friendGraphRepo.getFriendshipStatus(userA, this._normalizeId(userB));
    return existing?.status ?? 'none';
  }

  async getRecentlyActiveFriends(userId, windowMs) {
    return this.friendGraphRepo.getRecentlyActiveFriends(userId, windowMs);
  }

  /**
   * Bare list of friend ids. Used by LeaderboardService for friend rankings.
   */
  async getFriendList(userId) {
    const user = await this.userService.getPlayerProfile(userId);
    if (!user) {
      throw new FriendError('User not found', 'USER_NOT_FOUND');
    }

    try {
      return await this.friendGraphRepo.fetchFriendIds(userId);
    } catch (error) {
      console.error('[FriendService.getFriendList]', error);
      throw new FriendError('Failed to fetch friend list', 'FRIEND_LIST_FAILED');
    }
  }
}