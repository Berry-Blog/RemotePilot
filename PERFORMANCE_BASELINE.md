# RemotePilot 硬件性能基线与编解码能力评估

- **评估日期**：2026-12-18
- **代码基线**：`feature/runtime-validation`（基线 `6bd4e30`，Tether `0.6.3` Debug 构建）
- **数据声明**：本文档严格区分**本机实测数据**与**待双机实测条件**，未执行真实会话测试的帧率/延迟数据绝不编造。

---

## 1. 实测硬件与系统环境

通过 `Get-CimInstance` 与 `nvidia-smi` 实测采集：

| 硬件/系统项 | 实测规格 |
| --- | --- |
| 操作系统 | Microsoft Windows 10 专业版 `10.0.19045` |
| CPU | Intel(R) Core(TM) i9-10900 @ 2.80GHz（10 核 20 线程） |
| 物理内存 | 64 GB（总可见 `66,878,688 KB` ≈ 63.78 GiB，测试时可用 ≈ 41.7 GiB） |
| 独立显卡 | NVIDIA GeForce RTX 2060 SUPER（Turing TU106，8192 MiB 显存，驱动 `596.71` / `32.0.15.9671`，空载 P8） |
| 集成显卡 | Intel(R) UHD Graphics 630（驱动 `31.0.101.2140`） |
| 显示器与虚拟适配器 | 主显示 `1920×1080 @ 60Hz`；系统另检测到 OrayIddDriver 与 ToDesk 虚拟显示适配器 |
| WebView2 Runtime | `159.0.4402.55` |

---

## 2. GPU 编解码与 FFmpeg 硬件加速实测结果

在隔离启动 `tether.exe` 期间，核心 `scrap::common::hwcodec` 自动执行了本机硬件编解码初始化探测，退出码 `0`，并生成完整配置文件 `%APPDATA%\Tether-stage3-isolated\config\Tether-stage3-isolated_hwcodec.toml`（3,153 字节）。

### 2.1 探测通过的硬件编解码能力矩阵（本机实测）

| 能力类别 | 驱动 / 接口 | 供应商 | 已通过探测的编码格式 | 状态 |
| --- | --- | --- | --- | --- |
| VRAM 零拷贝编码 (`vram_encode`) | FFmpeg (`ffmpeg[nvcodec]` + `ffnvcodec 12.1.14.0`) | **NVIDIA (NVENC)** | **H.264 (`h264_nvenc`)、H.265 (`hevc_nvenc`)** | **实测初始化通过** |
| VRAM 零拷贝编码 (`vram_encode`) | FFmpeg (`ffmpeg[qsv]` + `mfx-dispatch`) | **Intel (QSV)** | **H.264 (`h264_qsv`)、H.265 (`hevc_qsv`)** | **实测初始化通过** |
| VRAM 硬件解码 (`vram_decode`) | FFmpeg | **NVIDIA (NVDEC)** | **H.264、H.265** | **实测初始化通过** |
| VRAM 硬件解码 (`vram_decode`) | FFmpeg | **Intel (QSV)** | **H.264、H.265** | **实测初始化通过** |
| RAM 硬件编码 (`ram_encode`) | FFmpeg | Intel (QSV) | `h264_qsv`、`hevc_qsv`（priority 0） | **实测初始化通过** |
| RAM 硬件解码 (`ram_decode`) | FFmpeg | D3D11VA | `h264`、`hevc`（priority 0） | **实测初始化通过** |
| RAM 软件解码回退 (`ram_decode`) | FFmpeg | CPU | `h264`、`hevc`（priority 3） | **实测初始化通过** |

### 2.2 NVIDIA 显卡识别与 AV1 说明

