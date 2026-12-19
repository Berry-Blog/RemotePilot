<#
.SYNOPSIS
    RemotePilot Windows x64 正式 Release 安装包安全构建脚本。
.DESCRIPTION
    严格要求传入全部四项生产环境变量（绝不使用虚假密钥或绕过校验）：
      - TETHER_SERVER           自有中继域名（支持逗号分隔多节点）
      - TETHER_PUB_KEY          中继服务器 Ed25519 公钥（id_ed25519.pub）
      - TETHER_ADMIN_PUB_KEY    管理员 Ed25519 公钥（来自 apps/manage 离线密钥库）
      - TETHER_UPDATER_PUB_KEY  更新发布 Minisign 公钥（来自 apps/manage 离线密钥库）
.EXAMPLE
    $env:TETHER_SERVER = "relay-de.yourdomain.com"
    $env:TETHER_PUB_KEY = "<您的服务器公钥>"
    $env:TETHER_ADMIN_PUB_KEY = "<您的管理员公钥>"
    $env:TETHER_UPDATER_PUB_KEY = "<您的更新公钥>"
    powershell -ExecutionPolicy Bypass -File .\deploy\remotepilot\build-release.ps1
#>

$ErrorActionPreference = "Stop"

$required = @(
    "TETHER_SERVER",
    "TETHER_PUB_KEY",
    "TETHER_ADMIN_PUB_KEY",
    "TETHER_UPDATER_PUB_KEY"
)

$missing = @()
foreach ($name in $required) {
    $val = [Environment]::GetEnvironmentVariable($name)
    if ([string]::IsNullOrWhiteSpace($val)) {
        $missing += $name
    }
}

if ($missing.Count -gt 0) {
    Write-Error "拒绝构建 Release：缺少以下必需的生产环境变量：$($missing -join ', ')。严禁使用虚假公钥绕过安全校验。"
    exit 1
}

Write-Output "=== [1/5] 加载 Windows 构建环境 ==="
. D:\dddd\1software\RemotePilotBuild\env.ps1

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$desktopDir = Join-Path $repoRoot "apps\desktop"
$env:CARGO_NET_OFFLINE = "true"

Write-Output "=== [2/5] 前端类型检查、构建与单元测试 ==="
Set-Location $desktopDir
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw "前端构建失败" }
.\node_modules\.bin\vitest.cmd run
if ($LASTEXITCODE -ne 0) { throw "前端 Vitest 测试失败" }

Write-Output "=== [3/5] Rust 全量单元测试（隔离模式，不连接生产服务器）==="
Set-Location (Join-Path $desktopDir "src-tauri")
$savedServer = $env:TETHER_SERVER
Remove-Item Env:TETHER_SERVER -ErrorAction SilentlyContinue
try {
    cargo test --locked --offline --target x86_64-pc-windows-msvc -j 10
    if ($LASTEXITCODE -ne 0) { throw "Rust 单元测试失败" }
} finally {
    $env:TETHER_SERVER = $savedServer
}

Write-Output "=== [4/5] 构建 Windows x64 Release 与 NSIS 安装包 ==="
Set-Location $desktopDir
.\node_modules\.bin\tauri.cmd build --target x86_64-pc-windows-msvc --bundles nsis -- --locked
if ($LASTEXITCODE -ne 0) { throw "Tauri Release 打包失败" }

Write-Output "=== [5/5] 输出产物与 SHA-256 校验值 ==="
$nsisDir = Join-Path $desktopDir "src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis"
$exeOut = Join-Path $desktopDir "src-tauri\target\x86_64-pc-windows-msvc\release\remotepilot.exe"

if (Test-Path $exeOut) {
    $h = (Get-FileHash $exeOut -Algorithm SHA256).Hash
    Write-Output "Release EXE: $exeOut"
    Write-Output "SHA-256: $h"
}
if (Test-Path $nsisDir) {
    Get-ChildItem $nsisDir -Filter "*.exe" | ForEach-Object {
        $h = (Get-FileHash $_.FullName -Algorithm SHA256).Hash
        Write-Output "NSIS Installer: $($_.FullName) ($($_.Length) bytes)"
        Write-Output "SHA-256: $h"
    }
}
Write-Output "=== RemotePilot Release 构建完成 ==="
