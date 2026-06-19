import axios from "axios";
import { ResponseSchemas } from "../../../../packages/shared/schema";
import { sessions } from "../session/sessionStore";
import { postToFrame } from "../utils/postToFrame";

export default async function joinRoomHandler(frameId, args, origin, nonce) {
  const session = sessions.get(frameId);

  if (!session) {
    console.log("no session found for frameId " + frameId);
    return;
  }

  try {
    const response = await axios.post(process.env.BACKEND_URL + "/api/rooms/join", {
      gameId: session.clientId,
      roomCode: args.roomCode
    });

    const validatedResponse = ResponseSchemas["JOIN_ROOM"].safeParse(response.data);
    if (!validatedResponse.success) {
      console.log("error in validating the response for Join Room");

      return postToFrame(session.iframeWindow, {
        cmd: "JOIN_ROOM",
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

    session.phase = "IN_ROOM";
    session.roomCode = validatedResponse.data.roomCode;

    postToFrame(session.iframeWindow, {
      cmd: 'JOIN_ROOM',
      nonce,
      data: validatedResponse.data, // already validated, safe to forward
      error: null
    }, origin);

  } catch (err) {
    const isNetworkError = !err.response;

    postToFrame(session.iframeWindow, {
      cmd: 'JOIN_ROOM',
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
