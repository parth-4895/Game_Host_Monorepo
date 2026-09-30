import { useEffect, useMemo, useRef } from "react";
import { registerFrame, unregisterFrame, gameFrameOrigin } from "@console/shell-core";
import { handleAsyncClose } from "../bridge/AsyncMessageRouter.js";

/**
 * Hosts one async game. The frame is registered (window + origin + game)
 * before the game can handshake; the SDK reads frameId from the URL.
 */
const AsyncGameFrame = ({ gameId, frameUrl, title = "Game" }) => {
  const iframeRef = useRef(null);
  const frameId = useMemo(() => crypto.randomUUID(), []);
  const src = useMemo(() => {
    const url = new URL(frameUrl);
    url.searchParams.set("frameId", frameId);
    return url.toString();
  }, [frameUrl, frameId]);

  useEffect(() => {
    registerFrame(frameId, {
      window: iframeRef.current.contentWindow,
      origin: gameFrameOrigin(frameUrl),
      gameId,
    });
    return () => {
      handleAsyncClose(null, frameId);
      unregisterFrame(frameId);
    };
  }, [frameId, frameUrl, gameId]);

  return (
    <iframe
      ref={iframeRef}
      src={src}
      title={title}
      className="game-frame"
      sandbox="allow-scripts allow-same-origin allow-forms"
    />
  );
};

export default AsyncGameFrame;
