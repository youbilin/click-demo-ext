# ClickVideo v5 M2 技术方案：AI 精绘素材管线 + 2.5D 视差动态舞台引擎

> **核心理念**：代码最擅长 **精准运动、镜头运镜、物理弹性、光流轨迹与文字排版**；而 **生动形象的角色、插画主体、黏土/手办/绘本级场景美术**，交给 AI 图像模型 + 透明抠图 + 2.5D 多层视差合成，能以极低成本直接达到 B 站「Vibe 知识大赏」头部 UP 主的成片审美。

---

## 1. 为什么「AI 精绘 + 抠图 + 2.5D 视差舞台」是科普大赏最优解？

| 维度 | 纯代码 Canvas 2D / 手写 Three.js 方块 | v5 AI 精绘 + 抠图 + 2.5D 多层视差舞台 |
| --- | --- | --- |
| **物体形象生动度** | 简陋矩形/圆圈/塑料管，一眼“程序员画的” | 真正的插画级/黏土手办级/手绘水彩级立体主体（如可爱快递小车、质感密码箱、暖光城市驿站、拟人化手机精灵） |
| **运动精度与可控性** | 高（确定性），但动的对象本身太丑 | **同样 100% 确定性可控**（每层 PNG 精灵的位置、旋转、缩放、景深虚化、物理弹簧、发光轨迹全由 `seek(timeMs)` 精确驱动） |
| **渲染速度** | 复杂 3D 渲染慢 | 纯 2D/GPU 纹理合成，1080p60 渲染速度 **极快（20–40 fps）** |
| **与现有能力复用度** | — | 直接复用 ClickVideo 已打通的 **百炼通义万相 / Qwen-Image (`image.mjs`) + 本地 MODNet 透明抠图 (`matting.mjs`) + DPAPI 密钥库** |

---

## 2. AI 精绘与风格一致性素材管线（`packages/engine/art-pipeline.mjs`）

### 2.1 三层可复用美术资产库（对称扩展现有 `skills / styles / bgm`）
- **内置精选矢量/插画基础包**：`packages/visual-skills/art/`（零外网兜底）
- **用户本机可复用插画库**：`~/.clickvideo/art/<pack-id>/`（按风格/主题归档，跨项目复用，避免重复生图花钱耗时）
- **项目级生成素材**：`<projectDir>/assets/art/<asset-id>.png`（渲染期纯离线读取，遵守 0 外网红线）

### 2.2 解决 AI 生图最大痛点：全片画风一致性锁（Style Lock）
很多 AI 视频之所以难看，是因为上一镜是写实 3D、下一镜变扁平插画、第三镜又变赛博霓虹。`art-pipeline.mjs` 强制实施 **4 项一致性硬锁**：
1. **全局画风预设前缀（`artDirection`）**：每个项目锁定 1 套画风基因（内置 4 套标杆方向）：
   - `clay-diorama`：柔和哑光黏土微缩手办风、柔光影棚、干净纯色背景（极易完美抠图，最适合大众知识大赏）；
   - `editorial-gouache`：温暖手绘水粉绘本风、纸纹质感、克制莫兰迪配色（适合人文/历史/生活科普）；
   - `isometric-studio`：精致等距微缩工业模型风、苹果白/深炭灰双基底、细腻阴影（适合产品与科技拆解）；
   - `ink-cutout`：复古报纸拼贴与剪纸风（类似 `paper-lab-reel`，极强杂志叙事感）。
2. **主体孤立生成 + 自动去底（`matteSubject: true`）**：
   - 生成独立道具/角色精灵时，自动在 Prompt 中追加 `"isolated centered single object on clean solid neutral background, no text, no watermark, studio rim lighting"`，生成后自动过本地 **MODNet 透明抠图**（或纯色背景边缘抗锯齿抠除），产出带干净 Alpha 通道的透明 PNG 精灵；
   - 生成宽幅场景背景时（`kind: 'backdrop'`），则产出无文字、留出视觉呼吸区的 16:9 氛围画布，并自动抽取主色板同步到字幕与光效。
