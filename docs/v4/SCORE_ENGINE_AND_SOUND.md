# ClickVideo v4 M2 技术方案：Score Engine 程序化编曲、调内音效与审乐闭环

> **目标**：彻底告别 v3 时期“16 秒正弦波死循环 BGM + 满屏廉价白噪声 whoosh”的机械听感，构建一套 **纯 Node 零依赖、共享视频时间轴的程序化配乐合成器（Score Engine）** 与 **调内音乐化转场/交互音效体系**，同时无缝兼容用户本地 MP3/WAV BGM（带离线 BPM 节拍网格分析），并提供面向 AI Agent 的**频谱图 + 分章 RMS 量化审乐闭环**。

---

## 1. 声音系统双轨架构总览

```mermaid
flowchart LR
    TL["共享项目时间轴<br/>scenes · chapters · [cue:id] · transitions · voiceovers"] --> MODE{"配乐模式选择"}
    MODE -->|"Mode A: Score Engine（默认推荐）"| SCORE["packages/engine/render/score-engine.mjs<br/>纯 Node 多轨合成器（鼓组/贝斯/琶音/铺底/钟声）"]
    MODE -->|"Mode B: 本地/导入 BGM"| BEAT["packages/engine/render/beat-grid.mjs<br/>离线 Onset/BPM 节拍分析 → beatsMs[]"]
    TL --> SFX["调内转场与微交互 SFX 调度器<br/>swell / bloom / glide / harp / hatRoll / odo / blip / 留白治理"]
    SCORE --> MIX["audio-mixer.mjs 混音母带引擎<br/>人声 -14 LUFS · 闪避 · EQ 避让 · tanh 胶合 · 限幅"]
    BEAT --> MIX
    SFX --> MIX
    MIX --> OUT["成片音频 audio/mix_*.wav + energy[] + beatGrid"]
    OUT --> AUDIT["audio-audit.mjs 审乐诊断<br/>分章 RMS · LUFS/削波 · Whoosh 计数 · showspectrumpic 频谱图"]
    BEAT --> STAGE["注入 stage.js frameState.beatPhase"]
    SCORE --> STAGE
```

---

## 2. Schema v4 音乐与章节能量扩展（向后兼容）

在 `packages/core/model.js` 对 `tracks.audio` 和 `tracks.visual[]` 做轻量增量扩展（旧工程缺省即保持既有行为）：

```json
{
  "tracks": {
    "visual": [
      {
        "id": "scn_02",
        "chapterId": "ch_arch",
        "energyLevel": "deep-dive",
        "audioLeadMs": 180,
        "transition": {
          "type": "zoom-through",
          "durationMs": 480,
          "sfx": "auto"
        }
      }
    ],
    "audio": {
      "score": {
        "enabled": true,
        "preset": "auto",
        "key": "Dm",
        "bpm": 104,
        "intensity": 0.72,
        "seed": 2026,
        "chapterArc": true,
        "transitionSfxMode": "musical-restrained",
        "maxImpacts": 4,
        "baseVolume": 0.24,
        "duckingDb": -14
      }
    }
  }
}
```

- **`preset: "auto"`**：自动读取当前项目选中的 Style Skill 所绑定的默认音乐预设（调式、和弦进行、BPM、织体与音色配置）；用户或 Agent 亦可显式覆盖任意参数。
- **`energyLevel`（单镜/章节能量等级）**：
  - `intro`：建立氛围（铺底 + 轻琶音 + 极克制脉冲，留足开场人声空间）；
  - `lead`：主力高能段（完整 4 拍底鼓、8/16 分踩镲、双音贝斯线、清晰琶音律动）；
  - `deep-dive`：严肃/原理深度讲解段（**Half-time 半拍律动**：仅第 1 拍轻底鼓 + 第 3 拍柔和拍手 + 衰减正弦低音，**目标 RMS 比 `lead` 低 4–5 dB**，绝不用持续轰鸣低频干扰人声）；
  - `climax`：高潮/对比揭晓（加厚和弦铺底 + 高八度钟声/琶音回应 + 关键 `[cue]` 重音 `stab`）；
  - `outro`：收尾呼吸（退去鼓组，保留和弦尾韵与柔和自然淡出）。

---

