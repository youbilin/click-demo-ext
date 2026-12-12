import { captureKinds, planVisuals } from './visual-plan.mjs';

const routes = {
  browser: ['操作和结果需要真实界面', '确认页面和权限，用 record_browser_step 探索，auto_record_web_flow 采集，get_step_screenshot 核对脱敏帧', 'capture-step'],
  desktop: ['桌面交互需要原生操作前后帧', '用 desktop_recording 的 selector 打开选择器，由用户确认范围和步骤模式。用 status 核对会话，录完在生成的工程执行 init_production 并检查脱敏帧。', 'capture-step'],
  continuous: ['连续动作需要真实时间轨迹', '用 desktop_recording 的 selector 打开选择器，由用户确认范围、视频模式和音频。用 status 核对会话，录完在生成的工程执行 init_production，保留 MP4 和事件文件并复核隐私。', 'video-clip'],
  supplied: ['优先使用用户提供的原始证据', '确认文件、授权和隐私；静态素材可作为 add_code_scene 资源，不替代 captureId', 'code-scene'],
  photo: ['真实外观需要有出处的照片', '核实图片来源和使用权后作为 add_code_scene 资源', 'code-scene'],
  chart: ['差异需要同口径的数据', '先核实 G1 来源、单位和日期，再用 add_code_scene 绘图', 'code-scene'],
  diagram: ['解释不可见的关系或机制', '用 add_code_scene 表达因果，标明示意，不重绘操作界面', 'code-scene'],
  spatial: ['展示空间关系或内部结构', '核对模型与尺度，用 add_code_scene 构建可检查的 3D 场景', 'code-scene'],
};
export const sourceKinds = Object.keys(routes);

const signals = [
  ['supplied', /我提供的|上传的|附件|我的素材|provided assets/i],
  ['photo', /实物|照片|实拍|photo/i],
  ['chart', /对比|趋势|图表|统计|compare|chart/i],
  ['spatial', /三维|3d|空间结构|剖面/i],
  ['diagram', /原理|机制|为什么|how it works/i],
];

export function planSources(brief, purposes) {
  const { captureGoals = [], visualMode } = brief;
  const kinds = new Set(purposes);
  if ((['capture','mixed'].includes(visualMode) || captureGoals.length) && ![...kinds].some(k => captureKinds.includes(k))) kinds.add('browser');
  if (visualMode !== 'capture' && ![...kinds].some(k => routes[k][2] === 'code-scene')) kinds.add('diagram');
  function material(kind, goal = null) {
    const [reason, next, sceneType] = routes[kind];
    const recorded = captureKinds.includes(kind);
    const conflict = recorded ? visualMode === 'illustration' : visualMode === 'capture';
    const status = conflict ? 'mode-conflict' : 'needed';
    return { kind, goal, reason, next, sceneType, status };
  }
  const materials = [];
  for (const step of brief.workflow ?? []) {
    if (kinds.has(step.kind)) materials.push(material(step.kind, step.result));
  }
  const singleCapture = !brief.workflow && [...kinds].filter(k => captureKinds.includes(k)).length === 1;
  for (const kind of kinds) {
    if (brief.workflow?.some(step => step.kind === kind)) continue;
    if (singleCapture && captureKinds.includes(kind) && captureGoals.length) {
      materials.push(...captureGoals.map(goal => material(kind, goal)));
    } else materials.push(material(kind));
  }
  return materials;
}

export function checkWorkflow(brief) {
  const { workflow, purposes, captureGoals } = brief;
  if (workflow == null) return [];
  if (!Array.isArray(workflow) || !workflow.length || workflow.length > 100 || !workflow.every(step =>
    captureKinds.includes(step?.kind) && [step.action, step.result].every(s => typeof s === 'string' && s.trim()))) {
    return ['Provide a source, action and observable result per workflow step.'];
  }
  const issues = [];
  if (!Array.isArray(purposes) || workflow.some(step => !purposes.includes(step.kind))) issues.push('workflow: include each source in purposes.');
  if (JSON.stringify(workflow.map(step => step.result)) !== JSON.stringify(captureGoals)) issues.push('workflow: captureGoals must match observable results in order.');
  return issues;
}

