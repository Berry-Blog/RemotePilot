import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownToLine, ArrowLeft, ArrowUp, ArrowUpFromLine, CheckCircle2, ChevronDown, File, Folder, FolderPlus, HardDrive, Home, Monitor, RefreshCw, Trash2, XCircle } from "lucide-react";
import { formatId, invoke, subscribe, videoChannel } from "../lib/ipc";
import { Button, IconButton, Logo, Modal, TextField, TitleBar } from "../components/ui";
import { errorText } from "../lib/policy";
import { useLang } from "../lib/i18n";
import { clickSelect, emptySelection, moveSelect, selectAll } from "../lib/selection";
import { passwordWhy, RESUME_GRACE_MS } from "../lib/login";
import { DRIVES, join, normalizeInputPath, parent } from "../lib/paths";

interface Entry {
  name: string;
  type: number; // 0 dir-link? 1 dir, 2 drive, 3 file-link, 4 file (core FileType)
  size: number;
  modified: number;
  is_hidden?: boolean;
}

// FileType of the core: Dir 0, DirLink 2, DirDrive 3 (a drive in the drive list), File 4, FileLink 5.
const isDir = (e: Entry) => e.type < 4;

/** The core's question before it writes over a file that exists (`override_file`). */
interface Existing {
  id: number;
  file_num: number;
  to: string;
  is_upload: boolean;
  is_identical: boolean;
}

interface Job {
  id: number;
  name: string;
  upload: boolean;
  from: string;
  to: string;
  total: number;
  done: number;
  speed: number;
  state: "queued" | "running" | "done" | "error";
  err?: string;
}