3. **固定 Seed 家族 + 不可变缓存**：同一 `(styleLock, prompt, kind)` 按 SHA-256 缓存，重跑不重复扣费。
4. **双路径兼容**：既支持直调你已配置的 **阿里云百炼通义万相 / Qwen-Image (`requestDashScopeImage`)**，也支持在无生图 Key 时委托外部 Agent 生成图片并通过 `attach` 挂载，完全零阻塞。

---

## 3. 多层 2.5D 视差电影舞台引擎（`packages/scene-runtime/kit/stage-25d.js`）

把静止的精绘图片变成 **“活起来的电影动画”**，绝不是简单的 Ken Burns 缓慢放大，而是真正的 **4 层 2.5D 空间摄像机合成引擎**：

```text
Layer 0 (z = -3.0, 视差系数 0.25) : 远景氛围层（精绘宽幅背景 / 微虚化景深 / 大气光晕）
Layer 1 (z = -1.0, 视差系数 0.60) : 中景环境层（城市剪影 / 地形轨道 / 地图路网 / 建筑群）
Layer 2 (z =  0.0, 视差系数 1.00) : 主角动作层（透明 PNG 精绘道具与角色精灵 + 物理弹性/抛物线/沿曲线飞行 + 动态 SVG 连线与粒子尾迹）
Layer 3 (z = +1.5, 视差系数 1.45) : 前景景深层（轻微虚化前景光斑 / 漂浮尘埃 / 镜头暗角，瞬间拉出电影立体纵深）
```

### 核心 API 设计（`import { createStage25D } from 'cv/kit'`）

```js
const stage = createStage25D(document.getElementById('root'), context, {
  width: 1920,
  height: 1080,
  worldWidth: 3840, // 允许超大连续横幅世界，摄像机一路向右跟拍不切页！
  worldHeight: 1080,
});

// 1. 挂载多层精绘透明 PNG 精灵与 SVG 动态元素
stage.addLayer('bg',   { src: 'art/sky_paper.png', z: -3, parallax: 0.25, blurPx: 2 });
stage.addSprite('box', { src: 'art/clay_safe_box.png', x: 960, y: 540, width: 320, pivot: [0.5, 0.5] });
stage.addSprite('msg', { src: 'art/paper_plane.png', x: 320, y: 580, width: 140 });

// 2. 在 seek(timeMs) 中由 [cue:id] 驱动连续摄像机推进 + 精灵物理运动 + 动态路径
stage.setCamera({ x: camX, y: camY, zoom: camZoom, tiltDeg: 0 });
stage.moveSpriteOnPath('msg', splineCurve, u, { alignRotation: true, squashStretch: true, trailColor: '#07C160' });
stage.animateSprite('box', { scale: lockBounce, glowColor: '#07C160', glowStrength: lockGlow });
stage.drawVectorPath(splineCurve, { progress: u, color: '#07C160', width: 5, glow: true });
stage.render(timeMs);
```

### 为什么这能彻底消灭 PPT 感？
1. **超宽连续画布（`worldWidth: 3840–7680`）**：一条科普故事（如“纸条 → 密码箱 → 专属滑梯 → 驿站储物格 → 叫醒朋友”）全部铺在**同一张超宽精绘 2.5D 连续画卷**里，摄像机丝滑推拉摇移跟拍到底，彻底告别翻页感！
2. **实体精灵自带挤压拉伸（Squash & Stretch）与抛物线物理**：纸飞机起飞带倾角和尾迹、密码箱落锁带弹性压缩回弹、储物格弹开带光晕与小徽章——每一帧都是真正的**动画表演**。
3. **无标题栏、低字数**：画面中只有生动的插画主角 + 极简 2–4 字微标签（如 `密码箱`、`#105 储物格`），通俗故事由男声旁白和稳固楷体字幕娓娓道来。
