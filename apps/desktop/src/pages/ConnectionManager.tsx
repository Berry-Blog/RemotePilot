import { useEffect, useRef, useState } from "react";
import { Activity, ChevronDown, ChevronUp, Clipboard, FolderSync, Keyboard, MessageSquare, Mic, RotateCcw, Send, ShieldAlert, Video } from "lucide-react";
import { formatId, inTauri, invoke, subscribe } from "../lib/ipc";
import { Button, Logo, Modal, Segmented, StatusDot, TitleBar, Toggle, useToast } from "../components/ui";
import { errorText, isOn, usePolicy } from "../lib/policy";
import { agentLine, cmAdd, cmEmpty, cmNote, cmRemove, cmShow, requestText, type CmClient, type CmState } from "../lib/cm";
import { useLang } from "../lib/i18n";

/** The core's `Client` (ui_cm_interface.rs), as sent with `add_connection`. */
interface Client extends CmClient {
  disconnected?: boolean;
  keyboard: boolean;
  clipboard: boolean;
  audio: boolean;
  file: boolean;
  restart: boolean;
  recording: boolean;
}

const PERMS: { key: keyof Client; perm: string; zh: string; en: string; icon: typeof Keyboard }[] = [
  { key: "keyboard", perm: "keyboard", zh: "控制鼠标和键盘", en: "Control mouse and keyboard", icon: Keyboard },
  { key: "clipboard", perm: "clipboard", zh: "同步剪贴板", en: "Use clipboard", icon: Clipboard },
  { key: "file", perm: "file", zh: "传输文件", en: "Transfer files", icon: FolderSync },
  { key: "audio", perm: "audio", zh: "收听本机音频", en: "Hear this computer's audio", icon: Mic },
  { key: "restart", perm: "restart", zh: "重启本机", en: "Restart this computer", icon: RotateCcw },
  { key: "recording", perm: "recording", zh: "录制会话屏幕", en: "Record the session", icon: Video },
];

