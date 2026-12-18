# RemotePilot 分阶段计划

## 0　仓库初始化

已核实 Berry-Blog/RemotePilot 的父仓库为 fnpanic/tether。以 main 的 7b97fe2 为基线，在 develop 提交四份文档。保留 main，禁止强推。

本地目标为 D:\dddd\RemotePilot\RemotePilot。origin 指向 https://github.com/Berry-Blog/RemotePilot.git，upstream 指向 https://github.com/fnpanic/tether.git。使用 git branch -vv、git remote -v 和 git ls-remote --heads origin main develop 核对跟踪与提交。

## 1　复现原版 Windows 构建

从 develop 建 feature/windows-baseline。按依赖报告先查现有工具，再补缺。复核 bootstrap.sh 后在隔离工作树生成 vendor，检查补丁及固定提交。按 desktop.yml 复现 npm ci、npm test、npm run build 和原生构建，分别记录退出码、首个错误和产物。独立提交复现步骤，不提交 vendor 或缓存。

## 2　建立回归基线

在两台授权测试机验证源码地图中的十二项能力。先验证只读连接、输入授权、断开和重连，再测多屏与文件。记录系统版本、分辨率、路径、编码、帧率、CPU/GPU 和延迟。缺少隔离环境的用例标为待测。单独提交测试矩阵与脱敏结果。

## 3　后续决策

基线通过后再评估品牌、更新信任根及自有服务。各阶段独立 feature 分支和提交，经审查合入 develop。保留协议、功能和加密强度。当前不改 Core、UI，不部署 VPS，不覆盖服务器配置。
