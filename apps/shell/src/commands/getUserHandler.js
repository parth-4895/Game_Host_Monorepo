import axios from "axios";
import  { sessions } from "../session/sessionStore";
import { ResponseSchemas } from "../../../../packages/shared/schema";
import { postToFrame } from "../utils/postToFrame";
import dotenv from "dotenv";

dotenv.config();

export default async function getUserHandler(frameId, args, origin, nonce) {
  const session = sessions.get(frameId);

  if(!session){
    console.log("Session does not exist");
    return;
  }

  try {
    
    const response = await axios.get(process.env.BACKEND_URL+"/api/users/getUser", {headers:{Authorization: `Bearer ${session.token}`}});

    const validatedResponse = ResponseSchemas["GET_USER"].safeParse(response.data);

    if(!validatedResponse.success){
      return postToFrame(session.iframeWindow, 
        {
          cmd:"GET_USER",
          nonce,
          data:null,
          error:{
            code: 'INVALID_SCHEMA',
          message: 'Unexpected server response shape',
          category: 'PROTOCOL',
          retryable: false
          }
        }, origin
      );
    }

    postToFrame(session.iframeWindow, 
        {
          cmd:"GET_USER",
          nonce,
          data:validatedResponse.data,
          error: null
        }, origin
      );

  } catch (err) {
    const isNetworkError = !err.response
    
    postToFrame(session.iframeWindow, {
      cmd: 'GET_USER',
      nonce,
      data: null,
      error: {
        code: isNetworkError ? 'SHELL_TIMEOUT' : 'SESSION_EXPIRED',
        message: err.message,
        category: isNetworkError ? 'NETWORK' : 'APPLICATION',
        retryable: isNetworkError
      }
    }, origin)
  }
}
