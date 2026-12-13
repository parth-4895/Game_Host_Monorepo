import { useEffect, useMemo, useRef } from "react";
import { registerFrame, unregisterFrame, gameFrameOrigin, releaseSandbox } from "@console/shell-core";
import { handleAsyncClose } from "../bridge/AsyncMessageRouter.js";

/**
 * Hosts one async game. The frame is registered (window + origin + game)
 * before the game can handshake; the SDK reads frameId from the URL.
 */
const AsyncGameFrame = ({ gameId, frameUrl, release = null, matchId = null, onReleaseRequired, title = "Game" }) => {
  const iframeRef = useRef(null);
  const frameId = useMemo(() => crypto.randomUUID(), []);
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
