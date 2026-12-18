// Settings → Diagnostics: what support needs to know about this install and its network path.
import { useEffect, useState } from "react";
import { invoke } from "../lib/ipc";
import { errorText, isOn, usePolicy } from "../lib/policy";
import { Button, StatusDot, TextField, Toggle } from "../components/ui";
import { updateApi, updateLine, type UpdateStatus } from "../components/UpdateCard";
import { useLang } from "../lib/i18n";

interface Route {
  url: string;
  via_proxy: boolean;
  ok: boolean;
  error: string;
  ms: number;
  at: number;
}

interface Info {
  version: string;
  id: string;
  os: string;
  policy: { serial: number; group: string | null; sources: string[] };
  relay: string;
  proxy: string | null;
  dns: { host: string; addrs?: string[]; error?: string; ms: number };
  routes: Route[];
  errors: string[];
  verboseUntil: number;
  logDir: string;
}

function Line({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-4 border-b border-hairline py-2 text-caption last:border-0">
      <div className="w-36 shrink-0 text-muted">{k}</div>
      <div className="min-w-0 flex-1 break-words font-mono text-footnote leading-5">{children}</div>
    </div>
  );
}

function Routes({ routes }: { routes: Route[] }) {
  const { t } = useLang();
  if (!routes.length) return <div className="py-2 text-caption text-muted">{t("暂无连接尝试记录。", "No connection attempts yet.")}</div>;
  return (
    <table className="w-full text-left text-footnote">
      <thead className="text-muted">
        <tr>
          <th className="py-1.5 font-normal">{t("路由地址", "Route")}</th>
          <th className="py-1.5 font-normal">{t("方式", "Via")}</th>
          <th className="py-1.5 text-right font-normal">{t("耗时", "Time")}</th>
        </tr>
      </thead>
      <tbody>
        {routes.map((r, i) => (
          <tr key={i} className="border-t border-hairline align-top" title={r.error || undefined}>
            <td className="py-1.5 pr-3">
              <span className="flex items-center gap-2">
                <StatusDot tone={r.ok ? "ok" : "danger"} />
                <span className="font-mono">{r.url}</span>
              </span>
              {r.error && <div className="mt-0.5 pl-3.5 text-danger">{r.error}</div>}
            </td>
            <td className="py-1.5 pr-3">{r.via_proxy ? t("代理", "Proxy") : t("直连", "Direct")}</td>
            <td className="py-1.5 text-right tabular-nums">{r.ms} ms</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Diagnostics() {
  const { t } = useLang();
  const eff = usePolicy();
  const [info, setInfo] = useState<Info | null>(null);
  const [up, setUp] = useState<UpdateStatus | null>(null);
  useEffect(() => void updateApi.status().then((s) => s && setUp(s)).catch(() => {}), []);
  const [test, setTest] = useState<{ routes: Route[] } | null>(null);
  const [testing, setTesting] = useState(false);
  const [ticket, setTicket] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => invoke<Info>("diag_info").then(setInfo).catch(() => {});
  useEffect(() => {
    load();
  }, []);

  const run = async (f: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await f() });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const verbose = !!info && info.verboseUntil * 1000 > Date.now();

  return (
    <div className="space-y-6">
      <section>
        <Line k={t("软件版本", "Version")}>{info?.version ?? "…"}</Line>
        <Line k={t("更新状态", "Updates")}>
          <span className={up?.stale ? "text-warn" : ""}>{up ? `${updateLine(up)}${up.serial ? ` Release index ${up.serial}.` : ""}${up.phase && up.phase !== "idle" ? ` (${up.phase})` : ""}` : "…"}</span>
        </Line>
        <Line k={t("设备代码", "ID")}>{info?.id}</Line>
        <Line k={t("操作系统", "System")}>{info?.os}</Line>
        <Line k={t("当前策略", "Policy")}>
          {info ? `serial ${info.policy.serial}${info.policy.group ? `, group ${info.policy.group}` : ""} (${info.policy.sources.join(", ")})` : ""}
        </Line>
        <Line k={t("中继服务器", "Server")}>{info?.relay}</Line>
        <Line k={t("代理设置", "Proxy")}>{info ? info.proxy ?? t("无（直连）", "none, direct connection") : ""}</Line>
        <Line k="DNS">{info ? (info.dns.error ? `${t("解析失败：", "failed: ")}${info.dns.error}` : `${info.dns.addrs?.join(", ")} (${info.dns.ms} ms)`) : ""}</Line>
      </section>

      <section>
        <div className="flex items-center justify-between">
          <h3 className="text-callout font-semibold">{t("服务器连接路由", "Connection routes")}</h3>
          <Button
            size="sm"
            disabled={testing}
            onClick={async () => {
              setTesting(true);
              setTest(await invoke<{ routes: Route[] }>("diag_test").catch(() => ({ routes: [] })));
              setTesting(false);
              load();
            }}
          >
            {testing ? t("正在测试…", "Testing…") : t("测试连接", "Test connection")}
          </Button>
        </div>
        <p className="mt-1 text-caption text-muted">{test ? t("刚刚实测的所有服务器路由结果：", "Every route to the server, connected just now:") : t("本窗口最近的连接尝试：", "Recent attempts by this window:")}</p>
        <div className="mt-2">
          <Routes routes={test?.routes ?? info?.routes ?? []} />
        </div>
      </section>

      {!!info?.errors.length && (
        <section>
          <h3 className="text-callout font-semibold">{t("最近错误与警告", "Recent errors and warnings")}</h3>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-parchment p-3 font-mono text-footnote leading-5">{info.errors.join("\n")}</pre>
        </section>
      )}

      <section>
        {isOn(eff, "diagnostics.verbose-logging") && (
          <div className="flex items-center gap-6 border-b border-hairline py-4">
            <div className="flex-1">
              <div className="text-callout">{t("详细调试日志（1 小时）", "Verbose logging (1 hour)")}</div>
              <div className="mt-0.5 text-caption text-muted">
                {verbose ? t(`已开启至 ${new Date(info!.verboseUntil * 1000).toLocaleTimeString()}。`, `On until ${new Date(info!.verboseUntil * 1000).toLocaleTimeString()}. `) : ""}
                {t("下次启动 RemotePilot 时生效。", "Takes effect when RemotePilot next starts.")}
              </div>
            </div>
            <Toggle label={t("详细调试日志", "Verbose logging")} checked={verbose} onChange={(on) => invoke<number>("diag_verbose", { on }).then(() => load()).catch((e) => setMsg({ ok: false, text: errorText(e) }))} />
          </div>
        )}
        <div className="flex flex-wrap gap-2 pt-4">
          <Button size="sm" variant="ghost" onClick={() => invoke("diag_open_logs").catch((e) => setMsg({ ok: false, text: errorText(e) }))}>
            {t("打开日志目录", "Open log folder")}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => run(async () => `${t("已保存至：", "Saved to ")}${await invoke<string>("diag_export")}`)}>
            {t("导出诊断包", "Export diagnostics")}
          </Button>
        </div>
        {isOn(eff, "diagnostics.upload") && (
          <form
            className="mt-4 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                await invoke("diag_upload", { ticket });
                setTicket("");
                return t("已上传，技术支持人员现在可以查看您的诊断信息。", "Sent. Your support contact can now see the diagnostics.");
              });
            }}
          >
            <TextField
              value={ticket}
              onChange={(e) => setTicket(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8))}
              placeholder={t("8 位工单码", "Ticket code")}
              aria-label={t("支持工单码", "Support ticket code")}
              spellCheck={false}
              className="!h-9 !w-40 shrink-0 font-mono tracking-[0.15em]"
            />
            <Button size="sm" variant="primary" type="submit" disabled={busy || ticket.length !== 8} className="shrink-0 whitespace-nowrap">
              {t("上传给技术支持", "Send to support")}
            </Button>
          </form>
        )}
        {msg && <div className={`mt-3 break-words text-footnote ${msg.ok ? "text-ok" : "text-danger"}`}>{msg.text}</div>}
      </section>
    </div>
  );
}
