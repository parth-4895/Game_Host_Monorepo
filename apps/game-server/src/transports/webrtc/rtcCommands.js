import { z } from "zod";

// WebRTC signaling, carried over the websocket that is already authenticated
// (these schemas live here so the shared sdk package stays untouched)
//
// client -> server (websocket, envelope { type, sequence, timestamp, data }):
//   RTC_OFFER          { sdp, type: "offer" }     the client created the "fast" DataChannel + offer
//   RTC_ICE_CANDIDATE  { candidate, mid }          trickle ICE
//   RTC_CLOSE          {}                          client drops the channel, back to websocket only
//
// server -> client (websocket, { type, data }):
//   RTC_ANSWER         { sdp, type: "answer" }
//   RTC_ICE_CANDIDATE  { candidate, mid }
//   RTC_READY          { label }                   the DataChannel is open, fast data now uses it
//   RTC_FALLBACK       { code }                    the channel is gone, everything is on the websocket again
//   ERROR              { code }                    E8xxx (packages/errors/errorCatalog.js)
const ANY_PHASE = ["waiting", "PLAYING", "ENDED"];

export const RTC_COMMANDS = {
  RTC_OFFER: {
    phases: ANY_PHASE,
    hostOnly: false,
    schema: z.object({
      sdp: z.string().min(1).max(20000),
      type: z.literal("offer"),
    }),
  },
  RTC_ICE_CANDIDATE: {
    phases: ANY_PHASE,
    hostOnly: false,
    schema: z.object({
      candidate: z.string().max(2000),
      mid: z.string().max(64),
    }),
  },
  RTC_CLOSE: {
    phases: ANY_PHASE,
    hostOnly: false,
    schema: z.object({}),
  },
};
