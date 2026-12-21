export interface ServerPreset {
  id: string;
  name: string;
  server: string;
  relay: string;
  key: string;
  latencyMs?: number | null;
}

const KEY = "remotepilot.serverPresets.v1";

export function loadServerPresets(): ServerPreset[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is ServerPreset => x && typeof x.id === "string" && typeof x.server === "string" && x.server.trim().length > 0)
      .map((x) => ({
        id: x.id,
        name: typeof x.name === "string" && x.name.trim() ? x.name.trim().slice(0, 48) : x.server.trim(),
        server: x.server.trim().slice(0, 128),
        relay: typeof x.relay === "string" ? x.relay.trim().slice(0, 128) : "",
        key: typeof x.key === "string" ? x.key.trim().slice(0, 256) : "",
        latencyMs: typeof x.latencyMs === "number" ? x.latencyMs : null,
      }));
  } catch {
    return [];
  }
}

export function saveServerPresets(list: ServerPreset[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 32)));
  } catch {
    /* ignore */
  }
}

export function upsertServerPreset(
  list: ServerPreset[],
  item: { id?: string; name: string; server: string; relay?: string; key?: string; latencyMs?: number | null },
): ServerPreset[] {
  const server = item.server.trim();
  if (!server) return list;
  const id = item.id || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const entry: ServerPreset = {
    id,
    name: item.name.trim().slice(0, 48) || server,
    server: server.slice(0, 128),
    relay: (item.relay ?? "").trim().slice(0, 128),
    key: (item.key ?? "").trim().slice(0, 256),
    latencyMs: item.latencyMs ?? null,
  };
  const idx = list.findIndex((x) => x.id === id);
  if (idx >= 0) {
    const next = [...list];
    next[idx] = entry;
    return next;
  }
  return [...list, entry];
}

export function removeServerPreset(list: ServerPreset[], id: string): ServerPreset[] {
  return list.filter((x) => x.id !== id);
}
