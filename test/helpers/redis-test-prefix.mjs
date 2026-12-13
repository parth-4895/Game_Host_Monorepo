// Test process only: ioredis prefixes input keys but XREAD returns physical key
// names. Normalize those replies so real consumers don't double-prefix ACK keys.
import {createRequire} from 'node:module';
const prefix=process.env.TEST_REDIS_PREFIX;
if(prefix){
  if(!/^phase1_[a-f0-9]{12}:$/.test(prefix))throw Error('Invalid acceptance Redis namespace');
  const {Command}=createRequire(new URL('../../packages/data/package.json',import.meta.url))('ioredis');
  for(const command of ['xread','xreadgroup']){
    // Preserve the installed driver's RESP2/RESP3 conversion before stripping names.
    const original=Command._transformer.reply[command];
    Command.setReplyTransformer(command,(result,context)=>{
      const normalized=original?original(result,context):result;
      return normalized?.map(([key,entries])=>{const text=String(key);return [text.startsWith(prefix)?text.slice(prefix.length):key,entries];})??normalized;
    });
  }
}
