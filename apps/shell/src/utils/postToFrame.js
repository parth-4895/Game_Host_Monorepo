OPCODE_FRAME = 1;

export function postToFrame(iframeWindow, payload, targetOrigin="*") {
  if(!iframeWindow || typeof iframeWindow.postMessage!=="function"){
    console.warn("postToFrame failed: Invalid or missing iframe window reference.");
    return;
  }

  try {
    iframeWindow.postMessage([OPCODE_FRAME, payload], targetOrigin);
  } catch (error) {
    console.error("post to frame failed:", error);
  }

}