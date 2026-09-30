import { ResponseSchemas } from "@console/sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";

// GET /api/users/getUser returns the profile itself; the SDK expects it
// wrapped as { player }.
export default function getUserHandler({ frameId, nonce, cmd }) {
  return runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.GET_USER,
    request: () => api.get("/api/users/getUser"),
    toResponse: (profile) => ({ player: profile }),
  });
}
