# NomosBattle (`2026-053`)

> Nomos 对战视频生成、实时导演、三步停战仲裁与 B 站投稿工作流项目（从 `2026-047-Nomos` 拆分独立）。

## 目录结构

- `b-code-求解器/`：CUDA 战线推进求解器（`frontline_cuda.cu`）与战线阻力场原生可执行文件（`NomosBattleField.exe`：`frontline.landscape` / `frontline.grid`）。
- `b-code-对战视频/`：战线模型、编译运行时、实时导演、停战仲裁 Python 几何引擎（`Settlement.py`）、对战 HTTP/MCP 逻辑与对战前端图层。
- `b-code-对战宿主/`：组合 `../2026-052-NomosCore` 空间底座与 `b-code-对战视频` 的工作流宿主（默认端口 `8053`）、Playwright + FFmpeg 离线多路并发导出、控制台 UI、B 站投稿与 MCP 服务。
- `b-Data/`：Junction 只读挂载 `../2026-050-NomosData/b-Data`。
- `z-BGM/`：对战配乐库与索引。
- `z-MapLab账号/` 与 `b-Office/国家对战架空剧本选题库.md`：创作账号资料与选题库。
- `z-剧本与视频导出/`：新成片与剧本导出目录。

## 常用命令

```powershell
# 构建原生求解器、打包全部 Worker 与宿主
npm run build:field
npm run build

# 全量校验与端到端测试
npm run verify

# 启动对战查看器宿主 (默认 http://127.0.0.1:8053)
npm run run
# 或: powershell -NoProfile -ExecutionPolicy Bypass -File .\b-code-对战宿主\Run-Web.ps1
```
