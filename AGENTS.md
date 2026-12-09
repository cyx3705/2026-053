# AI 工作合同（2026-053-NomosBattle）

本仓是从 `2026-047-Nomos` 拆分独立而来的**对战视频生成与导演工作流项目**，直接消费 [2026-052-NomosCore](file:///c:/OneHistory/HistoryClio/2026-052-NomosCore) 地图底座与 [2026-050-NomosData](file:///c:/OneHistory/HistoryClio/2026-050-NomosData) 数据包。

## 核心架构约定

1. **禁止重复拷贝核心图引擎与 GIS 内核**：
   - 纯 WebGL2 图引擎与 C++17 核心空间查询均保留在 `../2026-052-NomosCore`（可通过 `NOMOS_CORE_DIR` 覆盖）。
   - 本仓仅保留对战视频专用的求解器（`b-code-求解器/`，含 CUDA 战线核心与 `frontline.grid` / `frontline.landscape` 阻力场二进制）、对战业务层（`b-code-对战视频/`）及对战导出/导演宿主（`b-code-对战宿主/`）。
2. **端口与存储约定**：
   - 默认 HTTP 端口为 `8053`（区别于 `2026-052-NomosCore` 的 `8047`），可通过 `NOMOS_PORT` 或 `NOMOS_URL` 覆盖。
   - `b-Data` 通过 Junction 只读挂载 `2026-050-NomosData/b-Data`；`z-BGM/` 与 `z-剧本与视频导出/` 为本仓自持目录。
3. **目录前缀约定**：
   - 根目录可见目录仅允许 `a-*`、`b-*`、`z-*`，并须全部登记在 `project.manifest.json`。

## 启动与验证顺序

1. 先读 `project.manifest.json` 与 `b-Office/现行约定.md`。
2. 确保 `../2026-052-NomosCore` 的 `b-code-内核/build/NomosCompute.exe` 与 `NomosHost.exe` 已就绪。
3. 改动代码后运行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\b-code-对战宿主\Verify.ps1`。
