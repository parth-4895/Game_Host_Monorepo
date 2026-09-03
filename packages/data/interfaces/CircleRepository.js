export class CircleRepository{
  async createCircle(name,type, creatorId){
    throw new Error("Method 'createCircle(name, type, id) not implemented");
  }
  async findById(circleid){
    throw new Error("Method 'findById(circleid) not implemented");
  }
  async findByMember(userId){
    throw new Error("Method 'findByMember(userId) not implemented");
  }
  async addMember(circleId, userId, role){
    throw new Error("Method 'addMember(circleid, userId, role)' not implemented")
  }
  async removeMember(circleId, userId){
    throw new Error("Method 'removeMember(circleId, userId) not implemented")
  }
  async getMembers(circleId){
    throw new Error("Method 'getMembers(circleid) not implemented")
  }
  async updateStats(circleId, gameId, sessionData){
    throw new Error("Method 'updateStats(circleid, gameId, sessionData) not implemented")
  }
  async getHeadToHead(userA, userB, gameId){
    throw new Error("Method 'getHeadToHead(userA, userB, gameId) not implemented")
  }
  async upsertHeadToHead(userA, userB, gameId, result){
    throw new Error("Method 'upsertHeadToHead(userA, userB, gameId, result) not implemented")
  }

  //These are the functions that I have added

  async reassignRoles(circleId, userId, newRole){
    throw new Error("Method 'reassignRoles(circleId, userId, newRole)' not implemented");
  }
  async reassignHost(circleId){
    throw new Error("Method 'reassignHost(circleId)' not implemented");
  }
  async deleteCircle(circleId){
    throw new Error("Method 'deleteCircle(circleId)' not implemented");
  }

  /**
   * Returns full membership details for every member of a circle.
   * Shape: [{ memberId, role, joinedAt }, ...]
   * Ordered by joined_at ASC (oldest member first).
   */
  async getMembersWithDetails(circleId){
    throw new Error("Method 'getMembersWithDetails(circleId)' not implemented");
  }

  /**
   * Returns every circle a user has joined, enriched with their membership context.
   * Shape: [{ circle: { id, name, type, hostId, creatorId, memCount, stats, createdAt, updatedAt }, role, joinedAt }, ...]
   * Ordered by joined_at DESC (most recently joined first).
   */
  async getCirclesWithMembership(userId){
    throw new Error("Method 'getCirclesWithMembership(userId)' not implemented");
  }
}