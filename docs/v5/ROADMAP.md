# ClickVideo v5 架构升级总览与路线图（彻底告别 PPT 感、粗糙 3D 与术语壁垒）

> **核心定位**：v4 完成了引擎基础设施质变（Motion Kit、Score Engine 程序化配乐、9 套 Style Skills、20 套场景、RTX 4060 硬件 WebGL2、平滑宋体/楷体字幕与 `[cue:id]` 踩点）；但真实成片验收暴露出更深层的结构瓶颈——**画面仍带强烈“PPT 卡片”感、纯代码手写 3D 几何体视觉粗糙、缺乏受众定位导致科普晦涩难懂**。
>
> **v5 的唯一使命**：把 ClickVideo 从「代码排版幻灯片生成器」真正进化为 **「电影级视觉叙事与知识大赏制片系统」**——两条腿走路：**（1）AI 精绘素材 + 透明抠图 + 2.5D 视差动态舞台** 攻克 Vibe 知识大赏与大众科普，**（2）真高模 `.glb` 资产库 + 可选 Blender `bpy` 光追管线** 攻克工业级 3D 拆解，并由 **受众阶梯（Checkpoint 0）+ 反 PPT 舞台法典 + 范例级 Skills（Worked Examples）+ Cold-Read 陌生人冷读质检** 兜底。

---

## 1. v4.5 实测痛点复盘（不回避任何真实问题）

基于《GitHub 周榜》与《一条微信消息是如何传递的》两轮真实 1080p 渲染与肉眼验收，总结出 4 个必须从系统层面根治的瓶颈：

| 痛点维度 | v4.5 实测暴露的真问题 | v5 系统级破局方案 |
| --- | --- | --- |
| **1. PPT 排版感挥之不去** | 无论 2D 还是 2D+3D 融合，画面依然是「顶部标题 + 3 行说明段落 + 左右两栏卡片」且单镜挂着不动 10–15 秒，像翻 PPT 而不是看视频。 | 确立 **「无标题栏全画幅动态舞台」法典**：禁止把旁白改写成大段说明贴屏（每屏核心词 ≤ 12 字），强制 **每 2–3 秒必有视觉状态跃迁**；`auditSceneMotion` 新增自动化 **PPT-Slop 拦截器**。 |
| **2. 纯代码手写 3D 天花板太低** | 即使解锁了 RTX 4060 + PBR + Bloom，靠代码临场写 `RoundedBoxGeometry` / `TubeGeometry` 捏出的手机、机柜、管道、锁头仍然像廉价低模塑料玩具。 | **全面禁止纯代码硬捏复杂 3D 物体**：一方面打通 **AI 精绘素材（百炼 Wanx / Qwen-Image / Agent 生图）+ 透明抠图 + 多层 2.5D 视差动效** 产出精美插画/黏土/手办视觉；另一方面升级 **真高模 `.glb` 资产库** + 可选 **Blender `bpy` 离线光追管线**。 |
| **3. 缺少受众定位，普通人看不懂** | 没问清面向谁就直接堆砌 `Protobuf`、`TLS 1.3 AEAD`、`TCP 长连接`、`ACK`、`SyncKey`、`APNs`，大众完全听不懂。 | 引入 **Checkpoint 0 受众契约** 与 `decode-explainer` **生活类比阶梯**：按 `general-public / tech-curious / engineer` 分级控制术语密度，大众科普强制先演生活类比（密码箱 / 直达滑梯 / 驿站编号格 / 敲门叫醒）再轻点术语。 |
| **4. Skills 提示词太泛，缺少范例与精细规范** | 现有 `SKILL.md` 偏原则口号，缺少可直接模仿的高水准 Worked Example、反面教材与细粒度材质/镜头/构图红线。 | 重写为 **范例级 Skills**（内嵌完整可运行 `examples/`、`anti-patterns.md` 反面教材对比、受众词库表与 **Cold-Read 陌生人冷读量表**），强制先出 1080p 风格帧经人工/冷读审批再渲染成片。 |

---

## 2. v5 双引擎视觉总架构

