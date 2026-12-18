export interface FavoriteDevice {
  id: string;
  alias: string;
  hostname?: string;
  platform?: string;
  addedAt: number;
}

const KEY = "remotepilot.favorites.v1";

export function loadFavorites(): FavoriteDevice[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is FavoriteDevice => x && typeof x.id === "string" && x.id.trim().length > 0)
      .map((x) => ({
        id: x.id.replace(/\s+/g, ""),
        alias: typeof x.alias === "string" ? x.alias.slice(0, 64) : "",
        hostname: typeof x.hostname === "string" ? x.hostname : undefined,
        platform: typeof x.platform === "string" ? x.platform : undefined,
        addedAt: typeof x.addedAt === "number" ? x.addedAt : Date.now(),
      }));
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
  item: { id: string; alias?: string; hostname?: string; platform?: string },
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
      hostname: item.hostname ?? prev.hostname,
      platform: item.platform ?? prev.platform,
    };
    return next;
  }
  return [
    {
      id: cleanId,
      alias: (item.alias ?? "").trim().slice(0, 64),
      hostname: item.hostname,
      platform: item.platform,
      addedAt: Date.now(),
    },
    ...list,
  ];
}

export function removeFavorite(list: FavoriteDevice[], id: string): FavoriteDevice[] {
  const cleanId = id.replace(/\s+/g, "");
  return list.filter((x) => x.id !== cleanId);
}

export function isFavorite(list: FavoriteDevice[], id: string): boolean {
  const cleanId = id.replace(/\s+/g, "");
  return list.some((x) => x.id === cleanId);
}
