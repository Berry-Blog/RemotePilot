import { useState } from "react";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { useApp } from "../App";
import { invoke } from "../lib/ipc";
import { Button, Card, CopyField, ErrorText, Label, PageHeader, TextField } from "../components/ui";
import { ServerKey } from "../components/server-key";

export function Keys() {
  const { state, reload, toast } = useApp();
  const [importPass, setImportPass] = useState("");
  const [error, setError] = useState<string | null>(null);

  const run = async (f: () => Promise<unknown>, ok: string) => {
    setError(null);
    try {
      await f();
      toast(ok);
      await reload();
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <>
      <PageHeader title="密钥管理" sub="私钥永远保留在本机加密库中，切勿泄露。下方展示的公钥可安全用于服务端配置与客户端构建。" />
      <div className="flex flex-col gap-6">
        <Card>
          <h2 className="text-headline font-semibold">管理员公钥 (Admin public key)</h2>
          <p className="mb-3 mt-1 text-caption text-muted">
            填入德国 VPS 的 <code className="font-mono">ADMIN_PUB_KEY</code>（api.env）以及客户端构建变量 <code className="font-mono">TETHER_ADMIN_PUB_KEY</code>。
          </p>
          <CopyField label="管理员公钥" value={state.admin_pub ?? ""} />
          <h2 className="mt-6 text-headline font-semibold">更新签名公钥 (Update signing public key)</h2>
          <p className="mb-3 mt-1 text-caption text-muted">
            用于客户端与便携端构建变量 <code className="font-mono">TETHER_UPDATER_PUB_KEY</code>。
          </p>
          <CopyField label="更新签名公钥" value={state.updater_pub ?? ""} />
        </Card>

        <ServerKey />

        <Card>
          <h2 className="text-headline font-semibold">密钥备份与恢复</h2>
          <p className="mt-1 text-caption text-muted">
            备份文件使用当前主密码加密保护。本地密钥目录：{state.data_dir}
          </p>
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <Button
              onClick={async () => {
                const p = await save({ defaultPath: "remotepilot-manage-keys.tmkeys", filters: [{ name: "RemotePilot 密钥备份", extensions: ["tmkeys"] }] });
                if (p) run(() => invoke("keys_export", { path: p }), "备份已保存");
              }}
            >
              导出加密备份…
            </Button>
            <div className="ml-auto flex items-end gap-2">
              <Label text="导入备份密码">
                <TextField type="password" autoComplete="off" value={importPass} onChange={(e) => setImportPass(e.target.value)} />
              </Label>
              <Button
                variant="danger"
                disabled={!importPass}
                onClick={async () => {
                  const f = await open({ filters: [{ name: "RemotePilot 密钥备份", extensions: ["tmkeys", "json"] }] });
                  if (typeof f !== "string") return;
                  if (!(await ask("导入将覆盖本机现有密钥库。确认继续吗？", { title: "替换密钥库", kind: "warning" }))) return;
                  run(() => invoke("keys_import", { path: f, passphrase: importPass }).then(() => setImportPass("")), "密钥已导入");
                }}
              >
                导入备份…
              </Button>
            </div>
          </div>
        </Card>
        <ErrorText error={error} />
      </div>
    </>
  );
}
