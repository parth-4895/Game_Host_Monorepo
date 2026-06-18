import { CommandSchemas } from "../../../../packages/shared/schema";
import { commandRegistry } from "../commands"

export const handleFrame= (data, source, origin)=>{
  const {cms,args, frameId} = data;

  if(!sessionStorage.get(frameId))
    return;

  if(source!== sessionStorage.get(frameId).iframeWindow){
    console.error(`Spoofing attempt detected! frameId ${frameId} does not match source window.`);
    return; // Hard drop
  }

  const handler = commandRegistry[cmd];
  if(!handler){
    return;
  }

  const validation = CommandSchemas[cmd].safeParse(args);
  if(!validation.success)
    return;

  await handler(frameId, validation.data, origin);
}