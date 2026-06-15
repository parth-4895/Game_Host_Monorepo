import { CommandSchemas } from "../shared/schema"
import { Opcode } from "../shared/constants";


class ConsoleSDK{

  SDKVERSION="1.0.0";
  source= string|null; //initialised in the constructor
  token=string|null;
  frameId= string|null;
  clientId= string|null;
  roomCode = string|null;
  sourceOrigin= string|null;
  isReady = Boolean;

  constructor(clientId){
    this.isReady = false;
    this.clientId = clientId;
    
    if(typeof window !== "undefined"){
      window.addEventListener("message", handleMessage);
    }

    if(typeof window === "undefined"){
      this.frameId= " ";
      this.roomCode= " ";
      return;
    }
  }


  handshake(){
    const handshakePayload = {
      v:1,
      token: this.token?this.token:null,
      frameId: this.frameId,
      clientId: this.clientId,
      roomCode: this.roomCode, //roomCode — comes from the URL if the user was invited via a link, otherwise null. Your platform appends it when generating invite URLs:
      sdkVersion: this.SDKVERSION
    };

    const result = CommandSchemas.HANDSHAKE.safeParse(handshakePayload);

    if(result.success){
      const validated = result.data;
      this.source?.postMessage([Opcode.HANDSHAKE, validated ], this.sourceOrigin);
      console.log("Valid");
    }
    else{
      console.log("Validation failed");
      return;
    }
  }

  handleMessage(){

  }
}