```mermaid
flowchart TB
    subgraph CP0["Checkpoint 0 · 导演前置契约"]
        AUD["Audience Profile<br/>general-public / tech-curious / engineer"]
        BRIEF["Story Brief & Analogy Ladder<br/>生活类比阶梯 · 术语白名单 · 事实溯源"]
        AUD --> BRIEF
    end

    subgraph SKILLS["v5 范例级 Agent Skills + MCP v3"]
        SK["clickvideo-{workflow,story,25d-art,cinema-3d,sound}<br/>Worked Examples · Anti-Patterns · Cold-Read Checklist"]
        MCP["MCP 新增工具<br/>plan_story_brief · generate_scene_art · list_3d_assets<br/>import_3d_asset · render_blender_shot · cold_read_audit"]
    end

    subgraph VISUAL["两条腿高质感视觉资产与舞台引擎"]
        subgraph LEG_A["路径 A：AI 精绘 + 2.5D 视差动态舞台（科普/知识大赏主力）"]
            IMG["AI 精绘与抠图管线<br/>DashScope Wanx/Qwen-Image · Agent 委托 · MODNet 抠图<br/>统一 Style Lock + ~/.clickvideo/art/"]
            S25D["2.5D 多平面电影舞台 (kit/stage-25d.js)<br/>远景氛围 / 中景插画主体 / 动态 SVG 路径 / 前景粒子<br/>连续推拉摇移 · 物理弹簧 · 遮罩变身"]
            IMG --> S25D
        end
        subgraph LEG_B["路径 B：真高模 .glb + 可选 Blender bpy（硬核 3D 拆解主力）"]
            GLB["三层 .glb 高模资产库<br/>Builtin CC0 高模 + ~/.clickvideo/models-3d/<br/>GLTFLoader + PBR 贴图 + HDR Bloom (>=1.08)"]
            BPY["可选 Blender Headless (bpy) 渲染通道<br/>Cycles/EEVEE 真实光追 / 物理模拟 → 透明覆层或视频段"]
            GLB --> S3D["Cinema 3D Stage + 2D HUD 投影"]
            BPY --> COMPOSER
        end
    end

    subgraph QA["统一时间轴 · 声画合成 · Cold-Read QA 闭环"]
        COMPOSER["Stage Composer（双管线 + RTX 4060 WebGL2 + Score Engine）"]
        GATE["QA 门禁：PPT-Slop 检测 + Cold-Read 陌生人冷读 + 1080p 风格帧审批"]
    end

    BRIEF --> SKILLS
    SKILLS --> LEG_A
    SKILLS --> LEG_B
    S25D --> COMPOSER
    S3D --> COMPOSER
    COMPOSER --> GATE
```

### 不可妥协的架构红线（延续并强化 v4）
1. **100% 开源协议合规与本地安全边界**：内置 `.glb` 模型严格采用 CC0 / MIT 协议；AI 生图沿用既有 DPAPI 加密凭据与本地代理，渲染阶段依然保持 **0 外网请求**（所有 AI 生成图片与 `.glb` 模型在制作期落盘到工程 `assets/` 或 `~/.clickvideo/`，渲染期纯离线读取）。
2. **`packages/core/` 零第三方依赖不变**，向后兼容既有 v3/v4 全部工程与 206 项回归测试。
3. **审批门禁不可跳过**：
   - **Checkpoint 0**：受众档位 + 生活类比剧本表确认；
   - **Checkpoint 1**：1080p 风格帧（Style Frame）与关键分镜 **Cold-Read 冷读** 确认通过后，才允许进入整片渲染。

---

## 3. 文档地图

| 文档 | 覆盖范围 |
| --- | --- |
| [ROADMAP.md](./ROADMAP.md) | 本文档：v4.5 实测痛点复盘、v5 双腿架构、M1–M4 里程碑与验收标准 |
| [AUDIENCE_AND_ANTI_PPT_STORY.md](./AUDIENCE_AND_ANTI_PPT_STORY.md) | **M1 技术方案**：受众档案（`general-public / tech-curious / engineer`）、`decode-explainer` 生活类比阶梯、无标题栏全画幅反 PPT 法典与 PPT-Slop 自动检测 |
| [HYBRID_MEDIA_AND_25D_ENGINE.md](./HYBRID_MEDIA_AND_25D_ENGINE.md) | **M2 技术方案**：AI 精绘素材管线（百炼生图 + 抠图 + 风格一致性锁 + `~/.clickvideo/art/`）与 `kit/stage-25d.js` 多层 2.5D 视差电影舞台引擎 |
| [TRUE_3D_GLB_AND_BLENDER_PIPELINE.md](./TRUE_3D_GLB_AND_BLENDER_PIPELINE.md) | **M3 技术方案**：废除廉价代码方块、三层 `.glb` 真高模资产库、PBR 细节标准，以及可选本机 Blender (`bpy`) 光追渲染无缝合轨方案 |
| [WORKED_EXAMPLE_SKILLS_AND_QA.md](./WORKED_EXAMPLE_SKILLS_AND_QA.md) | **M4 技术方案**：范例级 Skills 重写（内嵌 Worked Examples & 反面教材）、MCP v3 新工具契约、Cold-Read 陌生人冷读质检与双样片盲测验收 |