## 3. 纯 Node 零依赖多轨编曲合成器（`packages/engine/render/score-engine.mjs`）

### 3.1 总线与混音管线

- 采样率固定 **`48000 Hz` 立体声 `Float32Array`**，100% 确定性（相同工程与 `seed` 输出逐采样完全一致）。
- **双总线设计（借鉴 `opus-video-skills` 实战架构）**：
  1. **`drum` 干声总线**：承载 `kick` / `clap` / `hat` / `rim` / `tick`，保持干净利落的瞬态打击感；每次 `kick()` 同时向全局 `sidechainDuck[]` 包络写入瞬时闪避曲线（约 `85ms` 释放）。
  2. **`mus` 乐器总线**：承载 `bass` / `sub` / `pluck` / `pad` / `stab` / `bell` / `blip` / `swell` / `bloom` / `harp`，经 `sidechainDuck[]` 呼吸律动后，按单音色 `rev` 发送量送入内置轻量 **Schroeder / Freeverb 立体声算法混响**。
- **母带胶合与人声频段避让**：
  - 合成总线经过温和 `tanh(x * 1.15)` 软饱和胶合；
  - 最终合轨时对配乐轨执行 `highpass=f=30`（切掉次声淤泥）与人声区轻量凹槽 `equalizer=f=260:t=q:w=1.1:g=-2`（为解说人声让出清晰度），避免音乐和旁白在中低频打架。

### 3.2 15 种内置程序化乐器与微音效原语

全部基于纯数学波形（正弦/三角/抗混叠锯齿/方波 + 状态变量滤波器 SVF + ADSR 包络）与确定性 PRNG，**0 外部采样、0 版权风险**：

| 类别 | 乐器原语 | 声学特征与典型用途 |
| --- | --- | --- |
| **打击节奏** | `kick` / `clap` / `hat(open)` / `rim` / `tick` | 底鼓（俯冲正弦 + 轻击瞬态）、滤波噪声拍手、开合踩镲、边缘敲击与极微机械滴答 |
| **低音与和声** | `bass` / `sub` / `pad` / `stab` | `bass`（saw/square 经 SVF 低通 + tanh 饱和）；`sub`（衰减正弦，专供 `deep-dive` 半拍段）；`pad`（双失谐慢起和弦铺底）；`stab`（短促和弦重击，标定核心数字落地） |
| **旋律与点缀** | `pluck` / `bell` / `blip` | 弹性拨弦琶音、FM 质感清脆钟声、调内正弦/三角提示音（用于节点点亮与标签弹出） |
| **动态事件** | `odo` / `glitch` / `impact` / `softImpact` / `riser` | `odo`（数字滚轮/里程表伴随连串微滴答）；`glitch`（极短方波碎粒，专配故障切）；`impact`（低频下潜+受控低通尾韵，全片严格限量）；`softImpact`（无噪声尾韵的克制重音）；`riser`（调内上扫音高张力） |

### 3.3 关键数值稳定性守卫（防静音/防爆音红线）

严格落实音频 DSP 工程防御（吸收 `opus-video-skills` 踩坑经验）：
1. **防负时间 `NaN` 毒化全轨**：由于 `t0 * sampleRate` 浮点舍入可能导致首个采样局部时间 `tt = -1e-16`，直接喂给 `Math.pow(tt, 2.2)` 会产生 `NaN` 并在归一化时把整条音轨清零！统一封装底层写轨函数 `put(t0, len, genFn, opts)`，强制 **`tt = Math.max(0, localSec)`**，并对每个写入样本执行 `Number.isFinite(val)` 守卫。
2. **防 SVF 滤波器自激爆炸**：状态变量滤波器（State-Variable Filter）内部强制钳制归一化频率 `f = clamp(f, 0.001, 0.85)` 与阻尼 `q = Math.max(0.45, q)`。
3. **无爆点包络边界**：所有单音与切段边界强制施加 `>= 3ms` 的淡入/淡出斜坡，消除数字咔哒声（DC click）。

### 3.4 9 套风格专属默认编曲预设

每个内置 Style Skill 绑定一套独立调式、BPM 与织体性格（均支持用户/Agent 覆写）：

