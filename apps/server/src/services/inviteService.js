// apps/api/src/services/InviteService.js
// No concrete repository imports — everything is injected.
import { RepoNotFoundError, RepoForbiddenError, RepoBusinessRuleError } from '../../../packages/data/postgres/PostgresInviteRepo.js';

export class InviteError extends Error {
  constructor(message, code = 'INVITE_ERROR') {
    super(message);
    this.name = 'InviteError';
    this.code = code;
  }
}

export class InviteService {
  constructor({ inviteRepo, circleRepo, friendGraphRepo, roomStateRepo }) {
    this.inviteRepo = inviteRepo;
    this.circleRepo = circleRepo;
    this.friendGraphRepo = friendGraphRepo;
    this.roomStateRepo = roomStateRepo;
  }

  /**
   * Every invite gets a fresh expiry timestamp.
   * Room invites use a shorter TTL by default.
   */
  _expiresIn(durationMs = 7 * 24 * 60 * 60 * 1000) {
    return new Date(Date.now() + durationMs);
  }

  async createCircleInvite({ creatorUserId, targetUserId, maxUses = 1, circleId }) {
    const userCircles = await this.circleRepo.findByMember(creatorUserId);

    if (!userCircles) {
      throw new InviteError('Caller not in circle', 'CIRCLE_MEMBERSHIP_REQUIRED');
    }

    // .find takes a predicate, not a value.
    const isMember = userCircles.some(
      (circle) => String(circle.id) === String(circleId) ||
                  String(circle.circle_id) === String(circleId)
    );

    if (!isMember) {
      throw new InviteError('Caller not in circle', 'CIRCLE_MEMBERSHIP_REQUIRED');
    }

    const inviteData = {
      type: 'circle_invite',
      creatorUserId,
      targetUserId,
      maxUses,
      circleId,
      gameId: null,
      roomCode: null,
      expiresAt: this._expiresIn(),
    };

    const invite = await this.inviteRepo.create(inviteData);
    return invite;
  }

  async createRoomInvite({ creatorUserId, targetUserId, roomCode }) {
    // API reads room state from Redis — never from game-server internals.
    const room = await this.roomStateRepo.getRoom(roomCode);

    if (!room) {
      throw new InviteError('Room no longer exists', 'ROOM_NOT_FOUND');
    }

    if (!room.playerIds.includes(creatorUserId)) {
      throw new InviteError('Caller is not in this room', 'ROOM_MEMBERSHIP_REQUIRED');
    }

    if (room.playerIds.length >= room.maxPlayers || room.phase === 'in_match') {
      throw new InviteError('Room is not joinable', 'ROOM_NOT_JOINABLE');
    }

    const inviteData = {
      type: 'room_invite',
      creatorUserId,
      targetUserId,
      maxUses: 1,
      roomCode,
      gameId: room.gameId,
      circleId: null,
      expiresAt: this._expiresIn(30 * 60 * 1000), // 30 minutes
    };

    const invite = await this.inviteRepo.create(inviteData);
    return invite;
  }

  async createFriendInvite({ creatorUserId, targetUserId, maxUses = 1 }) {
    const areFriends = await this.friendGraphRepo.areFriends(
      creatorUserId,
      targetUserId
    );

    if (areFriends) {
      throw new InviteError('Already friends', 'ALREADY_FRIENDS');
    }

    const inviteData = {
      type: 'friend_request',
      creatorUserId,
      targetUserId,
      maxUses,
      roomCode: null,
      circleId: null,
      gameId: null,
      expiresAt: this._expiresIn(),
    };

    const invite = await this.inviteRepo.create(inviteData);
    return invite;
  }

