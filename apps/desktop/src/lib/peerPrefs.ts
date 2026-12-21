import type { SharpenMode } from "./sharpen";

export interface PeerPrefs {
  quality?: "best" | "balanced" | "low";
  fps?: number;
  sharpen?: SharpenMode;
  i444?: boolean;
  codec?: string;
  fit?: "fit" | "original";
  resolution?: { width: number; height: number };
}

const KEY = "remotepilot.peerPrefs.v1";

function loadAll(): Record<string, PeerPrefs> {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function loadPeerPrefs(peerId: string): PeerPrefs {
  const id = peerId.replace(/\s+/g, "");
  if (!id) return {};
  return loadAll()[id] ?? {};
}

export function savePeerPrefs(peerId: string, patch: Partial<PeerPrefs>): PeerPrefs {
  const id = peerId.replace(/\s+/g, "");
  if (!id) return {};
  const all = loadAll();
  const next: PeerPrefs = { ...(all[id] ?? {}), ...patch };
  all[id] = next;
  // Cap total stored peers to avoid unbounded storage growth.
  const keys = Object.keys(all);
  if (keys.length > 200) {
    for (const k of keys.slice(0, keys.length - 200)) delete all[k];
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* ignore storage quota errors */
  }
  return next;
}