export function planRequest({ request, requirements = {}, purposes, interpretation }) {
  if (!request?.trim()) throw new Error('Provide a non-empty request.');
  const subject = requirements.topic || request.trim();
  const workflow = interpretation?.workflow;
  const sourcePlan = purposes ?? (workflow ? [...new Set(workflow.map(s => s.kind))] : undefined);
  const sources = sourcePlan ?? signals.filter(([, pattern]) => pattern.test(request)).map(([kind]) => kind);
  const display = /跨应用|跨软件|切换窗口|整屏|全屏|整个电脑|整台电脑|全桌面|cross.app|full.screen/i.test(request);
  const desktop = display || /桌面|电脑|应用窗口|本地软件|文件管理器|资源管理器|desktop|windows|macos|excel|photoshop/i.test(request);
  const web = /浏览器|网页|网站|browser|website/i.test(request);
  const continuous = /录屏|全程录制|不间断|拖拽|连续操作|连续录制|screen recording|continuous recording|drag and drop/i.test(request);
  if (!sourcePlan && (desktop || continuous)) sources.push(continuous ? 'continuous' : 'desktop');
  if (!sourcePlan && !desktop && !continuous && !web && /实操|演示|walkthrough|demo/i.test(request)) sources.push('desktop');
  const real = !sourcePlan && (web || /实操|实际操作|真实界面|演示|walkthrough|demo/i.test(request));
  const demo = real || requirements.captureGoals?.length || sources.some(k => captureKinds.includes(k)) || ['mixed','capture'].includes(requirements.visualMode);
  const genreId = requirements.genreId ?? (demo ? 'product-demo' : 'tech-explainer');
  const explanation = sources.some(k => routes[k][2] === 'code-scene') || (!sourcePlan && /讲解|介绍|解释|explain/i.test(request));
  const visualMode = requirements.visualMode ?? (demo || genreId === 'product-demo' ? explanation ? 'mixed' : 'capture' : 'illustration');
  const outcome = requirements.outcome ?? interpretation?.outcome ?? workflow?.at(-1).result ?? (visualMode === 'illustration' ? '能用自己的话解释关键关系' : '能复现操作并辨认成功或失败的结果');
  const proposal = { topic: subject, genreId, audience: interpretation?.audience ?? 'general-public', durationTargetSec: 60,
    keyQuestion: visualMode === 'illustration' ? `${subject}：最关键的关系是什么？` : `${subject}：如何操作，怎样验证结果？`, outcome, visualMode,
    mustInclude: [], mustAvoid: [], captureGoals: workflow?.map(s => s.result) ?? [],
    workflow: workflow?.map(({ kind, action, result }) => ({ kind, action, result })), ...requirements };
  const questions = planVisuals(proposal, genreId).questions;
  if (!requirements.audience) questions.push('audience: 谁会看？他们已经知道什么？');
  if (!requirements.outcome && !requirements.keyQuestion) questions.push('outcome: 观众看完最应该能做什么或回答什么？');
  if (!requirements.mustInclude) questions.push('scope: 哪些内容必须讲，哪些可以略过？');
  const materials = planSources(proposal, web && !sourcePlan && !desktop && !continuous ? [...sources, 'browser'] : sources);
  for (const item of materials) if (['desktop','continuous'].includes(item.kind)) {
    item.suggestedScope = interpretation?.scope ?? (display ? 'display' : /局部|区域|region/i.test(request) ? 'region' : 'window');
    questions.push('确认录制范围（显示器、窗口或区域），检查通知、敏感内容和系统音频。');
  }
  proposal.purposes = [...new Set(materials.map(m => m.kind))];
  questions.unshift(...checkWorkflow(proposal));
  const blocked = [], unknown = [];
  for (const step of workflow || []) {
    if (step.access === 'blocked') blocked.push(`无法展示「${step.action}」，请提供可访问的环境或授权素材。`);
    else if (step.access !== 'available') unknown.push(`能否演示「${step.action}」并看到「${step.result}」？`);
  }
  questions.unshift(...blocked, ...unknown);
  for (const topic of proposal.mustInclude) if (proposal.mustAvoid.includes(topic)) questions.unshift(`范围冲突：${topic} 同时被要求包含和排除。`);
  for (const m of materials) {
    if (m.status === 'mode-conflict') questions.push(`${m.kind}: 素材与 ${visualMode} 冲突，请确认范围或模式。`);
  }
  return { schema: 'clickvideo.plan/1', explicit: { request, requirements, purposes }, interpretation, proposal,
    nextQuestion: questions[0] ?? null,
    materials, questions: [...new Set(questions)], next: 'Review proposal with user before plan_story_brief(previewOnly=true).' };
}