  async resolveInvite(code) {
    const invite = await this.inviteRepo.getByCode(code);

    if (!invite) {
      throw new InviteError('No such invite', 'INVITE_NOT_FOUND');
    }

    // Return enough information for a frontend invite landing page.
    const resolved = {
      type: invite.type,
      creatorUserId: invite.creatorUserId,
      status: invite.status,
      expiresAt: invite.expiresAt,
      maxUses: invite.maxUses,
      usedCount: invite.usedCount,
      entityId: null,
    };

    if (invite.type === 'friend_request') {
      resolved.entityId = invite.creatorUserId;
    } else if (invite.type === 'circle_invite') {
      resolved.entityId = invite.circleId;
    } else if (invite.type === 'game_invite') {
      resolved.entityId = invite.gameId;
    } else if (invite.type === 'room_invite') {
      resolved.entityId = invite.roomCode;
    }

    return resolved;
  }

  async acceptInvite(inviteCode, acceptedByUserId) {
    const invite = await this.inviteRepo.getByCode(inviteCode);

    if (!invite) {
      throw new InviteError('No such invite found', 'INVITE_NOT_FOUND');
    }

    if (invite.status !== 'active') {
      throw new InviteError('Invite no longer active', 'INVITE_NOT_ACTIVE');
    }

    // Early cheap check; recordUse below is the authoritative atomic guard.
    if (invite.usedCount >= invite.maxUses) {
      throw new InviteError('Invite limit reached', 'INVITE_LIMIT_REACHED');
    }

    try {
      if (invite.type === 'friend_request') {
        await this.friendGraphRepo.acceptFriendship(
          invite.creatorUserId,
          acceptedByUserId
        );

        await this.inviteRepo.recordUse(inviteCode);

        return { type: 'friend_request', status: 'accepted' };
      }

      if (invite.type === 'circle_invite') {
        await this.circleRepo.addMember(
          invite.circleId,
          acceptedByUserId,
          'member'
        );

        await this.inviteRepo.recordUse(inviteCode);

        return { type: 'circle_invite', status: 'accepted' };
      }

      if (invite.type === 'room_invite') {
        // V1: API does NOT join the room itself.
        // It validates that the room is still joinable, marks the invite used,
        // and returns the roomCode so the client can join via the existing
        // WebSocket JOIN_ROOM flow in apps/game-server.
        const room = await this.roomStateRepo.getRoom(invite.roomCode);

        if (!room) {
          throw new InviteError('Room no longer exists', 'ROOM_NOT_FOUND');
        }

        if (room.playerIds.length >= room.maxPlayers || room.phase === 'in_match') {
          throw new InviteError('Room is not joinable', 'ROOM_NOT_JOINABLE');
        }

        await this.inviteRepo.recordUse(inviteCode);

        return {
          type: 'room_invite',
          action: 'navigate_to_join',
          roomCode: invite.roomCode,
          gameId: invite.gameId,
        };
      }

      if (invite.type === 'game_invite') {
        // TODO: implement game invite acceptance if needed.
        throw new InviteError('Unsupported invite type', 'UNSUPPORTED_INVITE_TYPE');
      }

      throw new InviteError('Unrecognised invite type', 'UNKNOWN_INVITE_TYPE');
    } catch (error) {
      if (error instanceof InviteError) {
        throw error;
      }

      console.error(error);
      throw new InviteError('Error accepting invite', 'ACCEPT_INVITE_FAILED');
    }
  }

  async declineInvite(inviteCode, declinedByUserId) {
    try {
      await this.inviteRepo.declineInvite(inviteCode, declinedByUserId);
    } catch (error) {
      // Map typed repo errors to InviteErrors so the router gets the right
      // HTTP status code from ERROR_STATUS. Unknown errors stay as 500.
      if (error instanceof RepoNotFoundError) {
        throw new InviteError('Invite not found', 'INVITE_NOT_FOUND');
      }
      if (error instanceof RepoForbiddenError) {
        throw new InviteError('This invite is not for you', 'ROOM_MEMBERSHIP_REQUIRED');
      }
      if (error instanceof RepoBusinessRuleError) {
        throw new InviteError('Invite is no longer active', 'INVITE_NOT_ACTIVE');
      }
      console.error('[InviteService.declineInvite]', error);
      throw new InviteError('Error declining invite', 'DECLINE_INVITE_FAILED');
    }
  }
}