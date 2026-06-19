import axios from "axios";
import { ResponseSchemas } from "../../../../packages/shared/schema";
import { sessions } from "../session/sessionStore";
import { postToFrame } from "../utils/postToFrame";

export default async function createRoomHandler(frameId, args, origin, nonce) {
  
  const session = sessions.get(frameId);

  if(!session){
    console.log("no session found for frameId "+frameId);
    return;
  }
  
  try
  {const response =  await axios.post(process.env.BACKEND_URL + "/api/commands/createRoom", { gameId: session.clientId, isPrivate: true, maxPlayers: args.maxPlayers, settings: args.settings });

  const validatedResponse = ResponseSchemas["CREATE_ROOM"].safeParse(response.data);
  if(!validatedResponse.success){
    console.log("error in validating the response for Create Room");

    return postToFrame(session.iframeWindow, {
        cmd: 'CREATE_ROOM',
        nonce,
        data: null,
        error: {
          code: 'INVALID_SCHEMA',
          message: 'Unexpected server response shape',
          category: 'PROTOCOL',
          retryable: false
        }
      }, origin);

  }

  session.phase="IN_ROOM";
  session.roomCode = validatedResponse.data.roomCode;

  postToFrame(session.iframeWindow, {
      cmd: 'CREATE_ROOM',
      nonce,
      data: validatedResponse.data,  // already validated, safe to forward
      error: null
    }, origin);

    }catch (err) {
    // axios throws on 4xx/5xx — map to your SDK error codes
    const isNetworkError = !err.response
    
    postToFrame(session.iframeWindow, {
      cmd: 'CREATE_ROOM',
      nonce,
      data: null,
      error: {
        code: isNetworkError ? 'SHELL_TIMEOUT' : 'SESSION_EXPIRED',
        message: err.message,
        category: isNetworkError ? 'NETWORK' : 'APPLICATION',
        retryable: isNetworkError
      }
    }, origin);
  }
}

// ===============================TODO================================================
//Open a socket connection here.