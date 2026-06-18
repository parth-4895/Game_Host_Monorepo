import { sessions } from "../session/sessionStore";
import { tokenValidator } from "../session/tokenValidator";

export const handleHandshake = (data, source, origin)=>{
  
  const {token,frameId, roomCode, clientId} = data;
  const session = sessionStorage.get(frameId);
  if(!session)
    return;

  if(source!==session.iframeWindow)
  {  console.error(`Spoofing attempt detected! frameId ${frameId} does not match source window.`);
    return;
  }

  const isTokenValid = await tokenValidator(token, clientId);

  if(sessions.has(frameId)){
    return;
  }
  
  sessions.set({
    frameId: frameId,
  userId: "string",
  clientId: clientId,
  roomCode: null,
  iframeWindow:this.source.iframeWindow,  // ref to postMessage to
  socketId:null,
  connectedAt: Date.now()
  })

  
}