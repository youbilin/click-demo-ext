# v6 制片导演实施计划

目标：从一句需求开始，先确定观众要看到的结果，再安排证据、旁白和镜头。引擎负责可复现的约束与检查，Agent 负责理解语义、核实素材并与用户沟通。所有建议均可编辑，不自动采集、写项目、批准或发布。

## 里程碑 A：立项和素材调度

1. 需求导演：新增只读 MCP `plan_production`。无项目时输入 `request` 和可选结构化字段；原话与显式字段保留在 `explicit`，推断写入 `proposal`，关键缺口写入 `questions`。用简短需求、明确模式、冲突输入测试。用户确认后再通过原有 G0 流程锁定。
2. 素材调度：优先判断电脑实操范围（显示器、窗口、区域），再选桌面步骤、连续录屏、网页步骤或其他素材。每项返回理由、下一步和能力边界。权限不足时停下补采，不允许用模拟 UI 满足真实目标。

### 桌面实录验收

原生选择器由用户确认范围与系统音频。使用生成的工程，不让用户重建空白工程。G0 的 `purposes` 可同时要求 `desktop`、`continuous` 和 `browser`；G3 按实际素材类型绑定 `captureId` 和 `captureGoal`。一条连续录屏对应一个脚本块，可含多个 cue。需要多段时先在 Studio 分割。G6 按时间线时长、源起点和速率核验 H.264 画面及事件文件；改动素材使 G3 失效。严格模式的样片、风格帧与独立评审仍保留。

## 里程碑 B：分镜和评审

3. 智能分镜：同一入口传入 `projectPath`，读取当前 G0、事实、旁白和素材。按脚本顺序与 cue 编排，显式绑定目标、步骤和脚本块。采集时长含停留，剩余预算按旁白分配。输出可编辑 G3 草案；缺素材、顺序错或时间不足时列出原因，不伪造 ID。使用实际 G3 校验器验证。
4. 内容评审：复用事实、脚本、分镜和素材检查，分开报告机器问题和人工复核项。支持复核编辑后的草案。覆盖必讲内容、证据引用、重复、结果与时长；禁止生成虚假 G7/G8 结论。验证过期版本、只读性及真实浏览器混编回归。

## 里程碑 C 至 G 的实现与验收

### C · 电脑级录制协调

更新后的桌面端通过本地 Bridge 和原生 IPC 接收 `desktop_recording`，每次只处理一条命令。先用 `status` 检查状态，再用 `selector` 打开 `display`、`window` 或 `region` 选择器。用户确认后重新查询 `status`，仅对当前 `sessionId` 发 `pause`、`resume`、`result`、`stop`。`result` 只将步骤采集请求入队。超时先查状态。停止后核对 `projectPath`，缺失时在 Studio 检查保存结果。应用内操作由用户或具备相应权限的 Agent 完成。

Windows 构建调试版后运行 `node scripts/desktop-smoke.mjs --debug`，隔离数据目录，检查窗口响应与录制器空闲回执。该检查不采集屏幕。实际录制验收请使用测试数据，分别确认步骤帧、视频与事件文件，核对跨应用切换、暂停和保存结果。

### D · 把意图转成可核对的步骤

`plan_production` 由调用方提供 `interpretation.workflow[]`，每项填写 `action`、`kind`、`result`，可标注 `access` 为 `available`、`unknown` 或 `blocked`。优先解决访问问题。G0 保留已确认的动作、来源与结果。G3 按目标逐项核对，支持同一目标连续绑定多个不同镜头。用桌面导出、网页上传、桌面验证的往返流程检查顺序。

### E · 逐镜评审

G3 批准后调用 `review_production_shot`。工具在 5%、50%、95% 取样并提供摘要、旁白、提示点和预期结果。`stage` 为场景画面，`recording-source` 按裁剪和速率取原片。原片须先在本机查看并确认可向客户端提供，才设置 `privacyReviewed: true`。由多模态客户端或人工引用时间点指出画面缺口。三帧不足时播放原片复核。相同帧警告不决定质量，评审不自动批准任何关卡。

