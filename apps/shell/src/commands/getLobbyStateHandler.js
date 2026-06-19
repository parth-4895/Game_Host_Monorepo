import axios from "axios";
import { sessions } from "../session/sessionStore";
import { ResponseSchemas } from "../../../../packages/shared/schema";
import { postToFrame } from "../utils/postToFrame";

export default async function getLobbyStateHandler(frameId, args, origin, nonce) {
  const session = sessions.get(frameId);

  if (!session) {
    console.log("No session found for frameId " + frameId);
    return;
  }

  try {
    const response = await axios.get(process.env.BACKEND_URL + `/api/lobbies/${session.clientId}/getState`); //Here we can use the client id as a url parameter or we can also pass it to the backend normally like we do so. What should we do?

    const validatedResponse = ResponseSchemas["GET_LOBBY_STATE"].safeParse(response.data);

    if(!validatedResponse.success){
      return postToFrame(session.iframeWindow,{
        cmd:"GET_LOBBY_STATE",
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

    postToFrame(session.iframeWindow,{
      cmd: "GET_LOBBY_STATE",
      nonce,
      data: validatedResponse.data,
      error:null
    }, origin);


  } catch (error) {
    const isNetworkError= !error.response;

    postToFrame(session.iframeWindow,{
      cmd:"GET_LOBBY_STATE",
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



