import { useCallback, useEffect, useRef, useState } from "react";
import { routeLabel } from "../lib/route";
import {
  Activity,
  Check,
  ChevronDown,
  Expand,
  EyeOff,
  FolderSync,
  Gauge,
  Keyboard,
  Lock,
  Maximize,
  MessageSquare,
  Minimize,
  Minus,
  Monitor,
  MonitorCog,
  MonitorSmartphone,
  Pin,
  PinOff,
  Plus,
  Power,
  Scan,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Upload,
  Video,
  X,
} from "lucide-react";
import { api, closeWindow, formatId, inTauri, invoke, subscribe, videoChannel, type Peer } from "../lib/ipc";
import { loadFavorites } from "../lib/favorites";
import { loadPeerPrefs, savePeerPrefs } from "../lib/peerPrefs";
import { CODEC, probeCodecs, VideoPipeline, watchdog, watchNative, WATCH0, type VideoStats } from "../lib/video";
import { loadSharpen, saveSharpen, SHARPEN_MODES, type SharpenMode } from "../lib/sharpen";
import { Button, IconButton, Logo, TitleBar, useToast } from "../components/ui";
import { RecordingSaved } from "../components/RecordingSaved";
import { FileTransfer } from "./FileTransfer";
import { mouseMask, MOUSE, wheelSteps, lockModes, remoteKey } from "../lib/input";
import { classify, onFailure, reconnectMinutes, type Series } from "../lib/reconnect";
import { passwordWhy, RESUME_GRACE_MS } from "../lib/login";
import { errorText, isOn, usePolicy } from "../lib/policy";
import { useLang } from "../lib/i18n";
import { buildHosts, emptyStore, label, type Host, type StatusSummary } from "../lib/hosts/model";
import { uiLang } from "../lib/hosts/health";
import { HealthDot, HEALTH_LABEL } from "../components/hosts/bits";
import { HealthSection, useStatusHost } from "../components/hosts/Health";
import { AgentDialog } from "../components/AgentDialog";
import { AGENT_MENU, agentMenu } from "../lib/agent";
import { loadPerms, usePerms } from "../lib/signin";
import { ADMIN_ON, elevationError, hostNote, NOTE_TEXT, UAC_SETTLE_MS, uacOutcome, type HostNote } from "../lib/elevation";

interface Display {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Resolution {
  width: number;
  height: number;
}

const FALLBACK_RESOLUTIONS: Resolution[] = [
  { width: 3840, height: 2160 },
  { width: 2560, height: 1440 },
  { width: 1920, height: 1200 },
  { width: 1920, height: 1080 },
  { width: 1680, height: 1050 },
  { width: 1600, height: 900 },
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 1280, height: 800 },
  { width: 1280, height: 720 },
];

