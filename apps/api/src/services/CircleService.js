
export class CircleError extends Error {
  constructor(message, code = "CIRCLE_ERROR") {
    super(message);
    this.name = "CircleError";
    this.code = code;
  }
}

export class CircleService {
  constructor({ circleRepo, userRepo, userService }) {
    this.circleRepo  = circleRepo;
    this.userRepo    = userRepo;
    this.userService = userService;
  }

  // -- Private helpers -------------------------------------------------------

  /**
   * Fetch full member details for a circle and return a Map keyed by memberId.
   * Used internally wherever we need to inspect a specific member's role.
   * Result shape of each value: { memberId, role, joinedAt }
   */
  async _getMemberMap(circleId) {
    const members = await this.circleRepo.getMembersWithDetails(circleId);
    return new Map(members.map(m => [m.memberId, m]));
  }

  // -- Circle CRUD -----------------------------------------------------------

  /**
   * Create a new circle.
   * Only non-guest users may create circles.
   * Returns the newly created circle row.
   */
  async createCircle(circleName, type, creatorId) {
    const user = await this.userRepo.findById(creatorId);
    if (!user) {
      throw new CircleError("Creator not found", "CIRCLE_CREATOR_NOT_FOUND");
    }
    if (user.isGuest) {
      throw new CircleError("Guest accounts cannot create circles", "CIRCLE_CREATOR_IS_GUEST");
    }

    try {
      const circle = await this.circleRepo.createCircle(circleName, type, creatorId);
      return circle;
    } catch (error) {
      console.error("[CircleService.createCircle]", error);
      throw new CircleError("Error creating circle", "CIRCLE_CREATE_FAILED");
    }
  }

  /**
   * Permanently delete a circle.
   * Only the original creator may delete it.
   */
  async deleteCircle(userId, circleId) {
    const circle = await this.circleRepo.findById(circleId);
    if (!circle) {
      throw new CircleError("Circle not found", "CIRCLE_NOT_FOUND");
    }
    // findById returns raw snake_case rows: creator_id, not creatorId
    if (circle.creator_id !== userId) {
      throw new CircleError("Only the creator can delete a circle", "CIRCLE_NOT_AUTHORIZED");
    }
    try {
      await this.circleRepo.deleteCircle(circleId);
      return 1;
    } catch (error) {
      console.error("[CircleService.deleteCircle]", error);
      throw new CircleError("Error deleting circle", "CIRCLE_NOT_DELETED");
    }
  }

  // -- Membership ------------------------------------------------------------

  /**
   * Add a user to a circle.
   * Rejects if the circle is closed or the user is already a member.
   */
  async addMember(circleId, userId, role) {
    const circle = await this.circleRepo.findById(circleId);
    if (!circle) {
      throw new CircleError("Circle does not exist", "CIRCLE_NOT_FOUND");
    }
    if (circle.type === "closed") {
      throw new CircleError("This circle is closed to new members", "CIRCLE_CLOSED");
    }

    // getMembers returns an array of userId strings
    const memberIds = await this.circleRepo.getMembers(circleId);
    if (memberIds.includes(userId)) {
      throw new CircleError("User is already a member of this circle", "MEMBER_ALREADY_EXISTS");
    }

    try {
      await this.circleRepo.addMember(circleId, userId, role);
      return 1;
    } catch (error) {
      console.error("[CircleService.addMember]", error);
      throw new CircleError("Error adding member", "MEMBER_NOT_ADDED");
    }
  }

  /**
   * Remove a member from a circle.
   *
   * Authorization rules:
   *   - Self-removal (removingUserId === userId): always allowed (routed through leaveCircle for hosts).
   *   - Removing a regular member: host or co-host may do this.
   *   - Removing a co-host: only the host may do this.
   *   - Removing the host: not allowed — use leaveCircle instead.
   */
  async removeMember(circleId, userId, removingUserId) {
    const memberMap = await this._getMemberMap(circleId);
    const removed   = memberMap.get(userId);
    const remover   = memberMap.get(removingUserId);

    if (!removed) {
      throw new CircleError("Target user is not a member of this circle", "MEMBER_NOT_FOUND");
    }

    // Self-removal path — no further authorization needed (leaveCircle handles host logic)
    if (removingUserId === userId) {
      try {
        await this.circleRepo.removeMember(circleId, userId);
        return 1;
      } catch (error) {
        console.error("[CircleService.removeMember] self-remove", error);
        throw new CircleError("Error removing member", "MEMBER_NOT_REMOVED");
      }
    }

    if (!remover) {
      throw new CircleError("Requesting user is not a member of this circle", "REMOVER_NOT_FOUND");
    }
    if (remover.role === "member") {
      throw new CircleError("Only host or co-host can remove members", "REMOVER_NOT_AUTHORIZED");
    }
    if (removed.role === "co-host" && remover.role !== "host") {
      throw new CircleError("Only the host can remove a co-host", "REMOVER_NOT_AUTHORIZED");
    }
    if (removed.role === "host") {
      throw new CircleError("The host cannot be forcibly removed — use leaveCircle", "HOST_CANNOT_BE_REMOVED");
    }

    try {
      await this.circleRepo.removeMember(circleId, userId);
      return 1;
    } catch (error) {
      console.error("[CircleService.removeMember]", error);
      throw new CircleError("Error removing member", "MEMBER_NOT_REMOVED");
    }
  }

