import { useEffect, useMemo, useRef } from "react";
import { registerFrame, unregisterFrame, gameFrameOrigin, releaseSandbox } from "@console/shell-core";
import { handleAsyncClose } from "../bridge/AsyncMessageRouter.js";

const randomUuid = () => {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/**
 * Hosts one async game. The frame is registered (window + origin + game)
 * before the game can handshake; the SDK reads frameId from the URL.
 */
const AsyncGameFrame = ({ gameId, frameUrl, release = null, matchId = null, onReleaseRequired, title = "Game" }) => {
  const iframeRef = useRef(null);
  const frameId = useMemo(() => randomUuid(), []);
  const src = useMemo(() => {
    const url = new URL(frameUrl);
    url.searchParams.set("frameId", frameId);
    if(matchId)url.searchParams.set('matchId',matchId);
    return url.toString();
  }, [frameUrl, frameId, matchId]);

  useEffect(() => {
    registerFrame(frameId, {
      window: iframeRef.current.contentWindow,
      origin: gameFrameOrigin(frameUrl),
      gameId,
      releaseId:release?.releaseId,resumeMatchId:matchId,onReleaseRequired,
    });
    return () => {
      handleAsyncClose(null, frameId);
      unregisterFrame(frameId);
    };
  }, [frameId, frameUrl, gameId, release, matchId, onReleaseRequired]);

  return (
    <iframe
      ref={iframeRef}
      src={src}
      title={title}
      className="game-frame"
      sandbox={releaseSandbox(release)}
    />
  );
};

export default AsyncGameFrame;
