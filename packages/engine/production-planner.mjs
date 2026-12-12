import { planVisuals } from './visual-plan.mjs';

const routes = {
  browser: ['操作和结果需要真实界面', '确认页面和权限，用 record_browser_step 探索，auto_record_web_flow 采集，get_step_screenshot 核对脱敏帧', 'capture-step'],
  continuous: ['连续动作不能用离散截图证明', '索取授权录屏并确认交付路径。G6 不接受 video-clip，改为步骤须先征得同意', null],
  supplied: ['优先使用用户提供的原始证据', '确认文件、授权和隐私；静态素材可作为 add_code_scene 资源，不替代 captureId', 'code-scene'],
  photo: ['真实外观需要有出处的照片', '核实图片来源和使用权后作为 add_code_scene 资源', 'code-scene'],
  chart: ['差异需要同口径的数据', '先核实 G1 来源、单位和日期，再用 add_code_scene 绘图', 'code-scene'],
  diagram: ['解释不可见的关系或机制', '用 add_code_scene 表达因果，标明示意，不重绘操作界面', 'code-scene'],
  spatial: ['展示空间关系或内部结构', '核对模型与尺度，用 add_code_scene 构建可检查的 3D 场景', 'code-scene'],
};
export const sourceKinds = Object.keys(routes);

const signals = [
  ['continuous', /连续录屏|全程录制|不间断|continuous recording/i],
  ['supplied', /我提供的|上传的|附件|我的素材|provided assets/i],
  ['photo', /实物|照片|实拍|photo/i],
  ['chart', /对比|趋势|图表|统计|compare|chart/i],
  ['spatial', /三维|3d|空间结构|剖面/i],
  ['diagram', /原理|机制|为什么|how it works/i],
];

export function planSources(brief, purposes) {
  const { captureGoals = [], visualMode } = brief;
  const kinds = new Set(purposes);
  if (['capture','mixed'].includes(visualMode) || captureGoals.length) kinds.add('browser');
  if (visualMode !== 'capture' && ![...kinds].some(k => routes[k][2] === 'code-scene')) kinds.add('diagram');
  return [...kinds].flatMap(kind => {
    const [reason, next, sceneType] = routes[kind];
    const conflict = sceneType === 'capture-step' ? visualMode === 'illustration' : visualMode === 'capture';
    const status = !sceneType ? 'unsupported' : conflict ? 'mode-conflict' : 'needed';
    const goals = kind === 'browser' && captureGoals.length ? captureGoals : [null];
    return goals.map(goal => ({ kind, goal, reason, next, sceneType, status }));
  });
}

export function planRequest({ request, requirements = {}, purposes }) {
  if (!request?.trim()) throw new Error('Provide a non-empty request.');
  const subject = requirements.topic || request.trim();
  const sources = purposes ?? signals.filter(([, pattern]) => pattern.test(request)).map(([kind]) => kind);
  const real = /浏览器|实操|实际操作|真实界面|网站|演示|browser|walkthrough|demo/i.test(request);
  const demo = real || requirements.captureGoals?.length || sources.includes('browser') || ['mixed','capture'].includes(requirements.visualMode);
  const genreId = requirements.genreId ?? (demo ? 'product-demo' : 'tech-explainer');
  const explanation = sources.some(k => routes[k][2] === 'code-scene') || /讲解|介绍|解释|explain/i.test(request);
  const visualMode = requirements.visualMode ?? (demo || genreId === 'product-demo' ? explanation ? 'mixed' : 'capture' : 'illustration');
  const outcome = requirements.outcome ?? (visualMode === 'illustration' ? '能用自己的话解释关键关系' : '能复现操作并辨认成功或失败的结果');
  const proposal = { topic: subject, genreId, audience: 'general-public', durationTargetSec: 60,
    keyQuestion: visualMode === 'illustration' ? `${subject}：最关键的关系是什么？` : `${subject}：如何操作，怎样验证结果？`, outcome, visualMode,
    mustInclude: [], mustAvoid: [], captureGoals: [], ...requirements };
  const questions = planVisuals(proposal, genreId).questions;
  if (!requirements.audience) questions.push('audience: 谁会看？他们已经知道什么？');
  if (!requirements.outcome && !requirements.keyQuestion) questions.push('outcome: 观众看完最应该能做什么或回答什么？');
  if (!requirements.mustInclude) questions.push('scope: 哪些内容必须讲，哪些可以略过？');
  const materials = planSources(proposal, real && !purposes ? [...sources, 'browser'] : sources);
  proposal.purposes = [...new Set(materials.map(m => m.kind))];
  for (const m of materials) {
    if (m.status === 'mode-conflict') questions.push(`${m.kind}: 素材与 ${visualMode} 冲突，请确认范围或模式。`);
    if (m.status === 'unsupported') questions.push(m.next);
  }
  return { schema: 'clickvideo.plan/1', explicit: { request, requirements, purposes }, proposal,
    materials, questions: [...new Set(questions)], next: 'Review proposal with user before plan_story_brief(previewOnly=true).' };
}
