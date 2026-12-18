# Windows 环境检查

范围为当前会话、用户和系统 PATH、D:\dddd 常用可执行文件及标准安装位置。未检出不能排除其他自定义路径。未安装或升级依赖。

|工具|检查结果|
|---|---|
|Git|2.56.0.windows.4，Codex 内置，可读取公开上游|
|GitHub|helper 为 manager，github list 无账户，gh 未检出，非交互 ls-remote 未取得用户名。本机 Git 写权限未验证，GitHub 插件已确认 push 权限，未读到 Git user.name|
|Node.js|Codex 内置 24.22.3，上游 CI 用 22，未验证 24 兼容性|
|npm|npm.cmd 未检出|
|Rust / Cargo|rustc、cargo 未检出，默认用户 .cargo 下也未找到 cargo.exe|
|LLVM|clang 未检出，默认路径无 clang.exe，libclang 未验证|
|VS C++|标准 vswhere 缺失，未确认 MSVC x64 工具链|
|vcpkg|未发现 vcpkg.exe|
|Windows SDK|标准 Windows Kits 10 Include 未找到，未读到 KitsRoot10|
|WSL2|Lxss 注册表显示 Ubuntu-24.04，Version 2。沙箱内 wsl -l -v 拒绝访问，未验证启动|
|Python|仅见 WindowsApps 入口，解释器版本未确认|

.github/workflows/desktop.yml 使用 Windows Server 2022 runner、Rust stable、x86_64-pc-windows-msvc、x64-windows-static 和 vcpkg 9e593bb18ea69cc5095e012465dcd675a822ed0d。仍需单独验证 Windows 10 兼容性。

下一阶段先从普通开发终端复核自定义路径、MSVC 和 SDK，再补缺。建议将 vcpkg、Cargo 缓存及构建产物放在 D:\dddd 下的新目录。
