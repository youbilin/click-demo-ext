# v6 制片门禁使用说明

本页描述已实现的接口。主要入口是 MCP。新建工程默认 `strict`、`product-demo`；已有无制片元数据的工程为 `legacy`，可继续渲染。升级前备份工作区，使用目录而非单个 JSON 文件。已初始化的工程不能原地切换模式或题材。

## 从立项到分镜

以下为 MCP 工具参数示例。工程路径按实际环境替换，示例中的发布者和网址仅示意数据格式。每次写入前用 `gate_status` 获取最新 `revision` 作为 `expectedRevision`；不要照抄示例版本号。

```json
{"projectPath":"D:/video/demo","genreId":"product-demo","mode":"strict","expectedRevision":0}
```

先调用 `init_production`，再依次调用 `submit_gate_artifact`。`plan_story_brief` 也可以提交 G0。历史题材选 `history-documentary`，例如 `subStyle: staff-map`，须指定 `sensitivity: historical-political`。科技解说选 `tech-explainer`。

```json
{"projectPath":"D:/video/demo","gate":"G0","artifact":{"topic":"Export a clip","audience":"general-public","durationTargetSec":12,"mustInclude":["export"],"keyQuestion":"How does encoding work?","visualMode":"illustration"}}
```

`machine-passed` 表示等待人工确认，不是审批通过。展示产物、取得明确同意后调用 `approve_gate`，驳回时加 `reject: true`。`machine-failed` 应先修复 `issues`，不得手动改状态文件。

```json
{"projectPath":"D:/video/demo","gate":"G0","expectedRevision":2,"confirmed":true,"note":"已核对主题、受众和片长"}
```

G1 提交事实与地名。高置信度至少需要两个不同发布者及不同来源网址。低置信度自动设为不可上屏。非产品题材或包含事件、数字、日期类型的事实需要人工审批。

```json
{"projectPath":"D:/video/demo","gate":"G1","artifact":{"facts":[{"id":"f.export","claim":"The export menu creates an MP4 file.","confidence":"medium","sources":[{"title":"Export guide","publisher":"Example","url":"https://example.test/manual"}]}],"gazetteer":{"places":[]}}}
```

G2 先调用 `set_script_blocks`，再用 `submit_gate_artifact` 提交空对象。中文稿按目标时长检查每秒 3.6 至 4.6 字。数字和已登记地名需关联事实。

```json
{"projectPath":"D:/video/demo","blocks":[{"id":"b1","text":"[cue:open] Open the export menu.","factRefs":["f.export"]},{"id":"b2","text":"[cue:choose] Choose MP4.","factRefs":["f.export"]},{"id":"b3","text":"[cue:result] Review the exported clip.","factRefs":["f.export"]}]}
```

```json
{"projectPath":"D:/video/demo","gate":"G2","artifact":{}}
```

G3 要覆盖全部 cue，至少包含三种景别，节拍间距不超过 3000 ms。时间相对于当前镜头，以毫秒计。建议每个镜头对应一个独立旁白块。

产品和技术题材的 G0 必须指定 `keyQuestion` 与 `visualMode`。可先通过 `plan_story_brief` 的 `previewOnly: true` 检查缺项。`capture` 只允许采集镜头；`mixed` 还要有解释动画；两者都要求非空的 `captureGoals` 字符串数组。`illustration` 不填采集目标。提交 G3 前用浏览器采集实际步骤，核对脱敏帧。每个实操镜头在普通分镜字段之外填写 `captureId`（`gate_status.captures` 的唯一 `sceneId`）和 `captureGoal`（与 G0 某一项完全相同），`durationMs` 使用该条目含停留的总时长。所有目标都须覆盖。替换已绑定帧会使 G3 和后续审批失效。仅动画镜头在审批后调用 `add_code_scene` 或 `add_preset_scene`，例如 `props: {"shotId":"s1"}`。

```json
{"projectPath":"D:/video/demo","gate":"G3","artifact":{"shots":[
  {"id":"s1","blockId":"b1","shotSize":"establishing","durationMs":4000,"camera":[{"op":"pan","cue":"open","at":0},{"op":"hold","at":2400}]},
  {"id":"s2","blockId":"b2","shotSize":"medium","durationMs":4000,"camera":[{"op":"pushIn","cue":"choose","at":0},{"op":"hold","at":2200}]},
  {"id":"s3","blockId":"b3","shotSize":"close","durationMs":4000,"camera":[{"op":"pullOut","cue":"result","at":0},{"op":"hold","at":2500}]}
]}}
```

## 从样片到发布