function normalizeResolutions(list?: Resolution[]): Resolution[] {
  const src = list && list.length > 0 ? list : FALLBACK_RESOLUTIONS;
  const seen = new Set<string>();
  const out: Resolution[] = [];
  for (const r of src) {
    if (!r || r.width < 640 || r.height < 480) continue;
    const k = `${r.width}x${r.height}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ width: r.width, height: r.height });
  }
  out.sort((a, b) => b.width * b.height - a.width * a.height || b.width - a.width);
  return out;
}

interface PeerInfo {
  hostname: string;
  username: string;
  platform: string;
  displays: Display[];
  current_display: number;
  resolutions?: Resolution[];
  /** The remote side runs as a service (SYSTEM): Ctrl+Alt+Del, lock screen and UAC work. */
  sas_enabled?: boolean;
}

interface Quality {
  fps?: Record<string, number>;
  delay?: number;
  target_bitrate?: number;
  codec?: string;
  speed?: string;
}

type Phase =
  | { kind: "connecting"; text: string }
  | { kind: "password"; wrong: boolean; why: string | null }
  | { kind: "connected" }
  | { kind: "reconnecting"; attempt: number; text: string }
  | { kind: "error"; title: string; text: string; retry: boolean };

/** idle → pending (asked the host user) → on (core recorder running). */
type Rec = { state: "idle" | "pending" | "on"; since: number };

type Fit = "fit" | "original";

const QUALITY = [
  { value: "best", label: "Sharp text", hint: "Best image quality" },
  { value: "balanced", label: "Balanced", hint: "Quality and speed" },
  { value: "low", label: "Speed", hint: "Lowest latency and bandwidth" },
];

const SHARPEN: Record<SharpenMode, { label: string; hint: string }> = {
  off: { label: "Off", hint: "Picture as received" },
  auto: { label: "Auto", hint: "Crisper text when scaled or compressed" },
  strong: { label: "Strong", hint: "Maximum crispness" },
};

const stored = (k: string) => {
  try {
    return sessionStorage.getItem(k) === "1";
  } catch {
    return false;
  }
};
const store = (k: string) => {
  try {
    sessionStorage.setItem(k, "1");
  } catch {}
};

/** Human wording for the core's msgbox texts. */
function friendly(text: string): string {
  const t = text.toLowerCase();
  if (t.includes("offline")) return "The remote device is offline. Make sure RemotePilot is running on it.";
  if (t.includes("not exist") || t.includes("id does not exist")) return "No device with this ID. Check the number and try again.";
  if (t.includes("timeout") || t.includes("timed out")) return "The connection timed out. Check both devices' internet connection.";
  if (t.includes("reset by the peer") || t.includes("closed")) return "The remote side ended the session.";
  if (t.includes("rejected") || t.includes("denied")) return "The remote user declined the request.";
  return text;
}

interface SessionTab {
  key: string;
  peer: string;
  viewOnly: boolean;
  label: string;
}

function newTabKey(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function Session({ sessionKey, peer, conn, viewOnly = false }: { sessionKey: string; peer: string; conn: string; viewOnly?: boolean }) {
  const { t } = useLang();
  const [tabs, setTabs] = useState<SessionTab[]>([{ key: sessionKey, peer, viewOnly, label: formatId(peer) }]);
  const [activeKey, setActiveKey] = useState(sessionKey);
  const [pickerOpen, setPickerOpen] = useState(false);

  if (conn === "file-transfer") return <FileTransfer sessionKey={sessionKey} peer={peer} />;

  const addTab = (nextPeer: string, nextViewOnly = false) => {
    const clean = nextPeer.replace(/\s+/g, "");
    if (!clean) return;
    const existing = tabs.find((x) => x.peer === clean);
    if (existing) {
      setActiveKey(existing.key);
      setPickerOpen(false);
      return;
    }
    const k = newTabKey();
    setTabs((prev) => [...prev, { key: k, peer: clean, viewOnly: nextViewOnly, label: formatId(clean) }]);
    setActiveKey(k);
    setPickerOpen(false);
  };

  const closeTab = (k: string) => {
    if (tabs.length <= 1) {
      void closeWindow();
      return;
    }
    const idx = tabs.findIndex((x) => x.key === k);
    const next = tabs.filter((x) => x.key !== k);
    setTabs(next);
    if (activeKey === k) {
      setActiveKey(next[Math.max(0, idx - 1)].key);
    }
  };

  return (
    <div className="dark relative flex h-full flex-col bg-black text-white">
      {tabs.length > 1 && (
        <div
          className="flex h-8 shrink-0 select-none items-center gap-1 border-b border-white/10 bg-[#0f1115] px-2"
          onMouseDown={(e) => {
            if (e.button === 0 && inTauri && !(e.target as HTMLElement).closest("button")) {
              e.preventDefault();
              void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
            }
          }}
        >
          <div className="no-drag flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => {
              const active = tab.key === activeKey;
              return (
                <div
                  key={tab.key}
                  className={`group flex h-6 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] transition ${
                    active ? "bg-white/15 font-medium text-white" : "text-white/60 hover:bg-white/8 hover:text-white/85"
                  }`}
                >
                  <button type="button" onClick={() => setActiveKey(tab.key)} className="truncate text-left">
                    {tab.label}
                  </button>
                  <button
                    type="button"
                    aria-label={t("关闭标签页", "Close tab")}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.key);
                    }}
                    className="grid h-4 w-4 shrink-0 place-items-center rounded hover:bg-white/20"
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              title={t("在当前窗口新建远程标签页", "Open another PC in a new tab")}
              className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-white/70 hover:bg-white/10 hover:text-white"
            >
              <Plus size={13} />
            </button>
          </div>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {tabs.map((tab) => (
          <div key={tab.key} className={tab.key === activeKey ? "flex h-full w-full flex-col" : "hidden"}>
            <RemoteView
              sessionKey={tab.key}
              peer={tab.peer}
              viewOnly={tab.viewOnly}
              active={tab.key === activeKey}
              onLabel={(lbl) => setTabs((prev) => prev.map((x) => (x.key === tab.key ? { ...x, label: lbl } : x)))}
              onNewTab={() => setPickerOpen(true)}
              onCloseSelf={() => closeTab(tab.key)}
            />
          </div>
        ))}
      </div>
      {pickerOpen && <NewTabPicker onSelect={addTab} onClose={() => setPickerOpen(false)} />}
    </div>
  );
}

function NewTabPicker({ onSelect, onClose }: { onSelect: (peer: string, viewOnly?: boolean) => void; onClose: () => void }) {
  const { t } = useLang();
  const [id, setId] = useState("");
  const [peers, setPeers] = useState<Peer[]>([]);
  const favs = loadFavorites();
  useEffect(() => {
    api.recentPeers().then(setPeers).catch(() => {});
  }, []);
  const clean = id.replace(/\s+/g, "");
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="animate-rise w-[380px] max-w-full rounded-2xl border border-white/15 bg-[#191c22] p-4 text-white shadow-float" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div className="text-callout font-semibold">{t("新建远程标签页", "Open new session tab")}</div>
          <button type="button" onClick={onClose} className="grid h-7 w-7 place-items-center rounded-md text-white/60 hover:bg-white/10 hover:text-white">
            <X size={15} />
          </button>
        </div>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (clean.length >= 6) onSelect(clean);
          }}
        >
          <input
            autoFocus
            value={id}
            onChange={(e) => setId(e.target.value.slice(0, 64))}
            placeholder={t("输入对方设备代码", "Enter device ID")}
            className="h-9 flex-1 rounded-lg border border-white/15 bg-white/5 px-3 font-mono text-caption text-white outline-none focus:border-accent"
          />
          <Button type="submit" size="sm" variant="primary" disabled={clean.length < 6}>
            {t("连接", "Connect")}
          </Button>
        </form>
        {(favs.length > 0 || peers.length > 0) && (
          <div className="mt-3 max-h-56 space-y-1 overflow-y-auto border-t border-white/10 pt-2">
            {favs.map((f) => (
              <button
                key={`fav-${f.id}`}
                type="button"
                onClick={() => onSelect(f.id)}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-caption hover:bg-white/10"
              >
                <span className="truncate font-medium">{f.alias || f.hostname || formatId(f.id)}</span>
                <span className="font-mono text-footnote text-white/50">{formatId(f.id)}</span>
              </button>
            ))}
            {peers
              .filter((p) => !favs.some((f) => f.id === p.id))
              .slice(0, 8)
              .map((p) => (
                <button
                  key={`peer-${p.id}`}
                  type="button"
                  onClick={() => onSelect(p.id)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-caption hover:bg-white/10"
                >
                  <span className="truncate">{p.hostname || p.username || formatId(p.id)}</span>
                  <span className="font-mono text-footnote text-white/50">{formatId(p.id)}</span>
                </button>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** `viewOnly`: opened as "View only" (Advanced mode, `--view-only`): the core's per-peer view-only
 *  option is switched on for this session (the host then refuses input) and back off when it ends;
 *  a normal session switches a left-over saved view-only off at start. */
function RemoteView({
  sessionKey: key,
  peer,
  viewOnly,
  active = true,
  onLabel,
  onNewTab,
  onCloseSelf,
}: {
  sessionKey: string;
  peer: string;
  viewOnly: boolean;
  active?: boolean;
  onLabel?: (label: string) => void;
  onNewTab?: () => void;
  onCloseSelf?: () => void;
}) {
  const { t } = useLang();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const pipeRef = useRef<VideoPipeline | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "connecting", text: "Connecting…" });
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [info, setInfo] = useState<PeerInfo | null>(null);
  const [display, setDisplay] = useState<Display>({ x: 0, y: 0, width: 1920, height: 1080 });
  const [displayIdx, setDisplayIdx] = useState(0);
  const [resolutions, setResolutions] = useState<Resolution[]>(FALLBACK_RESOLUTIONS);
  const origResRef = useRef<Resolution | null>(null);
  const [frameSize, setFrameSize] = useState({ w: 0, h: 0 });
  const savedPrefs = useRef(loadPeerPrefs(peer));
  const [fit, setFitState] = useState<Fit>(savedPrefs.current.fit ?? "fit");
  const setFit = (v: Fit) => {
    setFitState(v);
    savePeerPrefs(peer, { fit: v });
  };
  const [privacyOn, setPrivacyOn] = useState(false);
  const [blockInputOn, setBlockInputOn] = useState(false);
  const [vddOn, setVddOn] = useState(false);
  const [compactBar, setCompactBar] = useState(false);
  const [dropHover, setDropHover] = useState(false);
  const dropJobId = useRef(5000);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [quality, setQuality] = useState<Quality>({});
  const [vstats, setVstats] = useState<VideoStats | null>(null);
  const [route, setRoute] = useState<string | null>(null);
  const [secured, setSecured] = useState<boolean | null>(null);
  const [fingerprint, setFingerprint] = useState("");
  const [showStats, setShowStats] = useState(false);
  const [toolbar, setToolbar] = useState(true);
  const barRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  const [chat, setChat] = useState<{ open: boolean; unread: number; msgs: { me: boolean; text: string }[] }>({ open: false, unread: 0, msgs: [] });
  // Health of this peer from the host list's last summary (no request, no team key for non-team users).
  const [health, setHealth] = useState<{ h: Host; open: boolean } | null>(null);
  useEffect(() => {
    // Every device linked to this ID: two or more are a link conflict (shown as such, no device's health).
    invoke<StatusSummary[]>("team_status_find", { id: peer }).then(
      (list) => {
        const h = list?.length ? buildHosts(emptyStore(), [], [], null, Date.now() / 1000, list).find((x) => x.id === peer) : undefined;
        if (h) setHealth({ h, open: false });
      },
      () => {},
    );
  }, [peer]);
  const [cursor, setCursor] = useState("default");
  const [kbd, setKbd] = useState<KbdSettings | null>(null);
  // The person at the remote computer turned "Control mouse and keyboard" off.
  const [controlOff, setControlOff] = useState(false);
  // Windows admin prompt notices from a TetherQS host (lib/elevation); the session goes on.
  const [notes, setNotes] = useState<HostNote[]>([]);
  const notesRef = useRef(notes);
  const note = (n: HostNote, on: boolean) => {
    const ns = notesRef.current.filter((x) => x !== n).concat(on ? [n] : []);
    notesRef.current = ns;
    setNotes(ns);
  };
  // The host's admin access (portable service): null until it reports, i.e. not a TetherQS on Windows.
  const [adminOn, setAdminOnState] = useState<boolean | null>(null);
  const adminRef = useRef<boolean | null>(null);
  const uacTimer = useRef(0);
  // The host accepted our "Request admin access" (wait-uac) and admin access has not come yet.
  const elevRequested = useRef(false);
  const [imageQuality, setImageQuality] = useState<string>(savedPrefs.current.quality ?? "best");
  const [codecPref, setCodecPref] = useState<string>(savedPrefs.current.codec ?? "auto");
  const [fpsCap, setFpsCap] = useState<number>(savedPrefs.current.fps ?? 60);
  const [i444, setI444] = useState<boolean>(savedPrefs.current.i444 ?? false);
  const [sharpen, setSharpenState] = useState<SharpenMode>(savedPrefs.current.sharpen ?? loadSharpen());
  useEffect(() => {
    if (savedPrefs.current.fps == null) {
      invoke<string>("get_option", { key: "custom-fps" })
        .then((v) => {
          const n = parseInt(v, 10);
          if (n >= 15 && n <= 120) setFpsCap(n);
        })
        .catch(() => {});
    }
    if (savedPrefs.current.i444 == null) {
      invoke<string>("get_option", { key: "i444" })
        .then((v) => setI444(v === "Y"))
        .catch(() => {});
    }
    if (!savedPrefs.current.codec) {
      invoke<string>("get_option", { key: "codec-preference" })
        .then((v) => {
          if (v) setCodecPref(v);
        })
        .catch(() => {});
    }
  }, []);
  // WebGL unavailable or its context lost: draw with the 2D canvas for the rest of this window.
  const [glFailed, setGlFailed] = useState(false);
  const useGl = sharpen !== "off" && !glFailed;
  const glRef = useRef({ sharpen, useGl });
  const [fullscreen, setFullscreen] = useState(false);
  const cursors = useRef(new Map<string, string>());
  const displayRef = useRef(display);
  displayRef.current = display;
  // The host's display size sizes the picture when the decoder reports a wrong visible rect.
  useEffect(() => pipeRef.current?.expect(display.width, display.height), [display]);
  // Fit: scale the picture to the stage, up as well as down (a small remote screen fills the window).
  const [stage, setStage] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setStage({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const displayIdxRef = useRef(displayIdx);
  displayIdxRef.current = displayIdx;
  // Reconnect: the running series, its timer and the policy limit (event handlers read refs).
  const series = useRef<Series | null>(null);
  const retryTimer = useRef(0);
  const restoreView = useRef(false);
  const limitMin = useRef(10);
  // Survives a reload of this window (F5), which continues the same session.
  const everConnected = useRef(stored(`connected-${key}`));
  // A password typed in this window (only then can a rejection say "wrong"), and the delayed screen.
  const typed = useRef(false);
  const pwTimer = useRef(0);
  // Recording: policy mode and state (mirrored in a ref for the event listener).
  const [recMode, setRecMode] = useState("off");
  const recModeRef = useRef("off");
  const [rec, setRecState] = useState<Rec>({ state: "idle", since: 0 });
  const recRef = useRef(rec);
  const setRec = (r: Rec) => {
    recRef.current = r;
    setRecState(r);
  };
  const toast = useToast();
  const chatOn = isOn(usePolicy(), "connect.chat");
  /** Every toolbar action either works or says why not. */
  const act = (p: Promise<unknown>) => p.catch((e) => toast.show(errorText(e)));
  const [ask, setAsk] = useState<"lock" | "restart" | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  // Local keyboard (docs/keyboard.md): after Ctrl+Alt+Home the keys work this window's toolbar,
  // menus and dialogs instead of going to the remote computer, until Escape or a click into the picture.
  const [local, setLocal] = useState(false);
  // Keys pressed while local and still down (lib/input remoteKey).
  const localKeys = useRef(new Set<string>());
  const enterLocal = () => {
    setLocal(true);
    invoke("session_keyboard", { key, pause: true }).catch(() => {});
    toast.show("The keyboard now works this toolbar. Esc gives it back to the remote computer.", 4000);
  };
  /** `by`: the key that ended it and is still down (its release is not the remote's). */
  const leaveLocal = (by?: string) => {
    // Anything else in the set had its release missed (focus was elsewhere): forget it.
    localKeys.current = new Set(by ? [by] : []);
    setLocal(false);
    canvasRef.current?.focus();
    invoke("session_keyboard", { key, pause: false }).catch(() => {});
  };
  useEffect(() => {
    if (local && toolbar && !ask && !agentOpen && !barRef.current?.contains(document.activeElement)) barRef.current?.querySelector("button")?.focus();
  }, [local, toolbar, ask, agentOpen]);
  // A reconnect must not bring the dialog back: it asked about the connection that ended.
  useEffect(() => {
    if (phase.kind !== "connected") setAgentOpen(false);
  }, [phase.kind]);
  /** What the host said is missing (a Mac without Screen Recording / Accessibility). */
  const [hostMissing, setHostMissing] = useState<string[]>([]);

  // ---------------------------------------------------------------- connection + events
  useEffect(() => {
    let alive = true;
    let watch = WATCH0;
    const pipe = new VideoPipeline(canvasRef.current!, {
      onFail: (codec, d) => {
        watch = watchNative(watch, performance.now());
        invoke("session_webcodecs_failed", { key, codec, display: d }).catch(() => {});
      },
      onNeedKey: (d) => invoke("session_refresh", { key, display: d }).catch(() => {}),
      onSize: (w, h) => setFrameSize({ w, h }),
      onRgbaDrawn: () => invoke("session_frame_drawn", { key }).catch(() => {}),
      onGlLost: () => setGlFailed(true),
    }, glRef.current.sharpen, glRef.current.useGl);
    if (glRef.current.useGl && !pipe.webgl) setGlFailed(true);
    pipeRef.current = pipe;
    invoke<string>("dev_video_stall").then((v) => (pipe.devStall = v ?? "")).catch(() => {});
    const sub = subscribe("session", (e) => {
      if (e.session && e.session !== key) return;
      const p = e.payload;
      switch (e.name) {
        case "msgbox":
          onMsgbox(p.type, p.title, p.text, p.retry);
          break;
        case "cancel_msgbox": {
          const n = hostNote(p.tag ?? "");
          if (!n) break;
          note(n, false);
          if (n !== "uac") break;
          // Yes to our request: admin access is reported within a few seconds; without it, it was No or closed.
          clearTimeout(uacTimer.current);
          uacTimer.current = window.setTimeout(() => {
            const m = uacOutcome(!!adminRef.current, elevRequested.current);
            elevRequested.current = false;
            if (m) toast.show(m);
          }, UAC_SETTLE_MS);
          break;
        }
        case "portable_service":
          if (p.running && adminRef.current === false) toast.show(ADMIN_ON);
          if (p.running) elevRequested.current = false;
          adminRef.current = !!p.running;
          setAdminOnState(!!p.running);
          break;
        case "peer_info": {
          setInfo(p);
          setControlOff(false); // new connection: the host resends it if control is off
          const lbl = p.hostname || formatId(peer);
          onLabel?.(lbl);
          if (activeRef.current) setWindowTitle(`${lbl} — RemotePilot`);
          invoke("session_apply_fluxrt", { key });
          // Restore per-device remembered streaming preferences if present.
          const pref = savedPrefs.current;
          if (pref.quality) invoke("session_quality", { key, quality: pref.quality }).catch(() => {});
          if (pref.fps) invoke("session_fps", { key, fps: pref.fps }).catch(() => {});
          if (pref.i444 != null) invoke("session_i444", { key, enable: pref.i444 }).catch(() => {});
          if (pref.codec) invoke("session_codec", { key, codec: pref.codec }).catch(() => {});
          if (p.displays?.length) {
            const i = Math.min(p.current_display ?? 0, p.displays.length - 1);
            setDisplayIdx(i);
            setDisplay(p.displays[i]);
            if (!origResRef.current && p.displays[i].width > 0 && p.displays[i].height > 0) {
              origResRef.current = { width: p.displays[i].width, height: p.displays[i].height };
            }
          }
          if (Array.isArray(p.resolutions) && p.resolutions.length > 0) {
            setResolutions(normalizeResolutions(p.resolutions));
          }
          pipe.connected();
          // Reconnected: same decoder and canvas; the new stream starts with a key frame.
          if (series.current) pipe.resync();
          series.current = null;
          everConnected.current = true;
          store(`connected-${key}`);
          typed.current = false;
          clearTimeout(pwTimer.current);
          setPhase({ kind: "connected" });
          // Policy "always": ask right away; the host user still has to allow it.
          if (recModeRef.current === "always" && recRef.current.state === "idle") startRecording();
          break;
        }
        case "job_done":
          if (p.id >= 5000) toast.show(t("拖放文件已发送到对方电脑", "Dropped file sent to remote PC"));
          break;
        case "job_error":
          if (p.id >= 5000) toast.show(t(`拖放传输失败：${p.err || "未知错误"}`, `Drop upload failed: ${p.err || "error"}`));
          break;
        case "record_status":
          if (p.start) {
            setRec({ state: "on", since: Date.now() });
            // A recording file has to start with a key frame.
            invoke("session_refresh", { key, display: displayIdxRef.current });
          } else recordingStopped();
          break;
        case "permission":
          if (p.name === "keyboard") setControlOff(!p.value);
          if (p.name !== "recording" || recRef.current.state !== "pending") break;
          // The host user answered our request (see cm_record_consent).
          if (p.value) invoke("session_record", { key, start: true });
          else {
            setRec({ state: "idle", since: 0 });
            toast.show("Recording declined by the other party");
          }
          break;
        case "display":
          setDisplay({ x: p.x ?? 0, y: p.y ?? 0, width: p.width, height: p.height });
          break;
        case "displays":
          setInfo((i) => (i ? { ...i, displays: p.displays } : i));
          break;
        case "switch_display":
          setDisplayIdx(p.display);
          setDisplay({ x: p.x, y: p.y, width: p.width, height: p.height });
          if (Array.isArray(p.resolutions) && p.resolutions.length > 0) {
            setResolutions(normalizeResolutions(p.resolutions));
          }
          pipeRef.current?.setDisplay(p.display);
          break;
        case "close_success":
          setPhase({ kind: "connected" });
          break;
        case "connection_type":
          setRoute(routeLabel(p.direct, p.stream_type));
          setSecured(p.secured);
          break;
        case "fingerprint":
          setFingerprint(p.fingerprint ?? "");
          break;
        case "quality":
          setQuality((q) => ({ ...q, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v != null)) }));
          break;
        case "cursor_data": {
          const css = `url(data:image/png;base64,${p.png}) ${p.hotx} ${p.hoty}, default`;
          cursors.current.set(p.id, css);
          setCursor(css);
          break;
        }
        case "cursor_id":
          setCursor(cursors.current.get(p.id) ?? "default");
          break;
        case "chat":
          setChat((c) => ({ ...c, unread: c.open ? 0 : c.unread + 1, msgs: [...c.msgs, { me: false, text: p.text }] }));
          break;
        // The system-key hook saw Ctrl+Alt+Home (it swallows the keys, so the page did not).
        case "local_escape":
          enterLocal();
          break;
      }
    });
    (async () => {
      const formats = await probeCodecs();
      limitMin.current = reconnectMinutes(await invoke<string>("session_policy_get", { id: "connect.reconnect-minutes" }).catch(() => ""));
      const mode = (await invoke<string>("session_policy_get", { id: "recording.mode" }).catch(() => "")) || "off";
      recModeRef.current = mode;
      setRecMode(mode);
      // Uploads left over from a closed window or an earlier run.
      if (mode !== "off") invoke("recording_finished").catch(() => {});
      await sub.ready;
      // StrictMode's discarded first run must not start (and consume the pending login of) a session.
      if (!alive) return;
      const ch = videoChannel((buf) => pipe.push(buf));
      await invoke("session_start", { key, peer, webcodecs: formats, video: ch });
      // The core keeps view-only per peer, saved. A view-only session that did not end cleanly
      // (app quit, crash) left it on, and every later normal session to that peer was silently
      // view-only: the host dropped all input (2026-11-08). Tether has no other switch for it, so
      // the session's mode always wins, both ways.
      const saved = await invoke<boolean>("session_get_toggle", { key, name: "view-only" }).catch(() => viewOnly);
      if (saved !== viewOnly) {
        await invoke("session_toggle", { key, name: "view-only" });
        restoreView.current = viewOnly;
      }
      if (!savedPrefs.current.quality) {
        setImageQuality((await invoke<string>("get_option", { key: "image-quality" }).catch(() => "")) || "best");
      }
    })().catch((e) => alive && setPhase({ kind: "error", title: "Could not start the session", text: errorText(e), retry: false }));
    const statsTimer = setInterval(() => {
      setVstats({ ...pipe.sample() });
      // Frames arrive but no picture is drawn (a silently failing decoder): heal (lib/video watchdog).
      const [w, act] = watchdog(watch, pipe.fed, pipe.drawn, performance.now(), phaseRef.current.kind === "connected" && !viewOnly);
      watch = w;
      if (act === "native") {
        console.warn(`[video] watchdog: ${pipe.fed} frames decoded, none drawn: native decoding`);
        toast.show("The picture stopped updating: switched to software decoding.");
        invoke("session_webcodecs_failed", { key, codec: pipe.lastCodec, display: pipe.display }).catch(() => {});
      } else if (act === "codec") {
        const codec = pipe.lastCodec === CODEC.vp9 ? "vp8" : "vp9";
        console.warn(`[video] watchdog: still no picture: asking the host for ${codec}`);
        toast.show(`Still no picture: asked the remote computer for ${codec.toUpperCase()} video.`);
        invoke("session_codec", { key, codec }).catch(() => {});
      }
    }, 1000);
    return () => {
      alive = false;
      sub.off();
      clearInterval(statsTimer);
      clearTimeout(retryTimer.current);
      clearTimeout(pwTimer.current);
      clearTimeout(uacTimer.current);
      if (recRef.current.state === "on") invoke("recording_finished").catch(() => {});
      pipe.close();
      // Same IPC order: the option is back to the user's choice before the session goes.
      if (restoreView.current) invoke("session_toggle", { key, name: "view-only" }).catch(() => {});
      restoreView.current = false;
      invoke("session_close", { key });
    };
  }, [key, peer]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sharpening: Off draws with the 2D canvas, Auto/Strong with WebGL; a switch remounts the canvas
  // (key below), whose new element the pipeline takes over with the current picture.
  useEffect(() => {
    const p = pipeRef.current;
    if (!p) return;
    p.setSharpen(sharpen);
    if (!p.attach(canvasRef.current!, useGl) && useGl) setGlFailed(true);
  }, [sharpen, useGl]);

  const onMsgbox = (type: string, title: string, text: string, retry: boolean) => {
    // Sent by a Mac host that lacks permissions (the session itself keeps running).
    if (type === "tether-mac-permission") {
      const missing = title.split(",");
      setHostMissing(missing);
      if (!missing.includes("screen-recording")) toast.show("The Mac ignores mouse and keyboard: Accessibility is not allowed for RemotePilot there (see the help in the window).");
      return;
    }
    if (type === "connecting" && series.current) return; // keep the reconnect overlay
    const n = hostNote(type);
    if (n) {
      if (n === "uac") clearTimeout(uacTimer.current);
      return note(n, true);
    }
    // Answers to "Request admin access" (the "Elevate successfully" box duplicates portable_service).
    if (type === "wait-uac") {
      elevRequested.current = true;
      return toast.show("Admin access requested: the person at the remote computer has to confirm the Windows prompt (UAC).");
    }
    if (type === "elevation-error") return toast.show(elevationError(text));
    if (type === "custom-nocancel-success") return;
    if (type === "input-password" || type === "re-input-password") {
      const show = () => {
        series.current = null;
        clearTimeout(retryTimer.current);
        setPhase({ kind: "password", wrong: type === "re-input-password" && typed.current, why: passwordWhy(text, everConnected.current) });
      };
      clearTimeout(pwTimer.current);
      // Reconnecting a session accepted by click: the host lets this client back in by itself.
      if (everConnected.current && type === "input-password" && !text) pwTimer.current = window.setTimeout(show, RESUME_GRACE_MS);
      else show();
      return;
    }
    // The host dropped a click or key aimed at its own Tether window (only its user may use it).
    if (type === "info" && title === "tether-own-window")
      return toast.show(
        t(
          "对方电脑上的 RemotePilot 窗口仅限对方本人操作（如需断开连接，请点击顶部工具栏最右侧的红色断开按钮）。",
          "The RemotePilot window on the remote computer can only be used by the person at that computer. Use the red Disconnect button on the top toolbar to end the session.",
        ),
        5000,
      );
    if (type === "connecting") return setPhase({ kind: "connecting", text: friendly(text) || "Connecting…" });
    if (type === "success" || type === "info" || type === "nocancel-info") return;
    if (text.toLowerCase().includes("waiting") || type.includes("wait")) return setPhase({ kind: "connecting", text: "Waiting for the person at the remote computer to click Accept…" });
    // Only a session that was working reconnects on its own; a first connect shows the error.
    if (everConnected.current) {
      const step = onFailure(series.current, classify({ type, title, text, retry }), Date.now(), limitMin.current);
      if (step.kind === "retry") {
        if (!series.current) {
          // The old connection's recorder is gone; a new one needs consent again.
          if (recRef.current.state === "on") recordingStopped();
          else setRec({ state: "idle", since: 0 });
        }
        series.current = step.series;
        clearTimeout(retryTimer.current);
        retryTimer.current = window.setTimeout(() => invoke("session_reconnect", { key, forceRelay: step.forceRelay }), step.delayMs);
        return setPhase({ kind: "reconnecting", attempt: step.series.attempt, text: friendly(text) });
      }
    }
    const gaveUp = series.current != null;
    series.current = null;
    setPhase({ kind: "error", title: title || "Connection failed", text: friendly(text), retry: retry || gaveUp });
  };

  const startRecording = () => {
    setRec({ state: "pending", since: 0 });
    invoke("session_record", { key, start: true }).catch((e) => {
      setRec({ state: "idle", since: 0 });
      toast.show(errorText(e));
    });
  };

  const recordingStopped = () => {
    if (recRef.current.state === "on") invoke("recording_finished").catch(() => {});
    setRec({ state: "idle", since: 0 });
  };

  const toggleRecording = () => {
    if (rec.state === "idle") return startRecording();
    // Stopping (or withdrawing a pending request) is always allowed.
    act(invoke("session_record", { key, start: false }));
    if (rec.state === "pending") setRec({ state: "idle", since: 0 });
  };

  // ---------------------------------------------------------------- input
  const toRemote = useCallback((e: { clientX: number; clientY: number }) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    const d = displayRef.current;
    const x = d.x + ((e.clientX - r.left) / r.width) * d.width;
    const y = d.y + ((e.clientY - r.top) / r.height) * d.height;
    return { x: Math.round(x), y: Math.round(y) };
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || phase.kind !== "connected") return;
    let pending: PointerEvent | null = null;
    let moveTimer = 0;
    let lastMoveAt = 0;
    const heldButtons = new Set<number>();
    let wheelAcc = { x: 0, y: 0 };
    const mods = (e: MouseEvent | KeyboardEvent) => ({ alt: e.altKey, ctrl: e.ctrlKey, shift: e.shiftKey, command: e.metaKey });
    const send = (mask: number, e: MouseEvent, xy = toRemote(e)) => !viewOnly && invoke("session_mouse", { key, mask, ...xy, ...mods(e) });

    // Low-latency mouse coalescing (leading-edge immediate send + 8 ms cap ≈ 125 Hz) so dragging
    // and cursor movement never wait a full 16.7 ms display frame; button events go out immediately.
    const flush = () => {
      if (moveTimer) {
        clearTimeout(moveTimer);
        moveTimer = 0;
      }
      if (pending) {
        lastMoveAt = performance.now();
        send(MOUSE.MOVE, pending);
        pending = null;
      }
    };
    const move = (e: PointerEvent) => {
      const now = performance.now();
      const dt = now - lastMoveAt;
      if (!moveTimer && dt >= 8) {
        lastMoveAt = now;
        send(MOUSE.MOVE, e);
        return;
      }
      pending = e;
      if (!moveTimer) moveTimer = window.setTimeout(flush, Math.max(1, 8 - dt));
    };
    // A press or release goes out after the last position, never before it.
    const flushNow = () => {
      flush();
    };
    const releaseHeld = (e?: PointerEvent) => {
      if (!heldButtons.size) return;
      const xy = e ? toRemote(e) : { x: 0, y: 0 };
      for (const btn of Array.from(heldButtons)) {
        heldButtons.delete(btn);
        if (!viewOnly) invoke("session_mouse", { key, mask: mouseMask(MOUSE.UP, btn), ...xy, alt: false, ctrl: false, shift: false, command: false });
      }
    };
    const down = (e: PointerEvent) => {
      flushNow();
      try {
        c.setPointerCapture(e.pointerId);
      } catch {}
      c.focus();
      // A click into the picture always gives the session the keyboard (ends a local escape).
      localKeys.current.clear();
      setLocal(false);
      invoke("session_keyboard", { key, pause: false }).catch(() => {});
      heldButtons.add(e.button);
      send(mouseMask(MOUSE.DOWN, e.button), e);
    };
    const up = (e: PointerEvent) => {
      flushNow();
      heldButtons.delete(e.button);
      try {
        if (c.hasPointerCapture(e.pointerId)) c.releasePointerCapture(e.pointerId);
      } catch {}
      send(mouseMask(MOUSE.UP, e.button), e);
    };
    const cancel = (e: PointerEvent) => {
      flushNow();
      releaseHeld(e);
    };
    const onBlur = () => {
      flushNow();
      releaseHeld();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = wheelSteps(e, wheelAcc);
      wheelAcc = s.acc;
      if ((s.x || s.y) && !viewOnly) invoke("session_mouse", { key, mask: MOUSE.WHEEL, x: s.x, y: s.y, ...mods(e) });
    };
    const ctx = (e: MouseEvent) => e.preventDefault();
    const key_ = (down: boolean) => (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      const chord = !local && down && e.code === "Home" && e.ctrlKey && e.altKey;
      const remote = remoteKey(localKeys.current, local || chord, e.code, down);
      if (local && down && e.key === "Escape") {
        // Escape closes what is open (confirmation, menu) first, then returns the keyboard.
        e.preventDefault();
        const menu = barRef.current?.querySelector<HTMLElement>('[aria-expanded="true"]');
        if (ask) setAsk(null);
        else if (agentOpen) setAgentOpen(false);
        else if (menu) (menu.click(), menu.focus());
        else leaveLocal(e.code);
        return;
      }
      // Local: the browser handles the key; only the release of a key held from before goes out.
      if (local && !remote) return;
      if (!local && chat.open && (e.target as HTMLElement)?.tagName === "INPUT") return;
      e.preventDefault();
      if (chord) return enterLocal();
      if (remote && !viewOnly) invoke("session_key", { key, code: e.code, down, lockModes: lockModes(e), character: e.key.length === 1 ? e.key : "" });
    };
    const kd = key_(true);
    const ku = key_(false);
    // Text fields (chat) get the keys: the system-key hook pauses and held keys are released.
    const isText = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;
    const fin = (e: FocusEvent) => {
      if (isText(e.target)) invoke("session_keyboard", { key, pause: true }).catch(() => {});
    };
    const fout = (e: FocusEvent) => {
      if (!local && isText(e.target) && !isText(e.relatedTarget)) invoke("session_keyboard", { key, pause: false }).catch(() => {});
    };
    document.addEventListener("focusin", fin);
    document.addEventListener("focusout", fout);
    c.addEventListener("pointermove", move);
    c.addEventListener("pointerdown", down);
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", cancel);
    c.addEventListener("wheel", wheel, { passive: false });
    c.addEventListener("contextmenu", ctx);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    window.addEventListener("blur", onBlur);
    return () => {
      if (moveTimer) clearTimeout(moveTimer);
      releaseHeld();
      c.removeEventListener("pointermove", move);
      c.removeEventListener("pointerdown", down);
      c.removeEventListener("pointerup", up);
      c.removeEventListener("pointercancel", cancel);
      c.removeEventListener("wheel", wheel);
      c.removeEventListener("contextmenu", ctx);
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("focusin", fin);
      document.removeEventListener("focusout", fout);
    };
  }, [phase.kind, key, toRemote, chat.open, useGl, viewOnly, local, ask, agentOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard settings; asked again once the peer's platform is known (PC/Mac mapping).
  useEffect(() => {
    if (phase.kind !== "connected") return;
    invoke<KbdSettings>("session_keyboard", { key }).then(setKbd).catch(() => {});
  }, [phase.kind, key, info?.platform]);
  const setKeyboard = (v: Partial<Record<"shortcuts" | "systemKeys" | "altTabRemote", boolean>>) =>
    act(invoke<KbdSettings>("session_keyboard", { key, ...v }).then(setKbd));

  // Auto-hide the toolbar unless pinned. Only the small handle at the top centre brings it back
  // (hover ~300 ms or click): the top edge belongs to the remote picture (title bars, tabs).
  const reveal = useRef(() => {});
  useEffect(() => {
    if (pinned || local || phase.kind !== "connected") return setToolbar(true);
    const hide = () => {
      t = 0;
      setToolbar(false);
    };
    let t = window.setTimeout(hide, 2200);
    reveal.current = () => {
      setToolbar(true);
      clearTimeout(t);
      t = window.setTimeout(hide, 2200); // time to reach the bar
    };
    const m = (e: MouseEvent) => {
      // Over the bar or one of its open menus it stays up (a menu must not vanish under the
      // pointer); once the pointer has left it, it hides shortly after.
      if (barRef.current?.contains(e.target as Node)) {
        clearTimeout(t);
        t = -1;
      } else if (t === -1) t = window.setTimeout(hide, 800);
    };
    window.addEventListener("mousemove", m);
    return () => {
      clearTimeout(t);
      reveal.current = () => {};
      window.removeEventListener("mousemove", m);
    };
  }, [pinned, local, phase.kind]);
  const hoverTimer = useRef(0);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const toggleFullscreen = () =>
    act(
      (async () => {
        if (!inTauri) {
          // Browser (mock): the page's own full screen.
          const f = !document.fullscreenElement;
          await (f ? document.documentElement.requestFullscreen() : document.exitFullscreen());
          return setFullscreen(f);
        }
        const w = (await import("@tauri-apps/api/window")).getCurrentWindow();
        const f = !(await w.isFullscreen());
        await w.setFullscreen(f);
        setFullscreen(f);
      })(),
    );

  // Leave full screen first: a window minimized from full screen does not restore cleanly (and
  // macOS cannot minimize one at all). It goes back to full screen when it is restored.
  const refullscreen = useRef(false);
  const minimize = () =>
    act(
      (async () => {
        if (!inTauri) return; // a browser tab cannot be minimized
        const w = (await import("@tauri-apps/api/window")).getCurrentWindow();
        if (await w.isFullscreen()) {
          await w.setFullscreen(false);
          setFullscreen(false);
          refullscreen.current = true;
        }
        await w.minimize();
      })(),
    );
  // Restored (taskbar, Dock or unminimize) = focused again and no longer minimized.
  useEffect(() => {
    let off = () => {};
    let gone = false;
    import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => {
        const w = getCurrentWindow();
        return w.onFocusChanged(async ({ payload }) => {
          if (!payload || !refullscreen.current || (await w.isMinimized())) return;
          refullscreen.current = false;
          await w.setFullscreen(true);
          setFullscreen(true);
        });
      })
      .then((u) => (gone ? u() : (off = u)))
      .catch(() => {}); // outside Tauri
    return () => {
      gone = true;
      off();
    };
  }, []);

  const switchDisplay = (i: number) => {
    act(invoke("session_switch_display", { key, display: i }));
    pipeRef.current?.setDisplay(i);
    setDisplayIdx(i);
    if (info?.displays[i]) setDisplay(info.displays[i]);
  };

  // Direct drag-and-drop file upload onto the remote desktop window (ToDesk-style).
  useEffect(() => {
    if (!inTauri || !active || phase.kind !== "connected" || viewOnly) return;
    let off = () => {};
    let gone = false;
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((ev) => {
          const kind = ev.payload.type;
          if (kind === "enter" || kind === "over") {
            setDropHover(true);
          } else if (kind === "leave") {
            setDropHover(false);
          } else if (kind === "drop") {
            setDropHover(false);
            const paths = ev.payload.paths ?? [];
            if (!paths.length) return;
            const isWin = (info?.platform ?? "").toLowerCase().startsWith("windows");
            const user = info?.username || "";
            const targetDir = isWin && user ? `C:\\Users\\${user}\\Desktop` : "";
            for (const p of paths) {
              const base = p.split(/[\\/]/).pop() || "file";
              const to = targetDir ? `${targetDir}\\${base}` : base;
              const id = ++dropJobId.current;
              invoke("fs_transfer", { key, id, path: p, to, fileNum: 0, hidden: false, isRemote: false }).catch((err) => {
                toast.show(errorText(err));
              });
            }
            toast.show(
              t(
                `正在直接发送 ${paths.length} 个文件到对方桌面…`,
                `Uploading ${paths.length} dropped file(s) to remote desktop…`,
              ),
            );
          }
        }),
      )
      .then((u) => (gone ? u() : (off = u)))
      .catch(() => {});
    return () => {
      gone = true;
      setDropHover(false);
      off();
    };
  }, [active, phase.kind, viewOnly, key, info?.platform, info?.username]); // eslint-disable-line react-hooks/exhaustive-deps

  const setQ = (v: string) => {
    setImageQuality(v);
    savePeerPrefs(peer, { quality: v as "best" | "balanced" | "low" });
    act(invoke("session_quality", { key, quality: v }));
  };

  const cycleQuality = () => {
    const order = ["best", "balanced", "low"] as const;
    const next = order[(order.indexOf(imageQuality as "best" | "balanced" | "low") + 1) % order.length];
    setQ(next);
    toast.show(
      t(
        `已切换画质：${next === "best" ? "超清文字" : next === "balanced" ? "均衡模式" : "流畅优先"}`,
        `Quality: ${next}`,
      ),
    );
  };

  const toggleI444 = (on: boolean) => {
    setI444(on);
    savePeerPrefs(peer, { i444: on });
    invoke("session_i444", { key, enable: on }).then(
      () =>
        toast.show(
          on
            ? t("已开启 4:4:4 真彩清晰文字（自动切换 VP9 4:4:4 全色度编码）", "True-color 4:4:4 enabled (VP9 4:4:4)")
            : t("已关闭 4:4:4（恢复 GPU 硬编 + 静止无损 RGB 文字精修）", "4:4:4 disabled (GPU H.265 + lossless still text)"),
        ),
      () => {},
    );
  };

  const togglePrivacy = () => {
    const next = !privacyOn;
    act(
      invoke("session_privacy_mode", { key, enable: next }).then(() => {
        setPrivacyOn(next);
        toast.show(next ? t("已开启隐私屏（对方屏幕黑屏防偷窥）", "Privacy screen enabled") : t("已关闭隐私屏，对方屏幕恢复显示", "Privacy screen disabled"));
      }),
    );
  };

  const toggleBlockInput = () => {
    const next = !blockInputOn;
    act(
      invoke("session_block_input", { key, block: next }).then(() => {
        setBlockInputOn(next);
        toast.show(next ? t("已锁定对方本地键鼠输入", "Remote input locked") : t("已恢复对方本地键鼠输入", "Remote input unlocked"));
      }),
    );
  };

  const toggleVdd = () => {
    const next = !vddOn;
    act(
      invoke("session_virtual_display", { key, index: 0, enable: next }).then(() => {
        setVddOn(next);
        toast.show(next ? t("已请求开启远程虚拟显示器", "Virtual display requested") : t("已请求关闭远程虚拟显示器", "Virtual display disabled"));
      }),
    );
  };

  const sendShortcut = (action: string, label: string) => {
    act(
      invoke("session_shortcut", { key, action }).then(() => {
        toast.show(t(`已发送快捷操作：${label}`, `Sent shortcut: ${label}`));
      }),
    );
  };

  const name = info?.hostname || formatId(peer);
  const connected = phase.kind === "connected";
  const agentAllowed = usePerms((p) => p.agent);
  useEffect(() => {
    if (connected) void loadPerms();
  }, [connected]);
  const delay = quality.delay;
  const latencyColor = delay == null ? "bg-muted" : delay < 40 ? "bg-ok" : delay < 120 ? "bg-warn" : "bg-danger";

  const changeResolution = (w: number, h: number) => {
    savePeerPrefs(peer, { resolution: { width: w, height: h } });
    act(
      invoke("session_change_resolution", { key, display: displayIdxRef.current, width: w, height: h }).then(() => {
        toast.show(t(`已请求切换远程分辨率为 ${w}×${h}`, `Requested remote resolution ${w}×${h}`));
      }),
    );
  };

  const matchLocalWindowResolution = () => {
    const dpr = typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const targetW = Math.round((stage.w || window.innerWidth) * dpr);
    const targetH = Math.round((stage.h || window.innerHeight) * dpr);
    // Pick the best supported resolution <= target (or closest overall) for crisp 1:1 pixel mapping.
    const candidates = resolutions.length ? resolutions : FALLBACK_RESOLUTIONS;
    let best = candidates[0];
    let bestScore = Infinity;
    for (const r of candidates) {
      const fits = r.width <= targetW + 32 && r.height <= targetH + 32;
      const dist = Math.abs(r.width - targetW) + Math.abs(r.height - targetH);
      const score = fits ? dist : dist + 10000;
      if (score < bestScore) {
        bestScore = score;
        best = r;
      }
    }
    changeResolution(best.width, best.height);
  };

  const toggleMaximize = () =>
    act(
      (async () => {
        if (!inTauri) return;
        const w = (await import("@tauri-apps/api/window")).getCurrentWindow();
        await w.toggleMaximize();
      })(),
    );

  return (
    // "dark": the session surface uses the dark palette whatever the app's theme (DESIGN.md).
    <div className="dark relative flex h-full flex-col bg-black text-white">
      {/* Always-visible slim window bar + ToDesk-style quick feature bar above the remote canvas (never hidden, never covers remote window controls) */}
      {!fullscreen && connected && !!frameSize.w && (
        <div className="relative z-20 shrink-0 select-none bg-[#14161a] text-white/85">
          {/* Row 1: Title, live status, New Tab, and Window Controls */}
          <div
            className="flex h-8 items-center border-b border-white/10 pl-2.5 pr-1"
            onMouseDown={(e) => {
              if (e.button === 0 && inTauri && !(e.target as HTMLElement).closest("button")) {
                e.preventDefault();
                void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
              }
            }}
            onDoubleClick={(e) => {
              if (inTauri && !(e.target as HTMLElement).closest("button")) {
                toggleMaximize();
              }
            }}
          >
            <div className="pointer-events-none flex min-w-0 items-center gap-2">
              <Logo size={16} />
              <span className={`h-2 w-2 shrink-0 rounded-full ${latencyColor}`} />
              <span className="max-w-[180px] truncate text-footnote font-medium text-white/90" title={name}>
                {name}
              </span>
              {route && <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/70">{route}</span>}
              {vstats && vstats.fps > 0 && <span className="font-mono text-[11px] text-white/70">{vstats.fps} fps</span>}
              {delay != null && <span className="font-mono text-[11px] text-white/60">{delay} ms</span>}
              {secured && (
                <span title={fingerprint ? `端到端加密 · 指纹 ${fingerprint}` : "端到端加密"} className="text-ok/90">
                  <ShieldCheck size={13} />
                </span>
              )}
            </div>
            {onNewTab && (
              <button
                type="button"
                onClick={onNewTab}
                title={t("在当前窗口新建远程标签页（同时控制多台电脑）", "Open another PC in a new tab")}
                className="no-drag ml-2 flex h-5 items-center gap-1 rounded-md bg-white/8 px-2 text-[11px] text-white/80 transition hover:bg-accent hover:text-white"
              >
                <Plus size={12} />
                <span>{t("新标签", "New tab")}</span>
              </button>
            )}
            <div className="flex-1" />
            <div className="no-drag flex items-center gap-0.5">
              <button
                type="button"
                aria-label={compactBar ? t("展开快捷功能栏", "Show quick bar") : t("收起快捷功能栏（更大画面）", "Collapse quick bar for larger screen")}
                title={compactBar ? t("展开第二行快捷功能栏", "Expand quick feature bar") : t("收起第二行快捷栏，让远程画面更大更接近 1:1", "Collapse quick bar for larger canvas")}
                onClick={() => setCompactBar((v) => !v)}
                className="flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] text-white/65 transition hover:bg-white/10 hover:text-white"
              >
                <ChevronDown size={13} className={`transition-transform ${compactBar ? "" : "rotate-180"}`} />
                <span className="max-[900px]:hidden">{compactBar ? t("展开栏", "Bar") : t("收起栏", "Compact")}</span>
              </button>
              <button
                type="button"
                aria-label={t("全屏显示（1:1 最清晰）", "Full screen (1:1 sharpest)")}
                title={t("全屏显示（隐藏顶部栏，实现 1:1 原生像素最清晰字体）", "Full screen (true 1:1 native pixel sharpness)")}
                onClick={toggleFullscreen}
                className="grid h-7 w-8 place-items-center rounded-md text-white/75 transition hover:bg-white/10 hover:text-white"
              >
                <Maximize size={13} />
              </button>
              <button
                type="button"
                aria-label={t("最小化", "Minimize")}
                title={t("最小化", "Minimize")}
                onClick={minimize}
                className="grid h-7 w-8 place-items-center rounded-md text-white/75 transition hover:bg-white/10 hover:text-white"
              >
                <Minus size={14} />
              </button>
              <button
                type="button"
                aria-label={t("最大化 / 还原", "Maximize / Restore")}
                title={t("最大化 / 还原", "Maximize / Restore")}
                onClick={toggleMaximize}
                className="grid h-7 w-8 place-items-center rounded-md text-white/75 transition hover:bg-white/10 hover:text-white"
              >
                <Square size={12} />
              </button>
              <button
                type="button"
                aria-label={t("关闭会话", "Close session")}
                title={t("断开并关闭窗口", "Disconnect and close")}
                onClick={() => (onCloseSelf ? onCloseSelf() : act(closeWindow()))}
                className="grid h-7 w-9 place-items-center rounded-md text-white/80 transition hover:bg-danger hover:text-white"
              >
                <X size={15} />
              </button>
            </div>
          </div>

          {/* Row 2: Always-visible Quick Feature Bar (collapsible for more vertical pixels) */}
          {!compactBar && <div className="no-drag flex min-h-8 flex-wrap items-center gap-1 border-b border-white/10 bg-[#191c22] px-2 py-1 text-[11px]">
            {(info?.platform ?? "").toLowerCase().startsWith("windows") && (
              <>
                <button
                  type="button"
                  onClick={togglePrivacy}
                  title={t("开启/关闭对方显示器隐私黑屏（防偷窥）", "Toggle remote privacy black screen")}
                  className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-2 transition ${
                    privacyOn ? "bg-warn/25 font-medium text-warn" : "text-white/75 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <EyeOff size={12} />
                  <span>{privacyOn ? t("隐私黑屏中", "Privacy ON") : t("隐私屏", "Privacy")}</span>
                </button>
                <button
                  type="button"
                  onClick={toggleBlockInput}
                  title={t("锁定/解锁对方本地鼠标和键盘", "Lock/unlock remote physical mouse & keyboard")}
                  className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-2 transition ${
                    blockInputOn ? "bg-danger/25 font-medium text-danger" : "text-white/75 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <Lock size={12} />
                  <span>{blockInputOn ? t("已锁键鼠", "Locked") : t("锁键鼠", "Lock input")}</span>
                </button>
                <button
                  type="button"
                  onClick={toggleVdd}
                  title={t("开启/关闭虚拟显示器（无显示器或合盖笔记本可用）", "Toggle virtual display (VDD)")}
                  className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-2 transition ${
                    vddOn ? "bg-accent/25 font-medium text-white" : "text-white/75 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <Monitor size={12} />
                  <span>{vddOn ? t("虚拟屏已开", "VDD ON") : t("虚拟屏", "Virtual display")}</span>
                </button>
                <div className="mx-0.5 h-3.5 w-px shrink-0 bg-white/12" />
                <button
                  type="button"
                  onClick={() => sendShortcut("task-manager", t("任务管理器", "Task Manager"))}
                  title={t("一键打开对方任务管理器 (Ctrl+Shift+Esc)", "Open remote Task Manager")}
                  className="flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-white/75 transition hover:bg-white/10 hover:text-white"
                >
                  <span>{t("任务管理器", "Task Mgr")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => sendShortcut("show-desktop", t("显示桌面", "Show Desktop"))}
                  title={t("一键显示对方桌面 (Win+D)", "Show remote desktop (Win+D)")}
                  className="flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-white/75 transition hover:bg-white/10 hover:text-white"
                >
                  <span>{t("显示桌面", "Desktop")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => sendShortcut("explorer", t("资源管理器", "Explorer"))}
                  title={t("一键打开对方文件资源管理器 (Win+E)", "Open remote Explorer (Win+E)")}
                  className="flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-white/75 transition hover:bg-white/10 hover:text-white"
                >
                  <span>{t("资源管理器", "Explorer")}</span>
                </button>
                <div className="mx-0.5 h-3.5 w-px shrink-0 bg-white/12" />
              </>
            )}
            <button
              type="button"
              onClick={cycleQuality}
              title={t("点击快速切换画质（超清 / 均衡 / 流畅）", "Click to cycle image quality")}
              className="flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-white/80 transition hover:bg-white/10 hover:text-white"
            >
              <Gauge size={12} />
              <span>{imageQuality === "best" ? t("超清", "Sharp") : imageQuality === "balanced" ? t("均衡", "Balanced") : t("流畅", "Fast")}</span>
            </button>
            <button
              type="button"
              onClick={() => toggleI444(!i444)}
              title={t("开启/关闭 4:4:4 全色度真彩模式（静止文字已自动无损 RGB 精修；开 4:4:4 连拖动也不偏色）", "Toggle true-color 4:4:4 chroma mode")}
              className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-2 font-mono transition ${
                i444 ? "bg-accent/30 font-semibold text-white" : "text-white/75 hover:bg-white/10 hover:text-white"
              }`}
            >
              <span>4:4:4</span>
            </button>
            <ResolutionMenu
              current={{ width: frameSize.w || display.width, height: frameSize.h || display.height }}
              original={origResRef.current}
              resolutions={resolutions}
              onSelect={changeResolution}
              onMatchLocal={matchLocalWindowResolution}
            />
            <button
              type="button"
              onClick={() => setFit(fit === "fit" ? "original" : "fit")}
              title={fit === "fit" ? t("切换到 1:1 原始像素（零缩放损失，字体最锐利）", "Switch to 1:1 native pixels (sharpest text)") : t("切换回适应窗口显示", "Switch back to fit window")}
              className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-2 transition ${
                fit === "original" ? "bg-ok/25 font-medium text-ok" : "text-white/75 hover:bg-white/10 hover:text-white"
              }`}
            >
              {fit === "original" ? <Expand size={12} /> : <Scan size={12} />}
              <span>{fit === "original" ? t("1:1 原始", "1:1") : t("适应", "Fit")}</span>
            </button>
            <button
              type="button"
              onClick={() => act(api.openSession(peer, "file-transfer", key))}
              title={t("打开文件传输窗口（也可直接把本机文件拖到下方远程画面里上传！）", "Open File Transfer (or drag & drop files directly onto the screen)")}
              className="flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-white/75 transition hover:bg-white/10 hover:text-white"
            >
              <FolderSync size={12} />
              <span>{t("传文件(可拖放)", "Files (Drop)")}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowStats((s) => !s)}
              title={t("显示/隐藏实时性能监控浮窗", "Toggle performance HUD")}
              className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-2 transition ${
                showStats ? "bg-white/15 text-white" : "text-white/75 hover:bg-white/10 hover:text-white"
              }`}
            >
              <Activity size={12} />
              <span>{t("性能", "Stats")}</span>
            </button>
            <div className="flex-1" />
            <button
              type="button"
              onClick={() => {
                if (toolbar) {
                  setPinned(false);
                  setToolbar(false);
                } else {
                  setPinned(true);
                  setToolbar(true);
                }
              }}
              title={toolbar ? t("收起高级工具栏（4:4:4 / 帧率 / 编码 / 锐化 / 录屏 / 聊天）", "Hide advanced toolbar") : t("展开高级工具栏（4:4:4 / 帧率 / 编码 / 锐化 / 录屏 / 聊天）", "Show advanced toolbar")}
              className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-2 transition ${
                toolbar ? "bg-accent/25 text-white" : "text-white/75 hover:bg-white/10 hover:text-white"
              }`}
            >
              <SlidersHorizontal size={12} />
              <span>{t("更多工具", "More")}</span>
            </button>
          </div>}
        </div>
      )}

      {/* Fullscreen always-visible compact corner controls (Exit fullscreen / Minimize / Close) */}
      {fullscreen && connected && !!frameSize.w && (
        <div className="no-drag absolute right-2 top-2 z-30 flex items-center gap-0.5 rounded-full border border-white/15 bg-black/65 p-1 backdrop-blur shadow-float">
          <button
            type="button"
            aria-label={t("退出全屏", "Exit full screen")}
            title={t("退出全屏", "Exit full screen")}
            onClick={toggleFullscreen}
            className="grid h-7 w-7 place-items-center rounded-full text-white/80 transition hover:bg-white/15 hover:text-white"
          >
            <Minimize size={14} />
          </button>
          <button
            type="button"
            aria-label={t("最小化", "Minimize")}
            title={t("最小化", "Minimize")}
            onClick={minimize}
            className="grid h-7 w-7 place-items-center rounded-full text-white/80 transition hover:bg-white/15 hover:text-white"
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            aria-label={t("关闭会话", "Close session")}
            title={t("断开并关闭窗口", "Disconnect and close")}
            onClick={() => act(closeWindow())}
            className="grid h-7 w-7 place-items-center rounded-full bg-danger/85 text-white transition hover:bg-danger"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* stage — clicking the black letterbox margin outside the canvas drags the window */}
      <div
        ref={stageRef}
        onMouseDown={(e) => {
          if (!fullscreen && e.button === 0 && e.target === e.currentTarget && inTauri) {
            e.preventDefault();
            void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
          }
        }}
        onDoubleClick={(e) => {
          if (!fullscreen && e.target === e.currentTarget && inTauri) {
            void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize()).catch(() => {});
          }
        }}
        className={`relative min-h-0 flex-1 ${!fullscreen ? "cursor-move" : ""} ${fit === "original" ? "overflow-auto" : "overflow-hidden"} grid place-items-center`}
      >
        <canvas
          key={useGl ? "gl" : "2d"}
          ref={canvasRef}
          tabIndex={0}
          style={{
            cursor,
            ...(fit === "fit"
              ? fitSize(frameSize, stage)
              : { width: frameSize.w / devicePixelRatio, height: frameSize.h / devicePixelRatio }),
            opacity: connected && frameSize.w ? 1 : phase.kind === "reconnecting" ? 0.35 : 0,
          }}
          className="block outline-none transition-opacity duration-300"
        />
        {phase.kind === "reconnecting" ? (
          <ReconnectOverlay attempt={phase.attempt} text={phase.text} />
        ) : phase.kind !== "connected" || !frameSize.w ? (
          <Overlay phase={phase} name={name} peer={peer} sessionKey={key} hostMissing={hostMissing} onLogin={() => (typed.current = true)} />
        ) : null}
        {rec.state === "on" && connected && <RecPill since={rec.since} />}
        {connected && (controlOff || notes.length > 0) && (
          <div className="pointer-events-none absolute top-16 left-1/2 z-10 flex w-max max-w-[min(640px,calc(100%-32px))] -translate-x-1/2 flex-col items-center gap-2">
            {[...(controlOff ? ["View only: the person at the remote computer has turned off control of mouse and keyboard."] : []), ...notes.map((n) => NOTE_TEXT[n])].map((t) => (
              <div key={t} role="status" data-testid="host-note" className="rounded-2xl border border-white/10 bg-black/75 px-4 py-2 text-center text-footnote text-white/85 backdrop-blur">
                {t}
              </div>
            ))}
          </div>
        )}
        {dropHover && connected && !viewOnly && (
          <div className="pointer-events-none absolute inset-4 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-accent bg-black/65 backdrop-blur-sm">
            <div className="flex flex-col items-center gap-2 text-center">
              <Upload size={28} className="text-accent" />
              <div className="text-callout font-semibold text-white">{t("松开鼠标，直接发送文件到对方桌面", "Drop files to send directly to remote desktop")}</div>
            </div>
          </div>
        )}
        {toast.node}
        <RecordingSaved />
      </div>

      {/* frameless window edge & corner resize handles + top move strip */}
      {!fullscreen && inTauri && <WindowHandles />}

      {/* toolbar handle: the only place that reveals a hidden toolbar */}
      {connected && !!frameSize.w && !(toolbar || chat.unread > 0) && (
        <button
          aria-label="Show toolbar"
          title="Show toolbar"
          // A held button is a drag on the remote picture, not a request for the toolbar.
          onPointerMove={(e) => {
            if (!e.buttons && !hoverTimer.current) hoverTimer.current = window.setTimeout(() => {
                hoverTimer.current = 0;
                reveal.current();
              }, 300);
          }}
          onPointerLeave={() => {
            clearTimeout(hoverTimer.current);
            hoverTimer.current = 0;
          }}
          onClick={() => reveal.current()}
          onFocus={() => reveal.current()}
          className={`animate-fade absolute left-1/2 z-20 grid h-3.5 w-16 -translate-x-1/2 place-items-center rounded-b-lg border border-t-0 border-white/10 bg-black/45 text-white/60 backdrop-blur transition hover:h-5 hover:bg-black/70 hover:text-white ${fullscreen ? "top-0" : compactBar ? "top-8" : "top-16"}`}
        >
          <ChevronDown size={12} />
        </button>
      )}

      {/* floating toolbar */}
      <div
        className={`pointer-events-none absolute inset-x-0 z-20 flex justify-center transition duration-200 ${fullscreen ? "top-0" : compactBar ? "top-8" : "top-16"} ${
          (toolbar || chat.unread > 0) && connected && frameSize.w ? "translate-y-0 opacity-100" : "pointer-events-none invisible -translate-y-3 opacity-0"
        }`}
      >
        <div
          ref={barRef}
          role="toolbar"
          aria-label="Session (Ctrl+Alt+Home to use it with the keyboard)"
          data-testid="toolbar"
          className="pointer-events-auto mt-2 flex cursor-grab items-center gap-1 glass rounded-full border border-white/10 p-1 shadow-float active:cursor-grabbing"
          onMouseDown={(e) => {
            if (e.button === 0 && inTauri && !(e.target as HTMLElement).closest("button")) {
              e.preventDefault();
              void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
            }
          }}
          onDoubleClick={(e) => {
            if (inTauri && !(e.target as HTMLElement).closest("button")) {
              void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize()).catch(() => {});
            }
          }}
          // Local keyboard: arrows move along the toolbar and through an open menu.
          onKeyDown={(e) => {
            const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
            if (!d || !local) return;
            e.preventDefault();
            const bs = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
            bs[(bs.indexOf(document.activeElement as HTMLElement) + d + bs.length) % bs.length]?.focus();
          }}
        >
          <div
            className="flex cursor-grab select-none items-center gap-2 pl-2 pr-3 active:cursor-grabbing"
            title={t("按住此处拖动窗口，双击最大化/还原", "Drag here to move window, double-click to maximize")}
            onMouseDown={(e) => {
              if (e.button === 0 && inTauri) {
                e.preventDefault();
                void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
              }
            }}
            onDoubleClick={() => {
              if (inTauri) void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize()).catch(() => {});
            }}
          >
            <span className={`pointer-events-none h-2 w-2 rounded-full ${connected ? latencyColor : "bg-warn"}`} />
            {/* Narrow window: the name gives way so the toolbar fits (the window title has it too). */}
            <span className="pointer-events-none max-w-[180px] truncate text-caption font-normal max-[800px]:hidden" title={name}>
              {name}
            </span>
            {secured && (
              <span title={fingerprint ? `End-to-end encrypted\nPeer fingerprint: ${fingerprint}` : "End-to-end encrypted"} className="pointer-events-none text-white/70">
                <ShieldCheck size={14} />
              </span>
            )}
            {route && <span className="pointer-events-none rounded-[5px] bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/70">{route}</span>}
            {viewOnly && <span className="pointer-events-none rounded-[5px] bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/70">{t("仅查看", "View only")}</span>}
            {local && (
              <span role="status" data-testid="kbd-local" className="pointer-events-none whitespace-nowrap rounded-sm bg-accent px-1.5 py-0.5 text-footnote text-on-accent">
                {t("键盘已切至工具栏，按 Esc 返回远程", "Keyboard: this window, Esc to return")}
              </span>
            )}
          </div>
          <Sep />
          {info && info.displays.length > 1 && (
            <>
              <div className="no-drag flex items-center gap-0.5 rounded-full bg-white/8 px-1 py-0.5" role="group" aria-label={t("多显示器切换", "Switch display")}>
                <Monitor size={14} className="mx-1 text-white/60" />
                {info.displays.map((d, i) => (
                  <button
                    key={i}
                    type="button"
                    aria-label={t(`显示器 ${i + 1}`, `Display ${i + 1}`)}
                    title={t(`切换到显示器 ${i + 1}（${d.width}×${d.height}）`, `Display ${i + 1} (${d.width}×${d.height})`)}
                    onClick={() => switchDisplay(i)}
                    className={`no-drag flex h-7 items-center gap-1 rounded-full px-2.5 text-footnote font-semibold transition ${
                      i === displayIdx ? "bg-accent text-on-accent" : "text-white/75 hover:bg-white/12 hover:text-white"
                    }`}
                  >
                    <span>{t(`屏 ${i + 1}`, `${i + 1}`)}</span>
                  </button>
                ))}
              </div>
              <Sep />
            </>
          )}
          <TB label={fit === "fit" ? t("原始尺寸", "Original size") : t("适应窗口", "Fit to window")} onClick={() => setFit(fit === "fit" ? "original" : "fit")}>
            {fit === "fit" ? <Scan size={17} /> : <Expand size={17} />}
          </TB>
          <QualityMenu
            value={imageQuality}
            onChange={setQ}
            fps={fpsCap}
            onFps={(f) => {
              setFpsCap(f);
              savePeerPrefs(peer, { fps: f });
              invoke("session_fps", { key, fps: f }).then(
                () => toast.show(t(`帧率上限已调整为 ${f} FPS`, `Frame rate ceiling: ${f} FPS`)),
                () => {},
              );
            }}
            i444={i444}
            onI444={toggleI444}
            codec={codecPref}
            onCodec={(c) => {
              setCodecPref(c);
              savePeerPrefs(peer, { codec: c });
              invoke("session_codec", { key, codec: c }).then(
                () => toast.show(t(`已切换视频编码偏好：${c === "auto" ? "自动" : c.toUpperCase()}`, `Codec preference: ${c}`)),
                () => {},
              );
            }}
            sharpen={sharpen}
            onSharpen={(m) => {
              setSharpenState(m);
              savePeerPrefs(peer, { sharpen: m });
              saveSharpen(m);
            }}
          />
          <TB label={t("性能统计", "Statistics")} active={showStats} onClick={() => setShowStats(!showStats)}>
            <Activity size={17} />
          </TB>
          {health && (
            <TB label={`Health: ${HEALTH_LABEL[health.h.health]}`} active={health.open} onClick={() => setHealth({ ...health, open: !health.open })}>
              <HealthDot s={health.h.health} size={17} label="" />
            </TB>
          )}
          <Sep />
          {(chatOn || chat.msgs.length > 0) && (
            <TB label={chat.unread ? t(`聊天（${chat.unread} 条未读）`, `Chat (${chat.unread} unread)`) : t("聊天", "Chat")} active={chat.open} onClick={() => setChat((c) => ({ ...c, open: !c.open, unread: 0 }))}>
              <MessageSquare size={17} />
              {chat.unread > 0 && (
                <span data-testid="chat-unread" className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-footnote font-semibold leading-none text-on-accent">
                  {chat.unread}
                </span>
              )}
            </TB>
          )}
          <TB label={t("文件传输", "Transfer files")} onClick={() => act(api.openSession(peer, "file-transfer", key))}>
            <FolderSync size={17} />
          </TB>
          {recMode !== "off" && (
            <TB
              label={rec.state === "on" ? t("停止录屏", "Stop recording") : rec.state === "pending" ? t("等待对方同意录屏", "Waiting for the remote user to allow recording") : t("录制会话", "Record session")}
              active={rec.state !== "idle"}
              onClick={toggleRecording}
            >
              <Video size={17} className={rec.state === "on" ? "text-danger" : rec.state === "pending" ? "animate-pulse" : ""} />
            </TB>
          )}
          {kbd && <KeyboardMenu kbd={kbd} mac={/mac/i.test(info?.platform ?? "")} onChange={setKeyboard} onForceQuit={() => act(invoke("session_mac_force_quit", { key }))} />}
          <ActionsMenu
            windows={(info?.platform ?? "").toLowerCase().startsWith("windows")}
            service={!!info?.sas_enabled}
            adminOn={adminOn}
            privacyOn={privacyOn}
            blockInputOn={blockInputOn}
            vddOn={vddOn}
            onPrivacy={togglePrivacy}
            onBlockInput={toggleBlockInput}
            onVdd={toggleVdd}
            onShortcut={sendShortcut}
            onCad={() => act(invoke("session_ctrl_alt_del", { key }))}
            onElevate={() => act(invoke("session_elevate", { key }))}
            onAsk={(a) => (setAgentOpen(false), setAsk(a))}
            agent={agentMenu(viewOnly, controlOff, agentAllowed)}
            onAgent={() => (setAsk(null), setAgentOpen(true))}
          />
          <Sep />
          <TB label={fullscreen ? t("退出全屏", "Exit full screen") : t("全屏显示", "Full screen")} onClick={toggleFullscreen}>
            {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
          </TB>
          <TB label={t("最小化", "Minimize")} onClick={minimize}>
            <Minus size={17} />
          </TB>
          <TB label={pinned ? t("取消固定工具栏", "Unpin toolbar") : t("固定工具栏", "Pin toolbar")} onClick={() => setPinned(!pinned)}>
            {pinned ? <PinOff size={17} /> : <Pin size={17} />}
          </TB>
          <button
            aria-label={t("断开连接", "Disconnect")}
            title={t("断开连接", "Disconnect")}
            onClick={() => act(closeWindow())}
            className="no-drag ml-1 grid h-9 w-9 place-items-center rounded-full bg-danger text-white transition hover:brightness-110"
          >
            <Power size={16} />
          </button>
        </div>
      </div>

      {ask && connected && (
        <ConfirmAction
          what={ask}
          windows={(info?.platform ?? "").toLowerCase().startsWith("windows")}
          service={!!info?.sas_enabled}
          onCancel={() => setAsk(null)}
          onConfirm={() => {
            setAsk(null);
            act(invoke(ask === "lock" ? "session_lock_screen" : "session_restart_remote", { key }));
          }}
        />
      )}

      {agentOpen && connected && <AgentDialog sessionKey={key} onClose={() => setAgentOpen(false)} />}

      {showStats && connected && (
        <div className="animate-fade pointer-events-auto absolute bottom-3 left-3 z-10 min-w-[290px] rounded-xl border border-white/10 bg-black/75 px-3.5 py-2.5 font-mono text-footnote leading-[1.7] text-white/85 backdrop-blur">
          <div className="mb-1.5 flex items-center justify-between border-b border-white/10 pb-1 font-sans">
            <span className="text-caption font-semibold text-white">{t("实时性能监控", "Live Performance")}</span>
            <button
              className="rounded-md bg-white/10 px-2 py-0.5 text-footnote text-white/80 transition hover:bg-white/20 hover:text-white"
              onClick={() => {
                const snap = [
                  `RemotePilot 性能快照 (${new Date().toLocaleString()})`,
                  `帧率: ${vstats ? `${vstats.fps} 显示 / ${vstats.inFps} 接收` : "–"}`,
                  `网络延迟: ${delay != null ? `${delay} ms` : "–"}`,
                  `解码耗时: ${vstats ? `${vstats.decodeMs} ms` : "–"}`,
                  `渲染耗时: ${vstats ? `${vstats.renderMs} ms (锐化: ${vstats.sharpen})` : "–"}`,
                  `卡顿/丢帧: ${vstats ? `最大间隔 ${vstats.maxGapMs} ms · 关键帧请求 ${vstats.keyRequests} · 丢帧 ${vstats.dropped}` : "–"}`,
                  `视频编码: ${vstats?.codec || quality.codec || "–"} (偏好: ${codecPref} · 上限 ${fpsCap}Hz · 4:4:4 ${i444 ? "开" : "关"})`,
                  `目标码率: ${quality.target_bitrate ? `${(quality.target_bitrate / 1000).toFixed(1)} Mbps` : "–"}`,
                  `传输速率: ${quality.speed ?? "–"}`,
                  `分辨率: ${vstats?.width ? `${vstats.width}×${vstats.height} (编码 ${vstats.coded})` : "–"}`,
                  `无损文字精修: ${vstats ? (vstats.exactHeld > 0 ? `已覆盖 ${vstats.exactHeld}/${vstats.exactTotal} 块 (原图 RGB)` : "动态传输中") : "–"}`,
                  `像素映射: ${vstats ? (vstats.pixelExact ? "1:1 原生点对点" : `缩放 ${vstats.scalePct}%`) : "–"}`,
                  `连接链路: ${route ?? "–"}`,
                  `端到端加密: ${secured == null ? "–" : secured ? "已启用" : "未启用"}`,
                ].join("\n");
                navigator.clipboard.writeText(snap).then(() => toast.show(t("性能快照已复制到剪贴板", "Performance snapshot copied")), () => {});
              }}
            >
              {t("复制快照", "Copy")}
            </button>
          </div>
          <Stat k={t("帧率", "fps")} v={vstats ? `${vstats.fps} ${t("显示", "shown")} / ${vstats.inFps} ${t("接收", "recv")}` : "–"} />
          <Stat k={t("网络延迟", "latency")} v={delay != null ? `${delay} ms` : "–"} />
          <Stat k={t("解码耗时", "decode")} v={vstats ? `${vstats.decodeMs} ms` : "–"} />
          <Stat k={t("渲染耗时", "render")} v={vstats ? `${vstats.renderMs} ms · ${t("锐化", "sharpen")} ${vstats.sharpen}` : "–"} />
          <Stat k={t("卡顿/丢帧", "stall")} v={vstats ? `${vstats.maxGapMs} ms · ${vstats.keyRequests} ${t("关键帧", "key")} · ${vstats.dropped} ${t("丢帧", "drop")}` : "–"} />
          <Stat k={t("视频编码", "codec")} v={vstats?.codec || quality.codec || "–"} />
          <Stat k={t("目标码率", "bitrate")} v={quality.target_bitrate ? `${(quality.target_bitrate / 1000).toFixed(1)} Mbps` : "–"} />
          <Stat k={t("传输速率", "speed")} v={quality.speed ?? "–"} />
          <Stat k={t("画面尺寸", "frame")} v={vstats?.width ? `${vstats.width}×${vstats.height} (${vstats.coded})` : "–"} />
          <Stat
            k={t("无损文字", "lossless")}
            v={
              vstats
                ? vstats.exactHeld > 0
                  ? `${vstats.exactHeld}/${vstats.exactTotal} ${t("块 (原图 RGB)", "strips (RGB)")}`
                  : t("动态中（静止 0.35s 触发）", "waiting still")
                : "–"
            }
          />
          <Stat
            k={t("像素映射", "scaling")}
            v={
              vstats
                ? vstats.pixelExact
                  ? t("1:1 原生点对点", "1:1 pixel-exact")
                  : t(`缩放 ${vstats.scalePct}%（全屏/1:1 最清晰）`, `scaled ${vstats.scalePct}%`)
                : "–"
            }
          />
          <Stat
            k={t("连接链路", "route")}
            v={
              route === "Direct (LAN)"
                ? t("局域网直连 (LAN)", "Direct (LAN)")
                : route === "Direct (IPv6)"
                  ? t("IPv6 直连", "Direct (IPv6)")
                  : route === "P2P"
                    ? t("P2P 打洞直连", "P2P")
                    : route === "Relay (UDP)"
                      ? t("UDP 中继 (TURN)", "Relay (UDP)")
                      : route === "Relay"
                        ? t("WebSocket 中继", "Relay")
                        : (route ?? "–")
            }
          />
          <Stat k={t("加密状态", "encryption")} v={secured == null ? "–" : secured ? t("端到端加密", "end-to-end") : t("未加密", "NONE")} />
          {fingerprint && <Stat k={t("设备指纹", "fingerprint")} v={fingerprint.slice(0, 23)} />}
        </div>
      )}

      {health?.open && <HealthPanel h={health.h} shifted={chat.open} onClose={() => setHealth({ ...health, open: false })} />}

      {chat.open && (
        <ChatPanel
          msgs={chat.msgs}
          onClose={() => setChat((c) => ({ ...c, open: false }))}
          onSend={(text) =>
            // Listed only once it was sent (too long, or chat turned off by the organisation).
            invoke("session_chat", { key, text }).then(
              () => (setChat((c) => ({ ...c, msgs: [...c.msgs, { me: true, text }] })), true),
              (e) => (toast.show(errorText(e)), false),
            )
          }
        />
      )}
    </div>
  );
}

async function setWindowTitle(t: string) {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTitle(t);
  } catch {
    /* not in tauri */
  }
}

type ResizeDir = "East" | "North" | "NorthEast" | "NorthWest" | "South" | "SouthEast" | "SouthWest" | "West";

/** Invisible edge/corner handles so the frameless Windows session window shows native resize cursors and drags smoothly from every border. */
function WindowHandles() {
  const startResize = (dir: ResizeDir) => (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startResizeDragging(dir)).catch(() => {});
  };
  const startMove = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
  };
  const toggleMax = (e: React.MouseEvent) => {
    e.stopPropagation();
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize()).catch(() => {});
  };
  return (
    <>
      {/* top drag bar (move window / double-click maximize) */}
      <div aria-hidden="true" onMouseDown={startMove} onDoubleClick={toggleMax} className="absolute inset-x-3 top-0 z-10 h-3 cursor-move" />
      {/* left / right / bottom resize edges */}
      <div aria-hidden="true" onMouseDown={startResize("West")} className="absolute inset-y-3 left-0 z-30 w-1.5 cursor-ew-resize" />
      <div aria-hidden="true" onMouseDown={startResize("East")} className="absolute inset-y-3 right-0 z-30 w-1.5 cursor-ew-resize" />
      <div aria-hidden="true" onMouseDown={startResize("South")} className="absolute inset-x-3 bottom-0 z-30 h-1.5 cursor-ns-resize" />
      {/* 4 corners — keep top-right small so it never steals clicks from the Close button */}
      <div aria-hidden="true" onMouseDown={startResize("NorthWest")} className="absolute left-0 top-0 z-30 h-2.5 w-2.5 cursor-nwse-resize" />
      <div aria-hidden="true" onMouseDown={startResize("NorthEast")} className="absolute right-0 top-0 z-30 h-1.5 w-1.5 cursor-nesw-resize" />
      <div aria-hidden="true" onMouseDown={startResize("SouthWest")} className="absolute bottom-0 left-0 z-30 h-3 w-3 cursor-nesw-resize" />
      <div aria-hidden="true" onMouseDown={startResize("SouthEast")} className="absolute bottom-0 right-0 z-30 h-3 w-3 cursor-nwse-resize" />
    </>
  );
}

function ResolutionMenu({
  current,
  original,
  resolutions,
  onSelect,
  onMatchLocal,
}: {
  current: Resolution;
  original: Resolution | null;
  resolutions: Resolution[];
  onSelect: (w: number, h: number) => void;
  onMatchLocal: () => void;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const changed = original && (original.width !== current.width || original.height !== current.height);
  return (
    <div className="no-drag relative mr-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={t("切换远程电脑分辨率（1:1 匹配窗口分辨率最清晰）", "Change remote resolution")}
        className={`flex h-6 items-center gap-1 rounded-md px-2 font-mono text-[11px] transition ${
          open ? "bg-accent/25 text-white" : "text-white/75 hover:bg-white/10 hover:text-white"
        }`}
      >
        <Monitor size={12} />
        <span>
          {current.width}×{current.height}
        </span>
        <ChevronDown size={11} className="opacity-70" />
      </button>
      {open && (
        <div
          role="menu"
          className="animate-fade absolute right-0 top-7 z-40 w-56 overflow-hidden rounded-xl border border-white/10 bg-[#1a1d24] p-1.5 text-white shadow-float"
          onMouseLeave={() => setOpen(false)}
        >
          <div className="px-2 pb-1 text-[11px] text-white/50">{t("远程分辨率", "Remote resolution")}</div>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onMatchLocal();
            }}
            className="mb-1 flex w-full items-center justify-between rounded-lg bg-accent/20 px-2.5 py-1.5 text-left text-caption text-white transition hover:bg-accent/35"
          >
            <span>{t("适应本机窗口 (最清晰)", "Match this window")}</span>
            <Scan size={13} />
          </button>
          {changed && original && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onSelect(original.width, original.height);
              }}
              className="mb-1 flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-caption text-white/80 transition hover:bg-white/10"
            >
              <span>{t("恢复原始分辨率", "Restore original")}</span>
              <span className="font-mono text-[11px] text-white/50">
                {original.width}×{original.height}
              </span>
            </button>
          )}
          <div className="max-h-60 overflow-y-auto border-t border-white/10 pt-1">
            {resolutions.map((r) => {
              const active = r.width === current.width && r.height === current.height;
              return (
                <button
                  key={`${r.width}x${r.height}`}
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onSelect(r.width, r.height);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 font-mono text-caption transition hover:bg-white/10 ${
                    active ? "bg-white/12 font-semibold text-white" : "text-white/75"
                  }`}
                >
                  <span>
                    {r.width} × {r.height}
                  </span>
                  {active && <Check size={14} className="text-accent" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function Sep() {
  return <div className="mx-1 h-5 w-px bg-white/10" />;
}

/** `expanded`: this button opens a menu (the local keyboard's Escape closes the open one). */
function TB({ label, active, expanded, children, onClick }: { label: string; active?: boolean; expanded?: boolean; children: React.ReactNode; onClick?: () => void }) {
  return (
    <button
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      onClick={onClick}
      className={`no-drag relative grid h-9 min-w-9 place-items-center rounded-full px-2 transition ${active ? "bg-white/15 text-white" : "text-white/70 hover:bg-white/10 hover:text-white"}`}
    >
      {children}
    </button>
  );
}

function Stat({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-6">
      <span className="text-white/45">{k}</span>
      <span>{v}</span>
    </div>
  );
}

/** Largest size of a w×h picture inside the stage, keeping its aspect ratio and snapping to device pixels for crisp text. */
export function fitSize(f: { w: number; h: number }, stage: { w: number; h: number }) {
  // No picture yet: no size (a WebGL canvas sizes itself to its box, which must not follow it).
  if (!f.w || !f.h) return { width: 0, height: 0 };
  if (!stage.w || !stage.h) return { maxWidth: "100%", maxHeight: "100%" };
  const s = Math.min(stage.w / f.w, stage.h / f.h);
  const dpr = typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  return {
    width: Math.floor(f.w * s * dpr) / dpr,
    height: Math.floor(f.h * s * dpr) / dpr,
  };
}

type KbdSettings = { dir: "pc-mac" | "mac-pc" | ""; shortcuts: boolean; system_keys: boolean; alt_tab_remote: boolean; hook: boolean };

/** Keyboard: PC/Mac shortcut mapping, system keys (hook) and Alt+Tab. See docs/keyboard.md. */
function KeyboardMenu({ kbd, mac, onChange, onForceQuit }: { kbd: KbdSettings; mac: boolean; onChange: (v: Partial<Record<"shortcuts" | "systemKeys" | "altTabRemote", boolean>>) => void; onForceQuit: () => void }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const item = (label: string, hint: string, on: boolean | null, run: () => void) => (
    <button
      key={label}
      role={on == null ? "menuitem" : "menuitemcheckbox"}
      aria-checked={on ?? undefined}
      onClick={() => {
        setOpen(false);
        run();
      }}
      className="flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left transition hover:bg-white/10"
    >
      <span className="mt-0.5 w-4 shrink-0">{on && <Check size={15} />}</span>
      <span className="flex flex-col">
        <span className="text-caption font-normal">{label}</span>
        <span className="text-footnote text-white/50">{hint}</span>
      </span>
    </button>
  );
  return (
    <div className="no-drag relative">
      <TB label={t("键盘设置", "Keyboard")} active={open} expanded={open} onClick={() => setOpen(!open)}>
        <Keyboard size={17} />
      </TB>
      {open && (
        <div role="menu" className="animate-fade absolute right-0 top-11 z-30 max-h-[calc(100vh-7rem)] w-80 overflow-y-auto rounded-xl border border-white/10 bg-tile p-1 shadow-float" onMouseLeave={() => setOpen(false)}>
          {kbd.dir === "pc-mac" && item(t("在 Mac 上使用 Windows 快捷键", "Windows shortcuts on the Mac"), t("Ctrl 映射为 ⌘（如 Ctrl+C/V），Win 键映射为 Control。", "Ctrl works as ⌘ (Ctrl+C, Ctrl+V…), the Win key as Control, Home/End, Ctrl+arrows like on Windows."), kbd.shortcuts, () => onChange({ shortcuts: !kbd.shortcuts }))}
          {kbd.dir === "mac-pc" && item(t("在 PC 上使用 Mac 快捷键", "Mac shortcuts on the PC"), t("⌘ 映射为 Ctrl（如 ⌘C/⌘V），Control 映射为 Win 键。", "⌘ works as Ctrl (⌘C, ⌘V…), Control as the Windows key, ⌘/⌥+arrows like on a Mac."), kbd.shortcuts, () => onChange({ shortcuts: !kbd.shortcuts }))}
          {kbd.hook && item(t("转发系统组合键", "Send system keys"), t("窗口激活时将 Win、Win+R、Alt+Space 等发送至远端；按 Ctrl+Alt+Home 可切回本机。", "Win, Win+R, Alt+Space, Alt+Esc, Ctrl+Esc, Print go to the remote computer while this window is active."), kbd.system_keys, () => onChange({ systemKeys: !kbd.system_keys }))}
          {kbd.hook && kbd.system_keys && item(t("转发 Alt+Tab", "Send Alt+Tab"), t("关闭时 Alt+Tab 仅切换本机窗口。", "Off: Alt+Tab switches windows on this PC."), kbd.alt_tab_remote, () => onChange({ altTabRemote: !kbd.alt_tab_remote }))}
          {mac && item(t("发送 ⌘⌥Esc", "Send ⌘⌥Esc"), t("在 Mac 上打开强制退出应用窗口", "Force Quit Applications on the Mac (instead of Ctrl+Alt+Del)"), null, onForceQuit)}
        </div>
      )}
    </div>
  );
}

/** Ctrl+Alt+Del, lock and restart: disruptive, so grouped, explained and (lock, restart) confirmed. */
function ActionsMenu({
  windows,
  service,
  adminOn,
  privacyOn,
  blockInputOn,
  vddOn,
  onPrivacy,
  onBlockInput,
  onVdd,
  onShortcut,
  onCad,
  onElevate,
  onAsk,
  agent,
  onAgent,
}: {
  windows: boolean;
  service: boolean;
  adminOn: boolean | null;
  privacyOn: boolean;
  blockInputOn: boolean;
  vddOn: boolean;
  onPrivacy: () => void;
  onBlockInput: () => void;
  onVdd: () => void;
  onShortcut: (action: string, label: string) => void;
  onCad: () => void;
  onElevate: () => void;
  onAsk: (a: "lock" | "restart") => void;
  agent: { disabled: boolean; hint: string };
  onAgent: () => void;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const item = (label: string, hint: string, run: () => void, disabled = false) => (
    <button
      key={label}
      disabled={disabled}
      onClick={() => {
        setOpen(false);
        run();
      }}
      className="flex w-full flex-col items-start rounded-lg px-3 py-2 text-left transition hover:bg-white/10 disabled:pointer-events-none disabled:opacity-45"
    >
      <span className="text-caption font-normal">{label}</span>
      <span className="text-footnote text-white/50">{hint}</span>
    </button>
  );
  return (
    <div className="no-drag relative">
      <TB label={t("远程操作", "Remote actions")} active={open || privacyOn || blockInputOn || vddOn} expanded={open} onClick={() => setOpen(!open)}>
        <MonitorCog size={17} />
      </TB>
      {open && (
        <div role="menu" className="animate-fade absolute right-0 top-11 z-30 max-h-[calc(100vh-7rem)] w-72 overflow-y-auto rounded-xl border border-white/10 bg-tile p-1 shadow-float" onMouseLeave={() => setOpen(false)}>
          {windows && (
            <>
              <div className="px-3 pb-1 pt-1.5 text-[11px] text-white/45">{t("隐私与输入保护", "Privacy & display")}</div>
              {item(
                privacyOn ? t("关闭隐私屏（恢复亮屏）", "Turn off Privacy screen") : t("开启隐私屏（被控端黑屏）", "Enable Privacy screen"),
                t("使对方物理显示器黑屏防偷窥，断开后自动恢复", "Blacks out the remote physical monitor during control"),
                onPrivacy,
              )}
              {item(
                blockInputOn ? t("解锁对方本地键鼠", "Unlock remote mouse & keyboard") : t("锁定对方本地键鼠", "Lock remote mouse & keyboard"),
                t("防止电脑前有人误触鼠标键盘打断远程操作", "Blocks physical input on the remote PC while you work"),
                onBlockInput,
              )}
              {item(
                vddOn ? t("关闭虚拟显示器", "Turn off Virtual display") : t("开启虚拟显示器 (VDD)", "Enable Virtual display"),
                t("无显示器主机或合盖笔记本也可正常显示画面", "Creates a virtual screen for headless/closed-lid hosts"),
                onVdd,
              )}
              <div className="mx-2 my-1 border-t border-white/10" />
              <div className="px-3 pb-1 pt-1 text-[11px] text-white/45">{t("快捷系统操作", "System shortcuts")}</div>
              <div className="grid grid-cols-2 gap-1 px-2 pb-1.5">
                {[
                  ["task-manager", t("任务管理器", "Task Mgr")],
                  ["show-desktop", t("显示桌面", "Desktop")],
                  ["explorer", t("文件资源管理器", "Explorer")],
                  ["run-dialog", t("运行 (Win+R)", "Run")],
                ].map(([actId, lbl]) => (
                  <button
                    key={actId}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onShortcut(actId, lbl);
                    }}
                    className="rounded-lg bg-white/8 px-2 py-1.5 text-center text-footnote text-white/85 transition hover:bg-white/15"
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div className="mx-2 my-1 border-t border-white/10" />
            </>
          )}
          {windows &&
            item(
              t("发送 Ctrl+Alt+Del", "Send Ctrl+Alt+Del"),
              service ? t("打开 Windows 安全选项界面", "Opens the Windows security screen") : t("需要远程电脑已安装 RemotePilot 系统服务。", "Needs RemotePilot installed on the remote PC. Quick support cannot send it."),
              onCad,
              !service,
            )}
          {/* Only a TetherQS host reports admin access (portable service); an installed Tether has it. */}
          {windows &&
            !service &&
            adminOn !== null &&
            item(
              t("请求管理员权限", "Request admin access"),
              adminOn ? t("已开启管理员权限", "Admin access is on") : t("对方确认一次 UAC 弹窗后即可控制管理员窗口。", "The person at the remote computer confirms one Windows prompt (UAC). Then admin windows work."),
              onElevate,
              adminOn,
            )}
          {item(t("锁定远程屏幕…", "Lock screen…"), service ? t("锁定远程计算机", "Locks the remote computer") : t("锁屏后将无法远程重新解锁", "You will not be able to sign back in"), () => onAsk("lock"))}
          {item(t("重启远程电脑…", "Restart…"), t("将断开当前会话", "Ends the session"), () => onAsk("restart"))}
          {item(AGENT_MENU, agent.hint, onAgent, agent.disabled)}
        </div>
      )}
    </div>
  );
}

function ConfirmAction({ what, windows, service, onCancel, onConfirm }: { what: "lock" | "restart"; windows: boolean; service: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useLang();
  const lock = what === "lock";
  const title = lock ? t("确认锁定远程屏幕？", "Lock the remote screen?") : t("确认重启远程电脑？", "Restart the remote device?");
  const text = lock
    ? service
      ? t("远程电脑将立即锁屏，您可在锁屏界面输入密码重新登录。", "The remote computer locks. Its user signs back in; you see the lock screen and can type the password if you know it.")
      : windows
        ? t("远程电脑未安装 RemotePilot 系统服务：锁屏后您将看不到登录界面，需对方本人在电脑前解锁。", "RemotePilot is not installed as a service on the remote PC: you will not see the lock screen and cannot sign back in. Only the person at the computer can unlock it.")
        : t("锁屏后可能无法远程查看登录界面，需对方在电脑前解锁。", "You may not be able to see the lock screen or sign back in remotely. The person at the computer may have to unlock it.")
    : service
      ? t("当前会话将断开，RemotePilot 会随系统重启自动上线，稍后重连即可。", "The session ends. RemotePilot starts again with the computer; reconnect once it is back.")
      : t("当前会话将断开，便携端重启后不会自启，需对方重新打开。", "The session ends. Quick support does not start again by itself: the person at the computer has to start it and tell you the new password.");
  return (
    <div role="dialog" aria-label={title} className="animate-rise absolute left-1/2 top-16 z-30 w-[360px] -translate-x-1/2 rounded-2xl border border-white/10 glass p-4 text-center shadow-float">
      <div className="text-callout font-semibold">{title}</div>
      <div className={`mt-1 text-caption ${service ? "text-white/60" : "text-warn"}`}>{text}</div>
      <div className="mt-4 flex justify-center gap-2">
        <Button variant="ghost" size="sm" className="!text-white/70 hover:!bg-white/10" autoFocus onClick={onCancel}>
          {t("取消", "Cancel")}
        </Button>
        <Button variant="primary" size="sm" onClick={onConfirm}>
          {lock ? (service ? t("立即锁屏", "Lock") : t("仍要锁屏", "Lock anyway")) : service ? t("立即重启", "Restart") : t("仍要重启", "Restart anyway")}
        </Button>
      </div>
    </div>
  );
}

const CODEC_PREFS = [
  { value: "auto", zh: "自动", en: "Auto" },
  { value: "h264", zh: "H.264", en: "H.264" },
  { value: "h265", zh: "H.265", en: "H.265" },
  { value: "vp9", zh: "VP9", en: "VP9" },
  { value: "av1", zh: "AV1", en: "AV1" },
] as const;

const FPS_CAPS = [30, 60, 90, 120] as const;

function QualityMenu({
  value,
  onChange,
  fps,
  onFps,
  i444,
  onI444,
  codec,
  onCodec,
  sharpen,
  onSharpen,
}: {
  value: string;
  onChange: (v: string) => void;
  fps: number;
  onFps: (f: number) => void;
  i444: boolean;
  onI444: (on: boolean) => void;
  codec: string;
  onCodec: (c: string) => void;
  sharpen: SharpenMode;
  onSharpen: (m: SharpenMode) => void;
}) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const qLabels: Record<string, { label: string; hint: string }> = {
    best: { label: t("超清文字", "Sharp text"), hint: t("最高画质，适合办公阅读", "Best image quality") },
    balanced: { label: t("均衡模式", "Balanced"), hint: t("兼顾清晰度与流畅度", "Quality and speed") },
    low: { label: t("流畅优先", "Fast"), hint: t("更低带宽与更低延迟", "Lower bandwidth") },
  };
  const cur = qLabels[value] ?? qLabels.balanced;
  return (
    <div className="no-drag relative">
      <button
        title={t("画面质量、帧率与编码", "Image quality, FPS & codec")}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-9 items-center gap-1.5 rounded-full px-3 text-caption text-white/75 transition hover:bg-white/10 hover:text-white"
      >
        <Gauge size={16} />
        <span className="max-[800px]:hidden">{cur.label}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="animate-fade absolute left-0 top-11 w-64 overflow-hidden rounded-xl border border-white/10 bg-tile p-1 shadow-float" onMouseLeave={() => setOpen(false)}>
          {QUALITY.map((q) => {
            const ql = qLabels[q.value] ?? q;
            return (
            <button
              key={q.value}
              onClick={() => {
                onChange(q.value);
                setOpen(false);
              }}
              className={`flex w-full flex-col items-start rounded-lg px-3 py-2 text-left transition hover:bg-white/10 ${q.value === value ? "bg-white/10" : ""}`}
            >
              <span className="text-caption font-normal">{ql.label}</span>
              <span className="text-footnote text-white/50">{ql.hint}</span>
            </button>
            );
          })}
          <div className="mx-3 mb-1 mt-2 border-t border-white/10 pt-2 text-footnote text-white/50">{t("帧率上限 (FPS / Hz)", "Frame rate ceiling")}</div>
          <div className="grid grid-cols-4 gap-1 px-2 pb-1" role="radiogroup" aria-label={t("帧率上限", "Frame rate ceiling")}>
            {FPS_CAPS.map((f) => (
              <button
                key={f}
                role="radio"
                aria-checked={f === fps}
                onClick={() => onFps(f)}
                className={`rounded-lg px-1 py-1.5 text-footnote transition hover:bg-white/10 ${f === fps ? "bg-accent text-on-accent" : "text-white/70"}`}
              >
                {f}Hz
              </button>
            ))}
          </div>
          <div className="mx-3 mt-1.5 flex items-center justify-between border-t border-white/10 py-2">
            <div>
              <div className="text-caption text-white/90">{t("4:4:4 真彩清晰文字", "4:4:4 Crisp Text")}</div>
              <div className="text-[11px] text-white/45">{t("无损色度，字体更锐利", "Full chroma, sharper fonts")}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={i444}
              onClick={() => onI444(!i444)}
              className={`relative h-5 w-9 shrink-0 rounded-full transition ${i444 ? "bg-accent" : "bg-white/20"}`}
            >
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${i444 ? "left-4" : "left-0.5"}`} />
            </button>
          </div>
          <div className="mx-3 mb-1 border-t border-white/10 pt-2 text-footnote text-white/50">{t("视频编码（支持 NVENC 硬编）", "Video codec")}</div>
          <div className="grid grid-cols-5 gap-1 px-2 pb-1" role="radiogroup" aria-label={t("视频编码", "Video codec")}>
            {CODEC_PREFS.map((c) => (
              <button
                key={c.value}
                role="radio"
                aria-checked={c.value === codec}
                onClick={() => onCodec(c.value)}
                className={`rounded-lg px-1 py-1.5 text-footnote transition hover:bg-white/10 ${c.value === codec ? "bg-accent text-on-accent" : "text-white/70"}`}
              >
                {t(c.zh, c.en)}
              </button>
            ))}
          </div>
          <div className="mx-3 mb-1 mt-2 border-t border-white/10 pt-2 text-footnote text-white/50">{t("画面锐化", "Sharpening")}</div>
          <div className="flex gap-1 px-2 pb-1" role="radiogroup" aria-label={t("画面锐化", "Sharpening")}>
            {SHARPEN_MODES.map((m) => (
              <button
                key={m}
                role="radio"
                aria-checked={m === sharpen}
                title={SHARPEN[m].hint}
                onClick={() => onSharpen(m)}
                className={`flex-1 rounded-lg px-2 py-1.5 text-caption transition hover:bg-white/10 ${m === sharpen ? "bg-white/10 text-white" : "text-white/70"}`}
              >
                {m === "off" ? t("关", "Off") : m === "auto" ? t("自动", "Auto") : t("强", "Strong")}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Overlay({ phase, name, peer, sessionKey: key, hostMissing, onLogin }: { phase: Phase; name: string; peer: string; sessionKey: string; hostMissing: string[]; onLogin: () => void }) {
  const { t } = useLang();
  const [pw, setPw] = useState("");
  const [remember, setRemember] = useState(false);
  const close = closeWindow;
  return (
    <div className="absolute inset-0 flex flex-col">
      <TitleBar className="text-white">
        <Logo size={20} />
        <span className="text-caption font-normal text-white/80">{name}</span>
      </TitleBar>
      <div className="grid flex-1 place-items-center p-6">
        <div className="animate-rise w-[380px] max-w-full text-center">
          <div className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-white/5">
            <MonitorSmartphone size={28} className="text-white/80" />
          </div>
          <div className={`mt-4 text-headline font-semibold ${name === formatId(peer) ? "font-mono" : ""}`}>{name}</div>
          {name !== formatId(peer) && <div className="font-mono text-caption text-white/50">{formatId(peer)}</div>}

          {phase.kind === "connecting" && (
            <div className="mt-8 flex flex-col items-center gap-4">
              <Spinner />
              <div role="status" className="text-caption text-white/70">
                {phase.text}
              </div>
              <Button variant="ghost" size="sm" className="!text-white/60 hover:!bg-white/10" onClick={close}>
                {t("取消", "Cancel")}
              </Button>
            </div>
          )}

          {phase.kind === "connected" && <FirstImage hostMissing={hostMissing} />}

          {phase.kind === "password" && (
            <form
              className="mt-7 text-left"
              onSubmit={(e) => {
                e.preventDefault();
                if (!pw) return;
                onLogin();
                invoke("session_login", { key, password: pw, remember });
                setPw("");
              }}
            >
              <label className="text-caption text-white/60" htmlFor="pw">
                {phase.wrong ? <span className="text-danger">{t("密码错误，请重试", "Wrong password, try again")}</span> : t("请输入对方设备上显示的临时或固定密码", "Enter the one-time password shown on the remote device")}
              </label>
              {phase.why && <p className="mt-1 text-footnote text-white/70">{phase.why}</p>}
              <p className="mt-1 text-footnote text-white/45">{t("也可请对方直接点击“接受”，无需密码即可进入，此窗口会自动继续。", "Or ask the person there to click Accept: that lets you in without a password, and this window continues by itself.")}</p>
              <input
                id="pw"
                type="password"
                autoFocus
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                className={`mt-2 h-12 w-full rounded-xl border bg-white/5 px-4 text-callout text-white outline-none transition focus:border-accent ${phase.wrong ? "border-danger" : "border-white/10"}`}
              />
              <label className="mt-3 flex items-center gap-2 text-caption text-white/60">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="accent-[var(--accent)]" />
                {t("记住此设备的密码", "Remember password for this device")}
              </label>
              <div className="mt-5 flex gap-2">
                <Button type="button" variant="ghost" className="flex-1 !text-white/70 hover:!bg-white/10" onClick={close}>
                  {t("取消", "Cancel")}
                </Button>
                <Button type="submit" variant="primary" className="flex-1" disabled={!pw}>
                  {t("连接", "Connect")}
                </Button>
              </div>
            </form>
          )}

          {phase.kind === "error" && (
            <div className="mt-7" role="alert">
              <div className="text-callout font-normal text-danger">{phase.title}</div>
              <div className="mt-1.5 text-caption leading-relaxed text-white/65">{phase.text}</div>
              <div className="mt-6 flex justify-center gap-2">
                <Button variant="ghost" className="!text-white/70 hover:!bg-white/10" onClick={close}>
                  {t("关闭", "Close")}
                </Button>
                {phase.retry !== false && (
                  <Button variant="primary" onClick={() => invoke("session_reconnect", { key, forceRelay: false })}>
                    {t("重试", "Try again")}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Connected, no picture yet. A Mac without Screen Recording permission never sends one. */
function FirstImage({ hostMissing }: { hostMissing: string[] }) {
  const { lang, t } = useLang();
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), 8000);
    return () => clearTimeout(t);
  }, []);
  const screen = hostMissing.includes("screen-recording");
  return (
    <div className="mt-8 flex flex-col items-center gap-4">
      <Spinner />
      <div className="text-caption text-white/70">{screen ? t("对方 Mac 尚未授权屏幕录制", "The Mac does not share its screen yet") : t("正在等待首帧画面…", "Waiting for the first image…")}</div>
      {(screen || late) && (
        <div role="status" className="max-w-[420px] rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-left text-footnote leading-relaxed text-white/70">
          {lang === "zh-CN" ? (
            <>
              {screen ? "对方 Mac 尚未允许 RemotePilot 录制屏幕。" : "仍未收到画面。如果对方是 Mac，可能尚未允许 RemotePilot 录制屏幕。"}
              请让对方打开 <b className="font-semibold text-white/85">系统设置 → 隐私与安全性 → 录屏与系统录音</b> 并开启 RemotePilot
              {hostMissing.includes("accessibility") ? <>（同时在 <b className="font-semibold text-white/85">辅助功能</b> 中开启 RemotePilot 以允许键鼠控制）</> : null}
              ，然后退出并重新打开应用再次连接。
            </>
          ) : (
            <>
              {screen ? "The Mac has not allowed RemotePilot to record its screen. " : "Still no picture. If the remote computer is a Mac, it probably has not allowed RemotePilot to record its screen. "}
              Ask the person there to open <b className="font-semibold text-white/85">System Settings → Privacy &amp; Security → Screen &amp; System Audio Recording</b> and switch RemotePilot on
              {hostMissing.includes("accessibility") ? <> (and RemotePilot under <b className="font-semibold text-white/85">Accessibility</b>, for mouse and keyboard)</> : null}. If it is already on, it belongs to an older version: the warning in the Mac app has a Fix button that clears it. Then quit and reopen the app there and connect again.
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Spinner() {
  return <div className="h-7 w-7 animate-spin rounded-full border-2 border-white/15 border-t-accent" />;
}

/** Over the dimmed last frame while the session reconnects on its own. */
function ReconnectOverlay({ attempt, text }: { attempt: number; text: string }) {
  const { t } = useLang();
  const close = closeWindow;
  return (
    <div className="absolute inset-0 grid place-items-center p-6">
      <div role="status" className="animate-rise flex w-[320px] max-w-full flex-col items-center gap-3 rounded-2xl border border-white/10 glass p-6 text-center shadow-float">
        <Spinner />
        <div className="text-callout font-semibold">{t(`正在重连…（第 ${attempt} 次）`, `Reconnecting… (attempt ${attempt})`)}</div>
        {text && <div className="text-caption text-white/60">{text}</div>}
        <Button variant="ghost" size="sm" className="!text-white/60 hover:!bg-white/10" onClick={close}>
          {t("断开连接", "Disconnect")}
        </Button>
      </div>
    </div>
  );
}

function RecPill({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  const mmss = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  return (
    <div className="pointer-events-none absolute left-3 top-3 z-10 flex items-center gap-2 rounded-full border border-white/10 glass px-3 py-1 font-mono text-footnote">
      <span className="h-2 w-2 animate-pulse rounded-full bg-danger" />
      <span className="font-semibold text-danger">REC</span>
      <span className="text-white/80">{mmss}</span>
    </div>
  );
}

/** The host list's Health section in a floating panel (same frame as the chat; left of it when both are open). */
function HealthPanel({ h, shifted, onClose }: { h: Host; shifted: boolean; onClose: () => void }) {
  const reply = useStatusHost(h);
  return (
    <div role="dialog" aria-label="Health" className={`animate-rise absolute bottom-3 z-20 flex h-[min(560px,calc(100%-72px))] w-[340px] flex-col overflow-hidden rounded-2xl border border-white/10 glass shadow-float ${shifted ? "right-[344px]" : "right-3"}`}>
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5">
        <span className="min-w-0 truncate text-caption font-normal">Health · {label(h)}</span>
        <IconButton label="Close health" onClick={onClose} className="!text-white/60 hover:!bg-white/10">
          <X size={16} />
        </IconButton>
      </div>
      <div className="flex-1 overflow-y-auto px-4 pb-4 [&>section]:mt-2">
        {h.status ? (
          <HealthSection h={h} reply={reply} lang={uiLang()} />
        ) : (
          <p data-testid="session-health-conflict" role="alert" className="mt-3 text-caption text-white/80">
            Health link conflict: two devices are linked to this host on different relays, so no health is shown. Resolve it in the host list (unlink or remove the one that is not this computer).
          </p>
        )}
      </div>
    </div>
  );
}

/** `onSend` resolves to whether the message went out (a refused one stays in the field). */
function ChatPanel({ msgs, onSend, onClose }: { msgs: { me: boolean; text: string }[]; onSend: (t: string) => Promise<boolean>; onClose: () => void }) {
  const { t } = useLang();
  const [v, setV] = useState("");
  const end = useRef<HTMLDivElement>(null);
  // Braces: scrollIntoView returns a Promise in current WebView2, which React would call as cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs.length]);
  return (
    <div className="animate-rise absolute bottom-3 right-3 z-20 flex h-[min(380px,calc(100%-72px))] w-[320px] flex-col overflow-hidden rounded-2xl border border-white/10 glass shadow-float">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5">
        <span className="text-caption font-normal">{t("聊天", "Chat")}</span>
        <IconButton label={t("关闭聊天", "Close chat")} onClick={onClose} className="!text-white/60 hover:!bg-white/10">
          <X size={16} />
        </IconButton>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {msgs.length === 0 && <div className="pt-10 text-center text-caption text-white/40">{t("消息会实时显示在对方屏幕上。", "Messages appear on the remote screen.")}</div>}
        {msgs.map((m, i) => (
          <div key={i} className={`flex ${m.me ? "justify-end" : ""}`}>
            <div className={`max-w-[80%] rounded-2xl px-3 py-1.5 text-caption ${m.me ? "bg-accent text-on-accent" : "bg-white/10"}`}>{m.text}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <form
        className="flex gap-2 border-t border-white/10 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          const msg = v.trim();
          if (msg) void onSend(msg).then((ok) => ok && setV(""));
        }}
      >
        <input value={v} onChange={(e) => setV(e.target.value)} placeholder={t("输入消息…", "Message")} aria-label={t("消息", "Message")} className="h-9 flex-1 rounded-xl bg-white/5 px-3 text-caption text-white outline-none placeholder:text-white/35" />
        <button aria-label={t("发送", "Send")} className="grid h-9 w-9 place-items-center rounded-full bg-accent text-on-accent">
          <Send size={15} />
        </button>
      </form>
    </div>
  );
}
