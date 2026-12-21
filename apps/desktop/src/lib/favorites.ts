export interface FavoriteDevice {
  id: string;
  alias: string;
  group?: string;
  pinned?: boolean;
  mac?: string;
  broadcast?: string;
  hostname?: string;
  platform?: string;
  addedAt: number;
}

const KEY = "remotepilot.favorites.v1";

export function sortFavorites(list: FavoriteDevice[]): FavoriteDevice[] {
  return [...list].sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    return b.addedAt - a.addedAt;
  });
}

export function loadFavorites(): FavoriteDevice[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sortFavorites(
      parsed
        .filter((x): x is FavoriteDevice => x && typeof x.id === "string" && x.id.trim().length > 0)
        .map((x) => ({
          id: x.id.replace(/\s+/g, ""),
          alias: typeof x.alias === "string" ? x.alias.slice(0, 64) : "",
          group: typeof x.group === "string" && x.group.trim() ? x.group.trim().slice(0, 32) : undefined,
          pinned: !!x.pinned,
          mac: typeof x.mac === "string" && x.mac.trim() ? x.mac.trim().slice(0, 32) : undefined,
          broadcast: typeof x.broadcast === "string" && x.broadcast.trim() ? x.broadcast.trim().slice(0, 64) : undefined,
          hostname: typeof x.hostname === "string" ? x.hostname : undefined,
          platform: typeof x.platform === "string" ? x.platform : undefined,
          addedAt: typeof x.addedAt === "number" ? x.addedAt : Date.now(),
        })),
    );
  } catch {
    return [];
  }
}

export function saveFavorites(list: FavoriteDevice[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

export function upsertFavorite(
  list: FavoriteDevice[],
  item: {
    id: string;
    alias?: string;
    group?: string;
    pinned?: boolean;
    mac?: string;
    broadcast?: string;
    hostname?: string;
    platform?: string;
  },
): FavoriteDevice[] {
  const cleanId = item.id.replace(/\s+/g, "");
  if (!cleanId) return list;
  const idx = list.findIndex((x) => x.id === cleanId);
  if (idx >= 0) {
    const prev = list[idx];
    const next = [...list];
    next[idx] = {
      ...prev,
      alias: item.alias !== undefined ? item.alias.trim().slice(0, 64) : prev.alias,
      group: item.group !== undefined ? item.group.trim().slice(0, 32) || undefined : prev.group,
      pinned: item.pinned !== undefined ? item.pinned : prev.pinned,
      mac: item.mac !== undefined ? item.mac.trim().slice(0, 32) || undefined : prev.mac,
      broadcast: item.broadcast !== undefined ? item.broadcast.trim().slice(0, 64) || undefined : prev.broadcast,
      hostname: item.hostname ?? prev.hostname,
      platform: item.platform ?? prev.platform,
    };
    return sortFavorites(next);
  }
  return sortFavorites([
    {
      id: cleanId,
      alias: (item.alias ?? "").trim().slice(0, 64),
      group: item.group?.trim().slice(0, 32) || undefined,
      pinned: !!item.pinned,
      mac: item.mac?.trim().slice(0, 32) || undefined,
      broadcast: item.broadcast?.trim().slice(0, 64) || undefined,
      hostname: item.hostname,
      platform: item.platform,
      addedAt: Date.now(),
    },
    ...list,
  ]);
}

export function removeFavorite(list: FavoriteDevice[], id: string): FavoriteDevice[] {
  const cleanId = id.replace(/\s+/g, "");
  return list.filter((x) => x.id !== cleanId);
}

export function isFavorite(list: FavoriteDevice[], id: string): boolean {
  const cleanId = id.replace(/\s+/g, "");
  return list.some((x) => x.id === cleanId);
}
