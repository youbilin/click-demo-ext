# Painted Ink 美术指导（Style Skill）

- **定位**：手绘水彩与 8fps 沸腾墨线科普动画风格，充满人文温度与有机生命力。
- **底色轮转**：宣纸暖白 `#F6F1E4` → 古典浅米 `#ECE6D4` → 靛青夜幕 `#1B263B` → 赭石暖黄 `#F5E4B8`。
- **核心工艺红线**：
  - 每个手绘图形必须传入独立 `elementKey` 调用 `boilSeed` / `inkLine` / `inkCircle` / `watercolorWash`，绝不可共享全局随机种子导致前景一动背景乱抖！
  - 光晕必须调用 `additiveGlow`（`'lighter'` 混合），避免黄蓝混成脏绿。
- **动效性格**：`hand-bounce` 轻微有机弹跳；转场用 `ink-wipe` / `iris` / `whip-pan` / `cut`，配 `D · 94 BPM` 轻盈竖琴与钟声。
- **反 AI 味禁令**：禁止现代 SaaS 冰冷毛玻璃卡片与生硬直尺方框。
