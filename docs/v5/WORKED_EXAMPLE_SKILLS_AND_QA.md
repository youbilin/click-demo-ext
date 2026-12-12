# ClickVideo v5 M4 技术方案：范例级 Agent Skills 重写、MCP v3 工具与 Cold-Read 质检

> **核心痛点**：只有几行抽象口号（“不要做 PPT”“要高级动画”）的 `SKILL.md` 无法稳定引导 AI 产出好片。向 GitHub 顶级视频 Skills（`opus-video-skills`、`madhavsomani/animation-skills`、`sn-code-video`、`code-3d-explainer`）学习的最关键经验是：**给 Agent 完整可运行的范例（Worked Examples）、惨痛的反面教材（Anti-Patterns）、精确的受众词表和强制的 Cold-Read 审片动作**。

---

## 1. v5 Agent Skills 目录结构重构（从口号升级为“范例 + 工艺手册”）

升级 `packages/visual-skills/skills/` 四件套（新增 `clickvideo-story` 专注受众与通俗改编，原有 `scripts/install-skills.mjs` 同步自动安装）：

```text
packages/visual-skills/skills/
├── clickvideo-workflow/                 # 1. 总控导演：Checkpoint 0(受众) → Checkpoint 1(风格帧冷读) → 成片
│   ├── SKILL.md                         # 强制 SOP、双审批停顿点、PPT-Slop 零容忍
│   └── references/
│       ├── voice-first-sop.md
│       ├── cold-read-protocol.md        # [v5 新增] 陌生人冷读五步法（先看图说人话，再对照 Brief）
│       └── critique-rubric.md           # 升级为含“反PPT/通俗度/材质精致度”的 10 分制硬指标
├── clickvideo-story/                    # 2. [v5 新增] 受众定位与通俗脚本编剧 Skill（吸收 decode-explainer）
│   ├── SKILL.md                         # 三级受众分流、生活类比阶梯、短句口语化纪律
│   └── references/
│       ├── analogy-cookbook.md          # 常见抽象科技概念 → 生活具象类比速查库（网络/加密/AI/数据库）
│       └── jargon-banlist.md            # general-public 模式下严禁直接裸抛的术语表与通俗替代表
├── clickvideo-style/                    # 3. 审美克制与反 AI 味规范
│   ├── SKILL.md                         # 单高光色克制铁律、AI 精绘画风锁（clay/gouache/iso/cutout）
│   └── references/
│       ├── style-catalog.md
│       └── anti-patterns.md             # [v5 新增] 图文级反面教材（塑料管3D/PPT顶栏卡片/过曝白屏/多色游乐场）
├── clickvideo-motion/                   # 4. 2.5D 精绘舞台 + 真高模 3D 工程手册
│   ├── SKILL.md                         # 媒介选型矩阵（何时 2.5D AI 精绘 / 何时 .glb 3D / 何时 Blender）
│   ├── examples/                        # [v5 新增] 3 个可直接参考改写的完整高质量 Worked Example
│   │   ├── vibe-25d-parallax-story.html # 范例 A：AI 精绘透明精灵 + 4层 2.5D 连续横卷跟拍（零 PPT 感！）
│   │   ├── system-map-to-glb-3d.html    # 范例 B：暗色系统地图 + .glb 真高模 3D 机房无缝衔接
│   │   └── blender-cycles-shot.py       # 范例 C：确定性 Blender bpy 柔光影棚镜头脚本范例
│   └── references/
│       ├── stage-25d-api.md             # [v5 新增] cv/kit stage-25d 多层视差与精灵物理 API
│       ├── glb-and-blender-guide.md     # [v5 新增] .glb 资产加载、材质校准与 Blender 降级指南
│       └── deterministic-pitfalls.md
└── clickvideo-sound/                    # 5. 音乐、调内转场音效与审乐（延续 v4 成熟体系）
    ├── SKILL.md
    └── references/
```

---

## 2. Cold-Read 陌生人冷读质检协议（吸收 `sn-code-video`）

