import axios from "axios";
import { sessions } from "../session/sessionStore";
import { ResponseSchemas } from "../../../../packages/shared/schema";
import { postToFrame } from "../utils/postToFrame";

export default async function leaveLobbyHandler(frameId, args, origin, nonce) {
  const session = sessions.get(frameId);

  if (!session) {
    console.log("No session found for frameId " + frameId);
    return;
  }

  try {
    const response = await axios.post(process.env.BACKEND_URL + "/api/lobbies/leave", {gameId: session.clientId});

    const validatedResponse = ResponseSchemas["LEAVE_LOBBY"].safeParse(response.data);

    if(!validatedResponse.success){
      return postToFrame(session.iframeWindow,{
        cmd:"LEAVE_LOBBY",
        nonce,
        data:null,
        error:{
          code: 'INVALID_SCHEMA',
          message: 'Unexpected server response shape',
          category: 'PROTOCOL',
          retryable: false
        }
      }, origin);
    }

    session.phase = "PRE_MATCH_SETUP";

    postToFrame(session.iframeWindow,{
      cmd: "LEAVE_LOBBY",
      nonce,
      data: validatedResponse.data,
      error:null
    }, origin);


  } catch (error) {
    const isNetworkError= !error.response;

    postToFrame(session.iframeWindow,{
      cmd:"LEAVE_LOBBY",
      nonce,
      data:null,
      error: {
        code: isNetworkError ? 'SHELL_TIMEOUT' : 'SESSION_EXPIRED',
        message: error.message,
        category: isNetworkError ? 'NETWORK' : 'APPLICATION',
        retryable: isNetworkError
      }
    }, origin);
  }

  
}
 
