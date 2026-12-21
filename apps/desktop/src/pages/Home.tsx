import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Clock,
  Copy,
  Eye,
  EyeOff,
  FolderSync,
  LayoutList,
  Lock,
  Monitor,
  Pencil,
  Pin,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Star,
  Trash2,
  Video,
} from "lucide-react";
import { api, formatId, invoke, type Peer, type Status } from "../lib/ipc";
import { Button, IconButton, Logo, Modal, PlatformIcon, StatusDot, TextField, TitleBar, useToast } from "../components/ui";
import { Settings } from "./Settings";
import { UpdateCard } from "../components/UpdateCard";
import { AgentCard } from "../components/AgentHere";
import { errorText, usePolicy } from "../lib/policy";
import { useMode } from "../lib/mode";
import { Recordings, recordingsHidden, useRecordings } from "./Recordings";
import { RecordingSaved } from "../components/RecordingSaved";
import { useLang } from "../lib/i18n";
import { isFavorite, loadFavorites, removeFavorite, saveFavorites, upsertFavorite, type FavoriteDevice } from "../lib/favorites";

type Tab = "connect" | "favorites" | "history";

function useStatus() {
  const [s, setS] = useState<Status | null>(null);
  const refresh = useCallback(() => api.status().then(setS).catch(() => {}), []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [refresh]);
  return { s, refresh };
}

function StatusPill({ s }: { s: Status | null }) {
  const { t } = useLang();
  const ready = s && s.status === 1 && s.key_confirmed;
  const connecting = s && s.status === 0;
  const [tone, text] = ready
    ? (["ok", t("服务已就绪", "Ready")] as const)
    : connecting
      ? (["warn", t("正在连接服务器", "Connecting")] as const)
      : (["danger", t("未连接", "Offline")] as const);
  return (
    <div
      className="no-drag flex items-center gap-2 rounded-full border border-hairline bg-tile px-3 py-1 text-footnote text-muted"
      title={ready ? t("已连接至中继服务器，其他设备可访问本机。", "Connected to your server. Others can reach this device.") : undefined}
    >
      <StatusDot tone={tone} />
      <span>{text}</span>
    </div>
  );
}