写完代码的 Agent 最容易产生“脑补幻觉”——因为知道自己写了一个“光纤管道”，看着图里的塑料管子也会觉得“还行”。v5 强制在 **Checkpoint 1（风格帧审批）** 与 **终片前 QA** 执行 **Cold-Read 冷读五问**：

1. **盲看第一眼（3 秒测试）**：忘掉代码意图，假装路人看 1080p 静帧——第一眼看到的主角是什么？像精致插画/真 3D 产品，还是像简陋几何体/塑料玩具？
2. **PPT 诊断**：画面上有没有“顶部大标题 + 一段说明文字 + 左右方框”的幻灯片骨架？如果把声音关掉，画面是不是在“演故事”，而不是让人“读文档”？
3. **小白可读性**：拿给非程序员家人看，画面上出现的所有词他们认识吗？有没有没解释的英文缩写？
4. **色彩与曝光**：全画面是否克制在 1 个主高亮色？手机屏幕或发光体有没有过曝成一片刺眼白光？
5. **动态推进**：相邻 2 秒的帧之间有没有肉眼可见的因果动作变化？

> **硬规则**：只要第 1 或第 2 题出现负面结论，**严禁进入整片 MP4 渲染**，必须立刻退回更换资产（改用 AI 精绘 / `.glb` 真高模）或重写构图！

---

## 3. MCP v3 新增工具契约（增量扩展，100% 兼容现有 51 个工具）

| 新增 MCP 工具 | 类型 | 核心能力与返回值 |
| --- | --- | --- |
| `plan_story_brief` | 写入 | 写入并校验 `project.brief`（受众档位、生活类比映射表、事实清单），自动检测脚本术语超标并给出通俗替换建议 |
| `generate_scene_art` | 写入（多模态） | 调用百炼 Wanx / Qwen-Image（或 Agent 委托挂载）生成符合当前 `artDirection` 风格锁的背景或透明去底主体精灵（自动过 MODNet 抠图），返回本地 `assets/art/` 路径与预览图 |
| `list_art_assets` | 只读 | 列出内置 + `~/.clickvideo/art/` + 当前项目可复用的精绘背景与透明精灵清单 |
| `list_3d_assets` | 只读 | 列出内置 CC0 + `~/.clickvideo/models-3d/` 全部 `.glb` 真高模清单（含尺寸、材质槽与预览说明） |
| `import_3d_asset` | 写入 | 校验并导入本地 `.glb` 模型到 `~/.clickvideo/models-3d/` 或当前项目 `assets/models/` |
| `render_blender_shot` | 写入（多模态） | 探测本机 Blender 并运行沙箱校验后的 `bpy` 脚本，支持先出 `previewFrames` 低采样静帧审批，再出完整高清段并挂载至时间轴 |
| `cold_read_audit` | 只读（多模态） | 运行升级版 `auditSceneMotion`（含 `ppt-slop`、`jargon-overload`、`action-cadence-gap` 检测）并返回原生分辨率 1080p 关键帧供陌生人冷读 |

---

## 4. v5 终期双样片人工盲测验收标准

v5 全部里程碑完成后，必须产出以下 **2 条真实 1080p 成片** 并由你亲自观看打分（每条必须先过风格帧审批再渲染）：

| 验收样片 | 面向受众 | 核心视觉路径 | 验收硬指标 |
| --- | --- | --- | --- |
| **样片 1：《微信消息的奇幻漂流》（大众知识大赏版，~55s）** | **`general-public`（零基础大众）** | **路径 A：AI 精绘黏土/水粉精灵 + MODNet 抠图 + 4 层 2.5D 连续横卷视差舞台** + 楷体稳固字幕 + 男声通俗故事口播 | 0 专业黑话堆砌、0 PPT 顶栏卡片、每 2–3 秒有生动实体动作、连小学生与长辈都能一眼看懂 |
| **样片 2：《现代 AI 推理集群内部拆解》（硬核科技版，~50s）** | **`tech-curious / engineer`** | **路径 B：`.glb` 真高模 3D 硬件（或 Blender `bpy` 光追段）+ 暗色系统地图 + 2D 矢量机制** + 宋体字幕 | 0 塑料管道/玩具方块、真 PBR 材质与精准阴影、2D/3D 形状连续转场无缝衔接 |
