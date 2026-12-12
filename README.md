# ClickVideo

把电脑上的真实操作做成别人能跟着完成的演示。用 ClickVideo 桌面端录制显示器、应用窗口或选定区域，也可在浏览器中采集网页步骤。在本地 Studio 安排镜头、讲解和字幕，再导出视频或交互教程。

![ClickVideo 演示预览](docs/assets/demo.gif)

## 从一句需求开始

> 给第一次用这个工具的同事讲讲，怎么把表格导出成 PDF？

观众要能找到导出入口、选对格式、确认文件已经生成。菜单和导出结果应来自实际界面。需要解释纸张尺寸如何影响分页时，再加一段图解。交付前，请一位没用过工具的人跟着做一遍。

| 制作目标 | 建议路径 | 需要确认的内容 |
| --- | --- | --- |
| 自己录制教程 | 桌面端录制，网页也可用 Chrome 扩展 | 操作前后是否有隐私信息，目标是否清晰 |
| 让 Agent 协调跨应用实操 | `desktop_recording` 打开显示器选择器 | 由谁操作应用、录制范围、系统音频和可见结果 |
| 让 Agent 录制网站实操 | `product-demo` + `capture` | 可访问的页面、允许执行的操作和可见结果 |
| 实操穿插原理说明 | `mixed` | 哪些结论必须看到真实操作，哪些只需图解 |
| 讲解抽象概念 | `tech-explainer` + `illustration` | 关键问题、依据和图示边界 |

跨应用操作选显示器，单应用优先窗口，局部内容选区域。桌面端可选步骤模式（`desktop`）或视频模式（`continuous`，适合拖拽、播放和连续操作）。网页步骤用 `browser`。录制前检查通知和系统音频，录完复核画面。对原生录制生成的工程执行 `init_production`，保留 `clips/` 下视频和事件文件。MCP 规划不会自动启动桌面录制。

## 在本地运行

引擎要求 Node.js 20.3 或更高版本。浏览器采集需要 Chromium，视频导出需要 FFmpeg 和 FFprobe。在仓库根目录执行：

```sh
npm ci --prefix packages/engine
npm ci --prefix packages/studio-app
npm ci --prefix mcp
npm --prefix packages/studio-app run build
node packages/engine/bridge/serve.mjs
```

用终端打印的配对地址打开 Studio。Windows 用户可查看 [桌面构建说明](apps/desktop/README.md)。只使用扩展时无需启动 Studio 和 MCP，运行 `npm run build:ext`，在 Chrome 扩展管理页启用开发者模式，加载构建输出中包含 `manifest.json` 的目录。

## 接入 Agent

在 MCP 客户端配置 stdio 服务，替换为仓库的绝对路径：

```json
{
  "mcpServers": {
    "clickvideo": {
      "command": "node",
      "args": ["D:/projects/click-demo-ext/mcp/server.mjs"]
    }
  }
}
```

用 `npm run install:skills -- --dry-run` 查看安装目标。检查本地定制后，运行 `npm run install:skills -- --targets codex,agents` 更新对应客户端的工作流。重启 MCP 服务并新开会话。检查 `plan_story_brief` 是否声明了 `previewOnly`、`visualMode` 和 `captureGoals`。缺少字段时先核对服务路径和客户端缓存。

### 先预览需求

新需求先调用只读的 `plan_production`。把明确约束放进 `requirements`，由 Agent 结合上下文理解否定、先后顺序和成功条件，把推断放进 `interpretation`。例如，用户要展示跨应用拖放的全过程，可以这样规划。

```json
{
  "request": "别只录网页。演示把文件从资源管理器拖进浏览器，直到出现预览。",
  "interpretation": {
    "scope": "display",
    "workflow": [
      {"kind": "continuous", "action": "将测试文件拖入网页", "result": "预览区显示该文件", "access": "unknown"}
    ]
  }
}
```

优先解决 `nextQuestion`，核对 `proposal` 和 `materials`。用户确认后，G0 保留 `workflow` 中的动作、来源和结果，把结果原文按顺序写进 `captureGoals`。权限状态只用于规划。缺少结构化输入时引擎会用关键词给出初步建议。

新项目用 `init_production` 指定目录和题材。已有项目用 `plan_production` 传 `projectPath` 查询下一关。G2 批准后按真实帧填写 `bindings`，例如 `[{"blockId":"b1","captureId":"实际步骤ID","captureGoal":"G0目标原文"}]`。编辑返回的 `storyboard` 后单独传回同一工具复核，检查 `review.issues`、`warnings`、`manual`，再把分镜交给 G3。未绑定的真实目标不会生成替代动画。详见[实施计划](docs/v6/DIRECTOR_IMPLEMENTATION_PLAN.md)。

下面是 `plan_story_brief` 的参数示例：

