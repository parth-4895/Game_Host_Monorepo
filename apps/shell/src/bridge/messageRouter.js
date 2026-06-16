import { ALLOWED_ORIGINS } from "../../../../packages/shared/constants";
import { handleHandshake } from "./handleHandshake";
import { handleFrame } from "./handleFrame";


const handleIncomingMessage = (event)=>{
  if(ALLOWED_ORIGINS.includes(event.origin)){
    console.log("INVALID ORIGIN");
    return;
  }

  const payload = event.data;

  // 2. Format Check: We expect strict arrays like [opcode, data]
  if (!Array.isArray(payload) || payload.length !== 2) {
    return; // Silently drop invalid formats
  }

  const [opcode,data] = payload;

  switch(opcode){
    case 0: // Handshake (First connection)
      // Pass the event source so we have a reference to the iframe window
      HandshakeHandler.process(data, event.source, event.origin);
      break;

    case 1: // Standard Command (SEND_ACTION, GET_USER, etc.)
      FrameHandler.process(data);
      break;

    default:
      console.warn(`[MessageRouter] Unknown opcode received: ${opcode}`);
      break;
  }
}


export default {
  startListening: () => {
    // Attach the listener to the shell's global window
    window.addEventListener('message', handleIncomingMessage);
    console.log('[MessageRouter] Listening for iframe messages...');
  },
  
  stopListening: () => {
    // Clean up when the shell unmounts
    window.removeEventListener('message', handleIncomingMessage);
  }
};