function fmtSize(n: number) {
  if (!n) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

let nextJob = 1;
// Jobs run side by side in the core (it interleaves them); a few at a time keeps each one moving.
const MAX_RUNNING = 2;

export function FileTransfer({ sessionKey: key, peer }: { sessionKey: string; peer: string }) {
  const { t } = useLang();
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState<null | { wrong: boolean; why: string | null }>(null);
  // A password typed in this window (only then is a rejection "wrong"), and the delayed screen.
  const typed = useRef(false);
  const pwTimer = useRef(0);
  const [pw, setPw] = useState("");
  const [remember, setRemember] = useState(false);
  const [existing, setExisting] = useState<Existing[]>([]);
  const [newFolder, setNewFolder] = useState<{ remote: boolean; name: string } | null>(null);
  // Folder creations under way: a refusal (no permission, name taken) has no job row to show it.
  const creates = useRef(new Set<number>());
  const [waiting, setWaiting] = useState(false);
  // The session could not start (policy, update required): no listing will come.
  const [failed, setFailed] = useState(false);
  const [remoteSep, setRemoteSep] = useState("/");
  const localSep = navigator.userAgent.includes("Windows") ? "\\" : "/";
  const [local, setLocal] = useState<{ path: string; entries: Entry[] }>({ path: "", entries: [] });
  const [remote, setRemote] = useState<{ path: string; entries: Entry[] }>({ path: "", entries: [] });
  const [localHome, setLocalHome] = useState("");
  const [remoteHome, setRemoteHome] = useState("");
  const [localBackStack, setLocalBackStack] = useState<string[]>([]);
  const [remoteBackStack, setRemoteBackStack] = useState<string[]>([]);
  const [localRecent, setLocalRecent] = useState<string[]>([]);
  const [remoteRecent, setRemoteRecent] = useState<string[]>([]);
  const localPathRef = useRef("");
  const [toDelete, setToDelete] = useState<{ remote: boolean; items: Entry[] } | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [hostname, setHostname] = useState("");
  const remotePathRef = useRef("");
  // Remote folders being deleted: job id -> [folder path, separator].
  const dirDeletes = useRef(new Map<number, [string, string]>());

  const recordRecent = (setter: React.Dispatch<React.SetStateAction<string[]>>, path: string) => {
    if (!path || path === DRIVES) return;
    setter((prev) => [path, ...prev.filter((p) => p !== path)].slice(0, 12));
  };

  const loadLocal = useCallback(async (path: string, opts?: { pushHistory?: boolean }) => {
    const prevPath = localPathRef.current;
    try {
      const r = await invoke<{ path: string; entries: Entry[] }>("fs_local_dir", { path, hidden: false });
      const resolved = r.path || path;
      if (opts?.pushHistory !== false && prevPath && prevPath !== resolved) {
        setLocalBackStack((s) => [...s.slice(-30), prevPath]);
      }
      localPathRef.current = resolved;
      recordRecent(setLocalRecent, resolved);
      setLocal({ path: resolved, entries: sortEntries(r.entries) });
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  const loadRemote = useCallback(
    (path: string, opts?: { pushHistory?: boolean }) => {
      const prevPath = remotePathRef.current;
      if (opts?.pushHistory !== false && prevPath && prevPath !== path) {
        setRemoteBackStack((s) => [...s.slice(-30), prevPath]);
      }
      remotePathRef.current = path;
      invoke("fs_remote_dir", { key, path, hidden: false }).catch((e) => setError(errorText(e)));
    },
    [key],
  );

  useEffect(() => {
    let alive = true;
    const sub = subscribe("session", (e) => {
      const p = e.payload;
      switch (e.name) {
        case "peer_info": {
          // The host lists its home folder by itself right after login (`folder_files`). A
          // password prompt the core showed while the customer could still click Accept is over.
          clearTimeout(pwTimer.current);
          setPassword(null);
          setConnected(true);
          setHostname(p.hostname);
          const win = (p.platform ?? "").toLowerCase().includes("win");
          setRemoteSep(win ? "\\" : "/");
          break;
        }
        case "folder_files":
          // A job's own file list (id = job id) gives its total size; listings come with id 0.
          if (dirDeletes.current.has(p.id)) {
            // The folder's files (names relative to it): remove each, then the emptied folders.
            const [dir, sep] = dirDeletes.current.get(p.id)!;
            dirDeletes.current.delete(p.id);
            const files: Entry[] = p.entries ?? [];
            Promise.all(files.map((f) => invoke("fs_remove", { key, id: p.id, path: join(dir, f.name, sep), isRemote: true, isDir: false })))
              .then(() => invoke("fs_remove_empty_dirs", { key, id: p.id, path: dir, isRemote: true }))
              .catch((e) => setError(errorText(e)));
          } else if (p.id) setJobs((js) => js.map((j) => (j.id === p.id && p.total_size ? { ...j, total: p.total_size } : j)));
          else if (!p.is_local && !p.only_count) {
            remotePathRef.current = p.path;
            setRemoteHome((h) => h || p.path);
            recordRecent(setRemoteRecent, p.path);
            setRemote({ path: p.path, entries: sortEntries(p.entries ?? []) });
          }
          break;
        case "job_progress":
          setJobs((js) => js.map((j) => (j.id === p.id ? { ...j, done: p.finished_size, speed: p.speed } : j)));
          break;
        case "job_done":
          creates.current.delete(p.id);
          setJobs((js) => js.map((j) => (j.id === p.id ? { ...j, state: "done", done: j.total || j.done } : j)));
          loadRemote(remotePathRef.current, { pushHistory: false });
          setLocal((l) => (loadLocal(l.path, { pushHistory: false }), l));
          break;
        case "job_error":
          // No job: the remote refused to list a folder (e.g. Tether's own files there).
          if (!p.id || creates.current.delete(p.id)) setError(errorText(p.err));
          setJobs((js) => js.map((j) => (j.id === p.id ? { ...j, state: "error", err: p.err } : j)));
          break;
        case "override_file":
          // Never overwritten without asking; the job waits for the answer.
          setExisting((q) => [...q, p]);
          break;
        case "msgbox":
          if (p.type === "input-password" || p.type === "re-input-password") {
            const why = passwordWhy(p.text, false) ?? (p.type === "re-input-password" && !typed.current ? "The password of your session does not work here any more (a one-time password changes after each login)." : null);
            const show = () => setPassword({ wrong: p.type === "re-input-password" && typed.current, why });
            clearTimeout(pwTimer.current);
            // Opened from a session: the core asks first, then the host lets it join without a password.
            if (p.type === "input-password" && !p.text) pwTimer.current = window.setTimeout(show, RESUME_GRACE_MS);
            else show();
          }
          else if (p.type.startsWith("wait")) setWaiting(true);
          else if (p.type === "error") setError(p.text);
          break;
      }
    });
    (async () => {
      const home = await invoke<string>("fs_home_dir");
      setLocalHome(home);
      loadLocal(home, { pushHistory: false });
      await sub.ready;
      // StrictMode's discarded first run must not start (and consume the pending login of) a session.
      if (!alive) return;
      await invoke("session_start", { key, peer, conn: "file-transfer", webcodecs: [], video: videoChannel(() => {}) });
    })().catch((e) => alive && (setFailed(true), setError(errorText(e))));
    return () => {
      alive = false;
      sub.off();
      clearTimeout(pwTimer.current);
      invoke("session_close", { key });
    };
  }, [key, peer, loadLocal, loadRemote]);

  const transfer = (side: "local" | "remote", es: Entry[]) => {
    const upload = side === "local";
    const queued = es.map((e): Job => ({
      id: nextJob++,
      name: e.name,
      upload,
      from: join(upload ? local.path : remote.path, e.name, upload ? localSep : remoteSep),
      to: join(upload ? remote.path : local.path, e.name, upload ? remoteSep : localSep),
      total: isDir(e) ? 0 : e.size,
      done: 0,
      speed: 0,
      state: "queued",
    }));
    setJobs((js) => [...queued.reverse(), ...js]);
  };

  // Start queued jobs (oldest first) while fewer than MAX_RUNNING run.
  useEffect(() => {
    const free = MAX_RUNNING - jobs.filter((j) => j.state === "running").length;
    const start = jobs.filter((j) => j.state === "queued").reverse().slice(0, Math.max(0, free));
    if (!start.length) return;
    const ids = new Set(start.map((j) => j.id));
    setJobs((js) => js.map((j) => (ids.has(j.id) ? { ...j, state: "running" } : j)));
    for (const j of start) {
      invoke("fs_transfer", { key, id: j.id, path: j.from, to: j.to, fileNum: 0, hidden: false, isRemote: !j.upload }).catch((err) =>
        setJobs((js) => js.map((x) => (x.id === j.id ? { ...x, state: "error", err: errorText(err) } : x))),
      );
    }
  }, [jobs, key]);

  const cancel = (j: Job) => {
    // The core reports nothing for a cancelled job: end it here so the queue moves on.
    if (j.state === "running") invoke("fs_cancel", { key, id: j.id }).catch((e) => setError(errorText(e)));
    setJobs((js) => js.map((x) => (x.id === j.id ? { ...x, state: "error", err: "Cancelled" } : x)));
  };

  const answerExisting = (x: Existing, overwrite: boolean, rest: boolean) => {
    setExisting((q) => q.filter((y) => y !== x));
    invoke("fs_override", { key, id: x.id, fileNum: x.file_num, needOverride: overwrite, remember: rest, isUpload: x.is_upload }).catch((e) => setError(errorText(e)));
  };

  const removeItems = (isRemote: boolean, es: Entry[]) => {
    setToDelete(null);
    const base = isRemote ? remote.path : local.path;
    const sep = isRemote ? remoteSep : localSep;
    Promise.all(
      es.map((e) => {
        const id = nextJob++;
        const path = join(base, e.name, sep);
        if (isRemote && isDir(e)) dirDeletes.current.set(id, [path, sep]);
        return invoke("fs_remove", { key, id, path, isRemote, isDir: isDir(e) });
      }),
    )
      .catch((e) => setError(errorText(e)))
      .finally(() => setTimeout(() => (isRemote ? loadRemote(remote.path) : loadLocal(local.path)), 300));
  };

  if (password) {
    return (
      <Shell title={formatId(peer)}>
        <form
          className="m-auto w-[340px]"
          onSubmit={(e) => {
            e.preventDefault();
            typed.current = true;
            invoke("session_login", { key, password: pw, remember }).catch((e) => setError(errorText(e)));
            setPassword(null);
            setPw("");
          }}
        >
          <div className="text-callout font-semibold">{t("需要验证密码", "Password required")}</div>
          <div className={`mt-1 text-caption ${password.wrong ? "text-danger" : "text-muted"}`}>
            {password.wrong ? t("密码错误，请重试", "Wrong password, try again") : t("请输入对方设备上显示的临时或固定访问密码", "Enter the one-time password shown on the remote device")}
          </div>
          {password.why && <div className="mt-1 text-footnote">{password.why}</div>}
          <div className="mt-1 text-footnote text-muted">{t("也可请对方直接在屏幕上点击“接受”，验证通过后会自动进入。", "Or ask the person there to click Accept: this window then continues by itself.")}</div>
          <input type="password" autoFocus aria-label={t("密码", "Password")} value={pw} onChange={(e) => setPw(e.target.value)} className="mt-3 h-10 w-full rounded-xl border border-hairline bg-parchment px-3.5 text-caption outline-none focus-visible:border-focus" />
          <label className="mt-3 flex items-center gap-2 text-caption text-muted">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="accent-[var(--accent)]" />
            {t("记住此设备的密码", "Remember password for this device")}
          </label>
          <Button type="submit" variant="primary" className="mt-3 w-full" disabled={!pw}>
            {t("连接", "Connect")}
          </Button>
        </form>
      </Shell>
    );
  }

  return (
    <Shell title={hostname ? `${hostname} · ${formatId(peer)}` : formatId(peer)}>
      {error && (
        <div className="mx-4 mb-2 flex items-center gap-2 rounded-xl bg-danger/10 px-3 py-2 text-caption text-danger">
          <XCircle size={15} /> {error}
          <button className="ml-auto text-footnote underline" onClick={() => setError(null)}>
            {t("关闭", "Dismiss")}
          </button>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3 px-4">
        <Pane
          title={t("本机电脑", "This computer")}
          icon={<HardDrive size={15} />}
          path={local.path}
          sep={localSep}
          entries={local.entries}
          canBack={localBackStack.length > 0}
          recentPaths={localRecent}
          onHome={() => loadLocal(localHome || DRIVES)}
          onBack={() => {
            const prev = localBackStack[localBackStack.length - 1];
            if (!prev) return;
            setLocalBackStack((s) => s.slice(0, -1));
            loadLocal(prev, { pushHistory: false });
          }}
          onNavigate={(target) => loadLocal(target)}
          onOpen={(e) => loadLocal(join(local.path, e.name, localSep))}
          onUp={() => loadLocal(parent(local.path, localSep))}
          onRefresh={() => loadLocal(local.path, { pushHistory: false })}
          onNewFolder={local.path && local.path !== DRIVES ? () => setNewFolder({ remote: false, name: "" }) : undefined}
          onDelete={local.path && local.path !== DRIVES ? (es) => setToDelete({ remote: false, items: es }) : undefined}
          onTransfer={(es) => transfer("local", es)}
          transferIcon={<ArrowUpFromLine size={15} />}
          transferLabel={t("上传", "Upload")}
          onDropFrom="remote"
          onDrop={(names) => transfer("remote", remote.entries.filter((x) => names.includes(x.name)))}
        />
        <Pane
          title={hostname || t("远程设备", "Remote")}
          icon={<HardDrive size={15} />}
          path={remote.path}
          sep={remoteSep}
          entries={remote.entries}
          canBack={remoteBackStack.length > 0}
          recentPaths={remoteRecent}
          onHome={() => loadRemote(remoteHome || DRIVES)}
          onBack={() => {
            const prev = remoteBackStack[remoteBackStack.length - 1];
            if (!prev) return;
            setRemoteBackStack((s) => s.slice(0, -1));
            loadRemote(prev, { pushHistory: false });
          }}
          onNavigate={(target) => loadRemote(target)}
          loading={!connected}
          loadingText={failed ? t("未连接。", "Not connected.") : waiting ? t("正在等待对方点击“接受”…", "Waiting for the person at the remote computer to click Accept…") : t("正在连接…", "Connecting…")}
          onOpen={(e) => loadRemote(join(remote.path, e.name, remoteSep))}
          onUp={() => loadRemote(parent(remote.path, remoteSep))}
          onRefresh={() => loadRemote(remote.path, { pushHistory: false })}
          onTransfer={(es) => transfer("remote", es)}
          transferIcon={<ArrowDownToLine size={15} />}
          transferLabel={t("下载", "Download")}
          onNewFolder={remote.path && remote.path !== DRIVES ? () => setNewFolder({ remote: true, name: "" }) : undefined}
          onDelete={remote.path && remote.path !== DRIVES ? (es) => setToDelete({ remote: true, items: es }) : undefined}
          onDropFrom="local"
          onDrop={(names) => transfer("local", local.entries.filter((x) => names.includes(x.name)))}
        />
      </div>
      <Jobs jobs={jobs} onCancel={cancel} onClear={() => setJobs((js) => js.filter((j) => j.state === "running" || j.state === "queued"))} />
      {newFolder !== null && (
        <Modal width={360} onClose={() => setNewFolder(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const n = newFolder.name.trim();
              if (!n) return;
              setNewFolder(null);
              // One folder in this folder: the core would create a whole path, and reports an
              // existing folder as created.
              const here = newFolder.remote ? remote.entries : local.entries;
              if (/[\\/]/.test(n) || n === "." || n === "..") return setError("A folder name cannot contain / or \\.");
              if (here.some((e) => e.name.toLowerCase() === n.toLowerCase())) return setError(`"${n}" already exists here.`);
              const id = nextJob++;
              creates.current.add(id);
              const path = newFolder.remote ? join(remote.path, n, remoteSep) : join(local.path, n, localSep);
              // The listing is read again when the job reports done (`job_done`).
              invoke("fs_create_dir", { key, id, path, isRemote: newFolder.remote }).catch((e) => setError(errorText(e)));
            }}
          >
            <h2 className="text-headline font-semibold">{t("新建文件夹", "New folder")}</h2>
            <p className="mt-2 text-callout text-muted">
              {t(`将在${newFolder.remote ? "远程设备" : "本机电脑"}的 ${(newFolder.remote ? remote.path : local.path) || "当前目录"} 中创建。`, `Created on ${newFolder.remote ? "the remote device" : "this computer"} in ${(newFolder.remote ? remote.path : local.path) || "the current folder"}.`)}
            </p>
            <TextField className="mt-4" aria-label={t("文件夹名称", "Folder name")} placeholder={t("输入文件夹名称", "Folder name")} value={newFolder.name} onChange={(e) => setNewFolder({ ...newFolder, name: e.target.value.slice(0, 255) })} />
            <div className="mt-6 flex gap-2">
              <Button type="button" className="flex-1" onClick={() => setNewFolder(null)}>
                {t("取消", "Cancel")}
              </Button>
              <Button type="submit" variant="primary" className="flex-1" disabled={!newFolder.name.trim()}>
                {t("创建", "Create")}
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {existing[0] && <Overwrite key={`${existing[0].id}:${existing[0].file_num}`} x={existing[0]} onAnswer={(o, rest) => answerExisting(existing[0], o, rest)} />}
      {toDelete && (
        <Modal width={360} onClose={() => setToDelete(null)}>
          <h2 className="text-headline font-semibold">
            {toDelete.items.length === 1
              ? t(`确定删除“${toDelete.items[0].name}”？`, `Delete "${toDelete.items[0].name}"?`)
              : t(`确定删除选中的 ${toDelete.items.length} 项？`, `Delete ${toDelete.items.length} items?`)}
          </h2>
          <p className="mt-2 text-callout text-muted">
            {t(
              `将从${toDelete.remote ? "远程设备" : "本机电脑"}永久删除${toDelete.items.some(isDir) ? "（包含文件夹内全部内容）" : ""}，此操作不可撤销。`,
              `${toDelete.items.length === 1 ? "It is" : "They are"} deleted on ${toDelete.remote ? "the remote device" : "this computer"}${toDelete.items.some(isDir) ? ", folders with everything in them" : ""}. This cannot be undone.`,
            )}
          </p>
          <div className="mt-6 flex gap-2">
            <Button className="flex-1" onClick={() => setToDelete(null)}>
              {t("取消", "Cancel")}
            </Button>
            <Button variant="danger" className="flex-1" data-autofocus onClick={() => removeItems(toDelete.remote, toDelete.items)}>
              {t("删除", "Delete")}
            </Button>
          </div>
        </Modal>
      )}
    </Shell>
  );
}

/** A file with this name exists at the destination: overwrite or skip, for this file or the rest of the job. Escape skips. */
function Overwrite({ x, onAnswer }: { x: Existing; onAnswer: (overwrite: boolean, rest: boolean) => void }) {
  const { t } = useLang();
  const [rest, setRest] = useState(false);
  return (
    <Modal width={400} onClose={() => onAnswer(false, false)}>
      <h2 className="text-headline font-semibold">{t("覆盖已有文件？", "Replace the existing file?")}</h2>
      <p className="mt-2 break-all font-mono text-caption">{x.to}</p>
      <p className="mt-2 text-callout text-muted">
        {t(
          `${x.is_upload ? "远程设备" : "本机电脑"}已存在同名文件${x.is_identical ? "（内容相同）" : ""}。覆盖将替换原文件且不可撤销。`,
          `A file with this name already exists on ${x.is_upload ? "the remote device" : "this computer"}${x.is_identical ? " and has the same content" : ""}. Overwriting replaces it; this cannot be undone.`,
        )}
      </p>
      <label className="mt-4 flex items-center gap-2 text-caption">
        <input type="checkbox" checked={rest} onChange={(e) => setRest(e.target.checked)} className="accent-[var(--accent)]" />
        {t("对本次传输中的其余冲突执行相同操作", "Do the same for the rest of this transfer")}
      </label>
      <div className="mt-6 flex gap-2">
        <Button className="flex-1" onClick={() => onAnswer(false, rest)}>
          {t("跳过", "Skip")}
        </Button>
        <Button variant="danger" className="flex-1" onClick={() => onAnswer(true, rest)}>
          {t("覆盖", "Overwrite")}
        </Button>
      </div>
    </Modal>
  );
}

function sortEntries(e: Entry[]) {
  return [...e].sort((a, b) => Number(isDir(b)) - Number(isDir(a)) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  const { t } = useLang();
  return (
    <div className="flex h-full flex-col">
      <TitleBar>
        <Logo size={20} />
        <span className="text-caption font-semibold">{t("文件传输", "File transfer")}</span>
        <span className="truncate text-caption text-muted">{title}</span>
      </TitleBar>
      {children}
    </div>
  );
}

interface PaneProps {
  title: string;
  icon: React.ReactNode;
  path: string;
  sep: string;
  entries: Entry[];
  canBack: boolean;
  recentPaths: string[];
  loading?: boolean;
  loadingText?: string;
  onHome: () => void;
  onBack: () => void;
  onNavigate: (path: string) => void;
  onOpen: (e: Entry) => void;
  onUp: () => void;
  onRefresh: () => void;
  onTransfer: (es: Entry[]) => void;
  transferIcon: React.ReactNode;
  transferLabel: string;
  onNewFolder?: () => void;
  onDelete?: (es: Entry[]) => void;
  onDropFrom: "local" | "remote";
  onDrop: (names: string[]) => void;
}

function Pane(p: PaneProps) {
  const { t } = useLang();
  const [over, setOver] = useState(false);
  const [sel, setSel] = useState(emptySelection);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState(p.path === DRIVES ? "" : p.path);
  const [historyOpen, setHistoryOpen] = useState(false);
  const addrInputRef = useRef<HTMLInputElement>(null);
  const addrWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setSel(emptySelection);
    setMenu(null);
    setDraft(p.path === DRIVES ? "" : p.path);
  }, [p.path]);
  useEffect(() => {
    if (!historyOpen) return;
    const close = (ev: MouseEvent) => {
      if (addrWrapRef.current && !addrWrapRef.current.contains(ev.target as Node)) setHistoryOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [historyOpen]);
  const submitPath = () => {
    if (p.loading) return;
    const target = normalizeInputPath(draft, p.sep);
    setHistoryOpen(false);
    p.onNavigate(target);
    addrInputRef.current?.blur();
  };
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);
  const names = p.entries.map((e) => e.name);
  const selected = p.entries.filter((e) => sel.names.includes(e.name));
  const n = selected.length;
  const onKey = (ev: React.KeyboardEvent) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "a") setSel(selectAll(names, sel));
    else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") setSel(moveSelect(names, sel, ev.key === "ArrowDown" ? 1 : -1, ev.shiftKey));
    else if (ev.key === "Enter" && n) n === 1 && isDir(selected[0]) ? p.onOpen(selected[0]) : p.onTransfer(selected);
    else if (ev.key === "Delete" && n && p.onDelete) p.onDelete(selected);
    else if (ev.key === "Escape" && n) setSel(emptySelection);
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  };
  return (
    <div
      className={`flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-tile transition ${over ? "border-accent ring-2 ring-accent/30" : "border-hairline"}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(`x-tether/${p.onDropFrom}`)) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const d = e.dataTransfer.getData(`x-tether/${p.onDropFrom}`);
        if (d) p.onDrop(JSON.parse(d));
      }}
    >
      <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
        <span className="shrink-0 text-muted">{p.icon}</span>
        <span className="min-w-0 truncate text-caption font-semibold" title={p.title}>{p.title}</span>
        <div className="flex-1" />
        {p.onNewFolder && (
          <IconButton label={t("新建文件夹", "New folder")} onClick={p.onNewFolder}>
            <FolderPlus size={15} />
          </IconButton>
        )}
        {p.onDelete && n > 0 && (
          <IconButton label={n > 1 ? t(`删除 ${n} 项`, `Delete ${n} items`) : t("删除", "Delete")} onClick={() => p.onDelete!(selected)}>
            <Trash2 size={15} />
          </IconButton>
        )}
        <Button size="sm" variant="primary" disabled={!n} onClick={() => p.onTransfer(selected)}>
          {p.transferIcon} {p.transferLabel}
          {n > 1 ? t(` (${n} 项)`, ` ${n} items`) : ""}
        </Button>
      </div>
      <div className="flex items-center gap-1 border-b border-hairline px-2 py-1.5">
        <IconButton label={t("主目录", "Home")} disabled={p.loading} onClick={p.onHome}>
          <Home size={15} />
        </IconButton>
        <IconButton label={t("后退", "Back")} disabled={p.loading || !p.canBack} onClick={p.onBack}>
          <ArrowLeft size={15} />
        </IconButton>
        <IconButton label={t("返回上级", "Up")} disabled={p.loading} onClick={p.onUp}>
          <ArrowUp size={15} />
        </IconButton>
        <div ref={addrWrapRef} className="relative flex min-w-0 flex-1 items-center rounded-lg border border-hairline bg-parchment/70 px-2 focus-within:border-focus focus-within:bg-tile">
          <Monitor size={14} className="mr-1.5 shrink-0 text-accent" />
          <input
            ref={addrInputRef}
            type="text"
            value={draft}
            disabled={p.loading}
            aria-label={t(`${p.title}路径地址栏`, `${p.title} path`)}
            placeholder={p.sep === "\\" ? t("输入路径按回车，如 C:\\Users", "Type path and press Enter, e.g. C:\\Users") : t("输入路径按回车，如 /Users", "Type path and press Enter, e.g. /Users")}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitPath();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setDraft(p.path === DRIVES ? "" : p.path);
                setHistoryOpen(false);
                e.currentTarget.blur();
              }
            }}
            className="h-7 min-w-0 flex-1 bg-transparent font-mono text-footnote text-ink outline-none placeholder:text-muted/70"
          />
          <button
            type="button"
            disabled={p.loading}
            title={t("历史路径 / 磁盘列表", "Recent paths / Drives")}
            onClick={() => setHistoryOpen((o) => !o)}
            className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted hover:bg-tile hover:text-ink disabled:opacity-40"
          >
            <ChevronDown size={13} />
          </button>
          <button
            type="button"
            disabled={p.loading}
            title={t("刷新当前目录", "Refresh")}
            onClick={p.onRefresh}
            className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted hover:bg-tile hover:text-ink disabled:opacity-40"
          >
            <RefreshCw size={13} />
          </button>
          {historyOpen && (
            <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-56 overflow-y-auto rounded-xl border border-hairline bg-tile py-1 shadow-float">
              <button
                type="button"
                onClick={() => {
                  setHistoryOpen(false);
                  p.onNavigate(DRIVES);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-footnote hover:bg-parchment"
              >
                <HardDrive size={13} className="shrink-0 text-accent" />
                <span>{t("此电脑 / 磁盘驱动器", "This PC / Drives")}</span>
              </button>
              {p.recentPaths.length > 0 && <div className="my-1 border-t border-hairline" />}
              {p.recentPaths.map((rp) => (
                <button
                  key={rp}
                  type="button"
                  onClick={() => {
                    setHistoryOpen(false);
                    p.onNavigate(rp);
                  }}
                  title={rp}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-footnote hover:bg-parchment ${rp === p.path ? "bg-accent/10 text-accent" : ""}`}
                >
                  <Folder size={13} className="shrink-0 text-muted" />
                  <span className="truncate">{rp}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div
        role="listbox"
        aria-multiselectable
        aria-label={p.title}
        tabIndex={0}
        onKeyDown={onKey}
        className="min-h-0 flex-1 select-none overflow-y-auto py-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/30"
      >
        {p.loading ? (
          <div className="grid h-full place-items-center px-4 text-center text-caption text-muted">{p.loadingText ?? t("正在连接…", "Connecting…")}</div>
        ) : p.entries.length === 0 ? (
          <div className="grid h-full place-items-center text-caption text-muted">{t("空文件夹", "Empty folder")}</div>
        ) : (
          p.entries.map((e) => (
            <div
              key={e.name}
              role="option"
              aria-selected={sel.names.includes(e.name)}
              ref={sel.cursor === e.name ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              draggable
              onDragStart={(ev) => {
                // Dragging a selected row takes the whole selection, any other row only itself.
                const drag = sel.names.includes(e.name) ? sel.names : [e.name];
                if (drag.length === 1) setSel(clickSelect(names, sel, e.name));
                ev.dataTransfer.setData(`x-tether/${p.onDropFrom === "local" ? "remote" : "local"}`, JSON.stringify(drag));
              }}
              onClick={(ev) => setSel(clickSelect(names, sel, e.name, { toggle: ev.ctrlKey || ev.metaKey, range: ev.shiftKey }))}
              onContextMenu={(ev) => {
                ev.preventDefault();
                if (!sel.names.includes(e.name)) setSel(clickSelect(names, sel, e.name));
                setMenu({ x: Math.min(ev.clientX, window.innerWidth - 180), y: Math.min(ev.clientY, window.innerHeight - 200) });
              }}
              onDoubleClick={() => (isDir(e) ? p.onOpen(e) : p.onTransfer([e]))}
              className={`mx-1 flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-caption ${sel.names.includes(e.name) ? "bg-accent/15" : "hover:bg-parchment"}`}
            >
              {isDir(e) ? <Folder size={16} className="shrink-0 text-accent" /> : <File size={16} className="shrink-0 text-muted" />}
              <span className="min-w-0 flex-1 truncate" title={e.name}>
                {e.name}
              </span>
              <span className="w-20 shrink-0 text-right font-mono text-footnote text-muted">{isDir(e) ? "" : fmtSize(e.size)}</span>
            </div>
          ))
        )}
      </div>
      {menu && (
        <div
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-50 w-44 overflow-hidden rounded-xl border border-hairline bg-tile py-1 shadow-float text-caption"
          onClick={(ev) => ev.stopPropagation()}
        >
          {n === 1 && isDir(selected[0]) && (
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-parchment"
              onClick={() => {
                setMenu(null);
                p.onOpen(selected[0]);
              }}
            >
              <Folder size={14} className="text-accent" /> {t("打开文件夹", "Open folder")}
            </button>
          )}
          {n > 0 && (
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-parchment"
              onClick={() => {
                setMenu(null);
                p.onTransfer(selected);
              }}
            >
              {p.transferIcon} {p.transferLabel}
              {n > 1 ? t(` (${n} 项)`, ` (${n})`) : ""}
            </button>
          )}
          {n > 0 && (
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-parchment"
              onClick={() => {
                setMenu(null);
                const sep = p.path.includes("\\") ? "\\" : "/";
                navigator.clipboard.writeText(selected.map((e) => join(p.path, e.name, sep)).join("\n")).catch(() => {});
              }}
            >
              {t("复制路径", "Copy path")}
            </button>
          )}
          {p.onNewFolder && (
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-parchment"
              onClick={() => {
                setMenu(null);
                p.onNewFolder?.();
              }}
            >
              <FolderPlus size={14} /> {t("新建文件夹", "New folder")}
            </button>
          )}
          {p.onDelete && n > 0 && (
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-danger hover:bg-danger/10"
              onClick={() => {
                setMenu(null);
                p.onDelete?.(selected);
              }}
            >
              <Trash2 size={14} /> {n > 1 ? t(`删除 (${n} 项)`, `Delete (${n})`) : t("删除", "Delete")}
            </button>
          )}
          <div className="my-1 border-t border-hairline" />
          <button
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-parchment"
            onClick={() => {
              setMenu(null);
              p.onRefresh();
            }}
          >
            <RefreshCw size={14} /> {t("刷新", "Refresh")}
          </button>
        </div>
      )}
    </div>
  );
}

function Jobs({ jobs, onCancel, onClear }: { jobs: Job[]; onCancel: (j: Job) => void; onClear: () => void }) {
  const { t } = useLang();
  if (!jobs.length) return <div className="h-4" />;
  const finished = jobs.filter((j) => j.state === "done" || j.state === "error").length;
  const total = jobs.reduce((a, j) => a + j.total, 0);
  const done = jobs.reduce((a, j) => a + (j.state === "done" ? j.total : Math.min(j.done, j.total)), 0);
  return (
    <div className="m-4 mt-3 max-h-40 overflow-y-auto rounded-2xl border border-hairline bg-tile">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-caption">
          <span className="font-semibold">{t("传输队列", "Transfers")}</span>
          <span className="ml-2 text-muted" data-testid="ft-overall">
            {t(`已完成 ${finished} / ${jobs.length}`, `${finished} of ${jobs.length} finished`)}{total && finished < jobs.length ? ` · ${Math.floor((done / total) * 100)}%` : ""}
          </span>
        </span>
        <button className="text-footnote text-muted hover:text-ink" onClick={onClear}>
          {t("清除已完成", "Clear finished")}
        </button>
      </div>
      {jobs.map((j) => {
        const pct = j.total ? Math.min(100, (j.done / j.total) * 100) : j.state === "done" ? 100 : 0;
        return (
          <div key={j.id} className="flex items-center gap-3 border-t border-hairline px-3 py-2 text-caption">
            {j.upload ? <ArrowUpFromLine size={14} className="text-muted" /> : <ArrowDownToLine size={14} className="text-muted" />}
            <span className="w-48 truncate" title={j.name}>
              {j.name}
            </span>
            <div role="progressbar" aria-label={j.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className="h-1.5 flex-1 overflow-hidden rounded-full bg-parchment">
              <div className={`h-full origin-left transition-transform ${j.state === "error" ? "bg-danger" : "bg-accent"}`} style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
            <span className="w-24 text-right font-mono text-footnote text-muted">
              {j.state === "queued" ? t("排队中", "Queued") : j.state === "running" ? `${fmtSize(j.speed)}/s` : j.state === "done" ? <CheckCircle2 size={15} className="ml-auto text-ok" /> : <span className="text-danger">{j.err ?? t("失败", "failed")}</span>}
            </span>
            {(j.state === "running" || j.state === "queued") && (
              <button aria-label={t(`取消 ${j.name}`, `Cancel ${j.name}`)} className="text-muted hover:text-danger" onClick={() => onCancel(j)}>
                <XCircle size={15} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
