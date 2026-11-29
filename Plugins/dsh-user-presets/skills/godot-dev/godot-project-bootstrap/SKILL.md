---
name: godot-project-bootstrap
description: "开工引导 一句话新建 Godot 项目 打开已有项目 setup-project-mcp 播种插件 后台拉起编辑器 editor_state 收养确认 session_activate 绑定会话 —— 当用户要新建 Godot 项目、开工初始化、或要把一个已有项目接入 MCP 闭环时使用"
---

# Godot 项目开工引导（godot-project-bootstrap）

把「想法 → 可编辑的项目 + 在线 MCP 闭环」收进会话内完成（灵感来自 banbixieyang/dsh-game-creator 的项目工具，以现有 shell/文件工具实现，零新插件）。

**何时用**：用户要新建 Godot 项目、或要打开已有项目开工；是进入 game-wizard / godot-mcp-safe-edit / godot-mcp-verify-loop 之前的第 0 步。

## 分诊

| 情形 | 走法 |
|---|---|
| A 全新项目 | S1 建骨架 → S2 播种 → S3 拉编辑器 → S4 确认 |
| B 已有项目 | 直接 S2 播种（幂等）→ S3 → S4 |

## S1 新项目骨架（仅情形 A）

1. 与用户确认落点（默认 `D:/Tools/GoDot/Projects/<名>`），`mkdir` 目录；
2. 写最小 `project.godot`（编辑器首次打开会自动补全升级）：
   ```ini
   ; Engine configuration file.
   config_version=5

   [application]

   config/name="<项目名>"
   config/features=PackedStringArray("4.7", "Forward Plus")

   [display]

   window/size/viewport_width=1152
   window/size/viewport_height=648
   ```
3. 用户点名 C#/.NET 时**不要手写 .csproj**——开编辑器后 Project → Tools → C# → Create C# solution（或让编辑器在首次添加 C# 脚本时生成）。

## S2 播种插件（A/B 共用，幂等）

- shell 执行（路径用单引号防反斜杠被吃）：
  `cmd //c 'D:\Tools\GoDot\setup-project-mcp.cmd' "<项目目录>"`
- 脚本行为：拷 v4.4.2 本体正本（先删旧再拷，可重复跑）、`project.godot` 追加启用 godot_ai（保留其他插件）、部署 AGENTS.md（仅当不存在）、清旧后端残留；
- gate：退出码 0；失败重跑一次，仍失败读输出排查，**不许绕过脚本手拷**。

## S3 后台拉起编辑器

- detached 启动（别阻塞会话 shell）：
  `cmd //c start "" 'D:\Tools\GoDot\Godot_v4.7.2\godot_console.exe' --path "<项目目录>" --editor`
- 首次打开新项目有资源导入，慢属正常。

## S4 确认收养 + 绑定会话

1. 等 15-30s 调 `editor_state`：在线且项目路径正确 → 过；未在线则间隔重试（首次导入可达数分钟），**不要高频盲试**；
2. 多项目场景：`session_manage(op="list")` → `session_activate` 绑定本项目；
3. 失败按序排查：
   - 日志 `server start blocked` / 写不了 `%LOCALAPPDATA%` → 低完整性沙箱（见 GUIDE 纪律第 6 条：信任列表或外部拉后端）；
   - 8000 端口被旧后端占用 → `session_manage(op="list")` 挑对会话 activate，或确认旧编辑器已关后重跑 S3；
   - 编辑器开了但 dock 没有 Godot AI → `[editor_plugins]` 未启用，重跑 S2。

## 硬规则

1. 全程不按 dock 里对 DSH 的 Configure 按钮；
2. 骨架只给最小 `project.godot`，业务内容（场景/脚本/玩法）交给后续 skill；
3. S4 过了才算开工完成，向用户复述项目落点与下一步。

## 常见偏离

- 跳过 S4 直接开建 → 打回：收养未确认，后续 MCP 调用全是瞎打；
- 为新项目手写 .csproj → 打回：让编辑器生成；
- 项目落点未与用户确认就建 → 打回：落点先行。