---

## 4. 分阶段里程碑排期（M1 → M4）

### M1：受众定位协议 + 反 PPT 舞台法典 + PPT-Slop 自动检测
- **核心交付**：
  1. Schema 增量扩展 `project.brief`（`audienceProfile`、`jargonPolicy`、`analogyMap`、`maxWordsPerScreen`）；
  2. 新增 `packages/engine/story-brief.mjs` 与 MCP `plan_story_brief` 工具：按受众自动校验脚本术语密度与生活类比覆盖率；
  3. 升级 `auditSceneMotion` 新增 **PPT-Slop 遥测检测**：检出单屏超长说明段落（`> 35` 字静态块）、顶栏标题+卡片套壳、超过 `3.5s` 无状态跃迁的静态镜头。
- **验收标准（DoD）**：对旧版 PPT 感镜头 100% 检出 `ppt-slop` 告警；零基础大众脚本术语密度受控且自带生活类比表。

### M2：AI 精绘素材管线 + 2.5D 视差动态舞台（攻克 Vibe 知识大赏）
- **核心交付**：
  1. 新增 `packages/engine/art-pipeline.mjs`：封装百炼 `dashscope-image`（通义万相 / Qwen-Image）与 Agent 生图委托 + 可选 `MODNet` 一键去底透明 PNG + **统一风格 Prompt 锁（Style Lock）** + `~/.clickvideo/art/` 本地可复用插画资产库；
  2. 新增 `packages/scene-runtime/kit/stage-25d.js`：**4 层 2.5D 视差电影舞台**（远景画布 / 中景透明插画实体与物理运动 / SVG 发光轨迹与微交互 / 前景景深粒子 + 连续推拉摇移摄像机）；
  3. 新增 MCP `generate_scene_art`、`list_art_assets` 工具。
- **验收标准（DoD）**：用 AI 精绘主体 + 2.5D 视差舞台制作 1 支面向零基础大众的《微信消息奇幻漂流》1080p 风格帧与成片，画面完全消除 PPT 感与简陋线条感，经人工盲测确认生动易懂。

### M3：真高模 `.glb` 3D 资产库 + 可选 Blender `bpy` 光追管线（攻克工业级 3D）
- **核心交付**：
  1. 清理 `prefabs-3d.js` 中的廉价占位几何体（塑料管、玩具锁），建立 **三层 `.glb` 资产库**（内置精选 CC0 轻量化真高模 + `~/.clickvideo/models-3d/` 热发现 + 自动包围盒归一化/居中/PBR 材质增强加载器 `loadModel3D()`）；
  2. 新增 `packages/engine/render/blender-runner.mjs`：自动探测本机 Blender，支持确定性 `bpy` 脚本执行、Cycles/EEVEE 渲染 MP4 或透明 PNG 序列，直接挂接至项目时间轴；
  3. 新增 MCP `list_3d_assets`、`import_3d_asset`、`render_blender_shot`。
- **验收标准（DoD）**：`.glb` 真高模在 RTX 4060 下通过确定性倒拖验证且质感显著超越手写几何体；本机装有 Blender 时能一键出片并无损合轨，未装时清晰降级至 `.glb` Three.js 管线。

### M4：范例级 Skills 重写 + Cold-Read 质检闭环 + 双样片终期验收
- **核心交付**：
  1. 全面重写本地 Agent Skills，每个核心流派配备 **完整 Worked Example 代码**（`examples/`）、**反面教材清单**（`anti-patterns.md`）与 **Cold-Read 陌生人冷读量表**；同步 `npm run install:skills`；
  2. 新增 MCP `cold_read_audit` 工具（生成单镜高清原图 + 结构化冷读核对清单）；
  3. Studio UI 同步展示本地 `art/` 与 `models-3d/` 资产面板与受众档位标签；
  4. **终期双样片验收**（大众科普 2.5D 精绘版 + 硬核科技真 3D 融合版），经人工肉眼评审通过后合并。