| 阶段 | 提交内容与条件 |
| --- | --- |
| G4 | G3 通过后可用 `render_scene_keyframes`。将短边至少 1080 px 的 `establishing.png`、`medium.png`、`close.png` 放入 `production/styleframes/`，提交 `{}` 并人工审看。 |
| G5 | 准备 `production/animatic.mp4`，短边 540 px，30 fps，含音轨，音视频及时长与分镜的允许误差为 200 ms。提交 `{}`，目标时长超过 90 秒时需人工审批。 |
| G6 | 提交 `{}`，检查分镜顺序与时长。录制步骤核对绑定 ID、状态与帧解码；代码或预设镜头核对分镜注入与预检指纹。不接受 `video-clip`。 |
| G7 | 提交外部实测报告。`schema` 为 `clickvideo.qa.report/1`，含 `projectId`、`genreId`、`buildHash`（G6 的 `artifactHash`）、`passed: true`、`summary.blockers: 0`。`metrics` 数组须逐项覆盖 `gate_status.next.requiredMetrics`，每项含 `id`、`level: blocker`、`passed: true`。非必需警告项未通过时需提供 `reason`。 |
| G8 | 提交 `qaHash`（G7 的 `artifactHash`）、独立审读人 `reviewer` 和 `scores` 十项评分，按顺序权重为 10、15、15、15、10、10、10、5、5、5。每项 6 至 10 分，加权总分至少 80。达标后 `canRender` 为真，但尚未发布。 |

使用 `render_video` 默认输出路径，或指定工程 `exports/` 直属目录下的新 MP4 文件名。用户审看并同意后，调用 `approve_gate`，在普通审批字段之外附带 `gate: G8` 和本次结果的 `production.renderHash` 作为 `renderHash`。仅最新匹配的候选文件可以发布，`gate_status.released` 标识具体文件。删除或替换该文件后再次查询会看到 G8 失效。

`draft` 工程仅跳过 G4、G5，渲染带 DRAFT 标记，不可发布。编码器 `preset: draft` 不改变制片策略。`force: true` 或 CLI `--force` 会记录 `production/audit.log` 并写入 UNREVIEWED 角标，不能用于审批。命令行用 `node packages/engine/cli.mjs gate-status <工程目录>` 查询，提交和审批使用 MCP。

## 当前边界

- `project.json` 中的 `production.gateStatus` 是最近制片写入时的快照。`gate_status` 与渲染入口会重新检查文件，不在只读查询时修改工程。上游变化使后续阶段失效；原样重试不重复审批。当前按整片失效，不按单镜头增量更新。
- G7 校验报告完整性和构建关联，尚未自动测出全部像素、运动及音频指标。G8 校验评分和文件关联，不验证审读人身份。不得用测试夹具代替真实验收。
- 题材包目前提供声明和静态检查。完整历史字体与样式、地形和逐帧自动质检仍属于后续工作。

## 离线地图

场景模块从 `cv/carto` 导入 `loadGeoPack` 和 `createCartoStage`。在 `init` 使用 `const pack = await loadGeoPack('southwest-china')`，再用 `stage = createCartoStage(canvas, { pack, gazetteer: props.gazetteer })` 创建地图。`stage.rivers({ emphasize: ['Wu'] })` 按数据源名称强调河流。`stage.addRoute({ id: 'tour', waypoints: ['a','b'], durationMs: 3000 })` 使用地名库中的 ID。每帧调用 `stage.render(view, timeMs)`；`stage.resolveTarget('tour.head', timeMs)` 返回当前位置。

内置包只包含 13 个现代概化水系要素，没有单独标注的赤水河，不能用作历史河道精度证明。重建方法见 [数据来源](../../packages/visual-skills/geo/southwest-china/ATTRIBUTION.md)。

## 镜头与标签

```js
import { createCamera2D } from 'cv/camera2d';
import { createLabels } from 'cv/labels';

// init: register routes before resolving their heads.
const camera = createCamera2D({ viewport: [canvas.width, canvas.height], world: stage.worldSize,
  resolve: stage.resolveTarget, keyframes: props.shot.camera, cues: props.cueTimesMs });
const labels = createLabels(canvas.getContext('2d'));
labels.add({ id: 'a', text: 'A', anchor: stage.resolveTarget('a'), prefer: ['NE'] });
labels.obstacle({ x: 0, y: 0, w: 160, h: 44 });

function seek(timeMs) {
  const view = camera.at(timeMs);
  stage.render(view, timeMs);
  labels.layout(view);
  labels.draw();
}
```

时间取镜头内 `at`、`atMs` 或 `cues` 映射的毫秒数。关键帧须按时间排列。`zoom` 为世界单位对应的画布像素数，默认限制在世界范围内。支持 `hold`、`flyTo`、`pan`（提供 `to`）、`frame`、`pushIn`、`pullOut` 和 `follow`。跟随目标可为 `tour.head`，`lagMs` 和 `lookahead` 单位均为毫秒。`flyTo` 用平滑插值和指数缩放。标签按优先级避让已放置文字、矩形障碍和底部 18% 字幕区，隐藏原因见 `labels.report()`。暂未支持自动路线避让、景深、震动与视差。
