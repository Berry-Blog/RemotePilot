import { useEffect, useState } from "react";

export type Lang = "zh-CN" | "en";

const KEY = "remotepilot.lang";
const listeners = new Set<(l: Lang) => void>();

export function getLang(): Lang {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "en" || v === "zh-CN") return v;
  } catch {
    /* ignore storage errors in restricted environments */
  }
  return "zh-CN";
}

export function setLang(lang: Lang) {
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* ignore */
  }
  if (typeof document !== "undefined") {
    document.documentElement.lang = lang;
  }
  listeners.forEach((fn) => fn(lang));
}

export function initLang() {
  const l = getLang();
  if (typeof document !== "undefined") {
    document.documentElement.lang = l;
  }
  return l;
}

export function useLang() {
  const [lang, setState] = useState<Lang>(getLang);
  useEffect(() => {
    listeners.add(setState);
    return () => {
      listeners.delete(setState);
    };
  }, []);
  const t = (zh: string, en: string) => (lang === "zh-CN" ? zh : en);
  return { lang, setLang, t };
}