| Style Skill | 默认调式与和弦进行 | 默认 BPM | 编曲织体特征 |
| --- | --- | --- | --- |
| `obsidian-glass` | `Dm`（Dm9 – Bbmaj7 – Fmaj7 – Csus4） | `104` | 精密现代电子脉冲、克制低通 Pluck、深邃冷感 Pad |
| `apple-ceramic` | `C`（Cmaj9 – Am7 – Fmaj7 – G6） | `96` | 温润极简发布会感、玻璃感 Bell/Pluck、轻盈无压迫底鼓 |
| `editorial-paper` | `G`（Gmaj7 – Em7 – Cmaj7 – D6） | `90` | 杂志人文脉冲、柔和 Rim/Tick 节奏、温暖低音与留白 |
| `cyber-terminal` | `Em`（Em – C – D – Bm） | `114` | 硬核合成器 Arpeggio、紧凑脉冲 Bass、极短机械 Tick |
| `blueprint-chalk` | `F#m`（F#m7 – Dmaj7 – A – E） | `88` | 深度科普思考律动、Half-time 为主、清透拨弦与空间混响 |
| `kinetic-punch` | `Am`（Am – F – C – G） | `120` | 强 4 拍驱力（`kinetic-reel` 同级张力）、16 分踩镲、紧凑卡拍 |
| `warm-studio` | `F`（Fmaj7 – Dm7 – Bbmaj7 – C9） | `92` | 松弛 Lo-Fi 暖调、微摇摆（swing）轻打击、温厚柔 Pad |
| `broadcast-data` | `Cm`（Cm7 – Abmaj7 – Eb – Bb） | `108` | 财经/数据播报紧迫感、精密 8 分低音推进、清晰 Stab 锚点 |
| `painted-ink` | `D`（Dmaj7 – Bm7 – Gmaj7 – A7sus4） | `94` | 手绘叙事感、轻盈竖琴感 Harp 琶音与钟声、几乎无重电音鼓 |

---

## 4. 调内转场音效与克制留白治理（`packages/engine/render/audio-mixer.mjs`）

### 4.1 淘汰廉价白噪声 Whoosh，全面切换调内音阶转场

实测与社区实践均表明：在 60–90 秒视频里反复触发十几次白噪声 `whoosh` 会迅速引发听觉疲劳并拉低高级感。v4 默认采用 **`transitionSfxMode: "musical-restrained"`**（所有音效自动按当前小节的和弦音高 `chordNotes` 移调，永远不跑调）：

| 视觉转场类型 | 默认调内音效 | 触发规则与声学表现 |
| --- | --- | --- |
| 章节大切换（`chapter` 首镜） | `swell` + `impact` | 切点前 `0.6–1.0s` 反向和弦铺底渐强并在切点瞬间戛然而止，落拍触发 `impact`；**全片 `impact` 严格上限 `maxImpacts`（默认 4 次）**，其余章节用 `softImpact` |
| `iris`（焦点虹膜） | `bloom` | 柔和调内三和弦钟声绽放 |
| `zoom-through`（焦点穿镜） | `glide` | 轻柔三角波音高上滑（3–5 半音） |
| `slats`（百叶揭露） | `harp` | 快速调内琶音扫弦（相邻出现自动交替上下行方向） |
| `slide-wipe` / `whip-pan` | `hatRoll` | 3–4 拍极短渐强闭镲滚奏 |
| `glitch-cut` | `glitch` | 60–110ms 受控方波微故障碎粒 |
| `ink-wipe` | `bloom` / `swell` | 柔化低通钟声或短反向铺底 |
| `cut` / `push` / `crossfade` | **优先留白（Silence）** | 依靠正拍与下一镜自身微交互音（`odo` / `blip` / `tick`）自然托起节奏 |

**两条强制声学防呆规则**：
1. **约半数切镜留白原则**：在 `musical-restrained` 模式下，普通同章镜头切点自动保持 ~40–50% 静默留白，严禁“逢切必响”。
2. **禁止连续重复**：调度器自动避免连续两个切点使用完全相同的转场音效（相邻碰撞时自动静音其一或切换互补音色）。
3. **场景内微交互联动**：当场景包含数字滚轮、列表/节点逐项点亮或 `[cue:id]` 重音时，支持自动或显式挂载调内微音效（`odo`、`blip`、`stab`、拒止/红叉时的克制低音 `reject-buzz`），让声画严丝合缝。

