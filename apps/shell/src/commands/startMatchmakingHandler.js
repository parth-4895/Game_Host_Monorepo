import axios from "axios";
import { sessions } from "../session/sessionStore";
import { ResponseSchemas } from "../../../../packages/shared/schema";
import { postToFrame } from "../utils/postToFrame";

export default async function startMatchmakingHandler(frameId, args, origin, nonce) {
  const session = sessions.get(frameId);

  if (!session) {
    console.log("No session found for frameId " + frameId);
    return;
  }

  try {
    const response = await axios.get(process.env.BACKEND_URL + "/api/matchmaking/start", {
      params: {
        gameId: session.clientId,
        criteria: args.criteria ?? null
      }
    });

    const validatedResponse = ResponseSchemas["START_MATCHMAKING"].safeParse(response.data);

    if(!validatedResponse.success){
      return postToFrame(session.iframeWindow,{
        cmd:"START_MATCHMAKING",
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

    //Socket manager connects here if the response is successful and verified. 

    session.phase = "LOBBY"; //Here should we check the state or should we set it? because the server has returned a valid response meaning it has started matchmaking

    postToFrame(session.iframeWindow,{
      cmd: "START_MATCHMAKING",
      nonce,
      data: validatedResponse.data,
      error:null
    }, origin);


  } catch (error) {
    const isNetworkError= !error.response;

    postToFrame(session.iframeWindow,{
      cmd:"START_MATCHMAKING",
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

//---------------------TODO-----------------------------
/*check the configure flow
handle the socket management */