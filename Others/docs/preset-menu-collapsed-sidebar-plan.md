# 新会话 Preset 菜单「描述折叠 + 悬停侧栏详情」方案

## 背景

新会话页面的 Preset 选择菜单中，每个菜单项同时渲染名称和不截断的长描述。内置模式的描述由 `settings.agentPreset` 字典提供，自定义预设的描述来自 `agentPresets/list`。长描述会显著撑高菜单、把其他模式挤出可视区域。

当前运行版本为 DSH `0.2.3-alpha.3`（`cordis_inspect` Host `Runtime.getVersion`）。截图对应 `conversation.hero.agentPreset` 槽位中 `@deepseek-ai/dsh-client-ui-agent-preset` 的 `AgentPresetSeat`：它用 `Menu` 组件、`items[].label` 渲染「名称 + 描述」，并 `portal` 到 `document.body`。

## 已确认的需求与决策

| 决策点 | 结论 |
| --- | --- |
| 实现方式 | 独立、可开关的定制 Client 插件（bundle），不修改官方源码 |
| 交互 | 菜单项描述默认完全隐藏，只显示名称；鼠标悬停或键盘聚焦时，在菜单右侧浮动详情卡显示名称与完整描述；点击仍直接选择该项 |
| 数据来源 | 从官方菜单已渲染的 DOM 文本读取并缓存；读取失败时安全降级，保持原菜单显示 |
| 详情位置 | 菜单右侧浮动卡，尽量与当前高亮项垂直对齐；右侧空间不足时自动翻到左侧；窄屏无足够空间时隐藏详情卡，不影响原菜单 |
| 作用范围 | 只影响新会话 Preset 菜单；设置页 Preset 卡片保持原样 |
| 主题 | 详情卡完全使用 DSH `--dsw-*` 主题 token，跟随浅色/深色切换 |

## 实现机制（DOM 装饰器）

1. 插件声明 `dsh.client`，Client 半是一个静态模块（`window.__ModuleLoader__.load(...)`）。它**不替换** `conversation.hero.agentPreset` 的官方 occupant，也不重建官方 seat；官方的取数、暂存、选择、拒绝提示与埋点全部保留。
2. 启动时观察 `document.body`：当新会话的 Preset 菜单出现时，对每一行做装饰。菜单识别用多重结构信号交叉判定：portaled 列表的 `position-anchor` 指向 `--dsh-menu-trigger-*`，其锚点包装节点内有一个带 `title` 的 `button[aria-haspopup="menu"]`，该按钮可见标签等于某个菜单行的名称；行标签为“名称 span + 描述 span”两段式。这些信号排除了同样使用两段式标签的创建位置菜单与定时任务目标菜单。
   - 从描述 span 读取文本并缓存到 `data-pmc-desc`，给该 span 加 `pmc-desc` 类，用视觉隐藏（clip）从布局中移除但保留在无障碍树中——描述仍是菜单按钮可访问名称的一部分，读屏软件能读到完整文本。菜单因此只显示名称。
   - 结构匹配针对 `AgentPresetSeat` 的 `.item` / `.itemName` / `.itemDesc`，不依赖哈希化 CSS-module 类名、不读取内部状态、不发起网络请求。
   - 若找不到预期的菜单结构，插件不做任何改动，菜单原样显示（安全降级）。
3. 交互（挂在官方菜单 DOM 上，不接管点击与键盘默认行为）：
   - `pointerover` / `focusin` 到某行时，在菜单右侧显示详情卡：名称为行内名称文本，正文为缓存的完整描述；先用卡片真实 `getBoundingClientRect()` 测尺寸，右侧放不下翻左侧，两侧都放不下则改为在行下方（放不下再翻上方）堆叠；窗口滚动/尺寸变化时按当前高亮行重新定位；窄屏（≤560px）隐藏详情卡。
   - 键盘导航期间（有 `:focus-visible` 行）指针悬停不抢焦点卡，键盘高亮优先。`pointerleave` / `focusout` 离开菜单时隐藏详情卡。点击行仍走官方 `onSelect`，Escape / 方向键 / Tab / Enter 仍由官方 `Menu` 处理。
4. 样式：插件在 `apply(ctx)` 时插入一个带 id 的 `<style>` 标签，`ctx.effect` 卸载时移除，避免重复注入。详情卡只使用 `--dsw-alias-bg-layer-2`、`--dsw-alias-border-l1`、`--dsw-alias-label-primary`、`--dsw-alias-label-secondary`、`--dsw-radius-lg` 等官方 token，跟随浅色/深色主题。
5. 性能与可维护性：
   - 一个 `MutationObserver` 观察 body 的 childList/subtree，并用 `requestAnimationFrame` 合并扫描；扫描只在 DOM 变动后发生，不轮询。
   - 菜单打开期间只在官方菜单节点上挂 4 个轻量 DOM 监听；详情卡是一个隐藏的 `div`，不随菜单关闭销毁但无布局/绘制开销。
   - 描述文本只读取/缓存一次；详情卡更新只改文本与位置。
   - 插件是普通本地 bundle，可在插件页禁用或卸载；不占用 preset 槽位，不与官方实现竞争。

## 关键约束

- 动态 Client half 是纯 JavaScript，不能使用 JSX、TypeScript 或运行时 `require`；React 来自闭包符号 `React`。
- 页面文案需走 locale 字典；bundle 元数据（插件名称、描述）也要本地化。
- 图标是原创 SVG，不依赖第三方授权素材。
- `engines.dsh` 使用运行版本 `0.2.3-alpha.3` 作为下界：`^0.2.3-alpha.3`。

## 验证计划

1. 语法检查 `client.js`/`index.js`，检查 manifest 与 bundle patch。
2. 用 `plugin_manager install_bundle` 安装本地目录；确认插件行激活。DOM 装饰器不占用槽位，`conversation.hero.agentPreset` 的 occupant 仍是官方 `AgentPresetSeat`（这正是预期）。
3. 在新会话页验证：菜单默认只显示名称；悬停/键盘聚焦显示右侧详情卡；点击正常选择；Escape 关闭并归还焦点（均由官方 `Menu` 负责）。
4. 切换 DSH 浅色/深色主题，确认详情卡颜色与边框跟随。
5. 检查插件页元数据和图标；确认设置页 Preset 卡片未受影响。
6. 若当前环境没有浏览器控制，则明确报告哪些视觉行为未经实测，不声称截图级验证已完成。
