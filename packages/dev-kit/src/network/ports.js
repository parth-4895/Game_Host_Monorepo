import http from "node:http";
import os from "node:os";
import { AppError, Errors } from "@game-portal/errors";

export function detectLanIp() {
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const info of entries ?? []) {
      if (info && info.family === "IPv4" && !info.internal) {
        return info.address;
      }
    }
  }
  return "127.0.0.1";
}

export function resolveBindAndPublicHost({ bind, lan = false, publicHost = null } = {}) {
  const bindHost = bind ?? (lan ? "0.0.0.0" : "127.0.0.1");
  const advertisedHost = publicHost ?? (lan ? detectLanIp() : bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost);
  return { bindHost, advertisedHost };
}

export function probePort(port, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const bound = typeof addr === "object" && addr ? addr.port : port;
      server.close((err) => (err ? reject(err) : resolve(bound)));
      server.closeAllConnections?.();
    });
  });
}

/**
 * Resolve a preferred port or find the next available port when `auto` is enabled.
 * If `preferred === "auto"` or `preferred === 0`, binds an ephemeral OS port.
 */
export async function resolvePort(preferred, { host = "127.0.0.1", auto = false, avoid = new Set(), maxScan = 100 } = {}) {
  if (preferred === "auto" || preferred === 0) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = await probePort(0, host);
      if (!avoid.has(candidate)) return candidate;
    }
    throw new AppError(Errors.DEVKIT_PORT_IN_USE, { preferred, reason: "no free ephemeral port found" });
  }

  const start = Number(preferred);
  if (!Number.isInteger(start) || start < 1 || start > 65535) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "port", value: preferred });
  }

  if (!auto) {
    if (avoid.has(start)) {
      throw new AppError(Errors.DEVKIT_PORT_IN_USE, { port: start });
    }
    try {
      await probePort(start, host);
      return start;
    } catch (err) {
      throw new AppError(Errors.DEVKIT_PORT_IN_USE, { port: start, code: err.code }, err);
    }
  }

  const ceiling = Math.min(65535, start + maxScan);
  for (let candidate = start; candidate <= ceiling; candidate++) {
    if (avoid.has(candidate)) continue;
    try {
      await probePort(candidate, host);
      return candidate;
    } catch {
      // Occupied — continue scanning.
    }
  }
  return resolvePort(0, { host, avoid });
}