```json
{
  "projectPath": "D:/videos/export-guide",
  "previewOnly": true,
  "topic": "导出表格",
  "audience": "general-public",
  "durationTargetSec": 45,
  "keyQuestion": "如何确认导出的文件是 PDF？",
  "visualMode": "mixed",
  "captureGoals": ["找到导出入口", "选择 PDF", "看到导出完成提示"]
}
```

预览不写入工程。查看 `issues` 和 `questions`，只追问会改变内容或拍法的信息。确认方向后去掉 `previewOnly`，带上最新 `expectedRevision` 提交。机器校验通过不代表用户已经批准。

### 再把画面和分镜对应起来

1. 桌面实操先启动更新后的 ClickVideo Desktop。调用 `desktop_recording` 并传 `{"action":"selector","scope":"display"}`，让用户在选择器中确认范围、模式和音频。用 `status` 取得当前 `sessionId` 后可暂停、继续或停止。具体应用由用户或有操作权限的 Agent 操作。单独运行的 Engine 没有桌面录制器。纯网页步骤可用 `record_browser_step` 探索，路径明确后用 `auto_record_web_flow` 采集。
2. 用 `get_step_screenshot` 检查操作目标、结果和隐私遮挡。需要停留在结果页时，单独采集 `capture_result`。从 `gate_status.captures` 获取录制 ID 和含停留时间的时长。
3. 在 G3 的实操镜头上填写 `captureId` 和 `captureGoal`。同一目标可由多个不同步骤展示。动画使用普通分镜，批准后通过 `props.shotId` 绑定。
4. G3 批准并建好对应场景后，调用 `review_production_shot` 并传 `projectPath`、`shotId`。逐帧比对旁白、操作与结果。连续录屏会返回原片画面，先本地检查隐私，确认可交给当前客户端后再传 `privacyReviewed: true`。
5. 全部镜头就绪后可用 `render_rough_cut` 导出带 DRAFT 水印的 MP4，检查旁白节奏和实际操作能否复现。预览保存在 `exports/previews/`，独立于 G5 样片和正式交付。

### 在制作过程中检查与返工

| 何时使用 | 工具 | 如何处理结果 |
| --- | --- | --- |
| 用户确认开始桌面录制后 | `desktop_flow` | 按 `current` 操作并回报可见结果。重复失败时停下检查。 |
| 已采集真实画面，G0 机器检查通过 | `render_capture_preview` | 本地检查画面和音频隐私后，预览带 DRAFT 标记的实录剪辑。横屏 1080p、30 fps。 |
| G3 批准后发现镜头问题 | `rework_production_shot` | 实录返回补录目标。代码场景由 Agent 提交完整修订，工具比较新旧画面并保留恢复点。 |
| 想复用旧工程的图片、模型或音视频 | `search_project_assets`、`reuse_project_asset` | 指定工程范围，核实许可，复制带来源记录的文件。需另行编排到时间轴。 |

浏览器页面采集可以展示公开说明。若旁白声称已完成上传或部署，还需要采集应用操作及成功结果。不要用文档截图证明一次部署成功。

### 追踪项目素材

用 `list_project_assets` 查项目文件、引用、摘要和缺失状态。按 `nextOffset` 翻页。核实来源和许可后，将清单的 `src`、`digest`、`revision` 分别传给 `document_project_asset` 的 `src`、`digest`、`expectedRevision`，另填 `projectPath`、`source` 和 `license`。文件内容变化时，旧记录会标为 `changed`。许可记录由填写人提供，工具不判定使用权。

完整分镜字段、核验和发布流程见 [v6 制片指南](docs/v6/IMPLEMENTATION.md)。新项目默认 `strict`。`draft` 跳过样式帧和动态样片两关，有水印且不能发布。`legacy` 工程不会自动升级。

## 数据与隐私

工程文件和采集帧保存在本地。浏览器会访问指定网站，在线语音服务会收到待处理内容。录制前尽量使用测试数据，导出前人工复核自动脱敏结果。不要把登录凭据写进脚本、工作区或提交记录。

## 开发与验证

| 位置 | 职责 |
| --- | --- |
| [Skills](packages/visual-skills/skills) | 澄清需求、选择素材、组织制作与审阅 |
| [MCP](mcp/v2-tools.mjs) | 工具参数与调用分发 |
| [桌面端](apps/desktop/src-tauri/src/engine.rs) | 原生录制器和本地引擎的命令与回执 |
| [项目素材](packages/engine/project-assets.mjs) | 文件清单、引用和来源记录 |
| [素材规划](packages/engine/visual-plan.mjs) | 展示目标与录制步骤的对应关系 |
| [制片引擎](packages/engine/production.mjs) | 持久化产物、追踪变更和审批状态 |
| [浏览器采集](packages/engine/auto-recorder) | 操作前后帧和目标信息 |
| [数据模型](packages/core/model.js) | 步骤、场景和多轨时间轴 |

```sh
node --test tests/v6-production.test.mjs tests/mcp-v2.test.mjs
npm test
npm run check
```

部分集成测试需要本机浏览器和媒体工具。检查测试结果时注意跳过项。

[参与贡献](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