function ThisDevice({ s, onToast, onRefresh }: { s: Status | null; onToast: (m: string) => void; onRefresh: () => void }) {
  const { t } = useLang();
  const [reveal, setReveal] = useState(false);
  const copy = (v: string, what: string) => navigator.clipboard.writeText(v).then(() => onToast(t(`已复制${what}`, `${what} copied`)));

  return (
    <section className="flex flex-col rounded-2xl border border-hairline bg-tile p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="flex items-center justify-between">
        <span className="text-caption font-semibold text-muted">{t("本机设备代码", "This device ID")}</span>
        <span className="inline-flex items-center gap-1 rounded-full bg-ok/10 px-2.5 py-0.5 text-footnote font-medium text-ok">
          <ShieldCheck size={13} />
          {t("端到端加密", "E2E Encrypted")}
        </span>
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <div className="font-mono text-[34px] font-semibold leading-tight tracking-tight tabular-nums text-ink" aria-label={t("本机设备 ID", "Your ID")}>
          {s?.id ? formatId(s.id) : <span className="text-faint">··· ··· ···</span>}
        </div>
        <IconButton label={t("复制设备代码", "Copy ID")} onClick={() => s && copy(s.id, t("设备代码", "ID"))}>
          <Copy size={17} />
        </IconButton>
      </div>

      <div className="mt-5 flex items-center justify-between rounded-xl border border-hairline bg-tile-2 px-4 py-3">
        <div className="min-w-0">
          <div className="text-footnote text-muted">{t("临时访问密码", "One-time password")}</div>
          <div className="mt-0.5 font-mono text-headline font-medium tabular-nums tracking-[0.14em] text-ink" aria-label={t("临时密码", "One-time password")}>
            {s?.password ? (reveal ? s.password : "•".repeat(s.password.length)) : "—"}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton label={reveal ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")} onClick={() => setReveal(!reveal)}>
            {reveal ? <EyeOff size={16} /> : <Eye size={16} />}
          </IconButton>
          <IconButton label={t("复制临时密码", "Copy password")} onClick={() => s && copy(s.password, t("临时密码", "Password"))}>
            <Copy size={15} />
          </IconButton>
          <IconButton
            label={t("刷新临时密码", "New password")}
            onClick={async () => {
              await api.refreshPassword();
              onRefresh();
              onToast(t("已生成新的临时密码", "New password generated"));
            }}
          >
            <RefreshCw size={15} />
          </IconButton>
        </div>
      </div>

      <div className="mt-auto flex items-center gap-2 pt-4 text-footnote text-muted">
        <Lock size={13} className="shrink-0" />
        <span>{t("所有会话均受端到端加密保护，未经您的授权无法访问本机。", "End-to-end encrypted. Nobody gets in without your approval.")}</span>
      </div>
    </section>
  );
}

function ConnectBox({
  peers,
  favorites,
  onConnect,
  onQuickFav,
}: {
  peers: Peer[];
  favorites: FavoriteDevice[];
  onConnect: (id: string, conn?: string, viewOnly?: boolean) => void;
  onQuickFav: (id: string) => void;
}) {
  const { t } = useLang();
  const [v, setV] = useState("");
  const [connMode, setConnMode] = useState<"control" | "files" | "view">("control");
  const [focus, setFocus] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const clean = v.replace(/\s+/g, "");
  const valid = /^\d{6,12}$/.test(clean) || /^[A-Za-z0-9_.@:-]{6,64}$/.test(clean);

  const suggestions = useMemo(() => {
    if (!clean) return [];
    const seen = new Set<string>();
    const out: { id: string; label: string; platform?: string; fav: boolean }[] = [];
    for (const f of favorites) {
      if (f.id.startsWith(clean) || f.alias.toLowerCase().includes(clean.toLowerCase()) || (f.hostname ?? "").toLowerCase().includes(clean.toLowerCase())) {
        seen.add(f.id);
        out.push({ id: f.id, label: f.alias || f.hostname || "", platform: f.platform, fav: true });
      }
    }
    for (const p of peers) {
      if (seen.has(p.id)) continue;
      if (p.id.startsWith(clean) || p.hostname.toLowerCase().includes(clean.toLowerCase())) {
        out.push({ id: p.id, label: p.hostname || p.username || "", platform: p.platform, fav: false });
      }
    }
    return out.slice(0, 5);
  }, [clean, favorites, peers]);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const go = (id = clean, mode = connMode) => {
    if (!id) return;
    if (mode === "files") onConnect(id, "file-transfer", false);
    else if (mode === "view") onConnect(id, "default", true);
    else onConnect(id, "default", false);
  };
  const faved = valid && isFavorite(favorites, clean);

  return (
    <section className="flex flex-col rounded-2xl border border-hairline bg-tile p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="flex items-center justify-between">
        <span className="text-caption font-semibold text-muted">{t("远程控制与文件传输", "Remote control & file transfer")}</span>
        {valid && (
          <button
            type="button"
            onClick={() => onQuickFav(clean)}
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-footnote text-muted hover:bg-parchment hover:text-ink"
          >
            <Star size={13} className={faved ? "fill-warn text-warn" : ""} />
            {faved ? t("已收藏", "Saved") : t("加入常用", "Save")}
          </button>
        )}
      </div>

      <form
        className="relative mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) go();
        }}
      >
        <input
          ref={ref}
          value={/^\d[\d\s]*$/.test(v) ? formatId(v) : v}
          onChange={(e) => setV(e.target.value.slice(0, 64))}
          onFocus={() => setFocus(true)}
          onBlur={() => setTimeout(() => setFocus(false), 120)}
          placeholder={t("输入对方 9 位设备代码", "Enter partner device ID")}
          aria-label={t("远程设备代码", "Remote device ID")}
          spellCheck={false}
          autoComplete="off"
          className="h-13 w-full rounded-xl border border-hairline bg-tile-2 px-4 font-mono text-[22px] tabular-nums text-ink outline-none placeholder:font-sans placeholder:text-callout placeholder:text-faint focus-visible:border-focus focus-visible:bg-tile"
        />
        {focus && suggestions.length > 0 && (
          <div className="animate-fade absolute inset-x-0 top-[58px] z-20 overflow-hidden rounded-xl border border-hairline bg-tile p-1 shadow-float">
            {suggestions.map((item) => (
              <button
                type="button"
                key={item.id}
                onMouseDown={() => go(item.id)}
                className="flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left hover:bg-parchment"
              >
                <span className="text-muted">
                  <PlatformIcon platform={item.platform ?? ""} size={15} />
                </span>
                <span className="font-mono text-caption font-medium text-ink">{formatId(item.id)}</span>
                <span className="truncate text-caption text-muted">{item.label}</span>
                {item.fav && <Star size={12} className="ml-auto shrink-0 fill-warn text-warn" />}
              </button>
            ))}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-4 text-caption text-muted">
          {(
            [
              ["control", t("远程控制", "Remote Control")],
              ["files", t("文件传输", "File Transfer")],
              ["view", t("观看模式", "View Only")],
            ] as const
          ).map(([m, lbl]) => (
            <label key={m} className="inline-flex cursor-pointer items-center gap-1.5 select-none hover:text-ink">
              <input
                type="radio"
                name="connect-mode"
                checked={connMode === m}
                onChange={() => setConnMode(m)}
                className="accent-[var(--accent)]"
              />
              <span className={connMode === m ? "font-medium text-ink" : ""}>{lbl}</span>
            </label>
          ))}
        </div>

        <div className="mt-3.5">
          <Button type="submit" variant="primary" size="lg" className="w-full rounded-xl font-medium" disabled={!valid}>
            {connMode === "files" ? <FolderSync size={17} /> : connMode === "view" ? <Eye size={17} /> : <Monitor size={17} />}
            {connMode === "files" ? t("发起文件传输", "Open File Transfer") : connMode === "view" ? t("以观看模式连接", "Connect View-Only") : t("连接", "Connect")}
            <ArrowRight size={16} />
          </Button>
        </div>
      </form>

      <p className="mt-auto pt-4 text-footnote text-muted">
        {t("输入对方设备代码后发起连接，对方可在屏幕确认接受或通过访问密码验证。", "Ask for their ID. They confirm the request on their screen, or give you their password.")}
      </p>
    </section>
  );
}

interface DeviceCtxMenu {
  x: number;
  y: number;
  id: string;
  title: string;
  platform: string;
  faved: boolean;
  pinned?: boolean;
  mac?: string;
  broadcast?: string;
  onRemove?: () => void;
}

function DeviceCard({
  id,
  title,
  group,
  pinned,
  mac,
  platform,
  faved,
  onConnect,
  onFiles,
  onViewOnly,
  onEdit,
  onWake,
  onToggleFav,
  onContextMenu,
  onRemove,
}: {
  id: string;
  title: string;
  group?: string;
  pinned?: boolean;
  mac?: string;
  platform: string;
  faved: boolean;
  onConnect: () => void;
  onFiles: () => void;
  onViewOnly?: () => void;
  onEdit?: () => void;
  onWake?: () => void;
  onToggleFav: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onRemove?: () => void;
}) {
  const { t } = useLang();
  return (
    <div
      onContextMenu={onContextMenu}
      className="group animate-rise flex flex-col rounded-xl border border-hairline bg-tile p-3.5 transition hover:border-accent/40 hover:bg-tile-2"
    >
      <div className="flex items-start gap-2.5">
        <button
          onClick={onConnect}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-parchment text-muted transition group-hover:bg-accent/12 group-hover:text-accent"
          aria-label={t(`连接到 ${title || id}`, `Connect to ${title || id}`)}
        >
          <PlatformIcon platform={platform} size={20} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            {pinned && <Pin size={11} className="shrink-0 text-accent" />}
            <button onClick={onConnect} className="block min-w-0 truncate text-left text-caption font-semibold text-ink hover:text-accent" title={title || id}>
              {title || t("未命名设备", "Unknown device")}
            </button>
          </div>
          <div className="mt-0.5 flex items-center gap-1.5">
            <span className="font-mono text-footnote text-muted">{formatId(id)}</span>
            {group && <span className="truncate rounded bg-parchment px-1.5 py-0.5 text-[10px] font-medium text-muted">{group}</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {onEdit && (
            <button
              type="button"
              onClick={onEdit}
              title={t("编辑备注 / 分组 / 远程开机 MAC", "Edit alias, group & WOL")}
              aria-label={t("编辑设备信息", "Edit device")}
              className="grid h-7 w-7 place-items-center rounded-md text-muted transition hover:bg-parchment hover:text-ink"
            >
              <Pencil size={13} />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleFav}
            title={faved ? t("取消常用收藏", "Remove from favorites") : t("收藏到常用设备", "Add to favorites")}
            aria-label={faved ? t("取消常用收藏", "Remove from favorites") : t("收藏到常用设备", "Add to favorites")}
            className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-parchment hover:text-ink"
          >
            <Star size={14} className={faved ? "fill-warn text-warn" : ""} />
          </button>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-1.5 border-t border-hairline pt-2.5">
        <button
          type="button"
          onClick={onConnect}
          className="flex h-7 flex-1 items-center justify-center gap-1 rounded-md bg-accent/10 px-2 text-footnote font-medium text-accent hover:bg-accent hover:text-on-accent"
        >
          <Monitor size={13} />
          {t("控制", "Control")}
        </button>
        <button
          type="button"
          onClick={onFiles}
          className="flex h-7 flex-1 items-center justify-center gap-1 rounded-md bg-parchment px-2 text-footnote text-ink-80 hover:bg-accent/10 hover:text-accent"
        >
          <FolderSync size={13} />
          {t("文件", "Files")}
        </button>
        <button
          type="button"
          onClick={mac && onWake ? onWake : onEdit}
          title={mac ? t(`远程开机 WOL (${mac})`, `Wake on LAN (${mac})`) : t("配置 MAC 地址以启用一键远程开机 (WOL)", "Set MAC address for Wake on LAN")}
          aria-label={t("远程开机", "Wake on LAN")}
          className={`grid h-7 w-7 shrink-0 place-items-center rounded-md transition ${
            mac ? "bg-ok/12 text-ok hover:bg-ok hover:text-white" : "text-muted hover:bg-parchment hover:text-ink"
          }`}
        >
          <Power size={13} />
        </button>
        {onViewOnly && (
          <button
            type="button"
            onClick={onViewOnly}
            title={t("仅查看模式", "View only")}
            aria-label={t("仅查看模式", "View only")}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted hover:bg-parchment hover:text-ink"
          >
            <Eye size={13} />
          </button>
        )}
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            title={t("移除记录", "Remove")}
            aria-label={t("移除记录", "Remove")}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted hover:bg-danger/10 hover:text-danger"
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>
    </div>
  );
}

/** A Mac that has not allowed RemotePilot these sends a technician no picture / ignores input, silently. */
function MacPermissions() {
  const { t } = useLang();
  const [m, setM] = useState<{ screen: boolean; accessibility: boolean } | null>(null);
  useEffect(() => {
    const load = () => invoke<{ screen: boolean; accessibility: boolean } | null>("mac_permissions").then(setM).catch(() => {});
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, []);
  if (!m || (m.screen && m.accessibility)) return null;
  const fix = (which: string) => invoke("mac_fix", { which }).catch(() => {});
  return (
    <div role="alert" className="mb-4 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3">
      <div className="text-callout font-semibold">
        {m.screen ? t("此 Mac 尚未授予远程控制权限", "A technician cannot control this Mac yet") : t("此 Mac 尚未授予屏幕录制权限", "A technician cannot see this Mac's screen yet")}
      </div>
      <div className="mt-1 text-caption text-muted">
        {t(
          "请点击修复并在系统设置中开启 RemotePilot，然后重新打开应用。",
          "Click Fix, switch RemotePilot on in System Settings, then choose Quit & Reopen. A switch that is already on can belong to an older version; Fix clears it.",
        )}
      </div>
      <div className="mt-2.5 flex gap-2">
        {!m.screen && (
          <Button size="sm" variant="secondary" onClick={() => fix("screen")}>
            {t("修复屏幕录制", "Fix Screen Recording")}
          </Button>
        )}
        {!m.accessibility && (
          <Button size="sm" variant="secondary" onClick={() => fix("accessibility")}>
            {t("修复辅助功能", "Fix Accessibility")}
          </Button>
        )}
      </div>
    </div>
  );
}

export function Home() {
  const { t } = useLang();
  const { s, refresh } = useStatus();
  const [tab, setTab] = useState<Tab>("connect");
  const [peers, setPeers] = useState<Peer[]>([]);
  const [favorites, setFavorites] = useState<FavoriteDevice[]>(loadFavorites);
  const [q, setQ] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [newFavId, setNewFavId] = useState("");
  const [newFavAlias, setNewFavAlias] = useState("");
  const [newFavGroup, setNewFavGroup] = useState("");
  const [editing, setEditing] = useState<FavoriteDevice | null>(null);
  const [ctxMenu, setCtxMenu] = useState<DeviceCtxMenu | null>(null);
  const [settings, setSettings] = useState(false);
  const [recordings, setRecordings] = useState(false);
  const rec = useRecordings();
  const eff = usePolicy();
  const toast = useToast();
  const mode = useMode();

  const loadPeers = useCallback(() => api.recentPeers().then(setPeers).catch(() => {}), []);
  useEffect(() => {
    loadPeers();
    const f = () => loadPeers();
    window.addEventListener("focus", f);
    return () => window.removeEventListener("focus", f);
  }, [loadPeers]);

  const updateFavorites = (next: FavoriteDevice[]) => {
    setFavorites(next);
    saveFavorites(next);
  };

  const toggleFavorite = (item: { id: string; alias?: string; hostname?: string; platform?: string }) => {
    if (isFavorite(favorites, item.id)) {
      updateFavorites(removeFavorite(favorites, item.id));
      toast.show(t("已从常用设备移除", "Removed from favorites"));
    } else {
      updateFavorites(upsertFavorite(favorites, item));
      toast.show(t("已添加到常用设备", "Added to favorites"));
    }
  };

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", close);
    };
  }, [ctxMenu]);

  const addFavoriteManual = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFavId.replace(/\s+/g, "");
    if (!(/^\d{6,12}$/.test(clean) || /^[A-Za-z0-9_.@:-]{6,64}$/.test(clean))) {
      toast.show(t("请输入有效的设备代码", "Enter a valid device ID"));
      return;
    }
    updateFavorites(
      upsertFavorite(favorites, {
        id: clean,
        alias: newFavAlias.trim() || formatId(clean),
        group: newFavGroup.trim() || undefined,
        platform: "Windows",
      }),
    );
    setNewFavId("");
    setNewFavAlias("");
    setNewFavGroup("");
    toast.show(t("已保存常用设备", "Favorite device saved"));
  };

  const connect = (id: string, conn?: string, viewOnly?: boolean) => {
    api.openSession(id, conn, undefined, viewOnly).catch((e) => toast.show(errorText(e)));
  };

  const wakeDevice = (mac: string, broadcast?: string, label?: string) => {
    api
      .wolWake(mac, broadcast)
      .then(() => toast.show(t(`已向 ${label || mac} 发送远程开机 (WOL) 唤醒包`, `Sent WOL magic packet to ${label || mac}`)))
      .catch((e) => toast.show(errorText(e)));
  };

  const favMap = useMemo(() => new Map(favorites.map((f) => [f.id, f])), [favorites]);
  const groups = useMemo(() => {
    const s = new Set<string>();
    for (const f of favorites) if (f.group) s.add(f.group);
    return Array.from(s);
  }, [favorites]);
  const peerMap = useMemo(() => new Map(peers.map((p) => [p.id, p])), [peers]);
  const filteredPeers = useMemo(
    () => peers.filter((p) => !q || p.id.includes(q.replace(/\s/g, "")) || `${p.hostname} ${p.username}`.toLowerCase().includes(q.toLowerCase())),
    [peers, q],
  );
  const filteredFavs = useMemo(
    () =>
      favorites.filter(
        (f) =>
          (!groupFilter || f.group === groupFilter) &&
          (!q || f.id.includes(q.replace(/\s/g, "")) || `${f.alias} ${f.group ?? ""} ${f.hostname ?? ""}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [favorites, q, groupFilter],
  );

  const openCtx = (e: React.MouseEvent, item: Omit<DeviceCtxMenu, "x" | "y">) => {
    e.preventDefault();
    setCtxMenu({ ...item, x: Math.min(e.clientX, window.innerWidth - 196), y: Math.min(e.clientY, window.innerHeight - 260) });
  };

  const navBtn = (active: boolean) =>
    `flex h-10 w-full items-center gap-2.5 rounded-xl px-3 text-left text-caption transition ${
      active ? "bg-accent text-on-accent font-semibold shadow-sm" : "text-ink-80 hover:bg-parchment hover:text-ink"
    }`;

  const pageTitle =
    tab === "connect" ? t("远程控制", "Remote Control") : tab === "favorites" ? t("常用设备", "Favorite Devices") : t("历史连接", "Connection History");

  return (
    <div className="flex h-full overflow-hidden bg-canvas">
      {/* Left Windows Fluent Sidebar */}
      <aside className="flex w-[216px] shrink-0 flex-col border-r border-hairline bg-tile px-3 pb-3 pt-3">
        <div
          className="flex cursor-grab select-none items-center gap-2.5 px-2 pb-4 pt-1 active:cursor-grabbing"
          onMouseDown={(e) => {
            if (e.button === 0) {
              e.preventDefault();
              void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
            }
          }}
        >
          <Logo size={26} />
          <div className="pointer-events-none min-w-0">
            <div className="truncate text-callout font-semibold leading-tight text-ink">RemotePilot</div>
            <div className="text-[11px] text-muted">{s?.version ? `v${s.version}` : t("远程桌面客户端", "Remote Desktop")}</div>
          </div>
        </div>

        <nav className="flex flex-1 flex-col gap-1" aria-label={t("主导航", "Main navigation")}>
          <button type="button" className={navBtn(tab === "connect")} onClick={() => setTab("connect")}>
            <Monitor size={16} />
            <span className="flex-1 truncate">{t("远程控制", "Remote Control")}</span>
          </button>
          <button type="button" className={navBtn(tab === "favorites")} onClick={() => setTab("favorites")}>
            <Star size={16} />
            <span className="flex-1 truncate">{t("常用设备", "Favorites")}</span>
            {favorites.length > 0 && (
              <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${tab === "favorites" ? "bg-white/20 text-on-accent" : "bg-parchment text-muted"}`}>
                {favorites.length}
              </span>
            )}
          </button>
          <button type="button" className={navBtn(tab === "history")} onClick={() => setTab("history")}>
            <Clock size={16} />
            <span className="flex-1 truncate">{t("历史连接", "History")}</span>
            {peers.length > 0 && (
              <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${tab === "history" ? "bg-white/20 text-on-accent" : "bg-parchment text-muted"}`}>
                {peers.length}
              </span>
            )}
          </button>
          {mode.policy !== "off" && (
            <button
              type="button"
              className={navBtn(false)}
              onClick={() => mode.set("advanced")}
              title={t("切换到设备列表高级视图（支持分组、标签与批量管理）", "Advanced mode: all hosts with search, tags and sessions")}
            >
              <LayoutList size={16} />
              <span className="flex-1 truncate">{t("设备列表", "All Hosts")}</span>
            </button>
          )}
        </nav>

        <div className="mt-2 flex flex-col gap-1 border-t border-hairline pt-2.5">
          {!recordingsHidden(eff, rec.st) && (
            <button type="button" className={navBtn(false)} onClick={() => setRecordings(true)}>
              <Video size={16} />
              <span className="flex-1 truncate">{t("会话录屏", "Recordings")}</span>
            </button>
          )}
          <button type="button" className={navBtn(false)} onClick={() => setSettings(true)}>
            <SettingsIcon size={16} />
            <span className="flex-1 truncate">{t("设置中心", "Settings")}</span>
          </button>
        </div>
      </aside>

      {/* Right Main Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TitleBar className="border-b border-hairline bg-canvas/80">
          <span className="text-caption font-semibold text-ink">{pageTitle}</span>
          <div className="flex-1" data-tauri-drag-region />
          <StatusPill s={s} />
          <IconButton label={t("设置中心", "Settings")} className="no-drag" onClick={() => setSettings(true)}>
            <SettingsIcon size={16} />
          </IconButton>
        </TitleBar>

        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-6 pt-5">
          <div className="mx-auto flex w-full max-w-[920px] flex-1 flex-col">
            <MacPermissions />
            <AgentCard />

            {tab === "connect" && (
              <>
                <div className="grid shrink-0 grid-cols-2 gap-4">
                  <ThisDevice s={s} onToast={toast.show} onRefresh={refresh} />
                  <ConnectBox
                    peers={peers}
                    favorites={favorites}
                    onConnect={connect}
                    onQuickFav={(id) => {
                      const p = peerMap.get(id);
                      toggleFavorite({ id, alias: p?.hostname || p?.username || "", hostname: p?.hostname, platform: p?.platform });
                    }}
                  />
                </div>

                {favorites.length > 0 && (
                  <div className="mt-6">
                    <div className="flex items-center justify-between">
                      <h2 className="flex items-center gap-1.5 text-callout font-semibold text-ink">
                        <Star size={15} className="fill-warn text-warn" />
                        {t("常用设备", "Favorites")}
                      </h2>
                      <button type="button" onClick={() => setTab("favorites")} className="text-footnote text-accent hover:underline">
                        {t("管理全部", "Manage all")}
                      </button>
                    </div>
                    <div className="mt-2.5 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
                      {favorites.slice(0, 6).map((f) => (
                        <DeviceCard
                          key={f.id}
                          id={f.id}
                          title={f.alias || f.hostname || ""}
                          group={f.group}
                          pinned={f.pinned}
                          mac={f.mac}
                          platform={f.platform ?? ""}
                          faved
                          onConnect={() => connect(f.id)}
                          onFiles={() => connect(f.id, "file-transfer")}
                          onViewOnly={() => connect(f.id, "default", true)}
                          onEdit={() => setEditing(f)}
                          onWake={f.mac ? () => wakeDevice(f.mac!, f.broadcast, f.alias || f.id) : undefined}
                          onToggleFav={() => toggleFavorite(f)}
                          onContextMenu={(e) =>
                            openCtx(e, {
                              id: f.id,
                              title: f.alias || f.hostname || "",
                              platform: f.platform ?? "",
                              faved: true,
                              pinned: f.pinned,
                              mac: f.mac,
                              broadcast: f.broadcast,
                            })
                          }
                        />
                      ))}
                    </div>
                  </div>
                )}

                  <div className="mt-6 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <h2 className="flex items-center gap-1.5 text-callout font-semibold text-ink">
                        <Clock size={15} className="text-muted" />
                        {t("最近连接", "Recent Connections")}
                      </h2>
                      <span className="text-[11px] text-muted">{t("右键卡片可分组/置顶/远程开机", "Right-click card for WOL & options")}</span>
                    </div>
                  {peers.length > 0 && (
                    <button type="button" onClick={() => setTab("history")} className="text-footnote text-accent hover:underline">
                      {t("查看全部", "View all")}
                    </button>
                  )}
                </div>

                {peers.length === 0 ? (
                  <div className="mt-2.5 rounded-2xl border border-dashed border-hairline bg-tile/60 px-6 py-10 text-center">
                    <div className="text-callout font-semibold text-ink">{t("暂无历史连接", "No sessions yet")}</div>
                    <div className="mt-1 text-caption text-muted">
                      {t("发起远程控制或文件传输后，最近连接过的设备会显示在这里。", "Devices you connect to appear here.")}
                    </div>
                  </div>
                ) : (
                  <div className="mt-2.5 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
                    {peers.slice(0, 6).map((p) => {
                      const fav = favMap.get(p.id);
                      const removePeer = async () => {
                        await api.removePeer(p.id);
                        loadPeers();
                      };
                      return (
                        <DeviceCard
                          key={p.id}
                          id={p.id}
                          title={fav?.alias || p.hostname || p.username || ""}
                          group={fav?.group}
                          pinned={fav?.pinned}
                          mac={fav?.mac}
                          platform={p.platform}
                          faved={!!fav}
                          onConnect={() => connect(p.id)}
                          onFiles={() => connect(p.id, "file-transfer")}
                          onViewOnly={() => connect(p.id, "default", true)}
                          onEdit={() =>
                            setEditing(
                              fav ?? {
                                id: p.id,
                                alias: p.hostname || p.username || "",
                                hostname: p.hostname,
                                platform: p.platform,
                                addedAt: Date.now(),
                              },
                            )
                          }
                          onWake={fav?.mac ? () => wakeDevice(fav.mac!, fav.broadcast, fav.alias || p.hostname || p.id) : undefined}
                          onToggleFav={() => toggleFavorite({ id: p.id, alias: p.hostname || p.username || "", hostname: p.hostname, platform: p.platform })}
                          onContextMenu={(e) =>
                            openCtx(e, {
                              id: p.id,
                              title: fav?.alias || p.hostname || p.username || "",
                              platform: p.platform,
                              faved: !!fav,
                              pinned: fav?.pinned,
                              mac: fav?.mac,
                              broadcast: fav?.broadcast,
                              onRemove: removePeer,
                            })
                          }
                          onRemove={removePeer}
                        />
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {tab === "favorites" && (
              <>
                <form onSubmit={addFavoriteManual} className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-hairline bg-tile p-4">
                  <input
                    value={newFavId}
                    onChange={(e) => setNewFavId(e.target.value.slice(0, 64))}
                    placeholder={t("设备代码（例如 123 456 789）", "Device ID")}
                    className="h-9 min-w-[180px] flex-1 rounded-lg border border-hairline bg-tile-2 px-3 font-mono text-caption text-ink outline-none focus-visible:border-focus"
                  />
                  <input
                    value={newFavAlias}
                    onChange={(e) => setNewFavAlias(e.target.value.slice(0, 64))}
                    placeholder={t("备注名称（例如 家里主力机）", "Alias (optional)")}
                    className="h-9 min-w-[150px] flex-1 rounded-lg border border-hairline bg-tile-2 px-3 text-caption text-ink outline-none focus-visible:border-focus"
                  />
                  <input
                    value={newFavGroup}
                    onChange={(e) => setNewFavGroup(e.target.value.slice(0, 32))}
                    placeholder={t("分组（如 家里 / 公司）", "Group (optional)")}
                    className="h-9 w-36 rounded-lg border border-hairline bg-tile-2 px-3 text-caption text-ink outline-none focus-visible:border-focus"
                  />
                  <Button type="submit" variant="primary" size="sm" className="h-9 rounded-lg px-4">
                    <Plus size={15} />
                    {t("添加常用设备", "Add Favorite")}
                  </Button>
                </form>

                {favorites.length > 0 && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setGroupFilter("")}
                        className={`rounded-full px-2.5 py-1 text-footnote transition ${!groupFilter ? "bg-accent text-on-accent font-medium" : "bg-parchment text-muted hover:text-ink"}`}
                      >
                        {t(`全部 (${favorites.length})`, `All (${favorites.length})`)}
                      </button>
                      {groups.map((g) => (
                        <button
                          key={g}
                          type="button"
                          onClick={() => setGroupFilter(groupFilter === g ? "" : g)}
                          className={`rounded-full px-2.5 py-1 text-footnote transition ${groupFilter === g ? "bg-accent text-on-accent font-medium" : "bg-parchment text-muted hover:text-ink"}`}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                    <label className="flex h-8 items-center gap-2 rounded-lg border border-hairline bg-tile px-3 text-muted focus-within:border-focus">
                      <Search size={14} />
                      <input
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                        placeholder={t("搜索设备代码、备注或分组", "Search favorites")}
                        className="w-44 bg-transparent text-caption text-ink outline-none placeholder:text-faint"
                      />
                    </label>
                  </div>
                )}

                {filteredFavs.length === 0 ? (
                  <div className="mt-4 rounded-2xl border border-dashed border-hairline bg-tile/60 px-6 py-12 text-center">
                    <div className="text-callout font-semibold text-ink">{t("还没有常用设备", "No favorite devices yet")}</div>
                    <div className="mt-1 text-caption text-muted">
                      {t("可在上方直接添加设备代码，或在历史连接卡片上点击星标快速收藏。", "Add a device above or star any recent device to pin it here.")}
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3">
                    {filteredFavs.map((f) => (
                      <DeviceCard
                        key={f.id}
                        id={f.id}
                        title={f.alias || f.hostname || ""}
                        group={f.group}
                        pinned={f.pinned}
                        mac={f.mac}
                        platform={f.platform ?? ""}
                        faved
                        onConnect={() => connect(f.id)}
                        onFiles={() => connect(f.id, "file-transfer")}
                        onViewOnly={() => connect(f.id, "default", true)}
                        onEdit={() => setEditing(f)}
                        onWake={f.mac ? () => wakeDevice(f.mac!, f.broadcast, f.alias || f.id) : undefined}
                        onToggleFav={() => toggleFavorite(f)}
                        onContextMenu={(e) =>
                          openCtx(e, {
                            id: f.id,
                            title: f.alias || f.hostname || "",
                            platform: f.platform ?? "",
                            faved: true,
                            pinned: f.pinned,
                            mac: f.mac,
                            broadcast: f.broadcast,
                          })
                        }
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            {tab === "history" && (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-caption text-muted">{t(`共 ${peers.length} 条历史连接记录`, `${peers.length} recent connections`)}</span>
                  <label className="flex h-8 items-center gap-2 rounded-lg border border-hairline bg-tile px-3 text-muted focus-within:border-focus">
                    <Search size={14} />
                    <input
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      placeholder={t("搜索主机名或设备代码", "Search recent devices")}
                      aria-label={t("搜索历史设备", "Search recent devices")}
                      className="w-48 bg-transparent text-caption text-ink outline-none placeholder:text-faint"
                    />
                  </label>
                </div>

                {filteredPeers.length === 0 ? (
                  <div className="mt-4 rounded-2xl border border-dashed border-hairline bg-tile/60 px-6 py-12 text-center">
                    <div className="text-callout font-semibold text-ink">{t("暂无匹配的历史连接", "No matching history")}</div>
                    <div className="mt-1 text-caption text-muted">{t("连接远程设备后将自动记录在此处。", "Connected devices will appear here automatically.")}</div>
                  </div>
                ) : (
                  <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3">
                    {filteredPeers.map((p) => (
                      <DeviceCard
                        key={p.id}
                        id={p.id}
                        title={p.hostname || p.username || ""}
                        platform={p.platform}
                        faved={isFavorite(favorites, p.id)}
                        onConnect={() => connect(p.id)}
                        onFiles={() => connect(p.id, "file-transfer")}
                        onToggleFav={() => toggleFavorite({ id: p.id, alias: p.hostname || p.username || "", hostname: p.hostname, platform: p.platform })}
                        onRemove={async () => {
                          await api.removePeer(p.id);
                          loadPeers();
                        }}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </main>
      </div>

      {ctxMenu && (
        <div
          role="menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="animate-fade fixed z-50 w-48 overflow-hidden rounded-xl border border-hairline bg-tile p-1 shadow-float"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => (setCtxMenu(null), connect(ctxMenu.id))}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption text-ink hover:bg-parchment"
          >
            <Monitor size={14} className="text-accent" />
            {t("远程控制", "Remote Control")}
          </button>
          <button
            type="button"
            onClick={() => (setCtxMenu(null), connect(ctxMenu.id, "file-transfer"))}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption text-ink hover:bg-parchment"
          >
            <FolderSync size={14} className="text-muted" />
            {t("文件传输", "Transfer files")}
          </button>
          <button
            type="button"
            onClick={() => (setCtxMenu(null), connect(ctxMenu.id, "default", true))}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption text-ink hover:bg-parchment"
          >
            <Eye size={14} className="text-muted" />
            {t("仅查看模式", "View only")}
          </button>
          <div className="my-1 border-t border-hairline" />
          <button
            type="button"
            onClick={() => {
              const cur = favMap.get(ctxMenu.id);
              setEditing(
                cur ?? {
                  id: ctxMenu.id,
                  alias: ctxMenu.title,
                  platform: ctxMenu.platform,
                  addedAt: Date.now(),
                },
              );
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption text-ink hover:bg-parchment"
          >
            <Pencil size={14} className="text-muted" />
            {t("编辑备注 / 分组 / WOL", "Edit details & WOL")}
          </button>
          {ctxMenu.faved && (
            <button
              type="button"
              onClick={() => {
                updateFavorites(upsertFavorite(favorites, { id: ctxMenu.id, pinned: !ctxMenu.pinned }));
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption text-ink hover:bg-parchment"
            >
              <Pin size={14} className="text-muted" />
              {ctxMenu.pinned ? t("取消置顶", "Unpin") : t("置顶设备", "Pin to top")}
            </button>
          )}
          {ctxMenu.mac && (
            <button
              type="button"
              onClick={() => (setCtxMenu(null), wakeDevice(ctxMenu.mac!, ctxMenu.broadcast, ctxMenu.title || ctxMenu.id))}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption text-ok hover:bg-ok/10"
            >
              <Power size={14} />
              {t("远程开机 (WOL)", "Wake on LAN")}
            </button>
          )}
          {ctxMenu.onRemove && (
            <>
              <div className="my-1 border-t border-hairline" />
              <button
                type="button"
                onClick={() => {
                  const fn = ctxMenu.onRemove;
                  setCtxMenu(null);
                  fn?.();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption text-danger hover:bg-danger/10"
              >
                <Trash2 size={14} />
                {t("移除记录", "Remove")}
              </button>
            </>
          )}
        </div>
      )}

      {editing && (
        <Modal width={420} onClose={() => setEditing(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateFavorites(
                upsertFavorite(favorites, {
                  id: editing.id,
                  alias: editing.alias,
                  group: editing.group ?? "",
                  pinned: !!editing.pinned,
                  mac: editing.mac ?? "",
                  broadcast: editing.broadcast ?? "",
                  hostname: editing.hostname,
                  platform: editing.platform,
                }),
              );
              setEditing(null);
              toast.show(t("设备信息已保存", "Device saved"));
            }}
            className="flex flex-col gap-3"
          >
            <div className="text-headline font-semibold text-ink">{t("编辑常用设备", "Edit device")}</div>
            <div className="font-mono text-caption text-muted">{formatId(editing.id)}</div>
            <label className="block">
              <span className="text-footnote text-muted">{t("备注名称", "Alias")}</span>
              <TextField value={editing.alias} onChange={(e) => setEditing({ ...editing, alias: e.target.value })} placeholder={t("例如：家里主力机", "e.g. Home PC")} className="mt-1 !h-9" />
            </label>
            <label className="block">
              <span className="text-footnote text-muted">{t("设备分组", "Group")}</span>
              <TextField value={editing.group ?? ""} onChange={(e) => setEditing({ ...editing, group: e.target.value })} placeholder={t("例如：家里 / 公司 / 服务器", "e.g. Home / Office")} className="mt-1 !h-9" />
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block">
                <span className="text-footnote text-muted">{t("网卡 MAC（远程开机 WOL）", "MAC for Wake-on-LAN")}</span>
                <TextField
                  value={editing.mac ?? ""}
                  onChange={(e) => setEditing({ ...editing, mac: e.target.value })}
                  placeholder="AA:BB:CC:DD:EE:FF"
                  className="mt-1 !h-9 font-mono text-caption"
                />
              </label>
              <label className="block">
                <span className="text-footnote text-muted">{t("广播地址（默认局域网）", "Broadcast IP")}</span>
                <TextField
                  value={editing.broadcast ?? ""}
                  onChange={(e) => setEditing({ ...editing, broadcast: e.target.value })}
                  placeholder="255.255.255.255"
                  className="mt-1 !h-9 font-mono text-caption"
                />
              </label>
            </div>
            <label className="mt-1 flex items-center gap-2 text-caption text-ink">
              <input type="checkbox" checked={!!editing.pinned} onChange={(e) => setEditing({ ...editing, pinned: e.target.checked })} className="accent-[var(--accent)]" />
              {t("置顶显示在常用设备最前", "Pin to top of favorites")}
            </label>
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
                {t("取消", "Cancel")}
              </Button>
              <Button type="submit" variant="primary" size="sm">
                {t("保存", "Save")}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {recordings && <Recordings onClose={() => setRecordings(false)} onToast={toast.show} />}
      {settings && <Settings onClose={() => setSettings(false)} status={s} />}
      <RecordingSaved />
      <UpdateCard />
      {toast.node}
    </div>
  );
}