- **NVIDIA 显卡识别**：已完全识别。`tether.exe` 日志明确输出 `h264_nvenc` 与 `hevc_nvenc` 初始化成功，且 `apps/desktop/src-tauri/Cargo.toml` 在 Windows 目标下已启用 `vram` 特性（D3D11 零拷贝显存编码路径）。
- **AV1 硬件限制**：RTX 2060 Super 属于 NVIDIA Turing 架构，**硬件不支持 AV1 编码或解码**（NVDEC 从 RTX 30 系列支持 AV1 解码，NVENC 从 RTX 40 系列支持 AV1 编码），因此 `hwcodec.toml` 中不出现 AV1 硬件项，符合硬件事实。
- **CPU 软件编码回退实测**：
  - `tether.exe` 首次启动自动运行了 libaom 软件 AV1 速度测试（`test_av1`，4 编码线程）：
    - 关键帧编码耗时：**`17.214 ms`**（阈值 `400 ms`）
    - 非关键帧编码耗时：**`7.978 ms`**（阈值 `50 ms`）
    - 总探测耗时：**`318.529 ms`**
  - 结论：当远端不支持 H.264/H.265 或硬件编码不可用时，i9-10900 具备充足的 CPU 软件 AV1 / VP9 / VP8 回退算力。

---

## 3. 启动速度与空闲资源占用实测（Debug 构建）

| 指标 | 实测数值 | 测试条件与备注 |
| --- | --- | --- |
| 主窗口句柄出现耗时 | **146 ms** | 冷启动隔离 Profile，至 `MainWindowHandle != 0` |
| 主界面完全渲染可用 | ~2–3 s | 含首次 `test_av1`（~0.32s）与 `hwcodec` 全量探测（~4s 后台异步） |
| `tether.exe` 主进程 WorkingSet | **91.21 MB** | 启动后 5s 空闲态（未建立会话） |
| `tether.exe` 主进程 PrivateMemory | **49.37 MB** | 启动后 5s 空闲态 |
| WebView2 子进程内存（6 个进程合计） | **342.32 MB** | 单进程区间 `8.40 MB` ~ `136.85 MB` |
| 客户端总空闲 WorkingSet | **433.53 MB** | `tether.exe` + 6 个 `msedgewebview2.exe` |
| 启动期累计 CPU 时间 | `1.83 s`（主进程）+ `3.40 s`（WebView2） | 包含首次启动硬件探测开销；Release 构建预计更低 |

> 注：本次为 Debug 构建（`CARGO_PROFILE_DEV_DEBUG=0`，未开启 `opt-level=3` 与 LTO），待第八阶段 Release 构建后再测一次正式版资源基线。

---

## 4. 分辨率与帧率测试条件规划（待双机实测）

当前环境为单机离线隔离状态，以下场景**尚未执行真实串流测试**，作为第七阶段性能优化的准入测试条件：

| 测试场景 | 目标分辨率 / 帧率 | 推荐测试编码路径 | 必要前置条件 |
| --- | --- | --- | --- |
| 1080P 基础办公 | 1920×1080 @ 30 FPS / 60 FPS | H.265 NVENC / H.264 NVENC / AV1 软编对比 | 两台授权测试机 + 局域网直连或自有中继 |
| 2K 高清流畅 | 2560×1440 @ 30 FPS / 60 FPS | H.265 NVENC VRAM 零拷贝 + 控制端 WebCodecs 硬解 | 2K 物理屏或虚拟显示器 + 至少 10 Mbps 稳定带宽 |
| 4K 极限压力 | 3840×2160 @ 30 FPS / 60 FPS | H.265 NVENC（主测显存拷贝、码率自适应与帧间隔） | 4K 显示输出 + 千兆局域网或高带宽中继 + `tools/bench` 光电/Canvas 采样 |

### 待记录核心指标（双机阶段补全）

- 端到端玻璃到画面（glass-to-canvas）延迟 P50 / P95 / P99
- 实际到达帧率与最大画面冻结间隔（max draw gap）
- 宿主机 GPU Video Engine 占用、CPU 占用与实时码率（Mbps）
- 弱网丢包（1% / 2% / 5%）下 WebRTC TURN vs WSS TCP 443 延迟对比
