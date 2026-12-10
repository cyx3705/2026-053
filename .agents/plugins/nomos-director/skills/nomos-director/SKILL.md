---
name: nomos-director
description: End-to-end Nomos map battle directing, 3-step armistice settlement, 2K compilation, cover generation, and Bilibili submission via self-describing nomos_* MCP tools in 2026-053-NomosBattle.
---

# Nomos 对战导演工作流（2026-053-NomosBattle，默认端口 8053）

> **铁律：AI 严禁直接写剧本，只允许一轮一轮跑推演！**
> - 禁止 AI 自己编写、拼装、修改或输出 `.nomos` / `.nomos.json` 剧本文件。
> - **只允许一轮一轮推**：严禁在单次脚本或命令中预先写好并批量循环发送多轮 `nomos_attack_city`。每一轮必须单独通过 `nomos_battle(action="call", operation="nomos_attack_city", ...)` 推演一次，先查看本轮返回的纯文本遥测（已按 2% 距离阈值过滤的 `red`/`blue` 城市距前线 km 距离、控制度变化），再据此决定并执行下一轮进攻。
> - 只允许调用 `nomos_battle`（先 `list` / `describe` 查看操作契约，再按 `call` 执行 `nomos_start_battle`、`nomos_attack_city`、`nomos_switch_faction`、`nomos_separate_peace`、`nomos_redraw_provinces`、`nomos_redraw_counties`、`nomos_cut_county`、`nomos_finish_settlement`、`nomos_merge_countries`、`nomos_rename_city`、`nomos_set_capital` 等）实际跑推演与停战。

直接调用 `nomos_*` MCP 工具完成战局制作（默认宿主 `http://127.0.0.1:8053`，可用 `NOMOS_URL` 覆盖）：

1. **查与开局**：`nomos_battle(action="call", operation=...)` 依次调用 `nomos_list_countries` / `nomos_list_bgm`（按关键词筛选）→ `nomos_listen_bgm`（截取 BGM 片段前必须试听对应区间）→ `nomos_start_battle`（默认 `2560×1440 / 60fps`，可直接传 `red`/`blue` 开战，或传 `scenario: "peacetime"` 先以未开战和平视角开局，录制外交、分裂/合并与战前态势后再在 `t > 0` 调用 `nomos_switch_faction(action="assign", red, blue, declaration)` 宣战入战）/ `nomos_resume_battle` 获取纯文本开局遥测与 `cities` 距离列表（推演阶段不返回截图）。
2. **叙事与转折原则（禁止目的明确的线性平推）**：
   - **真实依据驱动反复与拉锯**：剧情推进中**必须**设计有真实地理、军事与外交依据的转折与反复，避免写成目的性过强、单向无阻的剧本。
   - **依据态势发起对攻与拉锯**：根据每轮返回的 `red`/`blue` 城市列表（已自动剔除低于战线尺幅 2% 距离阈值的过近城市），在同一轮 `attacks` 中同时指定攻方推进城市与守方反扑城市（例如土耳其攻占塞萨洛尼基的同时，希腊反扑色雷斯），允许关键城镇拉锯易手。
   - **地缘外溢与外交变局**：配合 `nomos_switch_faction` / `nomos_separate_peace` / `nomos_write_chronicle` / `nomos_set_bgm`。其中 `mapMarker` 可传布尔值、图标类型（`war_decl`/`surrender`/`peace`/`coup`/`exile`/`mobilize`/`twist`/`front`/`attack`/`encircle`/`defend`/`siege`）或对象 `{ marker, country, targetCountry, title, point, to, scale }`。
   - **动态镜头跟踪**：使用引擎默认动态跟踪镜头（`auto`），严禁定死镜头或锁定固定坐标。
3. **推进推演**：反复调用 `nomos_attack_city`（每轮固定 20 秒，至少推进 **10 座不同城市**、轮内至少 **4 条地图事件**；同一时刻仅显示 1 条事件且相邻事件至少间隔 1 秒，不允许叠加；`title`/`text` 必须写明具体国家、政权或联军代称，严禁使用“蓝方”“红方”“蓝军”“红军”）。下令向某城进攻后，战线将沿前沿持续跨地形/跨海压向该城直至易手。
4. **停战划界**：`nomos_redraw_provinces`（省界）→ 可选 `nomos_redraw_counties`（县界）→ 可选 `nomos_cut_county`（切割单县）→ 调用 `nomos_finish_settlement`（`action: "confirm"` 或 `"cancel"`；若需在和约后继续合并/迁都，可传 `continueAfter: true` 或调用 `nomos_continue_battle`）。
5. **成片与投稿**：`nomos_compile_video`（轮询 `nomos_task_status`）→ `nomos_generate_cover` / `nomos_list_exports` → `nomos_bilibili_status` / `nomos_bilibili_login` → `nomos_publish_bilibili`。
