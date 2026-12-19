import { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { save } from "@tauri-apps/plugin-dialog";
import { useApp } from "../App";
import { api, host, inTauri, invoke, type Device } from "../lib/ipc";
import { actionLabel, alarmLabel, duration, matches, sessions, toCsv, type AuditEvent, type Row } from "../lib/sessions";
import { paginate } from "../lib/paging";
import { Badge, Button, ErrorText, IconButton, PageHeader, Pager, Segmented, Sub, Table, TextField } from "../components/ui";

type Range = "1" | "7" | "30" | "90";
const LIMIT = 5000;

export function Sessions() {
  const { toast } = useApp();
  const [range, setRange] = useState<Range>("7");
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  // Relays that cut their answer by size (response header X-Audit-Truncated).
  const [cut, setCut] = useState<string[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const load = () => {
    setError(null);
    setEvents(null);
    const since = Math.floor(Date.now() / 1000) - +range * 86400;
    invoke<{ events: AuditEvent[]; failed: string[]; truncated?: string[] }>("audit_all", { since, limit: LIMIT }).then(
      (r) => {
        setEvents(r.events);
        setFailed(r.failed);
        setCut(r.truncated ?? []);
      },
      (e) => setError(e.message),
    );
    api.devices().then((r) => setDevices(r.devices), () => {});
  };
  useEffect(load, [range]);

  const all = events ? sessions(events) : [];
  const rows = all.filter((r) => matches(r, q));
  useEffect(() => setPage(0), [q, range]);
  const pg = paginate(rows, page);
  const os = new Map(devices.map((d) => [d.id.replace(/\s+/g, ""), d]));
  const device = (r: Row) => os.get(r.id.replace(/\s+/g, ""));

  const exportCsv = async () => {
    const name = `tether-sessions-${new Date().toISOString().slice(0, 10)}.csv`;
    const text = toCsv(rows);
    if (!inTauri) {
      const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type: "text/csv" })), download: name });
      a.click();
      return;
    }
    const p = await save({ defaultPath: name, filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (!p) return;
    try {
      await invoke("text_save", { path: p, text });
      // Recorded on the relays as this person's export (Manage's own record).
      invoke("audit_export", { what: "sessions", rows: rows.length }).catch(() => {});
      toast(`Saved ${rows.length} rows`);
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <>
      <PageHeader title="会话日志" sub="由受控端上报给中继服务器的远程连接与文件传输记录（仅供审计参考）。">
        <Button size="sm" onClick={exportCsv} disabled={!rows.length}>
          <Download size={14} /> 导出 CSV
        </Button>
        <IconButton label="刷新" onClick={load}>
          <RefreshCw size={16} />
        </IconButton>
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <TextField className="max-w-64 rounded-full" placeholder="搜索主机、操作人、IP…" title="搜索主机或操作人 ID、名称、IP、文件路径" aria-label="搜索会话" value={q} onChange={(e) => setQ(e.target.value)} />
        <Segmented<Range>
          label="时间范围"
          value={range}
          onChange={setRange}
          options={[
            { value: "1", label: "24 小时" },
            { value: "7", label: "7 天" },
            { value: "30", label: "30 天" },
            { value: "90", label: "90 天" },
          ]}
        />
      </div>
      <p className="mb-4 text-caption text-muted" data-testid="sessions-summary">
        {events ? (
          <>
            显示 <span className="font-semibold text-ink">{rows.length}</span> / {all.length} 条记录
            {all.length >= LIMIT && ` · 每个中继最多返回最新 ${LIMIT} 条；请缩短时间范围`}
            {all.length < LIMIT && cut.length > 0 && ` · ${cut.map(host).join(", ")} 返回结果已截断；请缩短时间范围`}
            {q && (
              <button className="ml-2 text-accent" onClick={() => setQ("")}>
                清除搜索
              </button>
            )}
          </>
        ) : error ? null : (
          "正在从各中继读取会话日志…"
        )}
      </p>
      <div className="mb-4 flex flex-col gap-1">
        <ErrorText error={error} />
        {failed.map((f) => (
          <ErrorText key={f} error={`部分中继会话日志读取失败：${f}`} />
        ))}
      </div>
      <Table head={["时间", "受控主机", "主控端", "操作", "时长"]} empty={events && !rows.length ? (q ? "没有匹配的会话记录。" : "该时间范围内暂无会话记录。") : false}>
        {pg.items.map((r) => {
          const d = device(r);
          return (
            <tr key={`${r.nonce ?? ""}|${r.uuid}|${r.conn_id}|${r.action}|${r.ts}`} data-testid="session-row">
              <td className="whitespace-nowrap" title={r.relay ? `Logged by ${host(r.relay)}` : undefined}>
                <p>{new Date(r.ts * 1000).toLocaleDateString()}</p>
                <Sub>{new Date(r.ts * 1000).toLocaleTimeString()}</Sub>
              </td>
              <td>
                <p className="whitespace-nowrap font-mono">{r.id || "–"}</p>
                {d && <p className="text-footnote text-muted">{d.os}</p>}
                <div title={r.src ? `Host posted from ${r.src}` : undefined}>
                  <Sub mono>{r.ip || "–"}</Sub>
                </div>
              </td>
              <td>
                {r.peer_name && <p>{r.peer_name}</p>}
                <p className="whitespace-nowrap font-mono text-footnote text-muted">{r.peer_id || "–"}</p>
              </td>
              <td>
                <span className="flex items-center gap-1.5">
                  {actionLabel(r)}
                  {r.conn_type && r.conn_type !== "remote" && <Badge>{r.conn_type.replace("_", " ")}</Badge>}
                  {r.kind === "alarm" && <Badge tone="warn">{alarmLabel(r.typ)}</Badge>}
                </span>
                {r.path != null && (
                  <p className="select-text break-all font-mono text-footnote text-muted" title={r.files?.map((f) => f[0]).join("\n")}>
                    {r.path || "(clipboard)"}
                    {r.num != null && ` · ${r.num} file${r.num === 1 ? "" : "s"}`}
                  </p>
                )}
                {r.kind === "alarm" && r.info && <p className="select-text break-all font-mono text-footnote text-muted">{r.info}</p>}
              </td>
              <td className="whitespace-nowrap">{duration(r.duration)}</td>
            </tr>
          );
        })}
      </Table>
      <Pager {...pg} onPage={setPage} noun="events" />
    </>
  );
}
