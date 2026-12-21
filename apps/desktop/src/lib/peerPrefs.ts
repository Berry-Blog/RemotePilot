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

const KEY = "remotepilot.peerPrefs.v2";
const LEGACY_KEY = "remotepilot.peerPrefs.v1";

function loadAll(): Record<string, PeerPrefs> {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    }
    // One-time migration from v1: preserve user preferences except stale `i444: true` from earlier
    // versions (where 4:4:4 was a no-op under H.265, but in v0.6.6+ switches to CPU software VP9).
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (!legacy) return {};
    const parsed = JSON.parse(legacy);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const migrated: Record<string, PeerPrefs> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, PeerPrefs>)) {
      if (v && typeof v === "object") {
        migrated[k] = { ...v, i444: false };
      }
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(migrated));
    } catch {
      /* ignore */
    }
    return migrated;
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