### F · 提前检查粗剪

所有 G3 镜头构建完毕并通过构建检查后，`render_rough_cut` 生成短边 540 像素、30 fps、含音轨的 DRAFT 预览。查看 `timingDeltaMs` 并核对操作和解说。每次使用独立文件名，保留 `production/animatic.mp4`、审批状态和交付记录。

### G · 项目素材清单

`list_project_assets` 按类型分页检查项目文件，返回 `missing`、`unreviewed`、`documented` 或 `changed`。`document_project_asset` 校验版本和 SHA-256 后将人工提供的来源、许可写入 `assetCredits`。替换文件后需要重新核实。场景资源目录按目录归属列出，无法证明每个文件都出现在画面里。范围限于当前项目的文件，不包含全局库和内嵌数据。

## 第二轮实施与验证

1. `desktop_flow` 在同一个 MCP 进程中按录制会话保存进度。启动时传入 `sessionId`、`scope` 和本次录制的 `workflow`。只选同一种桌面模式且已确认可操作的步骤。应用操作由有权限的 Agent 或用户完成。每次回报 `flowId`、`index`、`visible` 和 `observation`。步骤模式还检查原生计数是否增长。收到 `await-capture` 时只传 `sessionId` 轮询。新帧到达后，已保存的观察会自动推进步骤。等待期间不要重做操作。`inspect-before-retry` 和 `request-help` 在轮询时保持有效。连续模式依靠操作方观察，录完必须复核原片。MCP 重启后没有先前的进度。
2. `rework_production_shot` 接收 `shotId`、`expectedRevision`、`issue`，代码镜头另传评审返回的三项 `hashes`、完整 `source` 及所需 `assets`。工具对比旧帧，检查新场景可复现性和画面变化，提交前创建恢复点。结果包含新帧、`changed` 和 `checkpointId`。需要人工或多模态 Agent 检查原问题是否解决。实录返回 `recapture`，保留原始素材。
3. `search_project_assets` 只搜索 `projectPaths` 中指定的工程，最多 32 个，可按 `query` 和 `kind` 过滤。相同摘要的文件列入 `copies`。`reuse_project_asset` 使用源工程 `sourceProjectPath`、`sourceRevision`、`src`、`digest` 和目标工程 `projectPath`、`expectedRevision`。确认许可和隐私后设置 `rightsConfirmed`。拷贝落在 `assets/reused/`，重复调用复用文件，来源冲突时拒绝覆盖。事件文件不参与共享。
4. `render_capture_preview` 接收 `projectPath`、`expectedRevision` 和 `privacyReviewed`。G0 机器检查通过后可检查纯实录时间线，支持浏览器、原生步骤和连续录屏，排除摄像头和代码场景。固定写入 `exports/previews/`，保留 DRAFT 标记，不生成发布凭据。需混编时继续使用 G3 之后的 `render_rough_cut`。

验收素材采用 Cloudflare 官方公开文档。采集 Pages 概览、直接上传、函数计费和中国网络四个页面的十个位置，加上从概览点击 Direct Upload 的操作，共十一步，配中文旁白、标注、镜头和字幕。抽查预览中字幕与正文的位置，修改后重渲染，核对视频与音频等长。该用例只验证公开页面演示，不包含登录和实际部署。

## 发布与回滚

- 分里程碑运行相关测试、核查暂存区并推送 GitHub。保留原有低层工具与既有工程；出错时可直接回到 `gate_status` 流程。
- 更新 workflow 和 story 的调用约定，核实其它 Skill 不会覆盖素材决定。运行项目检查及 MCP、Skills、制片回归。
- 备份本机 Codex 和 Agents 五个 ClickVideo Skill 目录，检查链接与私有文件，仅同步目标目录并核对内容。恢复时使用备份对应目录。只核实 ClickVideo MCP 注册，用新 stdio 进程验证工具和调用；已有客户端重新连接后生效。
