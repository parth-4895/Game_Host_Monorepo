import axios from "axios";
import { sessions } from "../session/sessionStore";
import { ResponseSchemas } from "../../../../packages/shared/schema";
import { postToFrame } from "../utils/postToFrame";

export default async function cancelMatchmakingHandler(frameId, args, origin, nonce)  {
  const session = sessions.get(frameId);

  if (!session) {
    console.log("No session found for frameId " + frameId);
    return;
  }

  try {
    const response = await axios.get(process.env.BACKEND_URL + "/api/matchmaking/cancel", {
      params: { ticketId: session.ticketId }
    });

    const validatedResponse = ResponseSchemas["CANCEL_MATCHMAKING"].safeParse(response.data);

    if(!validatedResponse.success){
      return postToFrame(session.iframeWindow,{
        cmd:"CANCEL_MATCHMAKING",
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
      cmd: "CANCEL_MATCHMAKING",
      nonce,
      data: validatedResponse.data,
      error:null
    }, origin);


  } catch (error) {
    const isNetworkError= !error.response;

    postToFrame(session.iframeWindow,{
      cmd:"CANCEL_MATCHMAKING",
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

//---------------------TODO----------------------------------
//Decide whether to close the socket connection here itself. I don't think there is any merit in keeping it open. It is inconsistent like that.