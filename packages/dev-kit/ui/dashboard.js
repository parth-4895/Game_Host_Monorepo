const $ = (id) => document.getElementById(id);

function renderKv(container, rows) {
  container.textContent = "";
  for (const [label, value] of rows) {
    if (value === undefined || value === null || value === "") continue;
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = String(value);
    container.append(dt, dd);
  }
}

function setPill(text, cls) {
  const pill = $("statusPill");
  pill.textContent = text;
  pill.className = `pill ${cls || ""}`;
}

function applySettings(data) {
  const title = data.manifest?.displayName || data.displayName || "Console Game Dev-Kit";
  $("gameTitle").textContent = title;
  const metaParts = [
    data.manifest?.version ? `v${data.manifest.version}` : data.version ? `v${data.version}` : null,
    data.manifest?.executionModel || data.executionModel,
    data.topology ? `topology: ${data.topology}` : null,
    data.store ? `store: ${data.store}` : null,
  ].filter(Boolean);
  $("gameMeta").textContent = metaParts.join(" · ") || "Local runtime";

  renderKv($("endpointsList"), [
    ["API URL", data.apiUrl],
    ["WS URL", data.wsUrl || "n/a (not sync_state)"],
    ["Client URL", data.frameUrl || data.clientUrl || "headless"],
    ["Machine ID", data.machineId],
  ]);

  renderKv($("runtimeInfo"), [
    ["Transport", `${data.transport || "websocket"} (WebRTC passive seam preserved)`],
    ["WS Auth", data.wsAuthMode || "ticket"],
    ["Game ID", data.manifest?.gameId || data.gameId],
    ["Players", data.manifest?.playerConfig ? `${data.manifest.playerConfig.minPlayers}–${data.manifest.playerConfig.maxPlayers}` : null],
    ["DB Adapter", data.dbAdapter || "in-memory"],
  ]);

  $("delayInput").value = String(data.delayMs ?? 0);

  const panesWrap = $("panesWrap");
  panesWrap.textContent = "";
  if (Array.isArray(data.slots) && data.slots.length) {
    panesWrap.hidden = false;
    for (const slot of data.slots) {
      const a = document.createElement("a");
      a.className = "pane-link";
      a.href = `${slot.origin}/player.html?slot=${slot.slot}`;
      a.target = "_blank";
      a.rel = "noreferrer";
      a.textContent = `Open ${slot.name} (P${slot.slot})`;
      panesWrap.append(a);
    }
  } else {
    panesWrap.hidden = true;
  }
}

async function loadSettings() {
  const res = await fetch("/__dev/settings", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  applySettings(data);
}

async function saveDelay(ms) {
  const res = await fetch("/__dev/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ delayMs: Number(ms) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    $("saveMsg").textContent = data.error || "Invalid delay";
    return;
  }
  applySettings(data);
  $("saveMsg").textContent = `Active: ${data.delayMs} ms`;
}

$("settingsForm").addEventListener("submit", (e) => {
  e.preventDefault();
  saveDelay($("delayInput").value).catch((err) => {
    $("saveMsg").textContent = err.message;
  });
});

$("delayPresets").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-ms]");
  if (!btn) return;
  $("delayInput").value = btn.dataset.ms;
  saveDelay(btn.dataset.ms).catch((err) => {
    $("saveMsg").textContent = err.message;
  });
});

$("healthBtn").addEventListener("click", async () => {
  const out = $("healthOut");
  out.hidden = false;
  out.textContent = "Checking…";
  try {
    const res = await fetch("/__dev/health", { cache: "no-store" });
    const data = await res.json();
    out.textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    out.textContent = String(err.message || err);
  }
});

function connectEvents() {
  const es = new EventSource("/__dev/events");
  es.onopen = () => setPill("ready", "ok");
  es.onerror = () => setPill("reconnecting", "warn");
  es.addEventListener("building", () => {
    $("errorBanner").hidden = true;
    setPill("building", "warn");
  });
  es.addEventListener("build-error", (e) => {
    const data = JSON.parse(e.data);
    $("errorBanner").textContent = data.message || "Build failed";
    $("errorBanner").hidden = false;
    setPill("build error", "err");
  });
  es.addEventListener("reload", () => {
    $("errorBanner").hidden = true;
    setPill("reloaded", "ok");
    loadSettings().catch(() => {});
  });
  es.addEventListener("settings-updated", (e) => {
    applySettings(JSON.parse(e.data));
  });
}

loadSettings()
  .then(connectEvents)
  .catch((err) => {
    setPill("error", "err");
    $("errorBanner").textContent = err.message;
    $("errorBanner").hidden = false;
  });
