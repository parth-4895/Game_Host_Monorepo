//TODO ---> Check the relevance of this function

import axios from "axios";
import { sessions } from "../session/sessionStore";
import { ResponseSchemas } from "../../../../packages/shared/schema";
import { postToFrame } from "../utils/postToFrame";

export default async function handleSendInvite(frameId, args, origin, nonce) {
  const session = sessions.get(frameId);

  if (!session) {
    console.log("No session found for frameId " + frameId);
    return;
  }

  try {
    const response = await axios.post(process.env.BACKEND_URL + "/api/invite", {friendUserId:args.friendUserId, gameId:session.clientId,type:args.type,});

    const validatedResponse = ResponseSchemas["SEND_INVITE"].safeParse(response.data);

    if(!validatedResponse.success){
      return postToFrame(session.iframeWindow,{
        cmd:"SEND_INVITE",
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
      cmd: "SEND_INVITE",
      nonce,
      data: validatedResponse.data,
      error:null
    }, origin);


  } catch (error) {
    const isNetworkError= !error.response;

    postToFrame(session.iframeWindow,{
      cmd:"SEND_INVITE",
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
