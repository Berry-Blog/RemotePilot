import { useCallback, useEffect, useRef, useState } from "react";
import { routeLabel } from "../lib/route";
import {
  Activity,
  Check,
  ChevronDown,
  Ellipsis,
  Expand,
  EyeOff,
  FolderSync,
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
  RefreshCw,
  Scan,
  Send,
  ShieldCheck,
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
import { classifyInSessionNotice } from "../lib/sessionNotice";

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
      <div className="relative min-h-0 flex-1">
        {tabs.map((tab) => (
          <div key={tab.key} className={tab.key === activeKey ? "flex h-full w-full flex-col" : "hidden"}>
            <RemoteView
              sessionKey={tab.key}
              peer={tab.peer}
              viewOnly={tab.viewOnly}
              active={tab.key === activeKey}
              tabs={tabs}
              activeKey={activeKey}
              onSelectTab={setActiveKey}
              onCloseTab={closeTab}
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
  tabs = [],
  activeKey = key,
  onSelectTab,
  onCloseTab,
  onLabel,
  onNewTab,
  onCloseSelf,
}: {
  sessionKey: string;
  peer: string;
  viewOnly: boolean;
  active?: boolean;
  tabs?: SessionTab[];
  activeKey?: string;
  onSelectTab?: (key: string) => void;
  onCloseTab?: (key: string) => void;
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
  const [openMenu, setOpenMenu] = useState<"display" | "actions" | "kbd" | "more" | null>(null);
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
          // Restore per-device remembered streaming preferences without triggering redundant
          // mid-handshake encoder restarts (`refresh: false`).
          const pref = savedPrefs.current;
          if (pref.quality) invoke("session_quality", { key, quality: pref.quality }).catch(() => {});
          if (pref.fps) invoke("session_fps", { key, fps: pref.fps }).catch(() => {});
          invoke("session_i444", { key, enable: pref.i444 === true, refresh: false }).catch(() => {});
          if (pref.codec) invoke("session_codec", { key, codec: pref.codec, refresh: false }).catch(() => {});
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
    // Privacy Screen, Virtual Display, and other non-fatal in-session notices must NEVER black-screen the live desktop.
    const notice = classifyInSessionNotice(type, title, text, everConnected.current);
    if (notice) {
      if (notice.kind === "privacy") setPrivacyOn(notice.active);
      if (notice.kind === "vdd") setVddOn(notice.active);
      return toast.show(t(notice.zh, notice.en), 5500);
    }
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
      // Self-heal stuck mouse buttons if a popup/focus change swallowed a pointerup.
      if (heldButtons.size > 0 && e.buttons === 0) {
        releaseHeld(e);
      }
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
      // If a previous press on this button never saw its release, clear it first.
      if (heldButtons.has(e.button)) {
        heldButtons.delete(e.button);
        send(mouseMask(MOUSE.UP, e.button), e);
      }
      try {
        c.setPointerCapture(e.pointerId);
      } catch {}
      c.focus();
      // A click into the picture always gives the session the keyboard (ends a local escape).
      localKeys.current.clear();
      setLocal(false);
      invoke("session_keyboard", { key, pause: false }).catch(() => {});
      // Always deliver the exact click position before button down.
      lastMoveAt = performance.now();
      send(MOUSE.MOVE, e);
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
    const onVis = () => {
      if (document.hidden) onBlur();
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
    c.addEventListener("lostpointercapture", cancel);
    c.addEventListener("wheel", wheel, { passive: false });
    c.addEventListener("contextmenu", ctx);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      if (moveTimer) clearTimeout(moveTimer);
      releaseHeld();
      c.removeEventListener("pointermove", move);
      c.removeEventListener("pointerdown", down);
      c.removeEventListener("pointerup", up);
      c.removeEventListener("pointercancel", cancel);
      c.removeEventListener("lostpointercapture", cancel);
      c.removeEventListener("wheel", wheel);
      c.removeEventListener("contextmenu", ctx);
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVis);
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

  // Close any open top-bar dropdown when clicking outside the toolbar.
  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: PointerEvent) => {
      if (!barRef.current?.contains(e.target as Node)) setOpenMenu(null);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [openMenu]);

  // Auto-hide the floating bar in fullscreen unless pinned or a menu is open.
  const reveal = useRef(() => {});
  useEffect(() => {
    if (!fullscreen || pinned || local || openMenu || phase.kind !== "connected") return setToolbar(true);
    const hide = () => {
      t = 0;
      setToolbar(false);
    };
    let t = window.setTimeout(hide, 2200);
    reveal.current = () => {
      setToolbar(true);
      clearTimeout(t);
      t = window.setTimeout(hide, 2200);
    };
    const m = (e: MouseEvent) => {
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
  }, [fullscreen, pinned, local, openMenu, phase.kind]);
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

  const toggleI444 = (on: boolean) => {
    setI444(on);
    const patch: { i444: boolean; codec?: string } = { i444: on };
    if (on && (codecPref === "h264" || codecPref === "h265")) {
      setCodecPref("auto");
      patch.codec = "auto";
    }
    savePeerPrefs(peer, patch);
    invoke("session_i444", { key, enable: on }).then(
      () =>
        toast.show(
          on
            ? t("已切换 4:4:4 全色度（VP9 软编，滚动彩色文字无色边）", "Switched to 4:4:4 full chroma (VP9 CPU)")
            : t("已切回 GPU 硬编 + 静止无损 RGB 文字精修（最流畅低延迟）", "Restored GPU H.265 + lossless still text"),
        ),
      () => {},
    );
  };

  const togglePrivacy = () => {
    const next = !privacyOn;
    act(
      invoke("session_privacy_mode", { key, enable: next }).then(() => {
        toast.show(
          next ? t("正在请求开启远程隐私屏…", "Requesting privacy screen…") : t("正在请求关闭远程隐私屏…", "Disabling privacy screen…"),
          2200,
        );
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
    setVddOn(next);
    act(
      invoke("session_virtual_display", { key, index: 0, enable: next }).then(
        () => {
          toast.show(
            next ? t("正在请求开启远程虚拟显示器…", "Requesting virtual display…") : t("已请求关闭远程虚拟显示器", "Virtual display disabled"),
            2500,
          );
        },
        (e) => {
          setVddOn(!next);
          throw e;
        },
      ),
    );
  };

  const remoteElevated = !!info?.sas_enabled || adminOn === true;

  const sendShortcut = (action: string, label: string) => {
    if (action === "task-manager" && !remoteElevated) {
      toast.show(
        t(
          "远程电脑未运行系统服务/管理员权限，直接打开任务管理器会触发 Windows 权限隔离导致无法点击桌面。请先在远程电脑「设置 → 安装系统服务」或启用管理员权限后再使用。",
          "Remote PC is not running as a system service/admin: opening Task Manager triggers Windows UIPI and blocks remote clicks. Install the RemotePilot service in Settings on the remote PC first.",
        ),
        7000,
      );
      return;
    }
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

  const toggleMenu = (m: "display" | "actions" | "kbd" | "more") => setOpenMenu((cur) => (cur === m ? null : m));
  const barControls = (
    <>
      <DisplayMenu
        open={openMenu === "display"}
        onToggle={() => toggleMenu("display")}
        onClose={() => setOpenMenu(null)}
        displays={info?.displays ?? []}
        displayIdx={displayIdx}
        onDisplay={switchDisplay}
        fit={fit}
        onFit={setFit}
        currentRes={{ width: frameSize.w || display.width, height: frameSize.h || display.height }}
        originalRes={origResRef.current}
        resolutions={resolutions}
        onSelectRes={changeResolution}
        onMatchLocal={matchLocalWindowResolution}
        quality={imageQuality}
        onQuality={setQ}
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
        activeCodec={vstats?.codec || quality.codec || ""}
        exactHeld={vstats?.exactHeld ?? 0}
        exactTotal={vstats?.exactTotal ?? 0}
        codec={codecPref}
        onCodec={(c) => {
          setCodecPref(c);
          const patch: { codec: string; i444?: boolean } = { codec: c };
          if ((c === "h264" || c === "h265") && i444) {
            setI444(false);
            patch.i444 = false;
            invoke("session_i444", { key, enable: false }).catch(() => {});
          }
          savePeerPrefs(peer, patch);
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
        onRefreshFrame={() => {
          pipeRef.current?.resync();
          invoke("session_refresh", { key, display: displayIdxRef.current })
            .then(() => toast.show(t("已请求重新刷新画面关键帧…", "Refreshing remote picture…"), 2200))
            .catch(() => {});
        }}
      />
      <ActionsMenu
        open={openMenu === "actions"}
        onToggle={() => toggleMenu("actions")}
        onClose={() => setOpenMenu(null)}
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
      {kbd && (
        <KeyboardMenu
          open={openMenu === "kbd"}
          onToggle={() => toggleMenu("kbd")}
          onClose={() => setOpenMenu(null)}
          kbd={kbd}
          mac={/mac/i.test(info?.platform ?? "")}
          onChange={setKeyboard}
          onForceQuit={() => act(invoke("session_mac_force_quit", { key }))}
          onReleaseKeys={() => {
            if (!viewOnly) {
              for (const btn of [0, 1, 2]) {
                invoke("session_mouse", { key, mask: mouseMask(MOUSE.UP, btn), x: 0, y: 0, alt: false, ctrl: false, shift: false, command: false }).catch(() => {});
              }
            }
            invoke("session_release_keys", { key })
              .then(() => toast.show(t("已释放远程所有卡住的鼠标键与修饰键", "Released all remote mouse & modifier keys")))
              .catch(() => {});
          }}
        />
      )}
      <button
        type="button"
        onClick={() => {
          setOpenMenu(null);
          act(api.openSession(peer, "file-transfer", key));
        }}
        title={t("打开文件传输窗口（也支持直接把本机文件拖到远程画面上传）", "Open File Transfer (or drag & drop files onto the screen)")}
        className="no-drag flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-footnote text-white/80 transition hover:bg-white/10 hover:text-white"
      >
        <FolderSync size={13} />
        <span>{t("文件", "Files")}</span>
      </button>
      <MoreMenu
        open={openMenu === "more"}
        onToggle={() => toggleMenu("more")}
        onClose={() => setOpenMenu(null)}
        showStats={showStats}
        onToggleStats={() => setShowStats((s) => !s)}
        chatVisible={chatOn || chat.msgs.length > 0}
        chatOpen={chat.open}
        chatUnread={chat.unread}
        onToggleChat={() => setChat((c) => ({ ...c, open: !c.open, unread: 0 }))}
        recVisible={recMode !== "off"}
        recState={rec.state}
        onToggleRec={toggleRecording}
        health={health}
        onToggleHealth={() => health && setHealth({ ...health, open: !health.open })}
      />
    </>
  );

  const dragWindow = (e: React.MouseEvent) => {
    if (!fullscreen && e.button === 0 && inTauri && !(e.target as HTMLElement).closest("button")) {
      e.preventDefault();
      void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
    }
  };
  const dblMaxWindow = (e: React.MouseEvent) => {
    if (!fullscreen && inTauri && !(e.target as HTMLElement).closest("button")) toggleMaximize();
  };
  const onBarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d || !local) return;
    e.preventDefault();
    const bs = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    bs[(bs.indexOf(document.activeElement as HTMLElement) + d + bs.length) % bs.length]?.focus();
  };

  return (
    // "dark": the session surface uses the dark palette whatever the app's theme (DESIGN.md).
    <div className="dark relative flex h-full flex-col bg-black text-white">
      {/* Windowed mode: ONE single ultra-clean 36px top bar (integrated tabs + 5 clean grouped controls + window buttons). Zero floating overlap, zero duplicates. */}
      {!fullscreen && connected && !!frameSize.w && (
        <div
          ref={barRef}
          role="toolbar"
          aria-label="Session (Ctrl+Alt+Home to use it with the keyboard)"
          data-testid="toolbar"
          onMouseDown={dragWindow}
          onDoubleClick={dblMaxWindow}
          onKeyDown={onBarKeyDown}
          className="relative z-20 flex h-9 shrink-0 select-none items-center gap-1 border-b border-white/10 bg-[#14161a] pl-2.5 pr-1 text-white/85"
        >
          {/* Left: Logo + inline tabs (or single peer status) + New Tab */}
          <div className="flex min-w-0 items-center gap-1.5">
            <Logo size={16} />
            {tabs.length > 1 ? (
              <div className="no-drag flex max-w-[320px] items-center gap-1 overflow-x-auto">
                {tabs.map((tab) => {
                  const isCur = tab.key === activeKey;
                  return (
                    <div
                      key={tab.key}
                      className={`flex h-6 max-w-[140px] shrink-0 items-center gap-1 rounded-md px-2 text-[11px] transition ${
                        isCur ? "bg-white/15 font-medium text-white" : "text-white/60 hover:bg-white/8 hover:text-white/85"
                      }`}
                    >
                      {isCur && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${latencyColor}`} />}
                      <button type="button" onClick={() => onSelectTab?.(tab.key)} className="truncate text-left">
                        {tab.label}
                      </button>
                      <button
                        type="button"
                        aria-label={t("关闭标签页", "Close tab")}
                        onClick={(e) => {
                          e.stopPropagation();
                          onCloseTab?.(tab.key);
                        }}
                        className="grid h-3.5 w-3.5 shrink-0 place-items-center rounded hover:bg-white/20"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="pointer-events-none flex min-w-0 items-center gap-1.5">
                <span className={`h-2 w-2 shrink-0 rounded-full ${latencyColor}`} />
                <span className="max-w-[160px] truncate text-footnote font-medium text-white/90" title={name}>
                  {name}
                </span>
              </div>
            )}
            {onNewTab && (
              <button
                type="button"
                onClick={onNewTab}
                title={t("新建远程标签页（同窗口控制多台电脑）", "Open another PC in a new tab")}
                className="no-drag grid h-6 w-6 shrink-0 place-items-center rounded-md text-white/65 transition hover:bg-white/10 hover:text-white"
              >
                <Plus size={13} />
              </button>
            )}
            <div className="pointer-events-none hidden items-center gap-1.5 pl-1 text-[11px] text-white/55 md:flex">
              {route && <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] font-medium uppercase text-white/65">{route.replace("Direct ", "")}</span>}
              {delay != null && <span className="font-mono">{delay}ms</span>}
              {secured && (
                <span title={fingerprint ? `端到端加密 · 指纹 ${fingerprint}` : "端到端加密"} className="text-ok/85">
                  <ShieldCheck size={12} />
                </span>
              )}
              {viewOnly && <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/75">{t("仅查看", "View only")}</span>}
              {(info?.platform ?? "").toLowerCase().startsWith("windows") && !info?.sas_enabled && (
                <span
                  title={t("被控端未运行系统服务：弹出管理员窗口/UAC 或锁屏时无法点击。请升级安装最新版或在对方「设置 → 无人值守」安装服务。", "Remote PC is not running the Windows Service: admin popups and Lock Screen cannot be clicked.")}
                  className="pointer-events-auto rounded bg-warn/20 px-1.5 py-0.5 text-[10px] font-medium text-warn"
                >
                  {t("未装服务", "No service")}
                </span>
              )}
              {local && (
                <span role="status" data-testid="kbd-local" className="whitespace-nowrap rounded bg-accent px-1.5 py-0.5 text-[10px] text-on-accent">
                  {t("键盘已切至工具栏，Esc 返回", "Toolbar keys · Esc")}
                </span>
              )}
            </div>
          </div>

          <div className="flex-1" />

          {/* Center-Right: ONLY 4-5 crisp grouped controls */}
          <div className="no-drag flex items-center gap-0.5">{barControls}</div>

          <div className="mx-1 h-4 w-px shrink-0 bg-white/12" />

          {/* Right: Always-visible native window controls */}
          <div className="no-drag flex items-center gap-0.5">
            <button
              type="button"
              aria-label={t("全屏显示（1:1 最清晰）", "Full screen")}
              title={t("全屏显示（隐藏顶部栏，1:1 原生清晰度）", "Full screen (1:1 sharpness)")}
              onClick={toggleFullscreen}
              className="grid h-7 w-7 place-items-center rounded-md text-white/75 transition hover:bg-white/10 hover:text-white"
            >
              <Maximize size={13} />
            </button>
            <button
              type="button"
              aria-label={t("最小化", "Minimize")}
              title={t("最小化", "Minimize")}
              onClick={minimize}
              className="grid h-7 w-7 place-items-center rounded-md text-white/75 transition hover:bg-white/10 hover:text-white"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              aria-label={t("最大化 / 还原", "Maximize / Restore")}
              title={t("最大化 / 还原", "Maximize / Restore")}
              onClick={toggleMaximize}
              className="grid h-7 w-7 place-items-center rounded-md text-white/75 transition hover:bg-white/10 hover:text-white"
            >
              <Square size={12} />
            </button>
            <button
              type="button"
              aria-label={t("关闭会话", "Close session")}
              title={t("断开并关闭窗口", "Disconnect and close")}
              onClick={() => (onCloseSelf ? onCloseSelf() : act(closeWindow()))}
              className="grid h-7 w-8 place-items-center rounded-md text-white/80 transition hover:bg-danger hover:text-white"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      {/* stage — clicking the black letterbox margin outside the canvas drags the window */}
      <div
        ref={stageRef}
        onMouseDown={(e) => {
          if (openMenu) setOpenMenu(null);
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
          <div className="pointer-events-none absolute top-4 left-1/2 z-10 flex w-max max-w-[min(640px,calc(100%-32px))] -translate-x-1/2 flex-col items-center gap-2">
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

      {/* Fullscreen-only auto-hiding handle & single unified floating bar (NEVER shown in windowed mode) */}
      {fullscreen && connected && !!frameSize.w && !(toolbar || chat.unread > 0) && (
        <button
          aria-label="Show toolbar"
          title={t("展开全屏工具栏", "Show toolbar")}
          onPointerMove={(e) => {
            if (!e.buttons && !hoverTimer.current) {
              hoverTimer.current = window.setTimeout(() => {
                hoverTimer.current = 0;
                reveal.current();
              }, 260);
            }
          }}
          onPointerLeave={() => {
            clearTimeout(hoverTimer.current);
            hoverTimer.current = 0;
          }}
          onClick={() => reveal.current()}
          onFocus={() => reveal.current()}
          className="animate-fade absolute left-1/2 top-0 z-20 grid h-3.5 w-16 -translate-x-1/2 place-items-center rounded-b-lg border border-t-0 border-white/15 bg-black/55 text-white/65 backdrop-blur transition hover:h-5 hover:bg-black/80 hover:text-white"
        >
          <ChevronDown size={12} />
        </button>
      )}

      {fullscreen && connected && !!frameSize.w && (
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center transition duration-200 ${
            toolbar || chat.unread > 0 ? "translate-y-0 opacity-100" : "pointer-events-none invisible -translate-y-3 opacity-0"
          }`}
        >
          <div
            ref={barRef}
            role="toolbar"
            aria-label="Session (Ctrl+Alt+Home to use it with the keyboard)"
            data-testid="toolbar"
            onKeyDown={onBarKeyDown}
            className="pointer-events-auto mt-2 flex items-center gap-1 rounded-xl border border-white/15 bg-[#14161a]/92 px-2 py-1 text-white/85 shadow-float backdrop-blur"
          >
            <span className={`h-2 w-2 shrink-0 rounded-full ${latencyColor}`} />
            <span className="max-w-[140px] truncate text-footnote font-medium text-white/90" title={name}>
              {name}
            </span>
            {delay != null && <span className="font-mono text-[11px] text-white/55">{delay}ms</span>}
            {local && (
              <span role="status" data-testid="kbd-local" className="whitespace-nowrap rounded bg-accent px-1.5 py-0.5 text-[10px] text-on-accent">
                {t("Esc 返回远程", "Esc")}
              </span>
            )}
            <div className="mx-1 h-4 w-px bg-white/12" />
            {barControls}
            <div className="mx-1 h-4 w-px bg-white/12" />
            <button
              type="button"
              aria-label={pinned ? t("取消固定工具栏", "Unpin toolbar") : t("固定工具栏", "Pin toolbar")}
              title={pinned ? t("取消固定工具栏", "Unpin toolbar") : t("固定工具栏", "Pin toolbar")}
              onClick={() => setPinned(!pinned)}
              className={`grid h-7 w-7 place-items-center rounded-md transition ${pinned ? "bg-accent/25 text-white" : "text-white/75 hover:bg-white/10 hover:text-white"}`}
            >
              {pinned ? <PinOff size={13} /> : <Pin size={13} />}
            </button>
            <button
              type="button"
              aria-label={t("退出全屏", "Exit full screen")}
              title={t("退出全屏", "Exit full screen")}
              onClick={toggleFullscreen}
              className="grid h-7 w-7 place-items-center rounded-md text-white/75 transition hover:bg-white/10 hover:text-white"
            >
              <Minimize size={13} />
            </button>
            <button
              type="button"
              aria-label={t("最小化", "Minimize")}
              title={t("最小化", "Minimize")}
              onClick={minimize}
              className="grid h-7 w-7 place-items-center rounded-md text-white/75 transition hover:bg-white/10 hover:text-white"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              aria-label={t("关闭会话", "Close session")}
              title={t("断开并关闭窗口", "Disconnect and close")}
              onClick={() => (onCloseSelf ? onCloseSelf() : act(closeWindow()))}
              className="grid h-7 w-7 place-items-center rounded-md bg-danger/85 text-white transition hover:bg-danger"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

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
                  : t("动态中（静止 0.5s 触发）", "waiting still")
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
function KeyboardMenu({
  open,
  onToggle,
  onClose,
  kbd,
  mac,
  onChange,
  onForceQuit,
  onReleaseKeys,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  kbd: KbdSettings;
  mac: boolean;
  onChange: (v: Partial<Record<"shortcuts" | "systemKeys" | "altTabRemote", boolean>>) => void;
  onForceQuit: () => void;
  onReleaseKeys: () => void;
}) {
  const { t } = useLang();
  const item = (label: string, hint: string, on: boolean | null, run: () => void) => (
    <button
      key={label}
      role={on == null ? "menuitem" : "menuitemcheckbox"}
      aria-checked={on ?? undefined}
      onClick={() => {
        onClose();
        run();
      }}
      className="flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left transition hover:bg-white/10"
    >
      <span className="mt-0.5 w-4 shrink-0">{on && <Check size={14} className="text-accent" />}</span>
      <span className="flex flex-col">
        <span className="text-caption font-normal">{label}</span>
        <span className="text-footnote text-white/50">{hint}</span>
      </span>
    </button>
  );
  return (
    <div className="no-drag relative">
      <button
        type="button"
        aria-label={t("键盘设置", "Keyboard")}
        aria-expanded={open}
        onClick={onToggle}
        className={`flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-footnote transition ${
          open ? "bg-white/15 text-white" : "text-white/80 hover:bg-white/10 hover:text-white"
        }`}
      >
        <Keyboard size={13} />
        <span>{t("键鼠", "Input")}</span>
        <ChevronDown size={11} className="opacity-65" />
      </button>
      {open && (
        <div role="menu" className="animate-fade absolute right-0 top-9 z-40 max-h-[calc(100vh-5rem)] w-80 overflow-y-auto rounded-xl border border-white/12 bg-[#1a1d24] p-1.5 text-white shadow-float">
          {kbd.dir === "pc-mac" && item(t("在 Mac 上使用 Windows 快捷键", "Windows shortcuts on the Mac"), t("Ctrl 映射为 ⌘（如 Ctrl+C/V），Win 键映射为 Control。", "Ctrl works as ⌘ (Ctrl+C, Ctrl+V…), the Win key as Control."), kbd.shortcuts, () => onChange({ shortcuts: !kbd.shortcuts }))}
          {kbd.dir === "mac-pc" && item(t("在 PC 上使用 Mac 快捷键", "Mac shortcuts on the PC"), t("⌘ 映射为 Ctrl（如 ⌘C/⌘V），Control 映射为 Win 键。", "⌘ works as Ctrl (⌘C, ⌘V…), Control as the Windows key."), kbd.shortcuts, () => onChange({ shortcuts: !kbd.shortcuts }))}
          {kbd.hook && item(t("转发系统组合键", "Send system keys"), t("窗口激活时将 Win、Win+R、Alt+Space 等发送至远端；按 Ctrl+Alt+Home 可切回本机。", "Win, Win+R, Alt+Space, Alt+Esc, Ctrl+Esc go to the remote PC while active."), kbd.system_keys, () => onChange({ systemKeys: !kbd.system_keys }))}
          {kbd.hook && kbd.system_keys && item(t("转发 Alt+Tab", "Send Alt+Tab"), t("关闭时 Alt+Tab 仅切换本机窗口。", "Off: Alt+Tab switches windows on this PC."), kbd.alt_tab_remote, () => onChange({ altTabRemote: !kbd.alt_tab_remote }))}
          {mac && item(t("发送 ⌘⌥Esc", "Send ⌘⌥Esc"), t("在 Mac 上打开强制退出应用窗口", "Force Quit Applications on the Mac"), null, onForceQuit)}
          {item(
            t("释放卡键（Ctrl / Shift / Alt / Win）", "Release stuck modifier keys"),
            t("若远程点击或打字异常，可一键强制抬起所有修饰键", "Send explicit key-ups for Ctrl, Shift, Alt and Win on the remote PC"),
            null,
            onReleaseKeys,
          )}
        </div>
      )}
    </div>
  );
}

/** Remote actions, privacy screen, lock input, VDD, shortcuts & power controls. */
function ActionsMenu({
  open,
  onToggle,
  onClose,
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
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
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
  const item = (label: string, hint: string, run: () => void, disabled = false) => (
    <button
      key={label}
      disabled={disabled}
      onClick={() => {
        onClose();
        run();
      }}
      className="flex w-full flex-col items-start rounded-lg px-2.5 py-1.5 text-left transition hover:bg-white/10 disabled:pointer-events-none disabled:opacity-45"
    >
      <span className="text-caption font-normal">{label}</span>
      <span className="text-[11px] text-white/45">{hint}</span>
    </button>
  );
  const toggleRow = (icon: React.ReactNode, label: string, hint: string, checked: boolean, activeColor: string, run: () => void) => (
    <div key={label} className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 hover:bg-white/6">
      <div className="flex min-w-0 items-center gap-2">
        <span className={checked ? activeColor : "text-white/60"}>{icon}</span>
        <div className="min-w-0">
          <div className="text-caption text-white/90">{label}</div>
          <div className="truncate text-[11px] text-white/45">{hint}</div>
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={run}
        className={`relative h-5 w-9 shrink-0 rounded-full transition ${checked ? "bg-accent" : "bg-white/20"}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${checked ? "left-4" : "left-0.5"}`} />
      </button>
    </div>
  );
  const anyActive = privacyOn || blockInputOn || vddOn;
  return (
    <div className="no-drag relative">
      <button
        type="button"
        aria-label={t("远程操作", "Remote actions")}
        aria-expanded={open}
        onClick={onToggle}
        className={`relative flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-footnote transition ${
          open ? "bg-white/15 text-white" : anyActive ? "bg-warn/18 text-warn hover:bg-warn/25" : "text-white/80 hover:bg-white/10 hover:text-white"
        }`}
      >
        <MonitorCog size={13} />
        <span>{t("操作", "Actions")}</span>
        {anyActive && <span className={`h-1.5 w-1.5 rounded-full ${blockInputOn ? "bg-danger" : privacyOn ? "bg-warn" : "bg-accent"}`} />}
        <ChevronDown size={11} className="opacity-65" />
      </button>
      {open && (
        <div role="menu" className="animate-fade absolute right-0 top-9 z-40 max-h-[calc(100vh-5rem)] w-72 overflow-y-auto rounded-xl border border-white/12 bg-[#1a1d24] p-1.5 text-white shadow-float">
          {windows && (
            <>
              {!service && (
                <div className="mb-1.5 rounded-lg border border-warn/30 bg-warn/10 px-2.5 py-2 text-[11px] leading-relaxed text-warn">
                  {t(
                    "对方未运行系统服务：无法控制管理员弹窗/UAC 或锁屏界面。请升级安装最新版，或在对方「设置 → 无人值守」点击「安装服务」。",
                    "Remote PC has no system service: admin popups, UAC, and Lock Screen cannot be controlled. Install the service in Settings on the remote PC.",
                  )}
                </div>
              )}
              <div className="px-2.5 pb-1 pt-0.5 text-[11px] text-white/45">{t("隐私与输入保护", "Privacy & display")}</div>
              {toggleRow(<EyeOff size={14} />, t("隐私屏（防偷窥黑屏）", "Privacy screen"), t("对方物理显示器黑屏，断开自动恢复", "Blacks out remote monitor"), privacyOn, "text-warn", onPrivacy)}
              {toggleRow(<Lock size={14} />, t("锁定对方本地键鼠", "Lock remote input"), t("防止对方电脑前误触打断操作", "Blocks remote mouse & keyboard"), blockInputOn, "text-danger", onBlockInput)}
              {toggleRow(<Monitor size={14} />, t("虚拟显示器 (VDD)", "Virtual display"), t("无显示器主机或合盖笔记本可用", "Creates virtual screen on host"), vddOn, "text-accent", onVdd)}
              <div className="mx-2 my-1.5 border-t border-white/10" />
              <div className="px-2.5 pb-1 text-[11px] text-white/45">{t("快捷系统操作", "System shortcuts")}</div>
              <div className="grid grid-cols-2 gap-1 px-1.5 pb-1">
                {[
                  ["task-manager", service || adminOn === true ? t("任务管理器", "Task Mgr") : t("任务管理器 (需提权)", "Task Mgr (Admin)")],
                  ["show-desktop", t("显示桌面", "Desktop")],
                  ["explorer", t("资源管理器", "Explorer")],
                  ["run-dialog", t("运行 (Win+R)", "Run")],
                ].map(([actId, lbl]) => {
                  const needsAdmin = actId === "task-manager" && !(service || adminOn === true);
                  return (
                    <button
                      key={actId}
                      type="button"
                      title={
                        needsAdmin
                          ? t("需远程电脑安装系统服务（否则会触发 Windows 权限隔离导致无法点击）", "Requires system service on remote PC to avoid Windows UIPI click lock")
                          : undefined
                      }
                      onClick={() => {
                        onClose();
                        onShortcut(actId, lbl);
                      }}
                      className={`rounded-lg px-2 py-1.5 text-center text-footnote transition ${
                        needsAdmin ? "bg-white/5 text-white/50 hover:bg-white/10" : "bg-white/8 text-white/85 hover:bg-white/15"
                      }`}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
              <div className="mx-2 my-1.5 border-t border-white/10" />
            </>
          )}
          {windows &&
            item(
              t("唤醒锁屏 / 发送 Ctrl+Alt+Del", "Wake Lock Screen / Ctrl+Alt+Del"),
              service
                ? t("在锁屏界面调出密码输入框，或打开 Windows 安全选项", "Shows the Windows lock-screen sign-in box or security screen")
                : t("需要远程电脑已安装系统服务", "Needs RemotePilot installed as a service"),
              onCad,
              !service,
            )}
          {windows &&
            !service &&
            adminOn !== null &&
            item(
              t("请求管理员权限", "Request admin access"),
              adminOn ? t("已开启管理员权限", "Admin access is on") : t("对方确认一次 UAC 弹窗后即可控制管理员窗口", "Remote user confirms one UAC prompt"),
              onElevate,
              adminOn,
            )}
          {item(t("锁定远程屏幕…", "Lock screen…"), service ? t("锁定远程计算机", "Locks the remote computer") : t("锁屏后将无法远程重新解锁", "Cannot sign back in remotely"), () => onAsk("lock"))}
          {item(t("重启远程电脑…", "Restart…"), t("将断开当前会话", "Ends the session"), () => onAsk("restart"))}
          {item(AGENT_MENU, agent.hint, onAgent, agent.disabled)}
        </div>
      )}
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

/** Unified Display menu: displays, 1:1/fit scaling, remote resolution, quality, 4:4:4, FPS, codec & sharpening. */
function DisplayMenu({
  open,
  onToggle,
  onClose,
  displays,
  displayIdx,
  onDisplay,
  fit,
  onFit,
  currentRes,
  originalRes,
  resolutions,
  onSelectRes,
  onMatchLocal,
  quality,
  onQuality,
  fps,
  onFps,
  i444,
  onI444,
  activeCodec,
  exactHeld,
  exactTotal,
  codec,
  onCodec,
  sharpen,
  onSharpen,
  onRefreshFrame,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  displays: Display[];
  displayIdx: number;
  onDisplay: (i: number) => void;
  fit: Fit;
  onFit: (f: Fit) => void;
  currentRes: Resolution;
  originalRes: Resolution | null;
  resolutions: Resolution[];
  onSelectRes: (w: number, h: number) => void;
  onMatchLocal: () => void;
  quality: string;
  onQuality: (v: string) => void;
  fps: number;
  onFps: (f: number) => void;
  i444: boolean;
  onI444: (on: boolean) => void;
  activeCodec: string;
  exactHeld: number;
  exactTotal: number;
  codec: string;
  onCodec: (c: string) => void;
  sharpen: SharpenMode;
  onSharpen: (m: SharpenMode) => void;
  onRefreshFrame: () => void;
}) {
  const { t } = useLang();
  const [resOpen, setResOpen] = useState(false);
  const resChanged = originalRes && (originalRes.width !== currentRes.width || originalRes.height !== currentRes.height);
  return (
    <div className="no-drag relative">
      <button
        type="button"
        aria-label={t("显示与画质设置", "Display & quality")}
        aria-expanded={open}
        onClick={onToggle}
        className={`flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-footnote transition ${
          open ? "bg-white/15 text-white" : "text-white/80 hover:bg-white/10 hover:text-white"
        }`}
      >
        <Monitor size={13} />
        <span>{t("显示", "Display")}</span>
        {i444 && <span className="rounded bg-accent/35 px-1 text-[10px] font-mono text-white">4:4:4</span>}
        <ChevronDown size={11} className="opacity-65" />
      </button>
      {open && (
        <div role="menu" className="animate-fade absolute right-0 top-9 z-40 max-h-[calc(100vh-5rem)] w-72 overflow-y-auto rounded-xl border border-white/12 bg-[#1a1d24] p-2 text-white shadow-float">
          {displays.length > 1 && (
            <div className="mb-2 border-b border-white/10 pb-2">
              <div className="mb-1 px-1 text-[11px] text-white/45">{t("切换显示器", "Monitor")}</div>
              <div className="flex flex-wrap gap-1">
                {displays.map((d, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      onDisplay(i);
                      onClose();
                    }}
                    className={`rounded-lg px-2.5 py-1 text-footnote transition ${
                      i === displayIdx ? "bg-accent font-medium text-on-accent" : "bg-white/8 text-white/75 hover:bg-white/15"
                    }`}
                  >
                    {t(`显示器 ${i + 1}`, `Display ${i + 1}`)} ({d.width}×{d.height})
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Scaling mode: Fit vs 1:1 */}
          <div className="mb-1 px-1 text-[11px] text-white/45">{t("画面比例", "Scaling")}</div>
          <div className="mb-2.5 grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => onFit("fit")}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-footnote transition ${
                fit === "fit" ? "bg-accent font-medium text-on-accent" : "bg-white/8 text-white/75 hover:bg-white/15"
              }`}
            >
              <Scan size={12} />
              <span>{t("适应窗口", "Fit window")}</span>
            </button>
            <button
              type="button"
              onClick={() => onFit("original")}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 text-footnote transition ${
                fit === "original" ? "bg-accent font-medium text-on-accent" : "bg-white/8 text-white/75 hover:bg-white/15"
              }`}
            >
              <Expand size={12} />
              <span>{t("1:1 原始像素", "1:1 Native")}</span>
            </button>
          </div>

          {/* Remote Resolution */}
          <div className="mb-2.5 border-t border-white/10 pt-2">
            <div className="mb-1.5 flex items-center justify-between px-1">
              <span className="text-[11px] text-white/45">{t("远程分辨率", "Resolution")}</span>
              <span className="font-mono text-[11px] text-white/75">
                {currentRes.width}×{currentRes.height}
              </span>
            </div>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => {
                  onMatchLocal();
                  onClose();
                }}
                className="flex-1 rounded-lg bg-accent/20 px-2 py-1.5 text-center text-footnote font-medium text-white transition hover:bg-accent/35"
              >
                {t("适应本机窗口 (最清晰)", "Match window")}
              </button>
              <button
                type="button"
                onClick={() => setResOpen((v) => !v)}
                className="rounded-lg bg-white/8 px-2.5 py-1.5 text-footnote text-white/80 transition hover:bg-white/15"
              >
                {resOpen ? t("收起", "Hide") : t("列表", "List")}
              </button>
            </div>
            {resChanged && originalRes && (
              <button
                type="button"
                onClick={() => {
                  onSelectRes(originalRes.width, originalRes.height);
                  onClose();
                }}
                className="mt-1 flex w-full items-center justify-between rounded-lg bg-white/6 px-2.5 py-1 text-footnote text-white/75 hover:bg-white/12"
              >
                <span>{t("恢复原始分辨率", "Restore original")}</span>
                <span className="font-mono text-[11px] text-white/50">
                  {originalRes.width}×{originalRes.height}
                </span>
              </button>
            )}
            {resOpen && (
              <div className="mt-1.5 max-h-40 space-y-0.5 overflow-y-auto rounded-lg bg-black/30 p-1">
                {resolutions.map((r) => {
                  const isCur = r.width === currentRes.width && r.height === currentRes.height;
                  return (
                    <button
                      key={`${r.width}x${r.height}`}
                      type="button"
                      onClick={() => {
                        onSelectRes(r.width, r.height);
                        onClose();
                      }}
                      className={`flex w-full items-center justify-between rounded-md px-2 py-1 font-mono text-footnote transition hover:bg-white/10 ${
                        isCur ? "bg-white/12 font-semibold text-white" : "text-white/75"
                      }`}
                    >
                      <span>
                        {r.width} × {r.height}
                      </span>
                      {isCur && <Check size={13} className="text-accent" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Image quality */}
          <div className="mb-1 border-t border-white/10 px-1 pt-2 text-[11px] text-white/45">{t("画质模式", "Quality")}</div>
          <div className="mb-2.5 grid grid-cols-3 gap-1">
            {QUALITY.map((q) => (
              <button
                key={q.value}
                type="button"
                onClick={() => onQuality(q.value)}
                className={`rounded-lg py-1.5 text-footnote transition ${
                  q.value === quality ? "bg-accent font-medium text-on-accent" : "bg-white/8 text-white/75 hover:bg-white/15"
                }`}
              >
                {q.value === "best" ? t("超清文字", "Sharp") : q.value === "balanced" ? t("均衡", "Balanced") : t("流畅", "Fast")}
              </button>
            ))}
          </div>

          {/* 4:4:4 switch */}
          <div className="mb-2.5 flex items-center justify-between gap-2 border-t border-white/10 px-1 pt-2">
            <div className="min-w-0">
              <div className="text-caption text-white/90">{t("4:4:4 全色度（软编）", "4:4:4 Full Chroma (CPU)")}</div>
              <div className="text-[11px] text-white/45">
                {t("静止画面默认已有无损 RGB；开此项可在滚动/拖动时保持全色度（CPU VP9 软编，延迟略高）", "Still screens already get lossless RGB; 4:4:4 keeps full chroma in motion (CPU VP9).")}
              </div>
              {activeCodec && (
                <div className="mt-0.5 truncate font-mono text-[10px] text-accent">
                  {t("当前生效：", "Active: ")}
                  {activeCodec}
                  {exactHeld > 0 && exactTotal > 0 ? t(` · 无损RGB ${exactHeld}/${exactTotal}`, ` · RGB ${exactHeld}/${exactTotal}`) : ""}
                </div>
              )}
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

          {/* FPS ceiling */}
          <div className="mb-1 border-t border-white/10 px-1 pt-2 text-[11px] text-white/45">{t("帧率上限", "Frame rate ceiling")}</div>
          <div className="mb-2.5 grid grid-cols-4 gap-1" role="radiogroup" aria-label={t("帧率上限", "Frame rate ceiling")}>
            {FPS_CAPS.map((f) => (
              <button
                key={f}
                role="radio"
                aria-checked={f === fps}
                onClick={() => onFps(f)}
                className={`rounded-lg py-1 text-footnote transition ${f === fps ? "bg-accent font-medium text-on-accent" : "bg-white/8 text-white/75 hover:bg-white/15"}`}
              >
                {f}Hz
              </button>
            ))}
          </div>

          {/* Codec */}
          <div className="mb-1 border-t border-white/10 px-1 pt-2 text-[11px] text-white/45">{t("视频编码", "Video codec")}</div>
          <div className="mb-2.5 grid grid-cols-5 gap-1" role="radiogroup" aria-label={t("视频编码", "Video codec")}>
            {CODEC_PREFS.map((c) => (
              <button
                key={c.value}
                role="radio"
                aria-checked={c.value === codec}
                onClick={() => onCodec(c.value)}
                className={`rounded-lg py-1 text-[11px] transition ${c.value === codec ? "bg-accent font-medium text-on-accent" : "bg-white/8 text-white/75 hover:bg-white/15"}`}
              >
                {t(c.zh, c.en)}
              </button>
            ))}
          </div>

          {/* Sharpening */}
          <div className="mb-1 border-t border-white/10 px-1 pt-2 text-[11px] text-white/45">{t("画面锐化", "Sharpening")}</div>
          <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label={t("画面锐化", "Sharpening")}>
            {SHARPEN_MODES.map((m) => (
              <button
                key={m}
                role="radio"
                aria-checked={m === sharpen}
                title={SHARPEN[m].hint}
                onClick={() => onSharpen(m)}
                className={`rounded-lg py-1 text-footnote transition ${m === sharpen ? "bg-white/18 font-medium text-white" : "bg-white/8 text-white/70 hover:bg-white/15"}`}
              >
                {m === "off" ? t("关", "Off") : m === "auto" ? t("自动", "Auto") : t("强", "Strong")}
              </button>
            ))}
          </div>
          <div className="mt-2 border-t border-white/10 pt-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onRefreshFrame();
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/8 py-1.5 text-footnote text-white/85 transition hover:bg-white/15"
            >
              <RefreshCw size={12} />
              <span>{t("刷新画面（重新请求关键帧）", "Refresh picture (key frame)")}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Secondary tools grouped cleanly: Live Performance HUD, Chat, Recording & Health. */
function MoreMenu({
  open,
  onToggle,
  onClose,
  showStats,
  onToggleStats,
  chatVisible,
  chatOpen,
  chatUnread,
  onToggleChat,
  recVisible,
  recState,
  onToggleRec,
  health,
  onToggleHealth,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  showStats: boolean;
  onToggleStats: () => void;
  chatVisible: boolean;
  chatOpen: boolean;
  chatUnread: number;
  onToggleChat: () => void;
  recVisible: boolean;
  recState: Rec["state"];
  onToggleRec: () => void;
  health: { h: Host; open: boolean } | null;
  onToggleHealth: () => void;
}) {
  const { t } = useLang();
  return (
    <div className="no-drag relative">
      <button
        type="button"
        aria-label={t("更多工具", "More tools")}
        aria-expanded={open}
        onClick={onToggle}
        className={`relative flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-footnote transition ${
          open ? "bg-white/15 text-white" : "text-white/80 hover:bg-white/10 hover:text-white"
        }`}
      >
        <Ellipsis size={14} />
        <span>{t("更多", "More")}</span>
        {recState === "on" && <span className="h-2 w-2 animate-pulse rounded-full bg-danger" />}
        {chatUnread > 0 && (
          <span data-testid="chat-unread" className="grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-on-accent">
            {chatUnread}
          </span>
        )}
      </button>
      {open && (
        <div role="menu" className="animate-fade absolute right-0 top-9 z-40 w-52 rounded-xl border border-white/12 bg-[#1a1d24] p-1.5 text-white shadow-float">
          <button
            type="button"
            onClick={() => {
              onToggleStats();
              onClose();
            }}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-caption text-white/85 transition hover:bg-white/10"
          >
            <span className="flex items-center gap-2">
              <Activity size={14} className={showStats ? "text-accent" : "text-white/60"} />
              <span>{t("实时性能监控", "Performance HUD")}</span>
            </span>
            {showStats && <Check size={14} className="text-accent" />}
          </button>
          {chatVisible && (
            <button
              type="button"
              onClick={() => {
                onToggleChat();
                onClose();
              }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-caption text-white/85 transition hover:bg-white/10"
            >
              <span className="flex items-center gap-2">
                <MessageSquare size={14} className={chatOpen ? "text-accent" : "text-white/60"} />
                <span>{t("消息聊天", "Chat")}</span>
              </span>
              {chatUnread > 0 ? (
                <span className="rounded-full bg-danger px-1.5 text-[10px] font-semibold text-white">{chatUnread}</span>
              ) : chatOpen ? (
                <Check size={14} className="text-accent" />
              ) : null}
            </button>
          )}
          {recVisible && (
            <button
              type="button"
              onClick={() => {
                onToggleRec();
                onClose();
              }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-caption text-white/85 transition hover:bg-white/10"
            >
              <span className="flex items-center gap-2">
                <Video size={14} className={recState === "on" ? "text-danger" : recState === "pending" ? "animate-pulse text-warn" : "text-white/60"} />
                <span>{recState === "on" ? t("停止录屏", "Stop recording") : recState === "pending" ? t("等待同意录屏…", "Waiting…") : t("录制会话", "Record session")}</span>
              </span>
              {recState === "on" && <span className="font-mono text-[10px] font-semibold text-danger">REC</span>}
            </button>
          )}
          {health && (
            <button
              type="button"
              onClick={() => {
                onToggleHealth();
                onClose();
              }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-caption text-white/85 transition hover:bg-white/10"
            >
              <span className="flex items-center gap-2">
                <HealthDot s={health.h.health} size={14} label="" />
                <span>{t(`设备健康：${HEALTH_LABEL[health.h.health]}`, `Health: ${HEALTH_LABEL[health.h.health]}`)}</span>
              </span>
              {health.open && <Check size={14} className="text-accent" />}
            </button>
          )}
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