  /**
   * Change a member's role within a circle.
   *
   * Authorization rules:
   *   - Only host or co-host can change roles.
   *   - Promoting to "host" is not allowed here — it is handled automatically by leaveCircle.
   *   - Promoting to "co-host" requires the assigner to be the host.
   *   - Only the host can change another host's role.
   */
  async changeUserRoles(circleId, assignerId, assigneeId, newRole) {
    const memberMap = await this._getMemberMap(circleId);
    const assigner  = memberMap.get(assignerId);
    const assignee  = memberMap.get(assigneeId);

    if (!assigner) {
      throw new CircleError("Assigner is not a member of this circle", "ASSIGNER_NOT_FOUND");
    }
    if (!assignee) {
      throw new CircleError("Assignee is not a member of this circle", "ASSIGNEE_NOT_FOUND");
    }
    // Fixed: was || (always true) — must be &&
    if (assigner.role !== "host" && assigner.role !== "co-host") {
      throw new CircleError("Only host or co-host can change roles", "ASSIGNER_NOT_AUTHORIZED");
    }
    if (newRole === "host") {
      throw new CircleError(
        "Host transfer is handled automatically when the host leaves — use leaveCircle",
        "USE_LEAVE_CIRCLE_FOR_HOST"
      );
    }
    if (assignee.role === "host") {
      throw new CircleError("The host's role cannot be changed — use leaveCircle", "HOST_ROLE_PROTECTED");
    }
    if (newRole === "co-host" && assigner.role !== "host") {
      throw new CircleError("Only the host can promote a member to co-host", "ASSIGNER_NOT_AUTHORIZED");
    }

    try {
      await this.circleRepo.reassignRoles(circleId, assigneeId, newRole);
      return 1;
    } catch (error) {
      console.error("[CircleService.changeUserRoles]", error);
      throw new CircleError("Error changing user role", "USER_ROLE_NOT_CHANGED");
    }
  }

  /**
   * A member voluntarily leaves a circle.
   *
   * If the leaver is the host:
   *   1. reassignHost promotes the longest-tenured co-host (or member) automatically.
   *   2. The former host is then removed.
   * If the leaver is the last member they must delete the circle instead.
   */
  async leaveCircle(userId, circleId) {
    const circle = await this.circleRepo.findById(circleId);
    if (!circle) {
      throw new CircleError("Circle not found", "CIRCLE_NOT_FOUND");
    }

    const memberMap = await this._getMemberMap(circleId);
    const user = memberMap.get(userId);
    if (!user) {
      throw new CircleError("User is not a member of this circle", "LEAVE_CIRCLE_USER_NOT_FOUND");
    }

    // Last member must delete the circle instead of leaving
    if (circle.mem_count <= 1) {
      throw new CircleError(
        "You are the last member — delete the circle instead of leaving",
        "LEAVE_CIRCLE_LAST_MEMBER"
      );
    }

    // Fixed: declare newHost before try so it is accessible in the error check after
    if (user.role === "host") {
      let newHost;
      try {
        newHost = await this.circleRepo.reassignHost(circleId);
      } catch (error) {
        console.error("[CircleService.leaveCircle] reassignHost failed", error);
        throw new CircleError("Host reassignment failed", "LEAVE_CIRCLE_HOST_REASSIGNMENT_FAILED");
      }

      if (!newHost) {
        throw new CircleError("No eligible member to inherit host role", "LEAVE_CIRCLE_HOST_REASSIGNMENT_FAILED");
      }
    }

    // Remove the user (works for both host and non-host paths)
    try {
      await this.circleRepo.removeMember(circleId, userId);
      return 1;
    } catch (error) {
      console.error("[CircleService.leaveCircle]", error);
      throw new CircleError("Error leaving circle", "LEAVE_CIRCLE_ERROR");
    }
  }

