const {PostgresInviteRepo} = require('Game_Host_Monorepo\packages\data\postgres\PostgresInviteRepo.js');
const {PostgresCircleRepo}= require('../../../../packages/data/postgres/PostgresCircleRepo.js');
const {PostgresFriendGraphRepo}= require('../../../../packages/data/postgres/PostgresFriendGraphRepo.js');
const {RoomState} = require('../../../game-server/src/rooms/RoomState.js');


export class InviteService{
  constructor(inviteRepo, circleRepo){
    this.inviteRepo=inviteRepo;
    this.circleRepo=circleRepo;

    const now = Date.now();

// Milliseconds in one week
    const oneWeek = 7 * 24 * 60 * 60 * 1000;

    // Timestamp one week later
    const oneWeekLater = now + oneWeek;

    // Convert to Date object for readability
    const dateOneWeekLater = new Date(oneWeekLater);
  }

  async createCircleInvite(type, creator_user_id, target_user_id, max_uses, circle_id){
    const user_circles = this.circleRepo.findByMember(creator_user_id);
    if(!user_circles){
      throw new Error("caller not in circle");
    }

    if(!user_circles.find(circle_id)){
      throw new Error("caller not in circle");
    }

    const inviteData = {
      type, creator_user_id, target_user_id, max_uses, circle_id};
    
      const invite_res=this.inviteRepo.createInvite(inviteData);
      //Convert to and return URL here
  }

  async createRoomInvite(type, creator_user_id, target_user_id, max_uses, room_id){
    const isMem = RoomState.getPlayer(creator_user_id);
    if(!isMem){
      throw new Error("Join the room");
    }

    const roomData = RoomState.getRoomData(room_id);

    const {players, maxPlayer, minPlayer, phase, roomId} = roomData;
    const player_count = players.length;
    if(player_count==maxPlayer||phase=="PLAYING"){
      console.error("Invalid room state|| InviteService.createRoomInvite");
      throw new Error("Invalid Room State");
    }

    const inviteData={
      type:'room_invite',
      creator_user_id,
      target_user_id,
      max_uses:1,
      room_id,
      game_id:null,
      circle_id:null,
      expires_at:this.dateOneWeekLater
    }
    this.inviteRepo.createInvite(inviteData);
  }

  async createFriendInvite(type, creator_user_id, target_user_id, max_uses=1){
    const areFriends = PostgresFriendGraphRepo.areFriends(creator_user_id,target_user_id);

    if(areFriends){
      console.error("InviteService createFriendInvite");
      throw new Error("Already friends");
    }

    const inviteData={
      type:'friend_request',
      creator_user_id,
      target_user_id,
      max_uses:1,
      expires_at: this.dateOneWeekLater,
      circle_id:null,
      game_id: null
    };

    this.inviteRepo.createInvite(inviteData);
  }

  //TODO : Changes to be made here
  async resolveInvite(code){
    const invite = this.inviteRepo.getByCode(code);
    if(!invite){
      throw new Error("No such invite ");
    }
    const {type, creator_user_id, circle_id, game_id, room_id, status} = invite;

    const entity_id=null;
    if(type==='friend_request'){
      entity_id= creator_user_id;
    }else if(type === 'circle_invite'){
      entity_id= circle_id;
    }else if(type === 'game_invite'){
      entity_id= game_id;
    }else if( type === 'room_invite'){
      entity_id = room_id;
    }

    return {
      type,
      creator_user_id,
      entity_id,
      status
    }
  }

  async acceptInvite(inviteCode, acceptedByUserId){
    try {
      await PostgresInviteRepo.acceptInvite(inviteCode, acceptedByUserId);
    } catch (error) {
      console.error(error);
      throw new InviteError("Error accepting invite");
    }
  }

  async declineInvite(inviteCode, declinedByUser){
    try{
      await PostgresInviteRepo.declineInvite(inviteCode, declinedByUser);

    }catch(error){
      console.error(error);
      throw new InviteError("Error in declineInvite");
    }
  }


  
}