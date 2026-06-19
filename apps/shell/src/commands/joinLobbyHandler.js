import axios from "axios";
import { sessions } from "../session/sessionStore";
import { ResponseSchemas } from "../../../../packages/shared/schema";
import { postToFrame } from "../utils/postToFrame";

export default async function joinLobbyHandler(frameId, args, origin, nonce) {
  const session = sessions.get(frameId);

  if (!session) {
    console.log("No session found for frameId " + frameId);
    return;
  }

  try{
    const response = await axios.post(process.env.BACKEND_URL+"/api/lobbies/join", {gameId: session.clientId} );

    const validatedResponse = ResponseSchemas["JOIN_LOBBY"].safeParse(response.data);
    if(!validatedResponse.success){
      return postToFrame(session.iframeWindow, {
        cmd:"JOIN_LOBBY",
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

    postToFrame(session.iframeWindow, {
      cmd:"JOIN_LOBBY",
      nonce,
      data:validatedResponse.data,
      error:null
    },origin);
  }
  catch(err){
    const isNetworkError = !err.response;

    postToFrame(session.iframeWindow, {
      cmd:'JOIN_LOBBY',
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