### 4.2 向后兼容与覆盖优先级

- 若旧工程或用户在单个场景显式指定 `transition.sfx: "soft-whoosh"` / `"subtle-pop"` / `"none"`，严格尊重显式配置；
- 若用户导入自定义本地 SFX 采样（`tracks.audio.sfx[]` 含 `src`），正常叠混。

---

## 5. 本地用户 BGM 离线节拍网格分析（`packages/engine/render/beat-grid.mjs`）

保留并增强 `~/.clickvideo/bgm/` 本地音频库体验：用户拖入任意 `.mp3` / `.wav` / `.flac` 后，无需 Python 或外部模型，引擎通过纯 JS 离线分析自动建立节拍网格：
1. 调用既有 `decodeAudio()` 解码单声道低采样分析流（`11025 Hz` 降采样，60 秒音频分析耗时 `< 120ms`）；
2. 计算 `20ms` 窗短时频带能量一阶差分（低频能量包络 Onset Strength Function）；
3. 在 `[70, 165] BPM` 区间执行加权自相关峰值搜索，定位主 BPM 与首拍相位偏移 `offsetMs`；
4. 生成 `beatsMs[]` 节拍序列并缓存写入 `~/.clickvideo/bgm/manifest.json`（与 `durationMs` 同级，按文件 `mtime:size` 自动失效重算）；
5. 渲染时直接将 `{ bpm, offsetMs }` 注入 `stage.js` 的 `Context v2` 与 `frameState.beatPhase`，让本地导入的真人歌曲/配乐同样驱动所有场景的微律动与踩点切镜！

---

## 6. 面向 AI Agent 的音频频谱与量化审乐工具（`packages/engine/render/audio-audit.mjs`）

由于 AI Agent 无法直接用耳朵试听成片音轨，v4 提供确定性的**音频可视化与量化体检工具**（由 MCP `audit_project_audio` 调用，也可在 `render_video` 报告中附带摘要）：

### 6.1 量化诊断指标（JSON 输出）

```json
{
  "durationMs": 58400,
  "integratedLufs": -14.1,
  "truePeakDbtp": -1.3,
  "nanSamples": 0,
  "clippedSamples": 0,
  "voiceToBgmSnrDb": 11.4,
  "transitionSfx": {
    "totalCuts": 12,
    "cutsWithSfx": 6,
    "silentCuts": 6,
    "noiseWhooshCount": 0,
    "impactCount": 3,
    "consecutiveRepeats": 0
  },
  "sections": [
    { "sceneId": "scn_01", "energyLevel": "intro", "bgmRmsDb": -24.8, "voiceRmsDb": -15.2 },
    { "sceneId": "scn_02", "energyLevel": "lead", "bgmRmsDb": -19.6, "voiceRmsDb": -14.5 },
    { "sceneId": "scn_03", "energyLevel": "deep-dive", "bgmRmsDb": -24.9, "voiceRmsDb": -14.8 }
  ],
  "warnings": [],
  "spectrogramPath": "exports/audit_spectrogram_a1b2c3.png"
}
```

### 6.2 频谱图可视化与告警红线

- 自动调用本地 `ffmpeg` 滤镜 `showspectrumpic=s=1280x420:legend=1:scale=log:color=magma` 生成频谱图，并用 `@napi-rs/canvas` 在图上叠加场景/章节竖向分割线、章节能量标签与语音区高亮条，返回给多模态 Agent 一眼判读；
- **硬告警规则**：
  - `nanSamples > 0` 或 `integratedLufs` 偏离 `[-16, -12]` → **ERROR**；
  - `truePeakDbtp > -0.5` 或 `clippedSamples > 0` → **ERROR（削波失真）**；
  - `voiceToBgmSnrDb < 7.0` → **WARN（配乐偏大压过人声，建议下调 `baseVolume` 或加深 `duckingDb`）**；
  - `noiseWhooshCount > 2` 或 `cutsWithSfx / totalCuts > 0.72` → **WARN（转场音效过密或噪声 whoosh 过多）**；
  - 当视频存在 `lead` 与 `deep-dive` 两类章节但两者 BGM RMS 差值 `< 2.5 dB` → **WARN（缺乏章节听觉动态层次）**。
