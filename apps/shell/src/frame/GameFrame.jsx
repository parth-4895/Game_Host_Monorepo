import { useEffect, useMemo, useRef } from "react";
import { registerFrame, unregisterFrame, gameFrameOrigin } from "@console/shell-core";
import { buildFrameUrl } from "../utils/buildFrameUrl.js";
import { handleClose } from "../bridge/handleClose.js";

/**
 * Hosts one game. Registers the iframe's window and origin under a fresh
 * frameId before the game can handshake, and cleans the session up when the
 * iframe goes away.
 */
const GameFrame = ({ gameId, frameUrl, roomCode = null, title = "Game" }) => {
  const iframeRef = useRef(null);
  const frameId = useMemo(() => crypto.randomUUID(), []);
  const src = useMemo(() => buildFrameUrl(frameUrl, { frameId, roomCode }), [frameUrl, frameId, roomCode]);

  useEffect(() => {
    // contentWindow is stable across the iframe's navigations, so it can be
    // registered before the game page has finished loading.
    registerFrame(frameId, {
      window: iframeRef.current.contentWindow,
      origin: gameFrameOrigin(frameUrl),
      gameId,
    });
    return () => {
      handleClose(null, frameId);
      unregisterFrame(frameId);
    };
  }, [frameId, frameUrl, gameId]);

  return (
    <iframe
      ref={iframeRef}
      src={src}
      title={title}
      className="game-frame"
      sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock"
      allow="fullscreen; autoplay; gamepad"
    />
  );
};

export default GameFrame;