  // -- Read / query ----------------------------------------------------------

  /**
   * Get the flat list of member IDs for a circle.
   * Lightweight — backed by a Redis set in the repo.
   */
  async getMembers(circleId) {
    const circle = await this.circleRepo.findById(circleId);
    if (!circle) {
      throw new CircleError("Circle not found", "CIRCLE_NOT_FOUND");
    }
    try {
      return await this.circleRepo.getMembers(circleId);
    } catch (error) {
      console.error("[CircleService.getMembers]", error);
      throw new CircleError("Error fetching members", "MEMBERS_FETCH_FAILED");
    }
  }

  /**
   * Get enriched membership details for every member of a circle.
   * Result shape: [{ memberId, role, joinedAt }, ...] ordered by joinedAt ASC.
   * Backed by a 60 s Redis cache in the repo.
   */
  async getMembersWithDetails(circleId) {
    const circle = await this.circleRepo.findById(circleId);
    if (!circle) {
      throw new CircleError("Circle not found", "CIRCLE_NOT_FOUND");
    }
    try {
      return await this.circleRepo.getMembersWithDetails(circleId);
    } catch (error) {
      console.error("[CircleService.getMembersWithDetails]", error);
      throw new CircleError("Error fetching member details", "MEMBERS_FETCH_FAILED");
    }
  }

  /**
   * Get all circles a user belongs to, enriched with their membership context.
   * Result shape: [{ circle: { id, name, type, ... }, role, joinedAt }, ...]
   * Ordered by joinedAt DESC (most recently joined first).
   */
  async getCirclesForUser(userId) {
    const user = await this.userRepo.findById(userId);
    if (!user) {
      throw new CircleError("User not found", "USER_NOT_FOUND");
    }
    try {
      return await this.circleRepo.getCirclesWithMembership(userId);
    } catch (error) {
      console.error("[CircleService.getCirclesForUser]", error);
      throw new CircleError("Error fetching circles", "CIRCLES_FETCH_FAILED");
    }
  }

  /**
   * Lookup a user's profile. Thin helper used by routes that need user validation.
   */
  async findUser(userId) {
    const user = await this.userRepo.findById(userId);
    if (!user) {
      throw new CircleError("User not found", "USER_NOT_FOUND");
    }
    return user;
  }

  // -- Game stats ------------------------------------------------------------

  /**
   * Record aggregate session data for a game played within a circle.
   * sessionData is a free-form object merged into circles.stats[gameId] via jsonb_set.
   * Returns the updated stats object.
   */
  async updateStats(circleId, gameId, sessionData) {
    const circle = await this.circleRepo.findById(circleId);
    if (!circle) {
      throw new CircleError("Circle not found", "CIRCLE_NOT_FOUND");
    }
    try {
      return await this.circleRepo.updateStats(circleId, gameId, sessionData);
    } catch (error) {
      console.error("[CircleService.updateStats]", error);
      throw new CircleError("Error updating stats", "STATS_UPDATE_FAILED");
    }
  }

  /**
   * Fetch the head-to-head rivalry record between two circle members for a game.
   * Both users must be current members of the circle.
   */
  async getHeadToHead(circleId, userA, userB, gameId) {
    const memberMap = await this._getMemberMap(circleId);
    if (!memberMap.has(userA) || !memberMap.has(userB)) {
      throw new CircleError(
        "One or both users are not members of this circle",
        "H2H_MEMBER_NOT_FOUND"
      );
    }
    try {
      return await this.circleRepo.getHeadToHead(userA, userB, gameId);
    } catch (error) {
      console.error("[CircleService.getHeadToHead]", error);
      throw new CircleError("Error fetching head-to-head record", "H2H_FETCH_FAILED");
    }
  }

  /**
   * Create or update the head-to-head record between two circle members after a match.
   * result shape: { stats: { wins_a, wins_b, draws, ... } }
   * The repo handles canonical (userA < userB) ordering internally.
   */
  async recordHeadToHead(circleId, userA, userB, gameId, result) {
    const memberMap = await this._getMemberMap(circleId);
    if (!memberMap.has(userA) || !memberMap.has(userB)) {
      throw new CircleError(
        "One or both users are not members of this circle",
        "H2H_MEMBER_NOT_FOUND"
      );
    }
    try {
      return await this.circleRepo.upsertHeadToHead(userA, userB, gameId, { circleId, ...result });
    } catch (error) {
      console.error("[CircleService.recordHeadToHead]", error);
      throw new CircleError("Error recording head-to-head result", "H2H_RECORD_FAILED");
    }
  }
}