function useElapsed(since: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.floor((Date.now() - since) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function ConnectionManager() {
  const { t } = useLang();
  const [cm, setCm] = useState<CmState<Client>>(cmEmpty);
  const { clients, active } = cm;
  const setClients = (f: (cs: Client[]) => Client[]) => setCm((s) => ({ ...s, clients: f(s.clients) }));
  const [since] = useState(() => new Map<number, number>());
  const [chat, setChat] = useState<Record<number, { me: boolean; text: string }[]>>({});
  const [consents, setConsents] = useState<ConsentRequest[]>([]);
  // The last health agent action of each connection (`health_agent`), as a sentence of ours.
  const [agent, setAgent] = useState<Record<number, string>>({});
  // Auto-collapse the host-side CM window into a compact 320x52 status bar once connected so it
  // stays clearly visible to anyone at the host PC without blocking the workspace.
  const [collapsed, setCollapsed] = useState(false);
  const userToggled = useRef(false);

  const answerConsent = (r: ConsentRequest, allow: boolean) => {
    invoke("cm_record_consent", { connId: r.conn_id, allow });
    setConsents((cs) => cs.filter((c) => c.conn_id !== r.conn_id));
    setClients((cs) => cs.map((c) => (c.id === r.conn_id ? { ...c, recording: allow } : c)));
  };

  useEffect(() => {
    const sub = subscribe("cm", (e) => {
      const p = e.payload;
      if (e.name === "add_connection") {
        if (!since.has(p.id)) since.set(p.id, Date.now());
        setCm((s) => cmAdd(s, p));
      } else if (e.name === "remove_connection") {
        setCm((s) => cmRemove(s, p.id));
        setConsents((cs) => cs.filter((c) => c.conn_id !== p.id));
      } else if (e.name === "record_consent_request") {
        setConsents((cs) => [...cs.filter((c) => c.conn_id !== p.conn_id), p]);
        setCollapsed(false);
      } else if (e.name === "chat") {
        // The backend sink restores the window and flashes the taskbar (no focus change).
        setChat((c) => ({ ...c, [p.id]: [...(c[p.id] ?? []), { me: false, text: p.text }] }));
        setCm((s) => cmNote(s, p.id));
        setCollapsed(false);
      } else if (e.name === "health_agent") {
        const line = agentLine(p);
        if (line && Number.isSafeInteger(p?.id)) setAgent((x) => ({ ...x, [p.id]: line }));
      }
    });
    (async () => {
      invoke("cm_record_consent_init").catch(() => {});
      await sub.ready;
      const initial = await invoke<Client[]>("cm_clients").catch(() => []);
      if (initial?.length) {
        initial.forEach((c) => since.set(c.id, Date.now()));
        setCm((s) => initial.reduce(cmAdd, s));
      }
    })().catch(() => {});
    return sub.off;
  }, [since]);

  const c = clients.find((x) => x.id === active);
  const hasPending = clients.some((x) => !x.authorized) || consents.length > 0;
  const isCompact = collapsed && !!c?.authorized && !hasPending;

  // Auto-collapse 2 seconds after all active connections are authorized so unattended work isn't blocked.
  useEffect(() => {
    if (hasPending || !c?.authorized) {
      setCollapsed(false);
      return;
    }
    if (userToggled.current) return;
    const timer = window.setTimeout(() => setCollapsed(true), 2000);
    return () => clearTimeout(timer);
  }, [hasPending, c?.authorized, c?.id]);

  // Sync the native Tauri window bounds between compact (320x52) and expanded (380x560) modes.
  useEffect(() => {
    if (!inTauri) return;
    const w = isCompact ? 320 : 380;
    const h = isCompact ? 52 : 560;
    void import("@tauri-apps/api/window")
      .then(async ({ currentMonitor, getCurrentWindow, LogicalPosition, LogicalSize }) => {
        const win = getCurrentWindow();
        await win.setSize(new LogicalSize(w, h));
        const m = await currentMonitor();
        if (m) {
          const s = m.scaleFactor;
          const sw = m.size.width / s;
          const sh = m.size.height / s;
          const sx = m.position.x / s;
          const sy = m.position.y / s;
          await win.setPosition(new LogicalPosition(Math.max(sx, sx + sw - w - 16), Math.max(sy, sy + sh - h - 56)));
        }
      })
      .catch(() => {});
  }, [isCompact]);

  if (!clients.length) {
    return (
      <div className="flex h-full flex-col">
        <TitleBar>
          <Logo size={20} />
          <span className="text-caption font-semibold">RemotePilot</span>
        </TitleBar>
        <div className="grid flex-1 place-items-center text-caption text-muted">{t("当前无活动连接", "No active connections")}</div>
      </div>
    );
  }
  if (isCompact && c) {
    return (
      <CompactBar
        c={c}
        since={since.get(c.id) ?? Date.now()}
        onExpand={() => {
          userToggled.current = true;
          setCollapsed(false);
        }}
      />
    );
  }
  return (
    <div className="flex h-full flex-col">
      <TitleBar>
        <Logo size={20} />
        <span className="text-caption font-semibold">{c?.authorized ? t("远程会话进行中", "Session active") : t("收到远程连接请求", "Incoming connection")}</span>
        <div className="flex-1" data-tauri-drag-region />
        {c?.authorized && !hasPending && (
          <button
            type="button"
            onClick={() => {
              userToggled.current = true;
              setCollapsed(true);
            }}
            title={t("收起为迷你状态条", "Collapse to compact bar")}
            className="no-drag mr-1 flex h-6 items-center gap-1 rounded-md px-2 text-footnote text-muted transition hover:bg-parchment hover:text-ink"
          >
            <ChevronDown size={13} />
            {t("收起", "Collapse")}
          </button>
        )}
      </TitleBar>
      {(clients.length > 1 || !c) && (
        <div className="flex gap-1 overflow-x-auto px-3 pb-2">
          {clients.map((x) => (
            <button
              key={x.id}
              onClick={() => setCm((s) => cmShow(s, x.id))}
              aria-current={x.id === c?.id || undefined}
              className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-footnote ${x.id === c?.id ? "bg-accent/15 text-accent" : "text-muted hover:bg-parchment"}`}
            >
              {cm.attention.includes(x.id) && <StatusDot tone="warn" />}
              {x.name || formatId(x.peer_id)}
              {cm.attention.includes(x.id) && <span className="sr-only">{x.authorized ? " (new message)" : " (asks to connect)"}</span>}
            </button>
          ))}
        </div>
      )}
      {c ? (
        <ClientView key={c.id} c={c} since={since.get(c.id) ?? Date.now()} agent={agent[c.id]} msgs={chat[c.id] ?? []} onMsg={(m) => setChat((x) => ({ ...x, [c.id]: [...(x[c.id] ?? []), m] }))} />
      ) : (
        // The shown connection ended and only requests are left: none is put under the pointer.
        <div className="grid flex-1 place-items-center px-6 text-center text-caption text-muted">{t("当前连接已结束，请在上方选择等待中的请求。", "The connection ended. Choose a waiting request above.")}</div>
      )}
      {consents[0] && <RecordConsent r={consents[0]} onAnswer={(allow) => answerConsent(consents[0], allow)} />}
    </div>
  );
}

/** Payload of the `record_consent_request` CM event (shared contract with the customer app). */
interface ConsentRequest {
  conn_id: number;
  peer_name: string;
  text: string;
}

/** Nothing is recorded until the user answers; there is no way to dismiss it without answering. */
function RecordConsent({ r, onAnswer }: { r: ConsentRequest; onAnswer: (allow: boolean) => void }) {
  const { t } = useLang();
  return (
    <Modal width={340}>
      <div className="flex flex-col items-center text-center">
        <div className="grid h-12 w-12 place-items-center rounded-full bg-parchment">
          <Video size={22} className="text-danger" />
        </div>
        <div className="mt-4 text-headline font-semibold">{t("录屏授权请求", "Recording request")}</div>
        {r.peer_name && <div className="mt-1 text-caption text-muted">{r.peer_name}</div>}
        <p className="mt-3 text-callout">{r.text || t("远端控制者请求录制本次会话屏幕，是否允许？", "The technician wants to record this session. Allow?")}</p>
        <div className="mt-6 flex w-full gap-2">
          <Button className="flex-1" onClick={() => onAnswer(false)}>
            {t("拒绝", "Deny")}
          </Button>
          <Button variant="primary" className="flex-1" onClick={() => onAnswer(true)}>
            {t("允许", "Allow")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ClientView({ c, since, agent, msgs, onMsg }: { c: Client; since: number; agent?: string; msgs: { me: boolean; text: string }[]; onMsg: (m: { me: boolean; text: string }) => void }) {
  const { lang, t } = useLang();
  const elapsed = useElapsed(since);
  const [perm, setPerm] = useState(c);
  const [text, setText] = useState("");
  const [tab, setTab] = useState<"perm" | "chat">("perm");
  const [seen, setSeen] = useState(0);
  const toast = useToast();
  const chatOn = isOn(usePolicy(), "connect.chat");
  const end = useRef<HTMLDivElement>(null);
  const incoming = msgs.filter((m) => !m.me).length;
  useEffect(() => {
    setPerm(c);
  }, [c]);
  // Each message from the technician opens the chat (the backend restores the window).
  useEffect(() => {
    if (incoming && chatOn) setTab("chat");
  }, [incoming, chatOn]);
  // Braces: scrollIntoView may return a Promise, which React would call as cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [tab, msgs.length]);
  useEffect(() => {
    if (tab === "chat") setSeen(msgs.length);
  }, [tab, msgs.length]);
  const unread = msgs.slice(seen).filter((m) => !m.me).length;
  const initials = (c.name || c.peer_id).replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase();

  return (
    <div className="flex min-h-0 flex-1 flex-col px-5 pb-5">
      <div className="animate-rise flex shrink-0 items-center gap-3 rounded-2xl border border-hairline bg-tile p-4">
        <div className="grid h-12 w-12 place-items-center rounded-full bg-accent text-callout font-semibold text-on-accent">{initials}</div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-callout font-semibold" title={c.name || undefined}>
            {c.name || t("未知设备", "Unknown")}
          </div>
          <div className="font-mono text-footnote text-muted">{formatId(c.peer_id)}</div>
        </div>
        {c.authorized && <div className="rounded-lg bg-ok/15 px-2 py-1 font-mono text-footnote text-ok">{elapsed}</div>}
      </div>

      {toast.node}
      {/* Chat turned off by the organisation: no tab for it. */}
      <div className={`mt-4 flex shrink-0 justify-center ${chatOn ? "" : "hidden"}`}>
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: "perm", label: t("权限控制", "Permissions") },
            { value: "chat", label: t(`聊天${unread ? ` (${unread} 条未读)` : ""}`, `Chat${unread ? ` (${unread} new)` : ""}`) },
          ]}
        />
      </div>

      {/* The request text scrolls with the list: Decline and Accept below always stay in view. */}
      <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-y-auto">
        {!c.authorized && (
          <div className="mb-3 flex shrink-0 items-start gap-2 rounded-xl bg-warn/10 px-3 py-2.5 text-caption text-ink">
            <ShieldAlert size={16} className="mt-0.5 shrink-0 text-warn" />
            <span>
              {t(
                `${c.name || formatId(c.peer_id)} 请求访问此电脑。仅在您确认信任对方时点击“接受”，随时可点击“结束会话”断开。`,
                `${requestText(c, formatId(c.peer_id))} Accept only if you expect it; End session stops it at any time.`,
              )}
            </span>
          </div>
        )}
        {agent && (
          <div role="status" data-testid="cm-agent" className="mb-3 flex shrink-0 items-start gap-2 rounded-xl bg-parchment px-3 py-2.5 text-caption text-ink">
            <Activity size={16} className="mt-0.5 shrink-0 text-muted" />
            <span>{agent}</span>
          </div>
        )}
        {tab === "perm" || !chatOn ? (
          <div className="space-y-1">
            {PERMS.map(({ key, perm: name, zh, en, icon: Icon }) => {
              const label = lang === "zh-CN" ? zh : en;
              return (
              <div key={name} className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-parchment">
                <Icon size={16} className="text-muted" />
                <span className="flex-1 text-caption">{label}</span>
                <Toggle
                  label={label}
                  checked={!!perm[key]}
                  onChange={(v) => {
                    setPerm({ ...perm, [key]: v });
                    // Refused (policy): the switch goes back and says why.
                    invoke("cm_permission", { id: c.id, name, enabled: v }).catch((e) => {
                      setPerm((p) => ({ ...p, [key]: !v }));
                      toast.show(errorText(e));
                    });
                  }}
                />
              </div>
              );
            })}
          </div>
        ) : (
          <div className="flex min-h-40 flex-1 flex-col">
            <div className="flex-1 space-y-2 overflow-y-auto">
              {msgs.length === 0 && (
                <div className="flex flex-col items-center pt-8 text-caption text-muted">
                  <MessageSquare size={20} className="mb-2" />
                  {t("暂无聊天消息", "No messages")}
                </div>
              )}
              {msgs.map((m, i) => (
                <div key={i} className={`flex ${m.me ? "justify-end" : ""}`}>
                  <div className={`max-w-[80%] rounded-2xl px-3 py-1.5 text-caption ${m.me ? "bg-accent text-on-accent" : "bg-parchment"}`}>{m.text}</div>
                </div>
              ))}
              <div ref={end} />
            </div>
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const t = text.trim();
                if (!t) return;
                // Shown and cleared only once it was sent (too long, or chat turned off: the text stays).
                invoke("cm_chat", { id: c.id, text: t }).then(
                  () => (onMsg({ me: true, text: t }), setText("")),
                  (e) => toast.show(errorText(e)),
                );
              }}
            >
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("输入消息…", "Message")} aria-label={t("消息", "Message")} className="h-9 flex-1 rounded-xl border border-hairline bg-parchment px-3.5 text-caption outline-none focus-visible:border-focus" />
              <button aria-label={t("发送", "Send")} className="grid h-9 w-9 place-items-center rounded-full bg-accent text-on-accent">
                <Send size={15} />
              </button>
            </form>
          </div>
        )}
      </div>

      <div className="mt-4 flex shrink-0 gap-2">
        {c.authorized ? (
          <Button variant="danger" size="lg" className="flex-1" onClick={() => invoke("cm_close", { id: c.id })}>
            {t("结束会话", "End session")}
          </Button>
        ) : (
          <>
            <Button size="lg" className="flex-1" onClick={() => invoke("cm_close", { id: c.id })}>
              {t("拒绝", "Decline")}
            </Button>
            {/* No initial focus: a key press meant for another window must not accept. */}
            <Button variant="primary" size="lg" className="flex-1" onClick={() => invoke("cm_authorize", { id: c.id })}>
              {t("接受", "Accept")}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** Compact always-visible status bar (320x52) while a session is active, keeping session state visible without blocking the workspace. */
function CompactBar({ c, since, onExpand }: { c: Client; since: number; onExpand: () => void }) {
  const { t } = useLang();
  const elapsed = useElapsed(since);
  const peerName = c.name || formatId(c.peer_id);
  return (
    <div
      className="flex h-full w-full select-none items-center gap-2 bg-canvas px-3 text-caption"
      onMouseDown={(e) => {
        if (e.button === 0 && inTauri && !(e.target as HTMLElement).closest("button")) {
          e.preventDefault();
          void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
        }
      }}
    >
      <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-ok" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-caption font-semibold text-ink">{t("远程会话中", "Session active")} · {peerName}</div>
      </div>
      <span className="shrink-0 font-mono text-footnote tabular-nums text-muted">{elapsed}</span>
      <button
        type="button"
        onClick={onExpand}
        title={t("展开权限与聊天面板", "Expand permissions & chat")}
        className="flex h-7 shrink-0 items-center gap-0.5 rounded-lg border border-hairline bg-parchment px-2 text-footnote text-ink transition hover:bg-tile-2"
      >
        <ChevronUp size={13} />
        {t("展开", "Expand")}
      </button>
      <button
        type="button"
        onClick={() => invoke("cm_close", { id: c.id })}
        title={t("结束远程会话", "End remote session")}
        className="flex h-7 shrink-0 items-center rounded-lg bg-danger/12 px-2 text-footnote font-medium text-danger transition hover:bg-danger hover:text-white"
      >
        {t("结束", "End")}
      </button>
    </div>
  );
}
