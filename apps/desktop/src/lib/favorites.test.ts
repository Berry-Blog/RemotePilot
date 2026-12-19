import { beforeEach, describe, expect, it } from "vitest";
import { isFavorite, loadFavorites, removeFavorite, saveFavorites, upsertFavorite } from "./favorites";

function mockStorage() {
  const m = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => m.set(k, v),
      removeItem: (k: string) => m.delete(k),
      clear: () => m.clear(),
    },
  });
}

describe("favorites", () => {
  beforeEach(() => {
    mockStorage();
  });

  it("adds, updates alias, checks and removes favorite devices", () => {
    let list = upsertFavorite([], { id: "123 456 789", alias: "办公室主机", platform: "Windows" });
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("123456789");
    expect(list[0].alias).toBe("办公室主机");
    expect(isFavorite(list, "123456789")).toBe(true);

    list = upsertFavorite(list, { id: "123456789", alias: "研发工作站" });
    expect(list).toHaveLength(1);
    expect(list[0].alias).toBe("研发工作站");

    saveFavorites(list);
    expect(loadFavorites()).toHaveLength(1);
    expect(loadFavorites()[0].alias).toBe("研发工作站");

    list = removeFavorite(list, "123456789");
    expect(list).toHaveLength(0);
    expect(isFavorite(list, "123456789")).toBe(false);
  });
});
