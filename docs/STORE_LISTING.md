# ClickVideo Chrome Web Store & Microsoft Edge Add-ons 上架指南

本文档汇总 ClickVideo MV3 浏览器扩展提交至 **Chrome Web Store** 与 **Microsoft Edge Add-ons** 所需的全部合规声明、权限说明与展示素材规范。

---

## 1. 基本信息

- **扩展名称**：ClickVideo - Interactive Tutorial & Demo Studio
- **简短描述（≤132 字符）**：
  Record clickable product demos with Screen-Studio-style zoom, destructive PII redaction, and 100% local HTML / GIF / MP4 export.
- **分类**：Productivity（效率工具）
- **语言**：English / 中文（简体）
- **官网与隐私政策页**：
  - Homepage: `https://youbilin.github.io/click-demo-ext/`
  - Privacy Policy: `https://github.com/youbilin/click-demo-ext/blob/main/docs/PRIVACY.md`
  - Source Code (MIT): `https://github.com/youbilin/click-demo-ext`

---

## 2. 最小权限声明（Permissions Justification）

ClickVideo 严格遵守 Manifest V3 最小权限原则，**无 `<all_urls>`、无常驻 `host_permissions`、无远端代码加载**：

| 权限 | 用途说明（供商店审核填写） |
| --- | --- |
| `activeTab` | 仅在用户主动点击扩展图标或按下 `Alt+Shift+R` 开始录制时，临时读取当前标签页的点击坐标、DOM 聚焦区域与可见画面截图。未开启录制时绝不读取任何页面内容。 |
| `scripting` | 仅在用户开始录制当前标签页时，向当前标签页动态注入本地打包的录制与灵动岛悬浮控制脚本（无任何外部/远端脚本）。 |
| `storage` | 保存用户的录制偏好（画面比例、缩放模式、脱敏规则、快捷键设置），全部存于本地浏览器。 |
| `unlimitedStorage` | 在本地 IndexedDB 中保存高分辨率产品录屏帧与编辑历史，避免大型演示工程触发浏览器默认配额限制。 |
| `optional_host_permissions: ["http://127.0.0.1/*"]` | 仅在用户手动完成一次性配对码绑定后，用于将本地录制工程一键推送到用户本机运行的 ClickVideo Desktop Studio（严格限定回环地址 `127.0.0.1`）。 |

---

## 3. 隐私合规声明（Privacy Practices）

- **单一用途说明（Single Purpose）**：在用户本地浏览器中录制交互式产品演示与操作教程，提供像素级隐私脱敏与离线 HTML/GIF/MP4 导出。
- **数据收集**：**零收集**。所有截图、点击记录、工程文件均仅保存在用户本机 IndexedDB 或用户选择的本地目录，无任何遥测、无分析 SDK、无后台云端上传。
- **PII 脱敏**：在导出前自动检测并支持手动框选邮箱、手机号、Token、API Key 等敏感区域，以**像素级破坏性重写**（模糊 / 马赛克 / 纯色覆盖）烧录至导出帧，导出产物绝不包含原始未脱敏像素。
- **第三方代码**：扩展打包产物 `dist/clickvideo-extension-<version>.zip` 零第三方 npm 运行依赖，可由 `node scripts/package.mjs` 从开源仓库确定性复现。

---

## 4. 商店视觉素材清单

在提交商店后台前准备以下尺寸素材：

- [ ] **扩展图标**：`128×128 PNG`（已生成于 `apps/extension/assets/icons/icon-128.png`）
- [ ] **功能截图 1（`1280×800`）**：扩展弹窗与一键开始录制状态
- [ ] **功能截图 2（`1280×800`）**：页面录制中的灵动岛悬浮控制 HUD 与自动高亮框
- [ ] **功能截图 3（`1280×800`）**：PII 自动隐私脱敏（像素级模糊/马赛克对比）
- [ ] **功能截图 4（`1280×800`）**：单文件交互 HTML / MP4 导出与一键推送至 ClickVideo Studio
- [ ] **小型宣传磁贴（`440×280`）**：ClickVideo 品牌主视觉（深邃黑曜背景 + 录制红点与缩放镜头图标）

---

## 5. 打包与多商店预检命令

```bash
node scripts/check.mjs       # 校验 MV3 清单、权限集合、零依赖与零密钥泄露
node scripts/package.mjs     # 生成 dist/clickvideo-extension-<version>.zip
```

产出的 ZIP 文件同时兼容 **Chrome Web Store** 与 **Microsoft Edge Add-ons**，无需额外修改清单。
