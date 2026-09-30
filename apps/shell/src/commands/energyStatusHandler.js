import { ResponseSchemas } from "@console/sdk-shared";
import { runRestCommand } from "@console/shell-core";
import { api } from "../api/clients.js";

export default function energyStatusHandler({ frameId, nonce, cmd }) {
  return runRestCommand({
    frameId, cmd, nonce,
    schema: ResponseSchemas.ENERGY_STATUS,
    request: () => api.get("/api/users/getEnergy"),
  });
}
