import { beforeEach, describe, expect, it } from "vitest";
import { getLang, initLang, setLang } from "./i18n";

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

describe("i18n", () => {
  beforeEach(() => {
    mockStorage();
  });

  it("defaults to Simplified Chinese (zh-CN)", () => {
    expect(getLang()).toBe("zh-CN");
    expect(initLang()).toBe("zh-CN");
  });

  it("persists language changes between zh-CN and en", () => {
    setLang("en");
    expect(getLang()).toBe("en");
    setLang("zh-CN");
    expect(getLang()).toBe("zh-CN");
  });
});
