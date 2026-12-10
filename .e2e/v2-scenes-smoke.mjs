import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createProject } from '../packages/core/model.js';
import { writeProject, readProject, writeAsset } from '../packages/engine/workspace.mjs';
import { addPresetScene } from '../packages/engine/scenes.mjs';
import { openStage, renderVideo } from '../packages/engine/render/stage-composer.mjs';
const root = resolve('.e2e/artifacts/v2-scenes'), current = existsSync(join(root, 'project.json')) ? readProject(root).project.revision : 0;
mkdirSync(root, { recursive: true }); writeProject(root, createProject({ projectId: 'v2_scenes', revision: current, canvas: { width: 1280, height: 720 } }));
addPresetScene(root, { skillId: 'hero-title', props: { title: '把产品故事讲清楚', subtitle: '录制、配音与代码场景，共用一条时间轴。', badge: 'ClickVideo Studio 2' }, durationMs: 1600 });
const screenshot = resolve('.e2e/artifacts/typing-studio.png');
const src = existsSync(screenshot) ? writeAsset(root, 'assets', readFileSync(screenshot), 'png', 'product') : null;
const device = addPresetScene(root, { skillId: 'device-3d-stage', props: { title: '聚焦产品，保持镜头稳定', ...(src ? { screenshot: '../../../' + src } : {}) }, durationMs: 1600 });
const stage = await openStage(root);
try { await stage.seek(1000); writeFileSync(join(root, 'hero.png'), await stage.screenshot()); await stage.seek(2600); writeFileSync(join(root, 'device.png'), await stage.screenshot()); console.log('Rendered Chinese title and 3D product screenshots.', device.sceneId); }
finally { await stage.close(); }
if (process.argv.includes('--video')) console.log(await renderVideo(root, { outputPath: join(root, 'preview.mp4') }));
