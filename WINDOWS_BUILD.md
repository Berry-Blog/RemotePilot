# Tether 0.6.3 Windows x64 开发构建

基于 9ff7d13，Windows 10 build 19045。仅构建 apps/desktop。复用 Node 24.22.3 和 Git，使用 npm 11.6.2、Rust/Cargo 1.100.1、MSVC 14.44.35207、Clang 19.1.5 和 Windows SDK 10.0.22621.0。VS 安装退出码 3010，待重启。未修改全局 PATH。

## 准备情况

- 从固定提交的 GitHub 归档准备 RustDesk 95cca3f 和 hbb_common fae47e0，补齐对应 Git 元数据，仅应用上游 patches/rustdesk.patch 和 patches/hbb_common.patch，反向检查通过。未构建服务器。
- vcpkg 9e593bb18ea69cc5095e012465dcd675a822ed0d 需要历史版本，浅克隆不足。在 vendor/rustdesk 按原清单安装 x64-windows-static，14 项成功。
- 已运行 npm ci 和 cargo fetch --locked --target x86_64-pc-windows-msvc。以下命令用于本机已准备好的工作树，从仓库根目录执行。env.ps1 是本机工具路径配置，依赖 D 盘工具和原有 Node、Git 位置。

~~~powershell
. D:\dddd\1software\RemotePilotBuild\env.ps1
$env:CARGO_PROFILE_DEV_DEBUG='0'
$env:CARGO_NET_OFFLINE='true'
Set-Location apps/desktop
npm.cmd run build
.\node_modules\.bin\vitest.cmd run
.\node_modules\.bin\tauri.cmd build --debug --no-bundle --target x86_64-pc-windows-msvc -- --locked
Set-Location src-tauri
cargo test --locked --offline --target x86_64-pc-windows-msvc -j 10
.\target\x86_64-pc-windows-msvc\debug\tether.exe --version
~~~

## 结果与限制

前端构建通过，Vitest 28 个文件共 233 项通过。Rust 测试 183 通过、0 失败，按上游设置跳过 oidc::tests::e2e_against_local_relays。版本命令返回 0.6.3，退出码 0。RustDesk 库有 144 条警告，包括 Opus 链接警告 LNK4217 和 LNK4286，需另测音频。

本次未签名的 Debug 可执行文件共 94177792 字节，SHA-256 为 9FFACA2A7A679DCF3A8C0899FE6C57CAB2C350F93A7D4CD7EC9CDAB8B5A44115。未测试 GUI、真实会话或硬件加速。未生成安装包。Release 要求 TETHER_SERVER、TETHER_PUB_KEY、TETHER_ADMIN_PUB_KEY 和 TETHER_UPDATER_PUB_KEY，未填入替代值。
