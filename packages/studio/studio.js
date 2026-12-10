/**
 * ClickVideo Studio — the local workbench.
 *
 * Everything in this file runs inside the extension's own page: no network, no
 * analytics, no remote fonts. It reads sessions from IndexedDB through the
 * service worker, renders the timeline on a canvas with the exact same camera
 * math the exported player uses, and produces the export artifacts.
 */

import {
  addRegion,
  clamp,
  countRegions,
  createSession,
  duplicateStep,
  guessTitle,
  insertKeyframeStep,
  moveStep,
  moveStepTo,
  removeRegion,
  removeStep,
  syncRegionsAcrossSteps,
  updateRegion,
  updateStep,
} from '../core/model.js';
import {
  buildTimeline,
  computeCamera,
  cursorGesturesForStep,
  DEFAULT_MOTION,
  EASINGS,
  projectPoint,
  sampleTimelineState,
  sceneAtTime,
  suggestScaleForStep,
} from '../core/motion-engine.js';
import { applyI18n, detectLang, pluralS, t } from '../core/i18n.js';
import { applyRedactions, redactText, redactionCoverage } from '../core/pii-redactor.js';
import {
  hexToRgba,
  HIGHLIGHT_STYLES,
  normalizeDirector,
  resolveAspectViewport,
  resolveBackdrop,
  resolveCursorStyle,
  resolveHighlightStyle,
} from '../core/director.js';
import { containFrame, fitStepToFrame } from '../core/frame-fit.js';
import { exportInteractiveHtml, exportSessionJson, estimateExportSize, redactProjectText } from '../core/html-exporter.js';
import {
  buildMarkdownBlogPackage,
  buildRichBlogHtml,
  drawKeystrokeBadge,
  drawStepAnnotations,
  renderAnnotatedFrameCanvas,
  renderLongGuideCanvas,
} from '../core/blog-exporter.js';
import { renderMp4, drawTimelineFrame, fitFrameSize, videoViewport, MP4_PRESETS } from '../core/mp4-muxer.js';
import { advanceProject, projectSaveBase } from '../core/project-versions.js';
import { prepareExportFrames } from '../core/export-safety.js';
import { setStepFrameId, stepFrameAssets } from '../core/frame-assets.js';
import { renderTypingStep } from '../core/typing-renderer.js';
import { createProjectController } from './projects.js';
import { createDeliverablesController } from './deliverables.js';
import { dataUrlToBytes } from '../core/storage.js';
import { applyExportPreset } from '../core/export-presets.js';
import { applyWorkflowPreset, getWorkflowPreset } from '../core/workflow-presets.js';
import { createOnboardingController } from './onboarding.js';
import { zipParts } from '../core/zip.js';
import { GifEncoder, GIF_PRESETS } from '../core/gif-encoder.js';
import { getPlatformAdapter } from './adapter.js';
import { createAnnotationController } from './annotations.js';
import { createBlogViewController } from './blog-view.js';
import { createDesktopSettingsModalController, formatShortcutWarnings } from './desktop-modal.js';
import { createDirectorModalController } from './director-modal.js';
import { createTargetEditorController } from './target-editor.js';
import { createCommandPalette } from './command-palette.js';
import { setIconButtonContent } from './icons.js';
import { PreviewCache, previewDimensions } from '../core/preview-cache.js';
import { frameIssues, replaceStepCapture } from '../core/recording-repair.js';
import { createRecordingActions } from './recording-actions.js';
import { matchesProjectBase } from '../core/project-versions.js';
import { createProjectBackup } from '../core/project-library.js';
import { createLibraryController } from './library.js';

let library = null;

/* ------------------------------- element map ------------------------------ */

const $ = (id) => document.getElementById(id);

const el = {
  welcome: $('welcome'),
  loadSample: $('load-sample-btn'),
  sidebar: $('sidebar'),
  drawerToggleBtn: $('drawer-toggle-btn'),
  drawerCloseBtn: $('drawer-close-btn'),
  topbarDoc: $('topbar-doc'),
  editorTopControls: $('editor-top-controls'),
  sessionList: $('session-list'),
  emptyState: $('empty-state'),
  editor: $('editor'),
  demoWorkspace: $('demo-workspace'),
  stageCanvasArea: document.querySelector('.stage-canvas-area'),
  title: $('demo-title'),
  meta: $('demo-meta'),
  saveStatus: $('save-status'),
  storagePill: $('storage-pill'),
  langBtn: $('lang-btn'),
  refresh: $('refresh-btn'),
  newDemo: $('new-demo-btn'),
  recordModeSelect: $('record-mode-select'),
  importBtn: $('import-btn'),
  importInput: $('import-input'),
  undoBtn: $('undo-btn'),
  redoBtn: $('redo-btn'),
  aiDirectorBtn: $('ai-director-btn'),
  deleteBtn: $('delete-btn'),
  exportHtml: $('export-html-btn'),
  exportMore: $('export-more-btn'),
  exportMenu: $('export-menu'),
  exportMotion: $('export-motion'),
  exportPreset: $('export-preset'),
  exportStageStyle: $('export-stage-style'),
  exportTheme: $('export-theme'),
  exportAutoplay: $('export-autoplay'),
  exportGuided: $('export-guided'),
  exportLabels: $('export-labels'),
  exportVerify: $('export-verify'),
  exportAudio: $('export-audio'),
  exportHideFooter: $('export-hide-footer'),
  stageShell: $('stage-shell'),
  stageChrome: $('stage-chrome'),
  stageWinTitle: $('stage-win-title'),
  stage: $('stage'),
  canvas: $('stage-canvas'),
  stageEmpty: $('stage-empty'),
  stageSpotlight: $('stage-spotlight'),
  targetGlow: $('target-glow'),
  targetEditor: $('target-editor'),
  targetPin: $('target-pin'),
  ripple: $('stage-ripple'),
  rippleOuter: $('stage-ripple-outer'),
  callout: $('stage-callout'),
  calloutBadge: $('stage-callout-badge'),
  calloutTitle: $('stage-callout-title'),
  calloutBody: $('stage-callout-body'),
  cursor: $('stage-cursor'),
  regionLayer: $('region-layer'),
  drawPreview: $('draw-preview'),
  drawHint: $('draw-hint'),
  caption: $('caption'),
  captionBadge: document.querySelector('.caption-badge'),
  captionText: $('caption-text'),
  play: $('play-btn'),
  prev: $('prev-btn'),
  next: $('next-btn'),
  counter: $('step-counter'),
  scrub: $('scrub'),
  scrubFill: $('scrub-fill'),
  duration: $('duration'),
  timeline: $('timeline'),
  addKeyframeBtn: $('add-keyframe-btn'),
  addBlur: $('add-blur-btn'),
  zoomIn: $('zoom-in-btn'),
  zoomOut: $('zoom-out-btn'),
  cleanPreviewBtn: $('clean-preview-btn'),
  confirmRedaction: $('confirm-redaction-btn'),
  stepLabel: $('step-label'),
  stepNote: $('step-note'),
  stepInputCard: $('step-input-card'),
  stepInputText: $('step-input-text'),
  stepInputSpeed: $('step-input-speed'),
  stepInputMode: $('step-input-mode'),
  stepInputHelp: $('step-input-help'),
  stepKind: $('step-kind'),
  stepZoomEnabled: $('step-zoom-enabled'),
  stepScale: $('step-scale'),
  stepScaleVal: $('step-scale-val'),
  stepTransitionPill: $('step-transition-pill'),
  autoZoom: $('auto-zoom-btn'),
  stepDuration: $('step-duration'),
  stepHold: $('step-hold'),
  stepHighlightEnabled: $('step-highlight-enabled'),
  stepSpotlightEnabled: $('step-spotlight-enabled'),
  resetTargetRectBtn: $('reset-target-rect-btn'),
  clearTargetRectBtn: $('clear-target-rect-btn'),
  stepAudioMeta: $('step-audio-meta'),
  stepAudioRecBtn: $('step-audio-rec-btn'),
  stepAudioUploadBtn: $('step-audio-upload-btn'),
  stepAudioInput: $('step-audio-input'),
  stepAudioPlayBtn: $('step-audio-play-btn'),
  stepAudioClearBtn: $('step-audio-clear-btn'),
  regen: $('regen-btn'),
  frameUploadInput: $('frame-upload-input'),
  duplicateStep: $('duplicate-step-btn'),
  resetRedaction: $('reset-redaction-btn'),
  syncRegionsBtn: $('sync-regions-btn'),
  syncRegionsScope: $('sync-regions-scope'),
  regionCount: $('region-count'),
  regionList: $('region-list'),
  toast: $('toast'),
  progress: $('progress'),
  progressLabel: $('progress-label'),
  progressFill: $('progress-fill'),
  progressCancel: $('progress-cancel'),
  aiModal: $('ai-modal'),
  aiCloseX: $('ai-close-x'),
  aiCloseBtn: $('ai-close-btn'),
  aiGoal: $('ai-goal'),
  aiCopyBtn: $('ai-copy-btn'),
  aiJsonInput: $('ai-json-input'),
  aiApplyBtn: $('ai-apply-btn'),
  highlightPresets: $('highlight-presets'),
  dirHlColor: $('dir-hl-color'),
  dirHlWidth: $('dir-hl-width'),
  dirHlWidthVal: $('dir-hl-width-val'),
  dirHlPad: $('dir-hl-pad'),
  dirHlPadVal: $('dir-hl-pad-val'),
  dirHlRadius: $('dir-hl-radius'),
  dirHlRadiusVal: $('dir-hl-radius-val'),
  dirHlPulse: $('dir-hl-pulse'),
  dirSpotDim: $('dir-spot-dim'),
  dirSpotDimVal: $('dir-spot-dim-val'),
  aspectPresets: $('aspect-presets'),
  wallpaperSwatches: $('wallpaper-swatches'),
  dirWindowChrome: $('dir-window-chrome'),
  dirSpotlight: $('dir-spotlight'),
  dirCalloutStyle: $('dir-callout-style'),
  dirCalloutPlacement: $('dir-callout-placement'),
  dirCalloutTheme: $('dir-callout-theme'),
  dirIntroTitle: $('dir-intro-title'),
  dirOutroTitle: $('dir-outro-title'),
  cursorPresets: $('cursor-presets'),
  dirCurSize: $('dir-cur-size'),
  dirCurSizeVal: $('dir-cur-size-val'),
  dirCurFill: $('dir-cur-fill'),
  dirCurStroke: $('dir-cur-stroke'),
  dirCurClick: $('dir-cur-click'),
  dirCurRipple: $('dir-cur-ripple'),
  dirCurSpring: $('dir-cur-spring'),
  dirCurBlur: $('dir-cur-blur'),
  dirCurHideIdle: $('dir-cur-hide-idle'),
  dirMotionPreset: $('dir-motion-preset'),
  dirSpeed: $('dir-speed'),
  dirSpeedVal: $('dir-speed-val'),
  dirCapPos: $('dir-cap-pos'),
  dirCapCustomRow: $('dir-cap-custom-row'),
  dirCapX: $('dir-cap-x'),
  dirCapY: $('dir-cap-y'),
  dirCapFs: $('dir-cap-fs'),
  dirCapFsVal: $('dir-cap-fs-val'),
  dirCapFw: $('dir-cap-fw'),
  dirCapFg: $('dir-cap-fg'),
  dirCapBg: $('dir-cap-bg'),
  dirCapOpacity: $('dir-cap-opacity'),
  mcpSnippet: $('mcp-snippet'),
  mcpCopyBtn: $('mcp-copy-btn'),
  desktopSettingsBtn: $('desktop-settings-btn'),
  desktopModal: $('desktop-settings-modal'),
  dsXBtn: $('ds-x-btn'),
  dsCloseBtn: $('ds-close-btn'),
  dsSaveBtn: $('ds-save-btn'),
  dsQuitBtn: $('ds-quit-btn'),
  dsWorkspaceDir: $('ds-workspace-dir'),
  dsPickDirBtn: $('ds-pick-dir-btn'),
  dsOpenDirBtn: $('ds-open-dir-btn'),
  dsCloseTray: $('ds-close-tray'),
  dsAutostart: $('ds-autostart'),
  dsShortcut: $('ds-shortcut'),
  dsShortcutWarning: $('ds-shortcut-warning'),
  dsVersion: $('ds-version'),
  dsUpdateStatus: $('ds-update-status'),
  dsCheckUpdate: $('ds-check-update'),
  dsInstallUpdate: $('ds-install-update'),
  welcomeNote: document.querySelector('#welcome [data-i18n="welcomeNote"]'),
  welcomeExtension: $('welcome-extension'),
  welcomeDesktop: $('welcome-desktop'),
  themeBtn: $('theme-btn'),
  cmdPaletteBtn: $('cmd-palette-btn'),
  cmdPalette: $('cmd-palette'),
  cmdInput: $('cmd-input'),
  cmdList: $('cmd-list'),
  cmdEmpty: $('cmd-empty'),
  viewSwitcher: $('view-switcher'),
  blogView: $('blog-view'),
  annPreviewSvg: $('ann-preview-svg'),
  annSelectionLayer: $('ann-selection-layer'),
  annInlineEditor: $('ann-inline-editor'),
  annInlineInput: $('ann-inline-input'),
  annColors: $('ann-colors'),
  annList: $('ann-list'),
  annCount: $('ann-count'),
  clearAnnBtn: $('clear-ann-btn'),
};

/* --------------------------------- state ---------------------------------- */

const MAX_HISTORY = 40;
const compactWorkspace = window.matchMedia('(max-width: 1180px)');

const state = {
  sessions: [],
  session: null,
  frames: {},
  images: new PreviewCache({ measure: (img) => img.naturalWidth * img.naturalHeight * 4 }),
  redactedCache: new PreviewCache({ maxBytes: 64 * 1024 * 1024, measure: ({ canvas }) => canvas.width * canvas.height * 4 }),
  index: 0,
  lang: detectLang(),
  theme: 'system', // 'system' | 'light' | 'dark'
  recordMode: 'window', // 'window' | 'region' | 'display'
  blogCropMode: 'full', // 'full' | 'focus' | 'loupe'
  viewMode: 'demo', // 'demo' | 'blog'
  lastUsage: null,
  playing: false,
  playTimer: 0,
  animHandle: 0,
  tool: 'select', // 'select' | 'hotspot' | 'redact'
  drawing: null, // {startX, startY, x, y, camera}
  drawMode: 'pixelate', // 'pixelate' | 'blur' | 'solid'
  selectedRegionIndex: -1,
  cleanPreview: false,
  drawerOpen: !compactWorkspace.matches,
  inspTab: 'step',
  cancelExport: false,
  dirty: false,
  undoStack: [],
  redoStack: [],
  projectBusy: false,
  frameDecodeFailures: new Set(),
  dragStepIndex: -1,
};

/* -------------------------------- messaging -------------------------------- */

const api = {
  subscribeUpdateProgress(handler) {
    return getPlatformAdapter().subscribeUpdateProgress?.(handler);
  },
  async send(type, extra = {}) {
    return getPlatformAdapter().send(type, extra);
  },
};

/* --------------------------------- helpers -------------------------------- */

function tr(key, vars) {
  return t(state.lang, key, vars);
}

function transitionLabel(kind) {
  if (kind === 'focus') return tr('trFocus');
  if (kind === 'pan') return tr('trPan');
  if (kind === 'result') return tr('trResult');
  return tr('trOverview');
}

function renderStoragePill() {
  if (!el.storagePill || !state.lastUsage?.ok) return;
  const demoCount = state.lastUsage.usage.sessions;
  const mb = (state.lastUsage.usage.bytes / (1024 * 1024)).toFixed(1);
  el.storagePill.textContent = `${tr('demosCount', { n: demoCount, s: pluralS(demoCount) })} · ${mb} MB`;
}

function resolveEffectiveTheme(mode = state.theme) {
  if (mode === 'light' || mode === 'dark') return mode;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

function setDrawerOpen(open) {
  const hadFocus = el.sidebar?.contains(document.activeElement);
  state.drawerOpen = Boolean(open);
  el.sidebar?.classList.toggle('is-collapsed', !state.drawerOpen);
  if (el.sidebar) {
    el.sidebar.inert = !state.drawerOpen;
    el.sidebar.setAttribute('aria-hidden', String(!state.drawerOpen));
  }
  const sheetOpen = state.drawerOpen && compactWorkspace.matches;
  $('drawer-backdrop').hidden = !sheetOpen;
  $('main-surface').inert = sheetOpen;
  document.querySelector('.document-toolbar').inert = sheetOpen;
  el.drawerToggleBtn?.setAttribute('aria-expanded', state.drawerOpen ? 'true' : 'false');
  if (!state.drawerOpen && hadFocus) el.drawerToggleBtn?.focus();
  requestAnimationFrame(() => {
    if (state.session && state.viewMode === 'demo') void renderStage();
  });
}

el.drawerToggleBtn?.addEventListener('click', () => {
  setDrawerOpen(!state.drawerOpen);
  if (state.drawerOpen && compactWorkspace.matches) $('project-search').focus();
});
el.drawerCloseBtn?.addEventListener('click', () => setDrawerOpen(false));
$('drawer-backdrop').addEventListener('click', () => setDrawerOpen(false));
compactWorkspace.addEventListener('change', () => setDrawerOpen(false));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.defaultPrevented && state.drawerOpen && compactWorkspace.matches
    && !document.querySelector('dialog[open], .modal:not([hidden]), .cmd-overlay:not([hidden]), .progress:not([hidden])')) {
    event.preventDefault();
    setDrawerOpen(false);
  }
});

function setInspectorTab(tab) {
  state.inspTab = tab || 'step';
  document.querySelectorAll('[data-insp-tab]').forEach((btn) => {
    const active = btn.dataset.inspTab === state.inspTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('[data-insp-pane]').forEach((pane) => {
    pane.hidden = pane.dataset.inspPane !== state.inspTab;
  });
  if (state.inspTab === 'style') directorModalCtrl?.sync();
}

document.querySelectorAll('[data-insp-tab]').forEach((btn) => {
  btn.addEventListener('click', () => setInspectorTab(btn.dataset.inspTab));
});

function setCleanPreview(enabled) {
  state.cleanPreview = Boolean(enabled);
  el.stage?.classList.toggle('is-clean-preview', state.cleanPreview);
  if (el.cleanPreviewBtn) {
    el.cleanPreviewBtn.classList.toggle('is-active', state.cleanPreview);
    el.cleanPreviewBtn.setAttribute('aria-pressed', state.cleanPreview ? 'true' : 'false');
  }
}

el.cleanPreviewBtn?.addEventListener('click', () => setCleanPreview(!state.cleanPreview));

async function applyHighlightStyleQuick(style) {
  if (!state.session || !HIGHLIGHT_STYLES.includes(style)) return;
  pushUndo();
  const base = normalizeDirector(state.session.director, { stageStyle: state.session.stageStyle });
  state.session = {
    ...state.session,
    director: normalizeDirector({
      ...base,
      highlight: { ...base.highlight, style },
    }, { stageStyle: state.session.stageStyle }),
  };
  markDirty();
  syncStageShell();
  directorModalCtrl?.sync();
  await renderStage();
  await persistSession();
  const nameKey = `hl${style[0].toUpperCase()}${style.slice(1)}`;
  toast(tr('toastHighlightStyle', { style: tr(nameKey) || style }));
}

const hlKeywords = {
  halo: 'dual halo ring highlight glow style 1 双层光环 高光',
  brackets: 'brackets corner frame viewfinder style 2 四角取景框 高光',
  lift: 'lift shadow elevation style 3 聚光抬升 高光',
  outline: 'outline clean border style 4 极简描边 高光',
  none: 'none ripple only style 5 仅点击涟漪 无框',
};

function buildStudioCommands() {
  const cmds = [];
  if (state.session) {
    cmds.push(
      { group: tr('cmdGroupPlayback'), title: tr('cmdPlayToggle'), shortcut: 'Space', keywords: 'play pause 播放 暂停', run: () => { if (state.playing) stopPlayback(); else startPlayback(); } },
      { group: tr('cmdGroupPlayback'), title: tr('cmdNextStep'), shortcut: 'J', keywords: 'next step forward 下一步', run: () => goTo(state.index + 1) },
      { group: tr('cmdGroupPlayback'), title: tr('cmdPrevStep'), shortcut: 'K', keywords: 'prev step back 上一步', run: () => goTo(state.index - 1) },
      { group: tr('cmdGroupPlayback'), title: tr('btnAddKeyframe'), shortcut: 'O', keywords: 'overview keyframe beat 全景停顿 关键帧', run: () => insertOverviewKeyframe() },
      { group: tr('cmdGroupPlayback'), title: tr('btnDuplicateStep'), shortcut: 'D', keywords: 'duplicate clone copy 复制步骤', run: () => duplicateCurrentStep() },
    );

    HIGHLIGHT_STYLES.forEach((st, i) => {
      const nameKey = `hl${st[0].toUpperCase()}${st.slice(1)}`;
      cmds.push({
        group: tr('cmdGroupHighlight'),
        title: `${tr(nameKey)} (${st})`,
        shortcut: String(i + 1),
        keywords: hlKeywords[st] || st,
        run: () => applyHighlightStyleQuick(st),
      });
    });

    cmds.push(
      { group: tr('cmdGroupTools'), title: tr('toolSelect'), shortcut: 'V', keywords: 'select view inspect 查看 选择', run: () => setTool('select') },
      { group: tr('cmdGroupTools'), title: tr('toolHotspot'), shortcut: 'T', keywords: 'target hotspot pin 改落点 目标框', run: () => setTool('hotspot') },
      { group: tr('cmdGroupTools'), title: tr('toolRedact'), shortcut: 'B', keywords: 'redact blur pixelate mask 打码 脱敏', run: () => beginDraw(state.drawMode) },
      { group: tr('cmdGroupTools'), title: tr('cmdSyncRegions'), keywords: 'sync pii redaction mask all steps 同步 打码 脱敏', run: () => syncRegionsToSteps() },
      { group: tr('cmdGroupTools'), title: tr('toolAnnRect'), shortcut: 'R', keywords: 'rect box annotation 方框 标注', run: () => setTool('ann-rect') },
      { group: tr('cmdGroupTools'), title: tr('toolAnnArrow'), shortcut: 'A', keywords: 'arrow pointer annotation 箭头', run: () => setTool('ann-arrow') },
      { group: tr('cmdGroupTools'), title: tr('toolAnnBadge'), shortcut: 'N', keywords: 'badge number step 序号', run: () => setTool('ann-badge') },
      { group: tr('cmdGroupTools'), title: tr('toolAnnHighlight'), shortcut: 'H', keywords: 'highlighter marker 荧光笔', run: () => setTool('ann-highlight') },
      { group: tr('cmdGroupTools'), title: tr('toolAnnText'), shortcut: 'X', keywords: 'text label note 文字', run: () => setTool('ann-text') },
      { group: tr('cmdGroupTools'), title: tr('btnCleanPreview'), shortcut: 'P', keywords: 'clean preview hide handles 纯净预览', run: () => setCleanPreview(!state.cleanPreview) },
    );

    cmds.push(
      { group: tr('cmdGroupExport'), title: tr('btnExportHtml'), keywords: 'export html standalone 导出 html', run: () => exportHtml({ mode: 'full' }) },
      { group: tr('cmdGroupExport'), title: tr('menuMp4'), keywords: 'export mp4 video webcodecs 导出视频', run: () => exportMp4() },
      { group: tr('cmdGroupExport'), title: tr('menuGif'), keywords: 'export gif animation 导出动图', run: () => exportGif() },
      { group: tr('cmdGroupExport'), title: tr('viewDemo'), keywords: 'demo editor view 交互演示视图', run: () => setViewMode('demo') },
      { group: tr('cmdGroupExport'), title: tr('viewBlog'), keywords: 'blog article markdown 博客视图', run: () => setViewMode('blog') },
      { group: tr('cmdGroupExport'), title: tr('btnAiDirector'), keywords: 'ai director mcp script 导演', run: () => directorModalCtrl?.openModal() },
    );

    cmds.push(
      { group: tr('tabStage'), title: `${tr('labelAspectRatio')}: ${tr('aspectAuto')}`, keywords: 'aspect ratio original auto 画幅 原始', run: () => directorModalCtrl?.updateAspect?.('auto') },
      { group: tr('tabStage'), title: `${tr('labelAspectRatio')}: 16:9`, keywords: 'aspect ratio 16:9 widescreen landscape 画幅 横屏', run: () => directorModalCtrl?.updateAspect?.('16:9') },
      { group: tr('tabStage'), title: `${tr('labelAspectRatio')}: 9:16`, keywords: 'aspect ratio 9:16 vertical portrait shorts reels 画幅 竖屏', run: () => directorModalCtrl?.updateAspect?.('9:16') },
      { group: tr('tabStage'), title: `${tr('labelAspectRatio')}: 1:1`, keywords: 'aspect ratio 1:1 square 画幅 方形', run: () => directorModalCtrl?.updateAspect?.('1:1') },
      { group: tr('tabStage'), title: `${tr('labelAspectRatio')}: 4:3`, keywords: 'aspect ratio 4:3 画幅', run: () => directorModalCtrl?.updateAspect?.('4:3') },
    );

    (state.session.steps || []).forEach((s, idx) => {
      cmds.push({
        group: tr('cmdGroupJump'),
        title: `${idx + 1}. ${redactText(s.label || `Step ${idx + 1}`)}`,
        keywords: `step ${idx + 1} ${s.kind || ''} 步骤`,
        run: () => {
          if (state.viewMode !== 'demo') setViewMode('demo');
          void goTo(idx);
        },
      });
    });
  }

  cmds.push(
    { group: tr('cmdGroupExport'), title: tr('cmdSwitchTheme'), keywords: 'theme dark light system 主题 深色 浅色', run: () => el.themeBtn?.click() },
    { group: tr('cmdGroupExport'), title: tr('cmdToggleDrawer'), keywords: 'drawer sidebar demos project 演示库', run: () => setDrawerOpen(!state.drawerOpen) },
  );
  return cmds;
}

const cmdPaletteCtrl = createCommandPalette({
  overlay: el.cmdPalette,
  input: el.cmdInput,
  list: el.cmdList,
  emptyEl: el.cmdEmpty,
  getCommands: buildStudioCommands,
});

el.cmdPaletteBtn?.addEventListener('click', () => cmdPaletteCtrl.open());

function applyStudioTheme(mode = state.theme) {
  const valid = mode === 'light' || mode === 'dark' ? mode : 'system';
  state.theme = valid;
  const resolved = resolveEffectiveTheme(valid);
  document.documentElement.dataset.theme = resolved;
  if (el.themeBtn) {
    const key = valid === 'light' ? 'themeModeLight' : valid === 'dark' ? 'themeModeDark' : 'themeModeSystem';
    const icon = valid === 'light' ? 'themeLight' : valid === 'dark' ? 'themeDark' : 'themeAuto';
    setIconButtonContent(el.themeBtn, icon, tr(key), 14);
  }
}

el.themeBtn?.addEventListener('click', async () => {
  const order = ['system', 'light', 'dark'];
  const next = order[(order.indexOf(state.theme) + 1) % order.length];
  applyStudioTheme(next);
  await api.send('SET_SETTINGS', { patch: { theme: next } });
});

if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => {
    if (state.theme === 'system') applyStudioTheme('system');
  });
}

function setViewMode(mode) {
  const next = mode === 'blog' ? 'blog' : 'demo';
  state.viewMode = next;
  if (next === 'blog' && state.playing) stopPlayback();
  el.viewSwitcher?.querySelectorAll('[data-view-mode]').forEach((btn) => {
    const active = btn.dataset.viewMode === next;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  if (el.demoWorkspace) el.demoWorkspace.hidden = next === 'blog';
  if (el.blogView) el.blogView.hidden = next !== 'blog';
  if (next === 'blog' && state.session) {
    blogViewCtrl.render().catch(() => {});
  } else if (next === 'demo' && state.session) {
    renderStage().catch(() => {});
  }
}

el.viewSwitcher?.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-view-mode]');
  if (!btn) return;
  setViewMode(btn.dataset.viewMode || 'demo');
});

function applyStudioLang(lang) {
  state.lang = detectLang(lang);
  applyI18n(document, state.lang);
  document.title = tr('studioTitle');
  applyStudioTheme(state.theme);
  renderStoragePill();
  renderSessionList();
  if (state.session) {
    renderEditor();
    renderTimeline();
    renderInspector();
    if (state.viewMode === 'blog') blogViewCtrl.render().catch(() => {});
  }
  setTool(state.tool, state.drawMode);
  updateTransport();
  onboardingCtrl?.render();
}

el.langBtn?.addEventListener('click', async () => {
  const next = state.lang === 'zh' ? 'en' : 'zh';
  applyStudioLang(next);
  await api.send('SET_SETTINGS', { patch: { lang: next } });
});

function toast(message, kind = 'ok', ms = 3200) {
  if (!el.toast) return;
  el.toast.textContent = message;
  el.toast.dataset.kind = kind;
  el.toast.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.toast.hidden = true;
  }, ms);
}

function checkStepExport(step) {
  if (step.ocrStatus === 'pending') throw new Error(tr('toastOcrPending'));
  if (step.ocrStatus === 'failed') throw new Error(tr('toastOcrFailed'));
}

function checkExportCancelled() {
  if (state.cancelExport) throw new DOMException('Export cancelled', 'AbortError');
}

function reportExportError(error, fallback) {
  if (error.name !== 'AbortError') toast(error.name === 'AudioExportError' ? tr(error.code) : `${fallback} ${error.message}`, 'error', 8000);
}

function showProgress(label) {
  if (!el.progress.hidden) return false;
  state.cancelExport = false;
  el.progressCancel.disabled = false;
  el.progressLabel.textContent = label;
  el.progressFill.style.width = '0%';
  el.progress.hidden = false;
  return true;
}

function setProgress(value, label) {
  el.progressFill.style.width = `${Math.round(clamp(value, 0, 1) * 100)}%`;
  if (label) el.progressLabel.textContent = label;
}

function hideProgress() {
  el.progress.hidden = true;
}

async function download(filename, blobOrText, mime = 'text/plain') {
  return getPlatformAdapter().saveFile(filename, blobOrText, mime);
}

function slugify(text, fallback = 'clickdemo-demo') {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

function formatDate(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return '';
  }
}

function formatDuration(ms) {
  const total = Math.round((ms || 0) / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m ? `${m}m ${s}s` : `${s}s`;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (typeof url === 'string' && !/^data:/i.test(url)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image decode failed'));
    img.src = url;
  });
}

async function imageForStep(step, assetKey = step?.id) {
  if (!step) return null;
  if (state.images.has(assetKey)) return state.images.get(assetKey);
  const url = state.frames[assetKey];
  if (!url) return null;
  try {
    const img = await loadImage(url);
    if (state.frames[assetKey] !== url) return null;
    state.images.set(assetKey, img);
    state.frameDecodeFailures.delete(assetKey);
    return img;
  } catch {
    state.frameDecodeFailures.add(assetKey);
    return null;
  }
}

function frameSize(step) {
  const img = state.images.get(step?.id);
  if (img) return { width: img.naturalWidth, height: img.naturalHeight };
  const vp = step?.viewport || state.session?.viewport || { width: 1280, height: 800 };
  return { width: vp.width, height: vp.height };
}

function regionsKey(step) {
  return JSON.stringify((step?.regions || []).map((r) => [r.x, r.y, r.w, r.h, r.mode, r.baked]));
}

/**
 * Returns a canvas with the frame's redaction regions destructively applied.
 * Cached per (step, regions) so scrubbing stays smooth.
 */
async function redactedCanvasFor(step, assetKey = step?.id) {
  if (!step) return null;
  const sourceUrl = state.frames[assetKey];
  const key = regionsKey(step);
  const cached = state.redactedCache.get(assetKey);
  if (cached && cached.key === key && cached.sourceUrl === sourceUrl) return cached.canvas;
  const img = await imageForStep(step, assetKey);
  if (state.frames[assetKey] !== sourceUrl) return null;
  const size = frameSize(step);
  const { width, height } = previewDimensions(size.width, size.height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height);
  if (img) ctx.drawImage(img, 0, 0, width, height);

  const regions = (step.regions || []).filter((region) => !region.baked);
  if (regions.length) {
    const image = ctx.getImageData(0, 0, width, height);
    applyRedactions(image, regions, {});
    ctx.putImageData(image, 0, 0);
  }

  state.redactedCache.set(assetKey, { key, canvas, sourceUrl });
  if (assetKey === step.id && step.input) {
    for (const asset of stepFrameAssets(step).slice(1)) if (state.frames[asset.key]) await redactedCanvasFor(step, asset.key);
  }
  return canvas;
}

/* ------------------------------ session loading ---------------------------- */

async function loadSessionList() {
  const res = await api.send('LIST_SESSIONS');
  if (!res.ok) {
    toast(res.reason === 'worker_unreachable' ? 'Background worker is not reachable — reload the extension.' : 'Could not list demos.', 'error', 5000);
    return;
  }
  state.sessions = res.sessions || [];
  renderSessionList();

  const usage = await api.send('STORAGE_USAGE');
  state.lastUsage = usage;
  renderStoragePill();

  if (!state.session && state.sessions.length) {
    const params = new URLSearchParams(location.search);
    const wanted = params.get('session');
    const pick = (wanted && state.sessions.find((s) => s.id === wanted)) || library.visible()[0];
    if (pick) await selectSession(pick.id);
    else showEmpty();
  } else if (!state.sessions.length) {
    showEmpty();
  }
}

function showEmpty() {
  el.editor.hidden = true;
  if (el.topbarDoc) el.topbarDoc.hidden = true;
  if (el.viewSwitcher) el.viewSwitcher.hidden = true;
  if (el.editorTopControls) el.editorTopControls.hidden = true;
  el.welcome.hidden = false;
  el.emptyState.hidden = false;
  setDrawerOpen(!compactWorkspace.matches);
}

function renderSessionList() {
  library?.render();
}

let selectionRevision = 0;

async function selectSession(id) {
  if (state.projectBusy) return;
  const request = ++selectionRevision;
  if (state.session && state.dirty && (!(await persistSession()) || state.dirty)) return;
  const res = await api.send('GET_SESSION', { id });
  if (!res.ok) {
    toast('That demo could not be loaded.', 'error');
    return;
  }
  const framesRes = await api.send('GET_SESSION_FRAMES', { id });
  if (request !== selectionRevision || state.dirty) return;
  state.session = createSession(res.session);
  state.savedProject = structuredClone(state.session);
  setSavePill(null);
  state.frames = framesRes.ok ? framesRes.frames : {};
  state.images.clear();
  state.redactedCache.clear();
  state.frameDecodeFailures.clear();
  state.undoStack = [];
  state.redoStack = [];
  state.index = 0;
  state.dirty = false;
  library?.reveal(id);
  setTool('select');
  syncHistoryButtons();

  el.welcome.hidden = true;
  el.editor.hidden = false;
  if (el.topbarDoc) el.topbarDoc.hidden = false;
  if (el.viewSwitcher) el.viewSwitcher.hidden = false;
  if (el.editorTopControls) el.editorTopControls.hidden = false;
  setDrawerOpen(state.drawerOpen && !compactWorkspace.matches);
  if (el.exportMotion) el.exportMotion.value = state.session.motion || 'smooth';
  if (el.exportStageStyle) el.exportStageStyle.value = state.session.stageStyle || 'framed';
  if (state.session.workflowPreset) {
    syncPresetExportControls(getWorkflowPreset(state.session.workflowPreset));
    el.exportMotion.value = state.session.motion;
    el.exportStageStyle.value = state.session.stageStyle;
  }
  onboardingCtrl?.render();
  syncStageShell();
  directorModalCtrl?.sync();
  renderEditor();
  await renderStage();
  renderTimeline();
  renderInspector();
  if (state.viewMode === 'blog') blogViewCtrl.render().catch(() => {});
  playTimelineReset();
}

/* -------------------------------- history --------------------------------- */

function snapshotState() {
  if (!state.session) return null;
  return {
    session: JSON.parse(JSON.stringify(state.session)),
    frames: { ...state.frames },
    index: state.index,
  };
}

function pushUndo() {
  const snap = snapshotState();
  if (!snap) return;
  state.undoStack.push(snap);
  if (state.undoStack.length > MAX_HISTORY) state.undoStack.shift();
  state.redoStack = [];
  syncHistoryButtons();
}

function syncHistoryButtons() {
  if (el.undoBtn) el.undoBtn.disabled = state.undoStack.length === 0;
  if (el.redoBtn) el.redoBtn.disabled = state.redoStack.length === 0;
}

async function refreshProjectView() {
  renderEditor();
  await renderStage();
  renderTimeline();
  renderInspector();
  if (state.viewMode === 'blog') blogViewCtrl.render().catch(() => {});
  updateTransport();
  await loadSessionList();
  syncHistoryButtons();
}

async function withProjectOperation(operation) {
  if (state.projectBusy) return false;
  state.projectBusy = true;
  const surfaces = [el.editor, el.topbarDoc, el.editorTopControls, el.sidebar];
  surfaces.forEach((node) => { if (node) node.inert = true; });
  try {
    if (!(await persistSession()) || state.dirty) throw new Error(tr('projectUnsaved'));
    await operation();
    return true;
  } catch (error) {
    toast(`${tr('projectError')} ${error.message}`, 'error', 6500);
    return false;
  } finally {
    state.projectBusy = false;
    surfaces.forEach((node) => { if (node) node.inert = false; });
  }
}

async function applySnapshot(snap) {
  if (!snap) return false;
  return withProjectOperation(async () => {
    const base = state.savedProject;
    const next = advanceProject({ ...structuredClone(snap.session), updatedAt: Date.now() }, base);
    const frames = Object.fromEntries(Object.entries(snap.frames).filter(([, url]) => typeof url === 'string' && url.startsWith('data:')));
    const res = await api.send('COMMIT_PROJECT', {
      guard: { id: base.id, base: { ...projectSaveBase(base), exact: true } },
      entries: [{ session: next, frames }],
    });
    if (!res?.ok) throw new Error(res?.message || res?.reason || tr('toastSaveFailed'));
    state.session = createSession(res.session);
    state.savedProject = structuredClone(state.session);
    state.frames = { ...snap.frames };
    state.index = clamp(snap.index, 0, Math.max(0, (snap.session.steps?.length || 1) - 1));
    state.images.clear();
    state.redactedCache.clear();
    state.frameDecodeFailures.clear();
    state.dirty = false;
    setSavePill('saved');
    await refreshProjectView();
  });
}

async function undo() {
  if (!state.undoStack.length) return;
  const current = snapshotState();
  const prev = state.undoStack.at(-1);
  if (!(await applySnapshot(prev))) return;
  state.undoStack.pop();
  if (current) state.redoStack.push(current);
  syncHistoryButtons();
  toast(tr('toastUndid'));
}

async function redo() {
  if (!state.redoStack.length) return;
  const current = snapshotState();
  const next = state.redoStack.at(-1);
  if (!(await applySnapshot(next))) return;
  state.redoStack.pop();
  if (current) state.undoStack.push(current);
  syncHistoryButtons();
  toast(tr('toastRedid'));
}

el.undoBtn?.addEventListener('click', () => undo());
el.redoBtn?.addEventListener('click', () => redo());

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.session) renderStage().catch(() => {});
  }, 120);
});

let autosaveTimer = 0;
let editRevision = 0;
let saveQueue = Promise.resolve();

function markDirty() {
  editRevision += 1;
  state.dirty = true;
}

function setSavePill(mode) {
  if (!el.saveStatus) return;
  if (!mode) {
    el.saveStatus.hidden = true;
    return;
  }
  el.saveStatus.hidden = false;
  el.saveStatus.dataset.state = mode;
  el.saveStatus.textContent = mode === 'saving' ? tr('saveStatusSaving') : tr('saveStatusSaved');
}

function scheduleAutosave() {
  markDirty();
  setSavePill('saving');
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    void persistSession();
  }, 420);
}

function persistSession() {
  clearTimeout(autosaveTimer);
  const sessionId = state.session?.id;
  saveQueue = saveQueue.then(async () => {
    if (!sessionId || state.session?.id !== sessionId || !state.dirty) return true;
    const revision = editRevision;
    const base = state.savedProject;
    const snapshot = advanceProject({ ...structuredClone(state.session), updatedAt: Date.now() }, base);
    setSavePill('saving');
    try {
      const res = await api.send('COMMIT_PROJECT', {
        guard: { id: sessionId, base: projectSaveBase(base) },
        entries: [{ session: snapshot }],
      });
      if (!res?.ok) throw new Error(res?.message || res?.reason || 'storage error');
      const row = state.sessions.find((item) => item.id === sessionId);
      if (row) {
        row.title = res.session.title;
        row.stepCount = res.session.steps.length;
        row.regionCount = countRegions(res.session);
        row.updatedAt = res.session.updatedAt;
        renderSessionList();
      }
      if (state.session?.id === sessionId) {
        state.savedProject = res.session;
        if (editRevision === revision) {
          Object.assign(state.session, {
            projectId: res.session.projectId,
            revisionId: res.session.revisionId,
            ancestors: res.session.ancestors,
            updatedAt: res.session.updatedAt,
          });
          state.dirty = false;
          setSavePill('saved');
        }
      }
      return true;
    } catch (error) {
      if (state.session?.id === sessionId) {
        setSavePill(null);
        toast(`${tr('toastSaveFailed')} ${error.message}`, 'error');
      }
      return false;
    }
  });
  return saveQueue;
}

/* --------------------------------- editor --------------------------------- */

function renderEditor() {
  if (!state.session) return;
  const s = state.session;
  el.title.value = s.title || '';
  const bits = [
    tr('stepsCount', { n: s.steps.length, s: pluralS(s.steps.length) }),
    formatDate(s.updatedAt),
  ];
  if (s.siteUrl) {
    try {
      bits.push(new URL(s.siteUrl).hostname);
    } catch {
      /* ignore */
    }
  }
  el.meta.textContent = bits.join(' · ');
}

el.title?.addEventListener('input', () => {
  if (!state.session) return;
  state.session.title = el.title.value.slice(0, 120);
  scheduleAutosave();
});

el.title?.addEventListener('blur', () => persistSession());

/* -------------------------------- stage draw ------------------------------- */

let stageCtx = null;

/** Keeps the stage inside the first screen so the timeline stays visible. */
const STAGE_MAX_HEIGHT_RATIO = 0.58;
const STAGE_MIN_HEIGHT = 200;

function activeDirector() {
  const stageStyle = state.session?.stageStyle || el.exportStageStyle?.value || 'framed';
  return normalizeDirector(state.session?.director, { stageStyle });
}

function syncStageShell() {
  if (!el.stageShell) return;
  const stageStyle = state.session?.stageStyle || el.exportStageStyle?.value || 'framed';
  const dir = activeDirector();
  const bd = resolveBackdrop(dir, stageStyle);
  const curStyle = resolveCursorStyle(dir);
  const hlStyle = resolveHighlightStyle(dir);
  const cap = dir.caption;
  const co = dir.callout;
  const coBg = co.theme === 'light-frosted' ? 'rgba(255,255,255,0.96)' : co.theme === 'accent' ? hexToRgba(co.accentColor, 0.94) : 'rgba(20,22,28,0.94)';
  const coFg = co.theme === 'light-frosted' ? '#111318' : '#f8fafc';
  const coBorder = co.theme === 'light-frosted' ? 'rgba(17,19,24,0.12)' : co.theme === 'accent' ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.14)';

  el.stageShell.classList.toggle('is-framed', bd.framed);
  el.stageShell.style.setProperty('--stage-backdrop', bd.preset.css);
  el.stage.style.setProperty('--stage-spot-dim', String(dir.spotlight.dimOpacity));
  el.stage.style.setProperty('--hl-color', hlStyle.color);
  el.stage.style.setProperty('--hl-width', `${hlStyle.strokeWidth}px`);
  el.stage.style.setProperty('--hl-radius', `${hlStyle.radius}px`);
  el.stage.style.setProperty('--hl-pad', `${hlStyle.padding}px`);
  if (el.targetGlow) el.targetGlow.dataset.hlStyle = hlStyle.style;
  el.stage.style.setProperty('--cur-fill', curStyle.fillColor);
  el.stage.style.setProperty('--cur-stroke', curStyle.strokeColor);
  el.stage.style.setProperty('--cur-click', curStyle.clickColor);
  el.stage.style.setProperty('--cur-size', String(curStyle.size));
  el.stage.style.setProperty('--cap-fs', `${cap.fontSize}px`);
  el.stage.style.setProperty('--cap-fw', String(cap.fontWeight));
  el.stage.style.setProperty('--cap-fg', cap.textColor);
  el.stage.style.setProperty('--cap-bg', hexToRgba(cap.bgColor, cap.bgOpacity));
  el.stage.style.setProperty('--cap-radius', `${cap.radius}px`);
  el.stage.style.setProperty('--cap-maxw', `${cap.maxWidth}px`);
  el.stage.style.setProperty('--cap-x', `${cap.customX}%`);
  el.stage.style.setProperty('--cap-y', `${cap.customY}%`);
  el.stage.style.setProperty('--callout-bg', coBg);
  el.stage.style.setProperty('--callout-fg', coFg);
  el.stage.style.setProperty('--callout-border', coBorder);
  el.stage.style.setProperty('--callout-accent', co.accentColor);
  el.stage.style.setProperty('--callout-fs', `${co.fontSize}px`);
  el.stage.style.setProperty('--callout-maxw', `${co.maxWidth}px`);

  if (el.cursor) {
    el.cursor.setAttribute('data-shape', curStyle.shape);
    el.cursor.classList.toggle('is-glow', Boolean(curStyle.glow));
  }
  if (el.caption) {
    el.caption.setAttribute('data-pos', cap.position || 'bottom-center');
  }
  if (el.stageChrome) {
    el.stageChrome.hidden = !(bd.framed && bd.windowChrome);
    el.stageChrome.classList.toggle('is-light', Boolean(bd.preset.light));
  }
  if (el.stageWinTitle) {
    let winTitle = bd.windowTitle;
    if (!winTitle && state.session?.siteUrl) {
      try { winTitle = new URL(state.session.siteUrl).hostname; } catch { /* ignore */ }
    }
    el.stageWinTitle.textContent = redactText(winTitle || state.session?.title || '');
  }
}

function stageFrameFit(step) {
  const dir = activeDirector();
  if (!dir.aspectRatio || dir.aspectRatio === 'auto') return null;
  const frame = frameSize(step);
  const targetVp = resolveAspectViewport(dir.aspectRatio, frame, 1600);
  return containFrame(frame, targetVp);
}

function projectStepForStage(step) {
  if (!step) return step;
  const fit = stageFrameFit(step);
  if (!fit) return step;
  const fitted = fitStepToFrame(step, fit);
  return {
    ...fitted,
    regions: (step.regions || []).map((r) => ({
      ...r,
      x: fit.x + r.x * fit.w,
      y: fit.y + r.y * fit.h,
      w: r.w * fit.w,
      h: r.h * fit.h,
    })),
  };
}

function syncCanvasSize() {
  const step = currentStep();
  const frame = frameSize(step);
  const dir = activeDirector();
  const targetVp = resolveAspectViewport(dir.aspectRatio, frame, 1600);
  const aspect = targetVp.height ? targetVp.width / targetVp.height : 1.6;
  const framed = (state.session?.stageStyle || el.exportStageStyle?.value || 'framed') !== 'bleed';
  const hasChrome = framed && dir.backdrop?.windowChrome !== false;
  const shellPad = framed ? 30 : 0;
  const chromeH = hasChrome ? 26 : 0;

  const wrap = el.stageCanvasArea || el.stageShell?.parentElement || el.stage.parentElement;
  const availableW = Math.max(320, (wrap?.clientWidth || 880) - 40 - shellPad);
  const availableH = Math.max(STAGE_MIN_HEIGHT, (wrap?.clientHeight || window.innerHeight * 0.62) - 26 - shellPad - chromeH);
  let width = availableW;
  let height = width / aspect;
  if (height > availableH) {
    height = availableH;
    width = height * aspect;
  }

  el.stage.style.aspectRatio = String(aspect);
  el.stage.style.width = `${Math.round(width)}px`;
  el.stage.style.height = `${Math.round(height)}px`;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(width * dpr));
  const h = Math.max(1, Math.round(height * dpr));
  if (el.canvas.width !== w || el.canvas.height !== h) {
    el.canvas.width = w;
    el.canvas.height = h;
  }
  stageCtx = el.canvas.getContext('2d');
  stageCtx.imageSmoothingQuality = 'high';
}

function currentStep() {
  return state.session?.steps?.[state.index] ?? null;
}

async function renderStage() {
  const step = currentStep();
  syncCanvasSize();
  updateTransport();

  if (!step) {
    el.stageEmpty.hidden = false;
    if (stageCtx) stageCtx.clearRect(0, 0, el.canvas.width, el.canvas.height);
    return;
  }

  const img = await imageForStep(step);
  el.stageEmpty.hidden = Boolean(img);
  renderRepairStatus();
  await redactedCanvasFor(step);
  syncCanvasSize();

  const proj = projectStepForStage(step);
  const fit = stageFrameFit(step);
  const rawScale = step.zoomEnabled === false || step.kind === 'result' ? 1 : (step.scale ?? DEFAULT_MOTION.defaultScale);
  const minFitScale = step.zoomEnabled !== false && step.kind !== 'result' && fit && Math.min(fit.w, fit.h) < 0.72
    ? clamp(0.92 / Math.max(0.45, Math.min(fit.w, fit.h)), 1, 2.15)
    : 1;
  const effectiveScale = clamp(Math.max(rawScale, minFitScale), 1, 2.6);
  const camera = computeCamera(proj.nx, proj.ny, effectiveScale);
  drawStage(step, camera);

  placeMarkers(proj, camera);
  placeTargetGlow(proj, camera, step.kind === 'result' ? 0 : 0.92);
  targetEditorCtrl.syncOverlay(proj, camera, !state.playing && !state.cleanPreview);
  renderRegionBoxes(proj, camera);
  annotationsCtrl.renderSelection(camera);

  const dir = activeDirector();
  const calloutStyle = dir.callout.style || 'floating';
  const hasFloating = (calloutStyle === 'floating' || calloutStyle === 'both') && step.kind !== 'result' && Boolean(step.nRect);
  const wantBar = calloutStyle === 'bar' || calloutStyle === 'both' || (!hasFloating && calloutStyle !== 'none');
  if (el.caption) el.caption.hidden = !wantBar;
  el.captionBadge.textContent = String(state.index + 1);
  el.captionText.textContent = redactText(step.label || `Step ${state.index + 1}`);
}

function drawStage(step, camera, prevStep = null, fadeAlpha = 1, localMs = 1e8, typingSchedule = null) {
  if (!stageCtx) return;
  const { width, height } = el.canvas;
  stageCtx.save();
  stageCtx.clearRect(0, 0, width, height);
  stageCtx.fillStyle = '#0f172a';
  stageCtx.fillRect(0, 0, width, height);

  const canvas = state.redactedCache.get(step.id)?.canvas;
  const img = state.images.get(step.id);
  const prevCanvas = prevStep ? state.redactedCache.get(prevStep.id)?.canvas : null;

  const proj = projectStepForStage(step);
  const fit = stageFrameFit(step);
  const dx = fit ? fit.x * width : 0;
  const dy = fit ? fit.y * height : 0;
  const dw = fit ? fit.w * width : width;
  const dh = fit ? fit.h * height : height;

  stageCtx.translate(camera.tx * width, camera.ty * height);
  stageCtx.scale(camera.scale, camera.scale);
  if (prevCanvas && fadeAlpha < 1) {
    stageCtx.globalAlpha = 1;
    stageCtx.drawImage(prevCanvas, dx, dy, dw, dh);
  }
  stageCtx.globalAlpha = prevCanvas ? fadeAlpha : 1;
  if (canvas) stageCtx.drawImage(canvas, dx, dy, dw, dh);
  else if (img && !step.regions?.some((region) => !region.baked)) stageCtx.drawImage(img, dx, dy, dw, dh);
  if (step.input) renderTypingStep(stageCtx, proj, localMs, { width, height, frameFit: fit, schedule: typingSchedule,
    afterImage: state.redactedCache.get(`${step.id}:after`)?.canvas,
    microImages: (step.input.microFrames || []).map((frame, index) => ({ timeMs: frame.timeMs,
      image: state.redactedCache.get(`${step.id}:micro:${index}`)?.canvas })).filter((frame) => frame.image),
  });
  if (Array.isArray(proj.annotations) && proj.annotations.length) {
    drawStepAnnotations(stageCtx, proj.annotations, width, height);
  }
  stageCtx.globalAlpha = 1;
  stageCtx.restore();

  if (step.keystroke) {
    drawKeystrokeBadge(stageCtx, step.keystroke, width, height, { corner: 'bottom-right' });
  }
}

function placeStageCallout(step, camera, visible) {
  if (!el.callout) return;
  const dir = activeDirector();
  const style = dir.callout.style || 'floating';
  const wantFloating = style === 'floating' || style === 'both';
  const cTitle = step && redactText(step.calloutTitle || step.label || '');
  const cBody = step && redactText(step.calloutBody || step.note || '');
  if (!wantFloating || !visible || !step || step.kind === 'result' || !step.nRect || (!cTitle && !cBody)) {
    el.callout.classList.remove('is-visible');
    return;
  }
  if (el.calloutBadge) el.calloutBadge.textContent = String(state.index + 1);
  if (el.calloutTitle) el.calloutTitle.textContent = cTitle;
  if (el.calloutBody) {
    el.calloutBody.textContent = cBody;
    el.calloutBody.hidden = !cBody;
  }
  const r = step.nRect;
  const rx = camera.tx + camera.scale * r.x;
  const ry = camera.ty + camera.scale * r.y;
  const rw = r.w * camera.scale;
  const rh = r.h * camera.scale;
  const targetCx = rx + rw / 2;
  const targetCy = ry + rh / 2;
  const narrowStage = (el.stage?.clientWidth || 800) < (el.stage?.clientHeight || 600);
  const cx = narrowStage ? clamp(targetCx, 0.44, 0.56) : clamp(targetCx, 0.24, 0.76);
  const cy = clamp(targetCy, 0.16, 0.84);
  const gap = 0.044;
  const belowY = ry + rh + gap;
  const aboveY = ry - gap;
  const placement = dir.callout.placement || 'auto';
  let chosen = placement;
  if (placement === 'auto') {
    const spaceBelow = 0.82 - belowY;
    const spaceAbove = aboveY - 0.06;
    const spaceRight = 0.94 - (rx + rw + gap);
    const spaceLeft = (rx - gap) - 0.06;
    if (spaceBelow >= 0.16) chosen = 'bottom';
    else if (spaceAbove >= 0.16) chosen = 'top';
    else if (spaceRight >= 0.26) chosen = 'right';
    else if (spaceLeft >= 0.26) chosen = 'left';
    else chosen = spaceAbove > spaceBelow ? 'top' : 'bottom';
  }

  el.callout.classList.remove('is-side');
  el.callout.style.right = 'auto';
  if (chosen === 'left') {
    el.callout.classList.add('is-side');
    el.callout.style.left = 'auto';
    el.callout.style.right = `${(clamp(1 - rx + 0.036, 0.06, 0.76) * 100).toFixed(2)}%`;
    el.callout.style.top = `${(cy * 100).toFixed(2)}%`;
    el.callout.style.bottom = 'auto';
    el.callout.dataset.caret = 'right';
    el.callout.style.setProperty('--callout-caret-pos', '50%');
  } else if (chosen === 'right') {
    el.callout.classList.add('is-side');
    el.callout.style.left = `${(clamp(rx + rw + 0.036, 0.06, 0.72) * 100).toFixed(2)}%`;
    el.callout.style.top = `${(cy * 100).toFixed(2)}%`;
    el.callout.style.bottom = 'auto';
    el.callout.dataset.caret = 'left';
    el.callout.style.setProperty('--callout-caret-pos', '50%');
  } else if (chosen === 'top') {
    el.callout.style.left = `${(cx * 100).toFixed(2)}%`;
    el.callout.style.top = 'auto';
    el.callout.style.bottom = `${(clamp(1 - aboveY, 0.08, 0.8) * 100).toFixed(2)}%`;
    el.callout.dataset.caret = 'bottom';
    el.callout.style.setProperty('--callout-caret-pos', `${clamp(50 + (targetCx - cx) * 160, 18, 82).toFixed(1)}%`);
  } else {
    el.callout.style.left = `${(cx * 100).toFixed(2)}%`;
    el.callout.style.top = `${(clamp(belowY, 0.08, 0.78) * 100).toFixed(2)}%`;
    el.callout.style.bottom = 'auto';
    el.callout.dataset.caret = 'top';
    el.callout.style.setProperty('--callout-caret-pos', `${clamp(50 + (targetCx - cx) * 160, 18, 82).toFixed(1)}%`);
  }
  el.callout.classList.add('is-visible');
}

function placeTargetGlow(step, camera, alpha = 0.92) {
  if (!el.targetGlow) return;
  const noCursor = !step || step.kind === 'result' || step.kind === 'pan';
  if (noCursor || !step.nRect || alpha <= 0.01) {
    el.targetGlow.style.opacity = '0';
    if (el.stageSpotlight) el.stageSpotlight.style.opacity = '0';
    placeStageCallout(step, camera, false);
    return;
  }
  const dir = activeDirector();
  const hl = resolveHighlightStyle(dir);
  const pad = hl.padding;
  const r = step.nRect;
  const leftCss = `calc(${(camera.tx + camera.scale * r.x) * 100}% - ${pad}px)`;
  const topCss = `calc(${(camera.ty + camera.scale * r.y) * 100}% - ${pad}px)`;
  const widthCss = `calc(${r.w * camera.scale * 100}% + ${pad * 2}px)`;
  const heightCss = `calc(${r.h * camera.scale * 100}% + ${pad * 2}px)`;

  const useSpot = Boolean(dir.spotlight.enabled) && step.spotlight !== false && alpha > 0.08;
  if (el.stageSpotlight) {
    el.stageSpotlight.style.left = leftCss;
    el.stageSpotlight.style.top = topCss;
    el.stageSpotlight.style.width = widthCss;
    el.stageSpotlight.style.height = heightCss;
    el.stageSpotlight.style.opacity = useSpot ? String(alpha) : '0';
  }

  const showHl = step.highlightEnabled !== false && hl.style !== 'none';
  el.targetGlow.dataset.hlStyle = showHl ? hl.style : 'none';
  el.targetGlow.style.left = leftCss;
  el.targetGlow.style.top = topCss;
  el.targetGlow.style.width = widthCss;
  el.targetGlow.style.height = heightCss;
  el.targetGlow.style.opacity = showHl ? String(alpha) : '0';
  placeStageCallout(step, camera, alpha > 0.25);
}

function fireStageRipples(targetStage) {
  const rippleMode = activeDirector().cursor.ripple || 'double';
  if (rippleMode === 'none') return;
  const nodes = rippleMode === 'pulse' ? [el.ripple] : [el.ripple, el.rippleOuter];
  for (const node of nodes) {
    if (!node) continue;
    node.style.left = `${targetStage.x * 100}%`;
    node.style.top = `${targetStage.y * 100}%`;
    node.classList.remove('is-firing');
    void node.offsetWidth;
    node.classList.add('is-firing');
  }
}

function placeMarkers(step, camera, opts = {}) {
  const isResult = !step || step.kind === 'result' || step.kind === 'pan';
  el.cursor.style.display = isResult ? 'none' : '';
  if (isResult) return;

  const target = projectPoint({ x: step.nx, y: step.ny }, camera);
  const cur = opts.cursorStage || target;
  const gesture = opts.cursorGesture || cursorGesturesForStep(step.kind || 'click').hover;
  const cScale = opts.cursorScale ?? 1;
  const cTilt = opts.cursorTiltDeg ?? 0;

  el.cursor.setAttribute('data-gesture', gesture === 'none' ? 'arrow' : gesture);
  el.cursor.style.left = `${cur.x * 100}%`;
  el.cursor.style.top = `${cur.y * 100}%`;
  el.cursor.style.opacity = String(opts.cursorOpacity ?? 1);
  el.cursor.style.transform =
    cTilt || cScale !== 1
      ? `rotate(${cTilt.toFixed(2)}deg) scale(${cScale.toFixed(3)})`
      : '';
}

function positionRegionBoxes(step, camera) {
  const nodes = el.regionLayer.children;
  const regions = step.regions || [];
  if (nodes.length !== regions.length) {
    renderRegionBoxes(step, camera);
    return;
  }
  for (let i = 0; i < regions.length; i += 1) {
    const region = regions[i];
    const box = nodes[i];
    box.style.left = `${(camera.tx + camera.scale * region.x) * 100}%`;
    box.style.top = `${(camera.ty + camera.scale * region.y) * 100}%`;
    box.style.width = `${region.w * camera.scale * 100}%`;
    box.style.height = `${region.h * camera.scale * 100}%`;
  }
}

function renderRegionBoxes(step, camera) {
  el.regionLayer.innerHTML = '';
  const regions = step.regions || [];
  if (state.selectedRegionIndex >= regions.length) state.selectedRegionIndex = -1;
  const boxes = regions.map((region, index) => {
    const box = document.createElement('div');
    box.className = 'region-box';
    if (index === state.selectedRegionIndex) box.classList.add('is-selected');
    box.dataset.index = String(index);
    box.dataset.mode = region.mode;
    box.style.left = `${(camera.tx + camera.scale * region.x) * 100}%`;
    box.style.top = `${(camera.ty + camera.scale * region.y) * 100}%`;
    box.style.width = `${region.w * camera.scale * 100}%`;
    box.style.height = `${region.h * camera.scale * 100}%`;
    box.title = region.baked
      ? `Auto-detected ${region.mode} (burned into captured pixels)`
      : `Manual ${region.mode} — click to select, × to remove`;

    if (!region.baked) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'region-box-del';
      del.textContent = '×';
      del.title = tr('btnDelete');
      del.addEventListener('click', async (event) => {
        event.stopPropagation();
        await dropRegion(index);
      });
      box.appendChild(del);
    }

    box.addEventListener('click', (event) => {
      event.stopPropagation();
      state.selectedRegionIndex = state.selectedRegionIndex === index ? -1 : index;
      renderRegionBoxes(step, camera);
      renderInspector();
    });
    el.regionLayer.appendChild(box);
    return box;
  });
  return boxes;
}

/* -------------------------------- regions UI ------------------------------- */

async function dropRegion(index) {
  const step = currentStep();
  if (!step) return;
  const target = step.regions?.[index];
  if (target?.baked) {
    toast('Auto-redacted pixels were destroyed at capture time and cannot be un-blurred.', 'ok', 3800);
    return;
  }
  pushUndo();
  const { session } = removeRegion(state.session, step.id, index);
  state.session = session;
  markDirty();
  state.redactedCache.delete(step.id);
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
}

async function changeRegionMode(index, nextMode) {
  const step = currentStep();
  if (!step) return;
  pushUndo();
  const { session } = updateRegion(state.session, step.id, index, { mode: nextMode });
  state.session = session;
  markDirty();
  state.redactedCache.delete(step.id);
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
}

async function addRegionToCurrent(region) {
  const step = currentStep();
  if (!step) return;
  pushUndo();
  const { session } = addRegion(state.session, step.id, region);
  state.session = session;
  markDirty();
  state.redactedCache.delete(step.id);
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
}

async function syncRegionsToSteps({ regionIndex = null, scope = null } = {}) {
  const step = currentStep();
  if (!state.session || !step) return;
  const { session, stepsUpdated, regionsAdded, updatedStepIds } = syncRegionsAcrossSteps(state.session, step.id, {
    regionIndex,
    scope: scope || el.syncRegionsScope?.value || 'all',
  });
  if (!regionsAdded) {
    toast(tr('toastRegionsSyncNone'));
    return;
  }
  pushUndo();
  state.session = session;
  for (const id of updatedStepIds) state.redactedCache.delete(id);
  markDirty();
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
  toast(tr('toastRegionsSynced', { added: regionsAdded, steps: stepsUpdated }), 'ok');
}

function setTool(tool, mode = null) {
  state.tool = tool;
  if (mode) state.drawMode = mode;
  if (el.stage) el.stage.dataset.tool = tool;

  document.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tool === tool);
  });
  document.querySelectorAll('[data-add-region]').forEach((btn) => {
    btn.classList.toggle('is-active', tool === 'redact' && btn.dataset.addRegion === state.drawMode);
  });

    if (tool === 'redact') {
      el.drawHint.hidden = false;
      el.drawHint.textContent = tr('hintRedact', { mode: state.drawMode });
    } else if (tool === 'hotspot') {
      el.drawHint.hidden = false;
      el.drawHint.textContent = tr('hintTargetDrag');
    } else if (tool === 'ann-rect') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnRect');
  } else if (tool === 'ann-arrow') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnArrow');
  } else if (tool === 'ann-badge') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnBadge');
  } else if (tool === 'ann-highlight') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnHighlight');
  } else if (tool === 'ann-text') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnText');
  } else {
    el.drawHint.hidden = true;
  }
}

function beginDraw(mode = state.drawMode) {
  if (!currentStep()) {
    toast('Record or select a step first.', 'error');
    return;
  }
  setTool('redact', mode);
}

document.querySelectorAll('[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextTool = btn.dataset.tool || 'select';
    if (nextTool === 'redact') beginDraw(state.drawMode);
    else setTool(nextTool);
  });
});

document.querySelectorAll('[data-add-region]').forEach((btn) => {
  btn.addEventListener('click', () => {
    beginDraw(btn.dataset.addRegion || 'pixelate');
  });
});

el.addBlur?.addEventListener('click', () => beginDraw('blur'));
el.zoomIn?.addEventListener('click', () => nudgeZoom(0.12));
el.zoomOut?.addEventListener('click', () => nudgeZoom(-0.12));
el.autoZoom?.addEventListener('click', async () => {
  const step = currentStep();
  if (!step) return;
  const ideal = suggestScaleForStep({ ...step, zoomEnabled: true }, step.viewport || state.session?.viewport);
  pushUndo();
  const { session } = updateStep(state.session, step.id, { scale: ideal, zoomEnabled: ideal > 1.04 });
  state.session = session;
  markDirty();
  await persistSession();
  await performStageUpdate();
  renderInspector();
  renderTimeline();
  toast(ideal > 1.04 ? tr('toastAutoZoom', { scale: ideal.toFixed(2) }) : tr('toastAutoZoomOverview'));
});

async function nudgeZoom(delta) {
  const step = currentStep();
  if (!step) return;
  pushUndo();
  const next = clamp((step.scale ?? 1.55) + delta, 1, 2.6);
  const { session } = updateStep(state.session, step.id, { scale: next, zoomEnabled: next > 1.04 });
  state.session = session;
  markDirty();
  await persistSession();
  await performStageUpdate();
  renderInspector();
}

function stagePointFromEvent(event) {
  const rect = el.stage.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
    y: clamp((event.clientY - rect.top) / Math.max(1, rect.height), 0, 1),
  };
}

/**
 * Inverts the camera transform: a point in stage space -> a point in normalized
 * image space. Without this a blur box drawn while zoomed in would land on the
 * wrong part of the screenshot.
 */
function stageToImage(point, camera) {
  const fx = (point.x - camera.tx) / camera.scale;
  const fy = (point.y - camera.ty) / camera.scale;
  const fit = stageFrameFit(currentStep());
  if (fit) {
    return {
      x: clamp((fx - fit.x) / Math.max(0.001, fit.w), 0, 1),
      y: clamp((fy - fit.y) / Math.max(0.001, fit.h), 0, 1),
    };
  }
  return {
    x: clamp(fx, 0, 1),
    y: clamp(fy, 0, 1),
  };
}

function activeCamera() {
  const step = currentStep();
  if (!step) return computeCamera(0.5, 0.5, 1);
  const proj = projectStepForStage(step);
  const fit = stageFrameFit(step);
  const rawScale = step.zoomEnabled === false || step.kind === 'result' ? 1 : (step.scale ?? DEFAULT_MOTION.defaultScale);
  const minFitScale = step.zoomEnabled !== false && step.kind !== 'result' && fit && Math.min(fit.w, fit.h) < 0.72
    ? clamp(0.92 / Math.max(0.45, Math.min(fit.w, fit.h)), 1, 2.15)
    : 1;
  const s = clamp(Math.max(rawScale, minFitScale), 1, 2.6);
  return computeCamera(proj.nx, proj.ny, s);
}

el.stage?.addEventListener('pointerdown', async (event) => {
  if (event.button !== 0) return;
  if (state.drawing) return;
  // Clicking an existing region box removes it — that path is handled by the box's
  // own listener, so a drag must not start from it.
  if (event.target.closest?.('.region-box')) return;

  if (state.tool !== 'redact') return;

  const point = stagePointFromEvent(event);
  state.drawing = { ...point, startX: point.x, startY: point.y, camera: activeCamera() };
  el.drawPreview.hidden = false;
  el.drawPreview.style.left = `${point.x * 100}%`;
  el.drawPreview.style.top = `${point.y * 100}%`;
  el.drawPreview.style.width = '0%';
  el.drawPreview.style.height = '0%';
  el.stage.setPointerCapture(event.pointerId);
});

el.stage?.addEventListener('pointermove', (event) => {
  if (!state.drawing) return;
  const point = stagePointFromEvent(event);
  state.drawing.x = point.x;
  state.drawing.y = point.y;
  const left = Math.min(state.drawing.startX, point.x);
  const top = Math.min(state.drawing.startY, point.y);
  el.drawPreview.style.left = `${left * 100}%`;
  el.drawPreview.style.top = `${top * 100}%`;
  el.drawPreview.style.width = `${Math.abs(point.x - state.drawing.startX) * 100}%`;
  el.drawPreview.style.height = `${Math.abs(point.y - state.drawing.startY) * 100}%`;
});

el.stage?.addEventListener('pointerup', async (event) => {
  if (!state.drawing) return;
  const draw = state.drawing;
  state.drawing = null;
  el.drawPreview.hidden = true;
  try {
    el.stage.releasePointerCapture(event.pointerId);
  } catch {
    /* pointer may already be released */
  }

  const camera = draw.camera || activeCamera();
  const a = stageToImage({ x: draw.startX, y: draw.startY }, camera);
  const b = stageToImage({ x: draw.x, y: draw.y }, camera);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  if (w < 0.004 || h < 0.004) return; // ignore accidental clicks

  await addRegionToCurrent({ x, y, w, h, mode: state.drawMode, source: 'manual', baked: false });
  toast(tr('toastRegionAdded', { mode: state.drawMode }));
});

document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  if (event.key === 'Escape') {
    if (el.exportMenu && !el.exportMenu.hidden) {
      el.exportMenu.hidden = true;
      el.exportMore?.setAttribute('aria-expanded', 'false');
    }
    if (state.drawing) {
      state.drawing = null;
      el.drawPreview.hidden = true;
    }
    annotationsCtrl.cancelDraft();
    if (state.tool !== 'select') setTool('select');
  }
});

/* -------------------------------- timeline UI ------------------------------ */

function renderTimeline() {
  if (!el.timeline || !state.session) return;
  const tl = buildTimeline(state.session);
  el.timeline.innerHTML = '';
  state.session.steps.forEach((step, index) => {
    const scene = tl.scenes[index];
    const li = document.createElement('li');
    li.className = 'step-item';
    li.draggable = true;
    li.dataset.index = String(index);
    li.setAttribute('aria-current', index === state.index ? 'true' : 'false');

    li.addEventListener('dragstart', (event) => {
      state.dragStepIndex = index;
      li.classList.add('is-dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(index));
      }
    });
    li.addEventListener('dragover', (event) => {
      if (state.dragStepIndex < 0 || state.dragStepIndex === index) return;
      event.preventDefault();
      li.classList.add('is-drop-target');
    });
    li.addEventListener('dragleave', () => {
      li.classList.remove('is-drop-target');
    });
    li.addEventListener('drop', async (event) => {
      event.preventDefault();
      li.classList.remove('is-drop-target');
      const from = state.dragStepIndex;
      state.dragStepIndex = -1;
      if (from < 0 || from === index) return;
      await reorderTo(from, index);
    });
    li.addEventListener('dragend', () => {
      state.dragStepIndex = -1;
      li.classList.remove('is-dragging');
      el.timeline.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
    });

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'step-thumb-wrap';
    const frameUrl = state.frames[step.id];
    if (frameUrl) {
      const thumb = document.createElement('img');
      thumb.className = 'step-thumb';
      thumb.src = frameUrl;
      thumb.alt = '';
      thumb.loading = 'lazy';
      thumbWrap.appendChild(thumb);
    } else {
      const ph = document.createElement('div');
      ph.className = 'step-thumb-empty';
      ph.textContent = `${index + 1}`;
      thumbWrap.appendChild(ph);
    }

    const idx = document.createElement('span');
    idx.className = 'step-index';
    idx.textContent = String(index + 1);
    thumbWrap.appendChild(idx);

    const actionMs = Math.round(scene?.durationMs ?? step.durationMs ?? DEFAULT_MOTION.durationMs);
    const holdMs = Math.round(scene?.holdMs ?? step.holdMs ?? DEFAULT_MOTION.holdMs);
    const stepTotalMs = Math.max(600, actionMs + holdMs);
    const cardWidthPx = clamp(Math.round(stepTotalMs * 0.068), 132, 280);
    li.style.setProperty('--step-w', `${cardWidthPx}px`);

    const durBadge = document.createElement('span');
    durBadge.className = 'step-dur-pill';
    durBadge.textContent = `${(stepTotalMs / 1000).toFixed(1)}s`;
    thumbWrap.appendChild(durBadge);
    if (step.audio?.dataUrl) {
      const aud = document.createElement('span');
      aud.className = 'step-audio-pill';
      aud.textContent = 'VO';
      aud.title = `Voiceover · ${(Math.max(100, step.audio.durationMs || 0) / 1000).toFixed(1)}s`;
      thumbWrap.appendChild(aud);
    }

    const body = document.createElement('div');
    body.className = 'step-body';
    const label = document.createElement('span');
    label.className = 'step-label';
    label.textContent = redactText(step.label || `Step ${index + 1}`);
    const sub = document.createElement('span');
    sub.className = 'step-sub';
    const bits = [
      step.kind === 'pan' ? 'pan' : step.kind === 'result' ? 'overview' : `${scene?.camera?.scale ? scene.camera.scale.toFixed(2) : '1.00'}×`,
    ];
    if (step.desktop?.appName) bits.push(step.desktop.appName.replace(/\.exe$/i, ''));
    if (step.keystroke?.display) bits.push(step.keystroke.display);
    if (step.regions?.length) bits.push(tr('regionsCount', { n: step.regions.length, s: pluralS(step.regions.length) }));
    sub.textContent = bits.join(' · ');
    body.append(label, sub);

    if (step.piiTypes?.length) {
      const dot = document.createElement('span');
      dot.className = 'pii-dot';
      dot.title = `PII detected: ${step.piiTypes.join(', ')}`;
      label.appendChild(dot);
    }

    const timingBar = document.createElement('div');
    timingBar.className = 'step-timing-bar';
    const timingMove = document.createElement('div');
    timingMove.className = 'step-timing-move';
    timingMove.style.width = `${clamp((actionMs / stepTotalMs) * 100, 12, 85).toFixed(1)}%`;
    timingBar.appendChild(timingMove);

    const resizeEdge = document.createElement('div');
    resizeEdge.className = 'step-resize-edge';
    resizeEdge.title = 'Drag right edge to resize hold duration';
    resizeEdge.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      const stepIdx = state.session?.steps?.findIndex((s) => s.id === step.id) ?? -1;
      if (stepIdx < 0) return;
      li.draggable = false;
      li.classList.add('is-resizing');
      pushUndo();
      const startX = event.clientX;
      const origHoldMs = Number(step.holdMs || holdMs);
      let nextHoldMs = origHoldMs;
      let moved = false;
      resizeEdge.setPointerCapture(event.pointerId);

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        if (Math.abs(dx) > 2) moved = true;
        const deltaMs = Math.round((dx / 0.068) / 50) * 50;
        nextHoldMs = clamp(origHoldMs + deltaMs, 400, 12000);
        const totalLive = actionMs + nextHoldMs;
        const wPx = clamp(Math.round(totalLive * 0.068), 132, 280);
        li.style.setProperty('--step-w', `${wPx}px`);
        durBadge.textContent = `${(totalLive / 1000).toFixed(1)}s`;
        timingMove.style.width = `${clamp((actionMs / totalLive) * 100, 12, 85).toFixed(1)}%`;
        const { session: nextSess } = updateStep(state.session, step.id, { holdMs: nextHoldMs });
        state.session = nextSess;
        if (stepIdx === state.index && el.stepHold) el.stepHold.value = String(Math.round(nextHoldMs));
        updateTransport();
      };
      const onUp = async () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        li.draggable = true;
        li.classList.remove('is-resizing');
        if (!moved) {
          state.undoStack.pop();
          syncHistoryButtons();
          return;
        }
        markDirty();
        await persistSession();
        renderTimeline();
        renderInspector();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    const tools = document.createElement('div');
    tools.className = 'step-tools';
    const delBtn = miniButton('×', 'Delete step', () => dropStep(step.id));
    delBtn.dataset.act = 'delete';
    tools.append(
      miniButton('←', 'Move earlier', () => reorder(step.id, 'up')),
      miniButton('→', 'Move later', () => reorder(step.id, 'down')),
      delBtn,
    );

    li.append(thumbWrap, body, timingBar, tools, resizeEdge);
    li.addEventListener('click', (event) => {
      if (event.target.closest('.step-tools, .step-resize-edge')) return;
      goTo(index);
    });
    el.timeline.appendChild(li);
  });
  const activeItem = el.timeline.querySelector('.step-item[aria-current="true"]');
  activeItem?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

function miniButton(label, title, handler) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mini-btn';
  btn.textContent = label;
  btn.title = title;
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    handler();
  });
  return btn;
}

async function reorder(stepId, direction) {
  pushUndo();
  const currentId = currentStep()?.id;
  const { session, moved } = moveStep(state.session, stepId, direction);
  if (!moved) {
    state.undoStack.pop();
    syncHistoryButtons();
    return;
  }
  state.session = session;
  if (currentId) {
    const idx = session.steps.findIndex((s) => s.id === currentId);
    if (idx >= 0) state.index = idx;
  }
  markDirty();
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
}

async function reorderTo(fromIndex, toIndex) {
  pushUndo();
  const currentId = currentStep()?.id;
  const { session, moved } = moveStepTo(state.session, fromIndex, toIndex);
  if (!moved) {
    state.undoStack.pop();
    syncHistoryButtons();
    return;
  }
  state.session = session;
  if (currentId) {
    const idx = session.steps.findIndex((s) => s.id === currentId);
    if (idx >= 0) state.index = idx;
  }
  markDirty();
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
}

async function dropStep(stepId) {
  const step = state.session?.steps?.find((s) => s.id === stepId);
  if (!step) return;
  pushUndo();
  const previousFrameId = step.frameId;
  const { session } = removeStep(state.session, stepId);
  state.session = session;
  state.index = Math.min(state.index, Math.max(0, session.steps.length - 1));
  state.frames = Object.fromEntries(Object.entries(state.frames).filter(([key]) => key !== stepId));
  state.images.delete(stepId);
  state.redactedCache.delete(stepId);
  markDirty();
  const saved = await persistSession();
  if (saved && previousFrameId) {
    await api.send('DELETE_FRAME', { id: previousFrameId }).catch(() => {});
  }
  renderTimeline();
  renderInspector();
  await renderStage();
  toast(tr('toastStepDeleted'));
}

async function duplicateCurrentStep() {
  const step = currentStep();
  if (!step || !state.session) return;
  try {
    checkStepExport(step);
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  pushUndo();
  const { session, duplicated, step: copy } = duplicateStep(state.session, step.id);
  if (!duplicated || !copy) {
    state.undoStack.pop();
    syncHistoryButtons();
    toast('Step limit reached (40 steps max).', 'error');
    return;
  }
  for (const asset of stepFrameAssets(step)) {
    const sourceFrame = state.frames[asset.key];
    if (!sourceFrame) continue;
    const dataUrl = sourceFrame.startsWith('data:') ? sourceFrame : frameToDataUrl(await loadImage(sourceFrame));
    const saved = await api.send('SAVE_FRAME', {
      sessionId: session.id,
      stepId: copy.id,
      dataUrl,
      width: copy.viewport?.width || 1280,
      height: copy.viewport?.height || 800,
    });
    if (saved.ok) {
      setStepFrameId(copy, asset, saved.frameId);
      state.frames[asset.key.replace(step.id, copy.id)] = dataUrl;
    }
  }
  Object.assign(session.steps.find((item) => item.id === copy.id), copy);
  state.session = session;
  state.index = session.steps.findIndex((s) => s.id === copy.id);
  markDirty();
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
  toast(tr('toastStepDuplicated'));
}

async function insertOverviewKeyframe() {
  const step = currentStep();
  if (!step || !state.session) return;
  try {
    checkStepExport(step);
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  pushUndo();
  const label = state.lang === 'zh' ? '全景停顿' : 'Overview beat';
  const { session, inserted, step: created } = insertKeyframeStep(state.session, step.id, { kind: 'result', label });
  if (!inserted || !created) {
    state.undoStack.pop();
    syncHistoryButtons();
    toast('Step limit reached (40 steps max).', 'error');
    return;
  }
  const sourceFrame = state.frames[step.id];
  if (sourceFrame) {
    const dataUrl = sourceFrame.startsWith('data:') ? sourceFrame : frameToDataUrl(await loadImage(sourceFrame));
    const saved = await api.send('SAVE_FRAME', {
      sessionId: session.id,
      stepId: created.id,
      dataUrl,
      width: created.viewport?.width || 1280,
      height: created.viewport?.height || 800,
    });
    if (saved.ok) {
      created.frameId = saved.frameId;
      state.frames[created.id] = dataUrl;
    }
  }
  state.session = session;
  state.index = session.steps.findIndex((s) => s.id === created.id);
  markDirty();
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
  toast(tr('toastKeyframeAdded'));
}

async function replaceCurrentFrame(file) {
  const step = currentStep();
  if (!step || !state.session || !file) return;
  if (step.ocrStatus === 'pending') {
    toast(tr('toastOcrPending'), 'error');
    return;
  }
  await withProjectOperation(async () => {
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error || new Error('read failed'));
      reader.readAsDataURL(file);
    });
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const webp = canvas.toDataURL('image/webp', 0.85);

    await commitCaptureReplacement(step.id, webp, { width: canvas.width, height: canvas.height });
    toast(tr('toastFrameReplaced'));
  });
}

/** Called under the project operation lock by uploads and partial retakes. */
async function commitCaptureReplacement(stepId, dataUrl, options) {
  const base = await projects.ensureVersion();
  const step = base.steps.find((item) => item.id === stepId);
  if (!step) throw new Error(tr('projectChanged'));
  const snapshot = snapshotState();
  const frameRes = await api.send(getPlatformAdapter().kind === 'desktop' ? 'GET_PROJECT_FRAMES' : 'GET_SESSION_FRAMES', { id: base.id });
  if (!frameRes?.ok) throw new Error(frameRes?.message || tr('projectChanged'));
  // A protocol URL is not a snapshot of its bytes. Freeze the old image for undo.
  if (frameRes.frames[stepId]) snapshot.frames[stepId] = frameRes.frames[stepId];
  const entries = await projects.checkpointEntries(base);
  const replacement = replaceStepCapture(step, options);
  const next = advanceProject({ ...base, steps: base.steps.map((row) => row.id === stepId ? replacement : row), updatedAt: Date.now() }, base);
  const res = await api.send('COMMIT_PROJECT', {
    guard: { id: base.id, base: { ...projectSaveBase(base), exact: true } },
    entries: [...entries, { session: next, frames: { [stepId]: dataUrl } }],
  });
  if (!res?.ok) throw new Error(res?.message || res?.reason || tr('toastSaveFailed'));
  state.undoStack.push(snapshot);
  if (state.undoStack.length > MAX_HISTORY) state.undoStack.shift();
  state.redoStack = [];
  state.session = createSession(res.session);
  state.savedProject = structuredClone(state.session);
  state.frames[stepId] = dataUrl;
  state.images.delete(stepId);
  state.redactedCache.delete(stepId);
  state.frameDecodeFailures.delete(stepId);
  state.dirty = false;
  setSavePill('saved');
  await refreshProjectView();
}

function renderRepairStatus() {
  const issues = frameIssues(state.session, state.frames, state.frameDecodeFailures);
  const button = $('repair-issues-btn');
  if (!button) return;
  button.hidden = !issues.length;
  button.textContent = tr('repairCount', { n: issues.length });
}

function showRepairIssues() {
  const dialog = $('repair-dialog');
  const body = $('repair-dialog-body');
  body.replaceChildren();
  const issues = frameIssues(state.session, state.frames, state.frameDecodeFailures);
  for (const issue of issues) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'repair-row';
    button.dataset.repairStep = issue.stepId;
    const title = document.createElement('strong');
    title.textContent = `${issue.index + 1}. ${state.session.steps[issue.index].label || tr('repairStep')}`;
    const reason = document.createElement('span');
    reason.textContent = tr('repair_' + issue.reason);
    button.append(title, reason);
    button.addEventListener('click', () => {
      dialog.close();
      setViewMode('demo');
      setInspectorTab('step');
      void goTo(issue.index);
    });
    body.append(button);
  }
  if (!issues.length) body.textContent = tr('repairAllReady');
  dialog.showModal();
}

$('repair-issues-btn')?.addEventListener('click', showRepairIssues);
$('stage-repair-btn')?.addEventListener('click', () => el.frameUploadInput?.click());
$('repair-dialog-close')?.addEventListener('click', () => $('repair-dialog').close());

/* -------------------------------- inspector -------------------------------- */

el.confirmRedaction?.addEventListener('click', async () => {
  const step = currentStep();
  if (step?.ocrStatus !== 'failed' || !window.confirm(tr('toastOcrFailed'))) return;
  step.ocrStatus = 'skipped';
  markDirty();
  await persistSession();
  renderInspector();
});

function renderInspector() {
  renderRepairStatus();
  recordingActions?.render();
  library?.render();
  const step = currentStep();
  if (el.confirmRedaction) el.confirmRedaction.hidden = step?.ocrStatus !== 'failed';
  const disabled = !step;
  if (el.stepInputCard) el.stepInputCard.hidden = !step?.input;
  for (const node of [
    el.stepLabel,
    el.stepNote,
    el.stepKind,
    el.stepZoomEnabled,
    el.stepScale,
    el.autoZoom,
    el.stepDuration,
    el.stepHold,
    el.stepHighlightEnabled,
    el.stepSpotlightEnabled,
    el.resetTargetRectBtn,
    el.clearTargetRectBtn,
    el.stepAudioRecBtn,
    el.stepAudioUploadBtn,
    el.regen,
    el.duplicateStep,
    el.resetRedaction,
  ]) {
    if (node) node.disabled = disabled;
  }
  if (!step) {
    el.regionList.innerHTML = '';
    el.regionCount.textContent = '';
    if (el.stepScaleVal) el.stepScaleVal.textContent = '1.00×';
    if (el.stepTransitionPill) el.stepTransitionPill.textContent = '';
    return;
  }
  const zoomOn = step.zoomEnabled !== false && step.kind !== 'result';
  const scale = zoomOn ? Number(step.scale ?? DEFAULT_MOTION.defaultScale) : 1;
  const tl = buildTimeline(state.session);
  const scene = tl.scenes[state.index];

  el.stepLabel.value = step.label || '';
  el.stepNote.value = step.note || '';
  if (step.input && el.stepInputText) {
    el.stepInputText.value = step.input.typedText;
    el.stepInputText.disabled = step.input.masked;
    el.stepInputSpeed.value = String(step.input.charDelayMs);
    el.stepInputMode.value = step.input.renderMode;
    el.stepInputMode.querySelector('[value="micro-clip"]').disabled = !step.input.microFrames?.length;
    el.stepInputHelp.textContent = step.input.masked
      ? (state.lang === 'zh' ? '敏感字段仅保留掩码与输入节奏。' : 'Protected fields retain only masks and timing.')
      : (state.lang === 'zh' ? '修改文字后，回放保留修正内容，可撤销。' : 'Edited text stays corrected throughout playback. Changes can be undone.');
  }
  if (el.stepKind) {
    el.stepKind.value = ['click', 'input', 'pan', 'result'].includes(step.kind) ? step.kind : 'click';
  }
  if (el.stepZoomEnabled) {
    el.stepZoomEnabled.checked = zoomOn;
    el.stepZoomEnabled.disabled = step.kind === 'result';
  }
  el.stepScale.value = String(scale);
  el.stepScale.disabled = !zoomOn || step.kind === 'result';
  if (el.stepScaleVal) el.stepScaleVal.textContent = `${scale.toFixed(2)}×`;
  if (el.stepTransitionPill) el.stepTransitionPill.textContent = transitionLabel(scene?.transition);
  el.stepDuration.value = String(Math.round(step.durationMs ?? DEFAULT_MOTION.durationMs));
  if (el.stepHold) el.stepHold.value = step.holdMs ? String(Math.round(step.holdMs)) : '';
  const noTarget = step.kind === 'result' || step.kind === 'pan';
  if (el.stepHighlightEnabled) {
    el.stepHighlightEnabled.checked = step.highlightEnabled !== false && !noTarget;
    el.stepHighlightEnabled.disabled = noTarget;
  }
  if (el.stepSpotlightEnabled) {
    el.stepSpotlightEnabled.checked = step.spotlight !== false && !noTarget;
    el.stepSpotlightEnabled.disabled = noTarget;
  }
  if (el.clearTargetRectBtn) {
    el.clearTargetRectBtn.disabled = noTarget || !step.nRect;
  }
  if (el.resetTargetRectBtn) {
    el.resetTargetRectBtn.disabled = noTarget;
  }
  const hasAudio = Boolean(step.audio?.dataUrl);
  if (el.stepAudioMeta) {
    el.stepAudioMeta.textContent = hasAudio
      ? `${(Math.max(100, step.audio.durationMs || 0) / 1000).toFixed(1)}s`
      : tr('voiceEmpty');
  }
  if (el.stepAudioPlayBtn) el.stepAudioPlayBtn.disabled = !hasAudio;
  if (el.stepAudioClearBtn) el.stepAudioClearBtn.disabled = !hasAudio;

  const canSyncRegions = Boolean(step.regions?.length) && (state.session?.steps?.length || 0) >= 2;
  if (el.syncRegionsBtn) el.syncRegionsBtn.disabled = !canSyncRegions;
  if (el.syncRegionsScope) el.syncRegionsScope.disabled = !canSyncRegions;

  el.regionCount.textContent = step.regions?.length ? `(${step.regions.length})` : '';
  el.regionList.innerHTML = '';
  (step.regions || []).forEach((region, index) => {
    const li = document.createElement('li');
    li.className = 'region-row';
    if (index === state.selectedRegionIndex) li.classList.add('is-selected');

    const select = document.createElement('select');
    select.className = 'mode-select';
    select.ariaLabel = 'Redaction mode';
    for (const m of ['pixelate', 'blur', 'solid']) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (region.mode === m) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => changeRegionMode(index, select.value));

    const coords = document.createElement('span');
    coords.className = 'coords';
    coords.textContent = `${Math.round(region.x * 100)},${Math.round(region.y * 100)} · ${Math.round(region.w * 100)}×${Math.round(region.h * 100)}`;

    const src = document.createElement('span');
    src.className = region.baked ? 'badge-baked' : 'coords';
    src.textContent = region.baked ? tr('badgeAutoBaked') : region.source === 'auto' ? tr('badgeAuto') : tr('badgeManual');

    const spacer = document.createElement('span');
    spacer.className = 'spacer';

    const syncOne = miniButton('⇄', tr('btnSyncSingleRegion'), () => syncRegionsToSteps({ regionIndex: index }));
    if ((state.session?.steps?.length || 0) < 2) syncOne.disabled = true;

    const del = miniButton('✕', region.baked ? 'Auto-redacted at capture time' : 'Remove region', () => dropRegion(index));
    if (region.baked) del.disabled = true;

    li.addEventListener('mouseenter', () => {
      const box = el.regionLayer.querySelector(`.region-box[data-index="${index}"]`);
      if (box) box.classList.add('is-highlighted');
    });
    li.addEventListener('mouseleave', () => {
      const box = el.regionLayer.querySelector(`.region-box[data-index="${index}"]`);
      if (box) box.classList.remove('is-highlighted');
    });

    li.append(select, coords, src, spacer, syncOne, del);
    el.regionList.appendChild(li);
  });
  annotationsCtrl.renderInspectorList();
}

async function patchStep(patch, { rerenderInspector = false } = {}) {
  const step = currentStep();
  if (!step) return;
  const { session } = updateStep(state.session, step.id, patch);
  state.session = session;
  markDirty();
  await performStageUpdate();
  if (rerenderInspector) renderInspector();
  renderTimeline();
  updateTransport();
}

async function performStageUpdate() {
  const step = currentStep();
  if (!step) return;
  await redactedCanvasFor(step);
  await renderStage();
}

el.stepLabel?.addEventListener('focus', () => pushUndo());
el.stepLabel?.addEventListener('input', () => {
  patchStep({ label: el.stepLabel.value });
  scheduleAutosave();
});
el.stepLabel?.addEventListener('blur', () => persistSession());
el.stepNote?.addEventListener('focus', () => pushUndo());
el.stepNote?.addEventListener('input', () => {
  patchStep({ note: el.stepNote.value });
  scheduleAutosave();
});
el.stepNote?.addEventListener('blur', () => persistSession());
el.stepInputText?.addEventListener('focus', () => pushUndo());
el.stepInputText?.addEventListener('input', () => {
  const step = currentStep();
  if (!step?.input || step.input.masked) return;
  void patchStep({ input: { ...step.input, typedText: el.stepInputText.value, charCount: Array.from(el.stepInputText.value).length,
    edited: true, renderMode: 'style-typewriter', timestamps: [] } });
  scheduleAutosave();
});
el.stepInputText?.addEventListener('blur', () => persistSession());
el.stepInputSpeed?.addEventListener('change', async () => {
  const step = currentStep(); if (!step?.input) return;
  pushUndo(); await patchStep({ input: { ...step.input, charDelayMs: Number(el.stepInputSpeed.value) } }); await persistSession();
});
el.stepInputMode?.addEventListener('change', async () => {
  const step = currentStep(); if (!step?.input) return;
  pushUndo(); await patchStep({ input: { ...step.input, renderMode: el.stepInputMode.value, edited: el.stepInputMode.value !== 'micro-clip' } }); await persistSession();
});
el.stepKind?.addEventListener('change', async () => {
  const step = currentStep();
  if (!step) return;
  const kind = el.stepKind.value;
  pushUndo();
  const patch = { kind };
  if (kind === 'result') {
    patch.zoomEnabled = false;
    patch.scale = 1;
    patch.highlightEnabled = false;
    patch.spotlight = false;
  } else if (kind === 'pan') {
    patch.zoomEnabled = true;
    patch.scale = Math.max(1.25, step.scale && step.scale > 1.04 ? step.scale : 1.45);
    patch.highlightEnabled = false;
    patch.spotlight = false;
  } else {
    patch.highlightEnabled = true;
    patch.spotlight = true;
  }
  await patchStep(patch, { rerenderInspector: true });
  await persistSession();
});
el.stepZoomEnabled?.addEventListener('change', async () => {
  const step = currentStep();
  if (!step) return;
  const enabled = Boolean(el.stepZoomEnabled.checked);
  const nextScale = enabled
    ? Math.max(1.25, suggestScaleForStep({ ...step, zoomEnabled: true }, step.viewport || state.session?.viewport))
    : 1;
  pushUndo();
  await patchStep({ zoomEnabled: enabled, scale: nextScale }, { rerenderInspector: true });
  await persistSession();
});
el.stepScale?.addEventListener('pointerdown', () => pushUndo());
el.stepScale?.addEventListener('input', () => {
  const v = Number(el.stepScale.value);
  if (el.stepScaleVal) el.stepScaleVal.textContent = `${v.toFixed(2)}×`;
  patchStep({ scale: v, zoomEnabled: v > 1.04 });
});
el.stepScale?.addEventListener('change', () => persistSession());
el.stepDuration?.addEventListener('change', () => {
  pushUndo();
  patchStep({ durationMs: Number(el.stepDuration.value) });
  persistSession();
});
el.stepHold?.addEventListener('change', () => {
  pushUndo();
  const raw = el.stepHold.value.trim();
  patchStep({ holdMs: raw ? Number(raw) : null });
  persistSession();
});
el.stepHighlightEnabled?.addEventListener('change', async () => {
  pushUndo();
  await patchStep({ highlightEnabled: Boolean(el.stepHighlightEnabled.checked) });
  await persistSession();
});
el.stepSpotlightEnabled?.addEventListener('change', async () => {
  pushUndo();
  await patchStep({ spotlight: Boolean(el.stepSpotlightEnabled.checked) });
  await persistSession();
});
el.resetTargetRectBtn?.addEventListener('click', async () => {
  const step = currentStep();
  if (!step || step.kind === 'result') return;
  const w = 0.14;
  const h = 0.08;
  const x = clamp((step.nx ?? 0.5) - w / 2, 0, 1 - w);
  const y = clamp((step.ny ?? 0.5) - h / 2, 0, 1 - h);
  pushUndo();
  await patchStep({ nRect: { x, y, w, h }, highlightEnabled: true }, { rerenderInspector: true });
  await persistSession();
  toast(tr('toastTargetRectReset'));
});
el.clearTargetRectBtn?.addEventListener('click', async () => {
  const step = currentStep();
  if (!step || !step.nRect) return;
  pushUndo();
  await patchStep({ nRect: null, rect: null }, { rerenderInspector: true });
  await persistSession();
  toast(tr('toastTargetRectCleared'));
});

let previewAudioEl = null;
let micRecorder = null;
let micStream = null;
let micStartAt = 0;

function stopVoicePreview() {
  if (previewAudioEl) {
    try { previewAudioEl.pause(); } catch { /* ignore */ }
    previewAudioEl = null;
  }
}

async function measureAudioDurationMs(dataUrl) {
  return await new Promise((resolve) => {
    const audio = new Audio(dataUrl);
    const done = (ms) => {
      audio.onloadedmetadata = null;
      audio.onerror = null;
      resolve(Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 1500);
    };
    const timer = setTimeout(() => done(1500), 1500);
    audio.onloadedmetadata = () => {
      clearTimeout(timer);
      done((audio.duration || 1.5) * 1000);
    };
    audio.onerror = () => {
      clearTimeout(timer);
      done(1500);
    };
  });
}

async function attachAudioBlob(blob, mimeType, fallbackMs = 0) {
  const step = currentStep();
  if (!step || !blob) return;
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  const measuredMs = await measureAudioDurationMs(dataUrl);
  const durationMs = clamp(Math.max(fallbackMs, measuredMs), 200, 60000);
  const actionMs = Math.round(step.durationMs ?? DEFAULT_MOTION.durationMs);
  const curHoldMs = Math.round(step.holdMs ?? DEFAULT_MOTION.holdMs);
  const needHoldMs = clamp(Math.max(curHoldMs, durationMs + 250 - actionMs), 400, 12000);
  pushUndo();
  await patchStep(
    {
      audio: { dataUrl, durationMs, mimeType: mimeType || blob.type || 'audio/webm' },
      holdMs: needHoldMs,
    },
    { rerenderInspector: true },
  );
  await persistSession();
  toast(tr('toastVoiceSaved', { sec: (durationMs / 1000).toFixed(1) }));
}

el.stepAudioUploadBtn?.addEventListener('click', () => el.stepAudioInput?.click());
el.stepAudioInput?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) await attachAudioBlob(file, file.type || 'audio/wav');
});

el.stepAudioPlayBtn?.addEventListener('click', () => {
  const step = currentStep();
  if (!step?.audio?.dataUrl) return;
  stopVoicePreview();
  previewAudioEl = new Audio(step.audio.dataUrl);
  previewAudioEl.play().catch(() => {});
});

el.stepAudioClearBtn?.addEventListener('click', async () => {
  const step = currentStep();
  if (!step?.audio) return;
  stopVoicePreview();
  pushUndo();
  await patchStep({ audio: null }, { rerenderInspector: true });
  await persistSession();
  toast(tr('toastVoiceCleared'));
});

el.stepAudioRecBtn?.addEventListener('click', async () => {
  if (micRecorder && micRecorder.state === 'recording') {
    micRecorder.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast(tr('toastMicDenied'), 'error');
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    micRecorder = new MediaRecorder(micStream);
    micStartAt = Date.now();
    micRecorder.ondataavailable = (ev) => {
      if (ev.data?.size) chunks.push(ev.data);
    };
    micRecorder.onstop = async () => {
      const elapsed = Date.now() - micStartAt;
      const mime = micRecorder?.mimeType || 'audio/webm';
      micStream?.getTracks().forEach((t) => t.stop());
      micStream = null;
      micRecorder = null;
      if (el.stepAudioRecBtn) {
        el.stepAudioRecBtn.classList.remove('is-recording-voice');
        el.stepAudioRecBtn.textContent = tr('btnRecordVoice');
      }
      if (chunks.length) {
        await attachAudioBlob(new Blob(chunks, { type: mime }), mime, elapsed);
      }
    };
    micRecorder.start();
    if (el.stepAudioRecBtn) {
      el.stepAudioRecBtn.classList.add('is-recording-voice');
      el.stepAudioRecBtn.textContent = tr('btnStopVoice');
    }
  } catch {
    toast(tr('toastMicDenied'), 'error');
  }
});

el.resetRedaction?.addEventListener('click', async () => {
  const step = currentStep();
  if (!step || !step.regions?.length) return;
  const manualCount = step.regions.filter((r) => !r.baked).length;
  if (!manualCount) {
    toast('Only capture-time auto-redactions exist on this step (already baked into pixels).', 'ok', 3800);
    return;
  }
  pushUndo();
  step.regions = step.regions.filter((r) => r.baked);
  state.redactedCache.delete(step.id);
  markDirty();
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
  toast(`Cleared ${manualCount} manual redaction region${manualCount === 1 ? '' : 's'}.`);
});

el.syncRegionsBtn?.addEventListener('click', () => syncRegionsToSteps());

el.regen?.addEventListener('click', () => el.frameUploadInput?.click());
el.frameUploadInput?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) await replaceCurrentFrame(file);
});
el.duplicateStep?.addEventListener('click', () => duplicateCurrentStep());
el.addKeyframeBtn?.addEventListener('click', () => insertOverviewKeyframe());

document.addEventListener('paste', async (event) => {
  if (!state.session || !currentStep()) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  const item = Array.from(event.clipboardData?.items || []).find((i) => i.type.startsWith('image/'));
  if (!item) return;
  const file = item.getAsFile();
  if (file) {
    event.preventDefault();
    await replaceCurrentFrame(file);
  }
});

/* -------------------------------- playback -------------------------------- */

function sceneFor(index) {
  const step = state.session?.steps?.[index];
  if (!step) return null;
  const camera = computeCamera(step.nx, step.ny, step.scale ?? DEFAULT_MOTION.defaultScale);
  return { step, camera };
}

function sessionCurve() {
  const name = state.session?.motion || el.exportMotion?.value || 'smooth';
  return EASINGS[name] || EASINGS.smooth;
}

async function goTo(index) {
  if (!state.session?.steps?.length) return;
  if (state.playing) stopPlayback();
  const next = clamp(index, 0, state.session.steps.length - 1);
  if (next === state.index) return;
  const prevIndex = state.index;
  const prevStep = state.session.steps[prevIndex] || null;
  state.index = next;
  renderTimeline();
  renderInspector();

  const step = currentStep();
  await redactedCanvasFor(step);
  syncCanvasSize();

  const timeline = buildTimeline(state.session, {
    stageStyle: state.session.stageStyle || el.exportStageStyle?.value || 'framed',
    director: activeDirector(),
    fitViewport: resolveAspectViewport(activeDirector().aspectRatio, frameSize(step), 1600),
    motion: { easing: state.session.motion || el.exportMotion?.value || 'smooth' },
  });
  const scene = timeline.scenes[next];
  const proj = projectStepForStage(step);
  const initial = sampleTimelineState(timeline, scene.startMs);
  renderRegionBoxes(proj, initial ? initial.camera : scene.camera);

  cancelAnimationFrame(state.animHandle);
  const start = performance.now();
  const duration = clamp(scene.durationMs || DEFAULT_MOTION.durationMs, 260, 2200);
  let rippleFired = false;
  const tick = (now) => {
    const elapsed = clamp(now - start, 0, duration);
    const st = sampleTimelineState(timeline, scene.startMs + elapsed);
    if (st) {
      drawStage(step, st.camera, prevStep, st.fadeAlpha, elapsed, scene.typingSchedule);
      placeMarkers(proj, st.camera, {
        cursorStage: st.cursorStage,
        cursorGesture: st.cursorGesture,
        cursorScale: st.cursorScale,
        cursorTiltDeg: st.cursorTiltDeg,
        cursorOpacity: st.cursorOpacity,
      });
      placeTargetGlow(proj, st.camera, st.targetHighlightAlpha);
      positionRegionBoxes(proj, st.camera);
      if (st.showCursor && st.t >= 0.82 && !rippleFired) {
        rippleFired = true;
        fireStageRipples(st.targetStage);
      }
    }
    if (elapsed < duration) state.animHandle = requestAnimationFrame(tick);
    else {
      drawStage(step, scene.camera);
      placeMarkers(proj, scene.camera);
      placeTargetGlow(proj, scene.camera, step.kind === 'result' ? 0 : 0.72);
      positionRegionBoxes(proj, scene.camera);
    }
  };
  state.animHandle = requestAnimationFrame(tick);

  el.captionBadge.textContent = String(next + 1);
  el.captionText.textContent = redactText(step.label || `Step ${next + 1}`);
  updateTransport();
}

function updateTransport() {
  const total = state.session?.steps?.length || 0;
  el.counter.textContent = `${total ? state.index + 1 : 0} / ${total}`;
  el.scrubFill.style.width = total ? `${((state.index + 1) / total) * 100}%` : '0%';
  el.prev.disabled = state.index <= 0;
  el.next.disabled = state.index >= total - 1;
  el.play.disabled = total === 0;
  if (el.play) setIconButtonContent(el.play, state.playing ? 'pause' : 'play', state.playing ? tr('btnPause') : tr('btnPlay'), 13);
  const timeline = buildTimeline(state.session || { steps: [] });
  el.duration.textContent = total ? formatDuration(timeline.totalMs) : '';
}

function playTimelineReset() {
  stopPlayback();
  state.index = 0;
  renderTimeline();
  renderInspector();
  renderStage();
  updateTransport();
}

async function startPlayback() {
  if (!state.session?.steps?.length) return;
  stopPlayback();
  state.playing = true;
  el.stage?.classList.add('is-playing');
  if (el.play) setIconButtonContent(el.play, 'pause', tr('btnPause'), 13);

  const session = state.session;
  const playbackId = ++playbackRevision;
  const first = state.index >= session.steps.length - 1 ? 0 : state.index;
  await redactedCanvasFor(session.steps[first]);
  void redactedCanvasFor(session.steps[first + 1]).catch(() => {});
  if (!state.playing || !state.session || playbackId !== playbackRevision) return;

  const timeline = buildTimeline(state.session, {
    stageStyle: state.session.stageStyle || el.exportStageStyle?.value || 'framed',
    director: activeDirector(),
    fitViewport: resolveAspectViewport(activeDirector().aspectRatio, state.session.viewport, 1600),
    motion: { easing: state.session.motion || el.exportMotion?.value || 'smooth' },
  });
  if (!timeline.scenes.length) {
    stopPlayback();
    return;
  }

  const startIndex = state.index >= state.session.steps.length - 1 ? 0 : state.index;
  const startOffsetMs = timeline.scenes[startIndex]?.startMs || 0;
  let wallStart = performance.now();
  let lastSceneIdx = -1;
  let lastRippleScene = -1;

  const tick = async (now) => {
    if (!state.playing || playbackId !== playbackRevision) return;
    if (state.session !== session) { stopPlayback(); return; }
    const playheadMs = startOffsetMs + (now - wallStart);
    if (playheadMs >= timeline.totalMs) {
      const lastIdx = state.session.steps.length - 1;
      state.index = lastIdx;
      stopPlayback();
      renderTimeline();
      renderInspector();
      renderStage();
      return;
    }

    const st = sampleTimelineState(timeline, playheadMs);
    if (st) {
      const step = state.session.steps[st.sceneIndex];
      const proj = projectStepForStage(step);
      const prevStep = st.prevIndex >= 0 ? state.session.steps[st.prevIndex] : null;
      if (st.sceneIndex !== lastSceneIdx) {
        const started = performance.now();
        await redactedCanvasFor(step);
        if (prevStep) await redactedCanvasFor(prevStep);
        if (!state.playing || state.session !== session || playbackId !== playbackRevision) return;
        wallStart += performance.now() - started;
        void redactedCanvasFor(session.steps[st.sceneIndex + 1]).catch(() => {});
        lastSceneIdx = st.sceneIndex;
        state.index = st.sceneIndex;
        syncCanvasSize();
        renderRegionBoxes(proj, st.camera);
        renderTimeline();
        renderInspector();
        el.captionBadge.textContent = String(st.sceneIndex + 1);
        el.captionText.textContent = redactText(step.label || `Step ${st.sceneIndex + 1}`);
        el.counter.textContent = `${st.sceneIndex + 1} / ${state.session.steps.length}`;
        stopVoicePreview();
        if (step.audio?.dataUrl) {
          previewAudioEl = new Audio(step.audio.dataUrl);
          previewAudioEl.play().catch(() => {});
        }
      }
      el.scrubFill.style.width = `${clamp((playheadMs / Math.max(1, timeline.totalMs)) * 100, 0, 100)}%`;

      drawStage(step, st.camera, prevStep, st.fadeAlpha, playheadMs - st.scene.startMs, st.scene.typingSchedule);
      placeMarkers(proj, st.camera, {
        cursorStage: st.cursorStage,
        cursorGesture: st.cursorGesture,
        cursorScale: st.cursorScale,
        cursorTiltDeg: st.cursorTiltDeg,
        cursorOpacity: st.cursorOpacity,
      });
      placeTargetGlow(proj, st.camera, st.targetHighlightAlpha);
      positionRegionBoxes(proj, st.camera);

      if (st.showCursor && st.t >= 0.82 && lastRippleScene !== st.sceneIndex) {
        lastRippleScene = st.sceneIndex;
        fireStageRipples(st.targetStage);
      }
    }
    state.animHandle = requestAnimationFrame(tick);
  };
  state.animHandle = requestAnimationFrame(tick);
}

let playbackRevision = 0;
function stopPlayback() {
  playbackRevision++;
  state.playing = false;
  stopVoicePreview();
  el.stage?.classList.remove('is-playing');
  clearTimeout(state.playTimer);
  cancelAnimationFrame(state.animHandle);
  if (el.play) setIconButtonContent(el.play, 'play', tr('btnPlay'), 13);
  if (state.session && !state.cleanPreview) {
    targetEditorCtrl.syncOverlay(currentStep(), activeCamera(), true);
  }
}

el.play?.addEventListener('click', () => {
  if (state.playing) stopPlayback();
  else startPlayback();
});
el.prev?.addEventListener('click', () => goTo(state.index - 1));
el.next?.addEventListener('click', () => goTo(state.index + 1));
el.scrub?.addEventListener('click', (event) => {
  const total = state.session?.steps?.length || 0;
  if (!total) return;
  const rect = el.scrub.getBoundingClientRect();
  const frac = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 0.9999);
  goTo(Math.floor(frac * total));
});

document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === 'k') {
      event.preventDefault();
      cmdPaletteCtrl.toggle();
      return;
    }
    if (key === 'z' && !event.shiftKey) {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      undo();
      return;
    }
    if ((key === 'z' && event.shiftKey) || key === 'y') {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      redo();
      return;
    }
  }
  if (cmdPaletteCtrl.isOpen()) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return;
  if (!state.session) return;
  if (event.key === '?' || (event.key === '/' && event.shiftKey)) {
    event.preventDefault();
    cmdPaletteCtrl.open();
  } else if (event.key === 'ArrowRight' || event.key === 'j' || event.key === 'J') {
    event.preventDefault();
    goTo(state.index + 1);
  } else if (event.key === 'ArrowLeft' || event.key === 'k' || event.key === 'K') {
    event.preventDefault();
    goTo(state.index - 1);
  } else if (event.key >= '1' && event.key <= '5' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const st = HIGHLIGHT_STYLES[Number(event.key) - 1];
    if (st) void applyHighlightStyleQuick(st);
  } else if (event.key === 'o' || event.key === 'O') {
    void insertOverviewKeyframe();
  } else if (event.key === 'd' || event.key === 'D') {
    void duplicateCurrentStep();
  } else if (event.key === ' ') {
    event.preventDefault();
    if (state.playing) stopPlayback();
    else startPlayback();
  } else if (event.key === 'b' || event.key === 'B') {
    beginDraw(state.drawMode);
  } else if (event.key === 't' || event.key === 'T') {
    setTool('hotspot');
  } else if (event.key === 'r' || event.key === 'R') {
    setTool('ann-rect');
  } else if (event.key === 'a' || event.key === 'A') {
    setTool('ann-arrow');
  } else if (event.key === 'n' || event.key === 'N') {
    setTool('ann-badge');
  } else if (event.key === 'h' || event.key === 'H') {
    setTool('ann-highlight');
  } else if (event.key === 'x' || event.key === 'X') {
    setTool('ann-text');
  } else if (event.key === 'v' || event.key === 'V') {
    setTool('select');
  } else if (event.key === 'p' || event.key === 'P') {
    setCleanPreview(!state.cleanPreview);
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    if (annotationsCtrl.deleteSelected()) {
      event.preventDefault();
    } else if (state.selectedRegionIndex >= 0) {
      const step = currentStep();
      const region = step?.regions?.[state.selectedRegionIndex];
      if (region && !region.baked) {
        event.preventDefault();
        const idx = state.selectedRegionIndex;
        state.selectedRegionIndex = -1;
        void dropRegion(idx);
      }
    }
  }
});

/* --------------------------------- export --------------------------------- */

el.exportMotion?.addEventListener('change', async () => {
  if (!state.session) return;
  pushUndo();
  state.session.motion = el.exportMotion.value || 'smooth';
  markDirty();
  await persistSession();
  toast(`Motion curve set to ${state.session.motion}.`);
});

el.exportStageStyle?.addEventListener('change', async () => {
  if (!state.session) return;
  pushUndo();
  state.session.stageStyle = el.exportStageStyle.value === 'bleed' ? 'bleed' : 'framed';
  markDirty();
  syncStageShell();
  await renderStage();
  await persistSession();
  toast(state.session.stageStyle === 'framed' ? 'Stage set to Framed backdrop.' : 'Stage set to Full bleed.');
});

el.exportGuided?.addEventListener('change', () => {
  if (el.exportGuided.checked && el.exportAutoplay) el.exportAutoplay.checked = false;
});
el.exportAutoplay?.addEventListener('change', () => {
  if (el.exportAutoplay.checked && el.exportGuided) el.exportGuided.checked = false;
});

function exportOptions() {
  return {
    mode: 'full',
    lang: state.lang,
    stageStyle: el.exportStageStyle?.value || state.session?.stageStyle || 'framed',
    director: activeDirector(),
    theme: el.exportTheme?.value || 'auto',
    autoplay: Boolean(el.exportAutoplay?.checked),
    guided: Boolean(el.exportGuided?.checked),
    showLabels: el.exportLabels?.checked !== false,
    watermark: el.exportHideFooter?.checked ? false : undefined,
    includeAudio: el.exportAudio?.checked !== false,
    motion: { easing: el.exportMotion?.value || state.session?.motion || 'smooth' },
    frames: {},
  };
}

function frameToDataUrl(img) {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  return canvas.toDataURL('image/webp', 0.86);
}

function createFrameRenderer(sourceFrames, { verify = false } = {}) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return async (step, output = canvas, maxWidth = Infinity, assetKey = step.id) => {
    checkExportCancelled();
    const url = sourceFrames[assetKey];
    if (!url) {
      if (step.frameId) throw new Error(tr('toastExportMissingFrame'));
      return null;
    }
    const img = await loadImage(url);
    checkExportCancelled();
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    ctx.drawImage(img, 0, 0);

    let report = { total: 0, changed: 0, ratio: 0 };
    const regions = (step.regions || []).filter((region) => !region.baked);
    if (regions.length) {
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const before = verify ? new ImageData(new Uint8ClampedArray(pixels.data), canvas.width, canvas.height) : null;
      applyRedactions(pixels, regions, {});
      ctx.putImageData(pixels, 0, 0);
      if (before) report = redactionCoverage(before, pixels, regions);
    }

    if (output !== canvas) {
      const ratio = Math.min(1, maxWidth / canvas.width);
      output.width = Math.max(1, Math.round(canvas.width * ratio));
      output.height = Math.max(1, Math.round(canvas.height * ratio));
      output.getContext('2d').drawImage(canvas, 0, 0, output.width, output.height);
      canvas.width = 1;
      canvas.height = 1;
    }
    return { canvas: output, report };
  };
}

async function buildExportFrames(session, sourceFrames, { verify = true } = {}) {
  session.steps.forEach(checkStepExport);
  const render = createFrameRenderer(sourceFrames, { verify });
  return prepareExportFrames(session, sourceFrames, {
    transformAll: true,
    checkCancelled: checkExportCancelled,
    renderFrame: async (url, regions, { step, role }) => {
      const assetKey = stepFrameAssets(step).find((asset) => asset.role === role && sourceFrames[asset.key] === url)?.key || step.id;
      const frame = await render(step, undefined, Infinity, assetKey);
      return { dataUrl: frame.canvas.toDataURL('image/webp', 0.86), report: frame.report };
    },
    onFrame: async (completed, total) => {
      setProgress(0.55 * completed / total, tr('toastBaking') + ` ${completed}/${total}`);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  });
}

/** Retain only the current and preceding frame for video transitions. */
function createVideoFrameSource(session, sourceFrames, maxWidth, { baked = false } = {}) {
  session.steps.forEach(checkStepExport);
  const render = createFrameRenderer(sourceFrames);
  const frames = {};
  const buffers = [document.createElement('canvas'), document.createElement('canvas')];
  let current = -2;
  return async (index) => {
    if (index === current) return frames;
    for (const key of Object.keys(frames)) {
      const owner = Number(key.split(':')[0]);
      if (owner < index - 1 || owner > index) delete frames[key];
    }
    for (const scene of [index - 1, index]) {
      if (scene < 0 || Object.hasOwn(frames, scene)) continue;
      const step = session.steps[scene];
      const url = sourceFrames[step.id];
      if (baked) {
        frames[scene] = url ? await loadImage(url) : null;
      } else {
        const rendered = await render(step, buffers[scene % 2], maxWidth);
        frames[scene] = rendered?.canvas || null;
      }
      for (const asset of stepFrameAssets(step).slice(1)) {
        const key = asset.key.replace(step.id, String(scene));
        if (!sourceFrames[asset.key]) continue;
        frames[key] = baked ? await loadImage(sourceFrames[asset.key]) :
          (await render(step, document.createElement('canvas'), maxWidth, asset.key))?.canvas || null;
      }
    }
    current = index;
    return frames;
  };
}

async function exportHtml({ mode = 'full' } = {}) {
  if (!state.session) return;
  if (!showProgress(tr('toastBaking'))) return;
  try {
    const session = structuredClone(state.session);
    const options = exportOptions();
    const { frames, stats } = await buildExportFrames(session, { ...state.frames }, { verify: el.exportVerify?.checked !== false });
    setProgress(0.6, tr('toastPackagingHtml'));

    options.mode = mode;
    options.frames = frames;
    const html = exportInteractiveHtml(session, options);
    const size = estimateExportSize(html);
    const name = `${slugify(session.title)}${mode === 'embed' ? '-embed' : ''}.html`;
    const fileSave = await download(name, html, 'text/html');
    if (fileSave?.cancelled) return;

    const rewritten = stats.reduce((sum, s) => sum + (s.report?.changed || 0), 0);
    const covered = stats.reduce((sum, s) => sum + (s.report?.total || 0), 0);
    const pct = covered ? Math.round((rewritten / covered) * 100) : 0;
    setProgress(1, 'Done');
    toast(
      tr('toastExportedHtml', { name, kb: size.kb, frames: stats.length }) +
        (covered ? ` · ${pct}%` : ''),
      'ok',
      5200,
    );
  } catch (error) {
    reportExportError(error, 'Export failed.');
  } finally {
    hideProgress();
  }
}

async function exportGif() {
  if (!state.session) return;
  if (!showProgress(tr('toastRenderingGif'))) return;
  try {
    const session = redactProjectText(state.session);
    const sourceFrames = { ...state.frames };
    const presetKey = el.exportPreset?.value || 'balanced';
    const preset = GIF_PRESETS[presetKey] || GIF_PRESETS.balanced;
    const { stageStyle, showLabels, motion } = exportOptions();
    const director = session.director || activeDirector();
    const targetVp = resolveAspectViewport(director.aspectRatio, session.viewport, preset.width);
    const { width: gifW, height: gifH } = fitFrameSize(targetVp.width, targetVp.height, preset.width);
    const timeline = buildTimeline(session, {
      stageStyle, director, motion,
      fitViewport: videoViewport(gifW, gifH, stageStyle, director),
    });
    if (!timeline.scenes.length) throw new Error('nothing to render');

    const videoFrames = createVideoFrameSource(session, sourceFrames, gifW);

    const canvas = document.createElement('canvas');
    canvas.width = gifW;
    canvas.height = gifH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const totalFrames = Math.min(preset.maxFrames, Math.max(2, Math.round((timeline.totalMs / 1000) * preset.fps)));
    // GIF delays are in centiseconds and must be uniform, otherwise the animation
    // plays at the wrong speed. Round once, then hand the same value to every frame.
    const frameDelayMs = Math.max(20, Math.round(timeline.totalMs / totalFrames));
    const encoder = new GifEncoder(gifW, gifH, { delayMs: frameDelayMs, dither: preset.dither });
    for (let f = 0; f < totalFrames; f += 1) {
      checkExportCancelled();
      const tMs = Math.min((f / totalFrames) * timeline.totalMs, timeline.totalMs - 1);
      const frames = await videoFrames(sceneAtTime(timeline, tMs));
      drawTimelineFrame(ctx, timeline, frames, tMs, gifW, gifH, { showLabels, stageStyle, director });
      const data = ctx.getImageData(0, 0, gifW, gifH);
      encoder.addFrame(data.data, frameDelayMs);
      setProgress((f / totalFrames) * 0.92, `Rendering GIF frame ${f + 1} / ${totalFrames}…`);
      if (f % 3 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }

    setProgress(0.96, 'Writing GIF…');
    const bytes = encoder.finish();
    checkExportCancelled();
    const fileSave = await download(`${slugify(session.title)}.gif`, new Blob([bytes], { type: 'image/gif' }));
    if (fileSave?.cancelled) return;
    setProgress(1, 'Done');
    const seconds = (totalFrames * frameDelayMs) / 1000;
    toast(
      tr('toastExportedGif', {
        preset: presetKey,
        kb: Math.round(bytes.length / 1024),
        frames: totalFrames,
        sec: seconds.toFixed(1),
      }),
      'ok',
      4600,
    );
  } catch (error) {
    reportExportError(error, 'GIF export failed.');
  } finally {
    hideProgress();
  }
}

async function exportMp4() {
  if (!state.session) return;
  if (typeof VideoEncoder === 'undefined') {
    toast('This Chrome build has no WebCodecs. Use the GIF export instead.', 'error', 5200);
    return;
  }
  if (!showProgress(tr('toastEncodingMp4'))) return;
  try {
    const session = redactProjectText(state.session);
    const presetKey = el.exportPreset?.value || 'balanced';
    const bytes = await renderProjectMp4(session, { ...state.frames }, exportOptions(), presetKey);

    checkExportCancelled();
    const fileSave = await download(`${slugify(session.title)}.mp4`, new Blob([bytes], { type: 'video/mp4' }));
    if (fileSave?.cancelled) return;
    setProgress(1, 'Done');
    toast(tr('toastExportedMp4', { preset: presetKey, mb: (bytes.length / (1024 * 1024)).toFixed(1) }), 'ok', 4600);
  } catch (error) {
    reportExportError(error, 'MP4 export failed.');
  } finally {
    hideProgress();
  }
}

function renderProjectMp4(session, frames, options, presetKey, { baked = false, start = 0, span = 1 } = {}) {
  if (!session.steps.length) throw new Error(tr('projectNoSteps'));
  const preset = MP4_PRESETS[presetKey] || MP4_PRESETS.balanced;
  const director = session.director || options.director;
  const targetVp = resolveAspectViewport(director?.aspectRatio, session.viewport, preset.maxWidth);
  const { width, height } = fitFrameSize(targetVp.width, targetVp.height, preset.maxWidth);
  const { stageStyle, motion, showLabels } = options;
  return renderMp4((outW, outH) => buildTimeline(session, {
    stageStyle, director, motion, fitViewport: videoViewport(outW, outH, stageStyle, director),
  }), {
    width, height, stageStyle, director, showLabels,
    includeAudio: options.includeAudio !== false,
    fps: preset.fps,
    bitrate: Math.min(16_000_000, Math.round(width * height * preset.fps * preset.bpp)),
    framesForScene: createVideoFrameSource(session, frames, width, { baked }),
    shouldCancel: () => state.cancelExport,
    onProgress: (p) => setProgress(start + span * p, tr('toastEncodingMp4') + ' ' + Math.round(p * 100) + '%'),
  });
}

async function exportJson() {
  if (!state.session) return;
  const fileSave = await download(`${slugify(state.session.title)}.json`, exportSessionJson(state.session), 'application/json');
  if (fileSave?.cancelled) return;
  toast(tr('toastExportedJson'));
}

async function exportBundle() {
  if (!state.session) return;
  if (!showProgress(tr('toastWorking'))) return;
  try {
    const active = await projects.ensureVersion();
    const session = structuredClone(active);
    const { frames } = await buildExportFrames(session, { ...state.frames }, { verify: false });
    const steps = session.steps.map((step) => ({ ...step, regions: step.regions.map((region) => ({ ...region, baked: true })) }));
    await projects.saveCheckpoint(session);
    checkExportCancelled();
    const json = exportSessionJson({ ...session, steps }, { frames, projectHistory: true });
    const name = `${slugify(redactText(session.title))}.clickdemo.json`;
    const fileSave = await download(name, json, 'application/json');
    if (fileSave?.cancelled) return;
    toast(tr('toastExportedBundle', { name, frames: Object.keys(frames).length }), 'ok', 4600);
  } catch (error) {
    reportExportError(error, 'Bundle export failed.');
  } finally {
    hideProgress();
  }
}

async function copySnippet(kind) {
  if (!state.session) return;
  const slug = slugify(state.session.title);
  const safeTitle = redactText(state.session.title || 'Interactive demo').replace(/"/g, '&quot;');
  const snippet =
    kind === 'copy-embed'
      ? `<iframe src="./${slug}-embed.html" title="${safeTitle}" width="100%" height="520" style="border:0;border-radius:12px" loading="lazy"></iframe>`
      : `![${redactText(state.session.title || 'Product demo')}](./${slug}.gif)`;
  try {
    await navigator.clipboard.writeText(snippet);
    toast(kind === 'copy-embed' ? tr('toastCopiedEmbed') : tr('toastCopiedMd'));
  } catch {
    toast(`Snippet: ${snippet}`, 'ok', 6000);
  }
}

el.exportHtml?.addEventListener('click', () => exportHtml({ mode: 'full' }));

function positionExportMenu() {
  if (!el.exportMenu || el.exportMenu.hidden) return;
  const trigger = el.exportMore.getBoundingClientRect();
  const width = el.exportMenu.offsetWidth;
  const height = el.exportMenu.offsetHeight;
  el.exportMenu.style.left = `${clamp(trigger.right - width, 16, Math.max(16, window.innerWidth - width - 16))}px`;
  el.exportMenu.style.top = `${clamp(trigger.bottom + 8, 16, Math.max(16, window.innerHeight - height - 16))}px`;
}
window.addEventListener('resize', positionExportMenu);

el.exportMore?.addEventListener('click', (event) => {
  event.stopPropagation();
  const open = el.exportMenu.hidden;
  el.exportMenu.hidden = !open;
  el.exportMore.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) positionExportMenu();
});

document.addEventListener('click', (event) => {
  if (!el.exportMenu || el.exportMenu.hidden) return;
  if (event.target.closest('.menu-wrap')) return;
  el.exportMenu.hidden = true;
  el.exportMore.setAttribute('aria-expanded', 'false');
});

async function buildAnnotatedBlogCanvases(session, frames, { crop = state.blogCropMode, keepCanvases = true } = {}) {
  frames ??= (await buildExportFrames(session, { ...state.frames }, { verify: false })).frames;
  const steps = session.steps || [];
  const canvases = [];
  const dataUrls = {};
  for (let i = 0; i < steps.length; i += 1) {
    checkExportCancelled();
    const step = steps[i];
    const url = frames[step.id];
    if (!url) {
      if (keepCanvases) canvases.push(null);
      continue;
    }
    const img = await loadImage(url);
    const canvas = renderAnnotatedFrameCanvas(img, step, {
      showHotspot: true,
      cropMode: crop || 'full',
      director: session.director || activeDirector(),
      stepNumber: i + 1,
    });
    if (keepCanvases) canvases.push(canvas);
    dataUrls[step.id] = canvas.toDataURL('image/webp', 0.88);
  }
  return { canvases, dataUrls };
}

async function buildMarkdownEntries(session, frames, crop) {
  const { dataUrls } = await buildAnnotatedBlogCanvases(session, frames, { crop, keepCanvases: false });
  const pkg = buildMarkdownBlogPackage(session, { frames: dataUrls, lang: state.lang, assetPrefix: './assets/' });
  return [
    { name: pkg.filename, data: pkg.markdown },
    ...pkg.assets.map(({ filename, stepId }) => ({ name: 'assets/' + filename, data: dataUrlToBytes(dataUrls[stepId]) })),
  ];
}

async function saveZip(name, entries) {
  checkExportCancelled();
  const file = new Blob(zipParts(entries), { type: 'application/zip' });
  const result = await download(name, file);
  if (result?.ok === false && !result.cancelled) throw new Error(result.message || result.reason || tr('presetError'));
  if (!result?.cancelled) toast(tr('batchComplete', { name }), 'ok', 4600);
}

async function exportBatch(formats) {
  if (!state.session || !showProgress(tr('toastBaking'))) return;
  try {
    const session = redactProjectText(state.session);
    if (!session.steps.length) throw new Error(tr('projectNoSteps'));
    const options = exportOptions();
    if (session.director) options.director = session.director;
    const preset = el.exportPreset?.value;
    const crop = state.blogCropMode;
    const name = slugify(session.title);
    const { frames } = await buildExportFrames(session, { ...state.frames }, { verify: el.exportVerify?.checked !== false });
    const entries = [];
    if (formats.includes('html')) entries.push({
      name: name + '.html', data: exportInteractiveHtml(session, { ...options, frames }),
    });
    setProgress(0.22, tr('batchPackaging'));
    if (formats.includes('markdown')) entries.push(...await buildMarkdownEntries(session, frames, crop));
    if (formats.includes('mp4')) entries.push({
      name: name + '.mp4',
      data: await renderProjectMp4(session, frames, options, preset, { baked: true, start: 0.35, span: 0.6 }),
    });
    checkExportCancelled();
    setProgress(0.96, tr('batchPackaging'));
    await saveZip(name + '.zip', entries);
  } catch (error) {
    reportExportError(error, tr('presetError'));
  } finally {
    hideProgress();
  }
}

async function exportMarkdownBundle() {
  if (!state.session) return;
  if (!showProgress(tr('toastBaking'))) return;
  try {
    const session = structuredClone(state.session);
    if (getPlatformAdapter().kind !== 'desktop') {
      await saveZip(slugify(redactText(session.title)) + '-markdown.zip', await buildMarkdownEntries(session));
      return;
    }
    const { dataUrls } = await buildAnnotatedBlogCanvases(session);
    checkExportCancelled();
    const pkg = buildMarkdownBlogPackage(session, {
      frames: dataUrls,
      lang: state.lang,
      assetPrefix: './assets/',
    });
    const assets = pkg.assets
      .map((item) => {
        const url = dataUrls[item.stepId] || '';
        const comma = url.indexOf(',');
        const base64 = comma >= 0 ? url.slice(comma + 1) : '';
        return { filename: item.filename, base64 };
      })
      .filter((a) => a.base64);

    const res = await api.send('EXPORT_MARKDOWN_BUNDLE', {
      slug: pkg.slug,
      markdown: pkg.markdown,
      assets,
    });
    if (res?.cancelled) return;
    if (!res?.ok) throw new Error(res?.message || res?.reason || 'export failed');

    if (res.markdownPath) {
      toast(tr('toastExportedBlogMd', { assets: res.assetCount ?? assets.length, path: res.dir || res.markdownPath }), 'ok', 5200);
    } else {
      toast(tr('toastExportedBlogMdSingle', { name: pkg.filename }), 'ok', 4200);
    }
  } catch (error) {
    reportExportError(error, 'Markdown export failed.');
  } finally {
    hideProgress();
  }
}

async function copyRichBlogArticle() {
  if (!state.session) return;
  if (!showProgress(tr('toastBaking'))) return;
  try {
    const session = structuredClone(state.session);
    const { canvases } = await buildAnnotatedBlogCanvases(session);
    checkExportCancelled();
    const pngDataUrls = {};
    session.steps.forEach((step, idx) => {
      if (canvases[idx]) pngDataUrls[step.id] = canvases[idx].toDataURL('image/png');
    });
    const html = buildRichBlogHtml(session, pngDataUrls, {
      lang: state.lang,
      hideFooter: Boolean(el.exportHideFooter?.checked),
    });
    const pkg = buildMarkdownBlogPackage(session, {
      frames: pngDataUrls,
      lang: state.lang,
    });

    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([pkg.markdown], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      toast(tr('toastCopiedBlogRich'), 'ok', 4800);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(pkg.markdown);
      toast(tr('toastCopiedBlogMdFallback'), 'ok', 4200);
    } else {
      throw new Error('Clipboard API unavailable');
    }
  } catch (error) {
    reportExportError(error, 'Copy failed.');
  } finally {
    hideProgress();
  }
}

async function exportLongGuidePng() {
  if (!state.session) return;
  if (!showProgress(tr('toastBaking'))) return;
  try {
    const session = structuredClone(state.session);
    const { canvases } = await buildAnnotatedBlogCanvases(session);
    checkExportCancelled();
    const guideCanvas = renderLongGuideCanvas(session, canvases, {
      lang: state.lang,
      theme: resolveEffectiveTheme(state.theme),
      hideFooter: Boolean(el.exportHideFooter?.checked),
    });
    const blob = await new Promise((resolve) => guideCanvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG encoding failed');
    checkExportCancelled();
    const name = `${slugify(session.title)}-guide.png`;
    const saved = await download(name, blob, 'image/png');
    if (saved?.cancelled) return;
    toast(tr('toastExportedLongGuide', { name, kb: Math.round(blob.size / 1024) }), 'ok', 5000);
  } catch (error) {
    reportExportError(error, 'Long PNG export failed.');
  } finally {
    hideProgress();
  }
}

const annotationsCtrl = createAnnotationController({
  stage: el.stage,
  previewSvg: el.annPreviewSvg,
  selectionLayer: el.annSelectionLayer,
  inlineEditor: el.annInlineEditor,
  inlineInput: el.annInlineInput,
  colorBar: el.annColors,
  listEl: el.annList,
  countEl: el.annCount,
  clearBtn: el.clearAnnBtn,
  getSession: () => state.session,
  setSession: (next) => {
    state.session = next;
    markDirty();
  },
  getCurrentStep: currentStep,
  getTool: () => state.tool,
  getActiveCamera: activeCamera,
  stagePointFromEvent,
  stageToImage,
  pushUndo,
  persistSession,
  renderStage,
  renderTimeline,
  tr,
  toast,
});

const targetEditorCtrl = createTargetEditorController({
  stage: el.stage,
  editorEl: el.targetEditor,
  pinEl: el.targetPin,
  drawPreviewEl: el.drawPreview,
  getSession: () => state.session,
  setSession: (next) => {
    state.session = next;
    markDirty();
  },
  getCurrentStep: currentStep,
  getTool: () => state.tool,
  getActiveCamera: activeCamera,
  stagePointFromEvent,
  stageToImage,
  pushUndo,
  persistSession,
  renderStage,
  tr,
  toast,
});

const blogViewCtrl = createBlogViewController({
  container: el.blogView,
  getSession: () => state.session,
  setSession: (next) => {
    state.session = next;
    markDirty();
  },
  getLang: () => state.lang,
  getDirector: () => activeDirector(),
  getCropMode: () => state.blogCropMode,
  setCropMode: (mode) => {
    state.blogCropMode = ['full', 'focus', 'loupe'].includes(mode) ? mode : 'full';
  },
  getRedactedCanvasFor: async (step) => {
    const cached = await redactedCanvasFor(step);
    return cached || (await imageForStep(step));
  },
  checkStepExport,
  pushUndo,
  persistSession,
  scheduleAutosave,
  renderEditor,
  renderTimeline,
  renderInspector,
  jumpToDemoStep: (idx) => {
    setViewMode('demo');
    goTo(idx).catch(() => {});
  },
  onExportMarkdownBundle: exportMarkdownBundle,
  onCopyRichArticle: copyRichBlogArticle,
  onExportLongGuide: exportLongGuidePng,
  tr,
  toast,
});

function syncPresetExportControls(preset) {
  el.exportMotion.value = preset.motion;
  el.exportStageStyle.value = preset.stageStyle;
  el.exportPreset.value = preset.quality;
  el.exportTheme.value = preset.theme;
  el.exportLabels.checked = preset.showLabels;
  el.exportAutoplay.checked = preset.autoplay;
  if (el.exportGuided) el.exportGuided.checked = preset.guided === true;
  el.exportHideFooter.checked = preset.hideFooter;
  el.exportVerify.checked = preset.verify;
  if (el.exportAudio) el.exportAudio.checked = preset.includeAudio !== false;
  state.blogCropMode = preset.crop;
}

async function applyStudioPreset(preset, { workflow = false } = {}) {
  if (!state.session) return;
  pushUndo();
  state.session = workflow ? applyWorkflowPreset(state.session, preset.id) : applyExportPreset(state.session, preset);
  syncPresetExportControls(preset);
  markDirty();
  syncStageShell();
  directorModalCtrl?.sync();
  renderTimeline();
  renderInspector();
  await renderStage();
  if (state.viewMode === 'blog') await blogViewCtrl.render();
  if (!(await persistSession())) throw new Error(tr('projectUnsaved'));
}

const onboardingCtrl = createOnboardingController({
  api, tr, toast, hasProject: () => Boolean(state.session),
  applyPreset: (preset) => applyStudioPreset(preset, { workflow: true }),
  startRecording: () => startStudioRecording(),
  loadSample: () => createSampleDemo(),
});

const deliverables = createDeliverablesController({
  api, tr, toast, download, runBatch: exportBatch,
  readExportSettings: () => ({
    ...exportOptions(),
    motion: el.exportMotion?.value,
    quality: el.exportPreset?.value,
    hideFooter: el.exportHideFooter?.checked,
    verify: el.exportVerify?.checked,
    crop: state.blogCropMode,
  }),
  applyPreset: applyStudioPreset,
});

el.exportMenu?.addEventListener('click', (event) => {
  const target = event.target.closest('[data-export]');
  if (!target) return;
  el.exportMenu.hidden = true;
  el.exportMore.setAttribute('aria-expanded', 'false');
  const kind = target.dataset.export;
  if (kind === 'batch') deliverables.showBatch();
  else if (kind === 'presets') void deliverables.showPresets();
  else if (kind === 'blog-md') exportMarkdownBundle();
  else if (kind === 'blog-copy') copyRichBlogArticle();
  else if (kind === 'blog-png') exportLongGuidePng();
  else if (kind === 'html-embed') exportHtml({ mode: 'embed' });
  else if (kind === 'gif') exportGif();
  else if (kind === 'mp4') exportMp4();
  else if (kind === 'bundle') exportBundle();
  else if (kind === 'json') exportJson();
  else if (kind === 'copy-embed' || kind === 'copy-md') copySnippet(kind);
});

el.progressCancel?.addEventListener('click', () => {
  state.cancelExport = true;
  el.progressCancel.disabled = true;
  el.progressLabel.textContent = tr('exportCancelling');
});

/* ------------------------------ AI Director UI ----------------------------- */

const directorModalCtrl = createDirectorModalController({
  el,
  getSession: () => state.session,
  setSession: (next) => {
    state.session = next;
    markDirty();
  },
  getLang: () => state.lang,
  activeDirector,
  pushUndo,
  persistSession,
  syncStageShell,
  renderEditor,
  renderTimeline,
  renderInspector,
  renderStage,
  updateTransport,
  tr,
  toast,
});

/* ------------------------------ sample generator --------------------------- */

function paintSampleFrame(title, subtitle, highlightBox, showModal = false) {
  const W = 1280;
  const H = 800;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const c = cv.getContext('2d');

  // Crisp light SaaS dashboard backdrop
  c.fillStyle = '#f8fafc';
  c.fillRect(0, 0, W, H);
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, W, 64);
  c.fillStyle = '#e2e8f0';
  c.fillRect(0, 64, W, 1);

  c.fillStyle = '#0f172a';
  c.font = '700 20px ui-sans-serif, system-ui, sans-serif';
  c.fillText('Acme Cloud', 36, 39);
  c.fillStyle = '#64748b';
  c.font = '500 14px ui-sans-serif, system-ui, sans-serif';
  c.fillText('Dashboard     Billing     Team     API Keys', 200, 38);

  // Card
  c.fillStyle = '#ffffff';
  c.strokeStyle = '#e2e8f0';
  c.lineWidth = 1.5;
  c.fillRect(220, 118, 840, 560);
  c.strokeRect(220, 118, 840, 560);

  c.fillStyle = '#0f172a';
  c.font = '700 26px ui-sans-serif, system-ui, sans-serif';
  c.fillText(title, 268, 178);
  c.fillStyle = '#64748b';
  c.font = '400 15px ui-sans-serif, system-ui, sans-serif';
  c.fillText(subtitle, 268, 208);

  // Field 1: Email
  c.fillStyle = '#475569';
  c.font = '600 13px ui-sans-serif, system-ui, sans-serif';
  c.fillText('Teammate email', 268, 272);
  c.fillStyle = '#f8fafc';
  c.strokeStyle = '#cbd5e1';
  c.fillRect(268, 286, 744, 46);
  c.strokeRect(268, 286, 744, 46);
  c.fillStyle = '#0f172a';
  c.font = '500 16px ui-sans-serif, system-ui, sans-serif';
  c.fillText('alice@acme.dev', 286, 315);

  // Field 2: API Key
  c.fillStyle = '#475569';
  c.font = '600 13px ui-sans-serif, system-ui, sans-serif';
  c.fillText('Production webhook secret', 268, 376);
  c.fillStyle = '#f8fafc';
  c.fillRect(268, 390, 744, 46);
  c.strokeRect(268, 390, 744, 46);
  c.fillStyle = '#0f172a';
  c.font = '500 15px ui-monospace, monospace';
  c.fillText('sk_live_sample_redacted_demo_key_9988', 286, 419);

  // Primary CTA button
  c.fillStyle = showModal ? '#10b981' : '#0ea5e9';
  c.fillRect(268, 486, 210, 48);
  c.fillStyle = '#ffffff';
  c.font = '700 15px ui-sans-serif, system-ui, sans-serif';
  c.fillText(showModal ? 'Invite sent ✓' : 'Send workspace invite', 292, 516);

  if (highlightBox) {
    c.strokeStyle = '#0ea5e9';
    c.lineWidth = 2.5;
    c.strokeRect(highlightBox.x, highlightBox.y, highlightBox.w, highlightBox.h);
  }

  return cv.toDataURL('image/webp', 0.86);
}

async function createSampleDemo() {
  const f1 = paintSampleFrame('Workspace Billing', 'Invite a teammate and configure webhook credentials.', { x: 268, y: 286, w: 744, h: 46 });
  const f2 = paintSampleFrame('Workspace Billing', 'Auto-redaction protects secrets at the pixel level.', { x: 268, y: 390, w: 744, h: 46 });
  const f3 = paintSampleFrame('Invite Sent', 'Your teammate now has Billing Admin access.', null, true);

  const isZh = state.lang === 'zh';
  const sampleBundle = {
    format: 'clickdemo-bundle',
    version: 1,
    session: {
      title: isZh ? 'Acme 计费面板 — 交互演示示例' : 'Acme Billing — Interactive Sample',
      siteUrl: 'https://app.acme.dev/settings/billing',
      motion: 'smooth',
      stageStyle: 'framed',
      director: {
        backdrop: { preset: 'aurora', padding: 24, radius: 14, shadow: true, windowChrome: true, windowTitle: 'app.acme.dev/settings/billing' },
        spotlight: { enabled: true, dimOpacity: 0.30 },
        highlight: { style: 'halo', color: '#3b82f6', strokeWidth: 2, radius: 10, padding: 4, pulse: true },
        callout: { style: 'floating' },
        intro: { enabled: false },
        outro: { enabled: false },
      },
      viewport: { width: 1280, height: 800 },
      steps: [
        {
          kind: 'input',
          label: isZh ? '输入成员邮箱' : 'Fill in teammate email',
          calloutTitle: isZh ? '隐私像素级自动打码' : 'Pixel-level PII redaction',
          calloutBody: isZh
            ? '邮箱与密钥在本地直接覆写像素，零上传零泄漏。'
            : 'Emails and keys are destructively blurred locally — zero leaks.',
          note: isZh
            ? '箭头滑入 → 切换工字光标悬浮 → 平滑推进放大 → 激活点击，邮箱已像素级模糊。'
            : 'Arrow glides in → switches to I-beam hover → zooms in smoothly → activates caret.',
          x: 420,
          y: 309,
          rect: { left: 268, top: 286, width: 744, height: 46 },
          viewport: { width: 1280, height: 800 },
          scale: 1.5,
          regions: [
            { x: 268 / 1280, y: 286 / 800, w: 744 / 1280, h: 46 / 800, mode: 'blur', source: 'manual' },
            { x: 268 / 1280, y: 390 / 800, w: 744 / 1280, h: 46 / 800, mode: 'pixelate', source: 'manual' },
          ],
          piiTypes: ['email', 'api_key'],
        },
        {
          kind: 'input',
          label: isZh ? '核对生产环境密钥' : 'Verify production webhook key',
          note: isZh
            ? '每步完成操作后平滑拉回 1.0× 全景，再切到下一步聚焦。'
            : 'Smoothly pulls back to 1.0× overview before transitioning to the next focus.',
          x: 520,
          y: 413,
          rect: { left: 268, top: 390, width: 744, height: 46 },
          viewport: { width: 1280, height: 800 },
          scale: 1.55,
          regions: [
            { x: 268 / 1280, y: 286 / 800, w: 744 / 1280, h: 46 / 800, mode: 'blur', source: 'manual' },
            { x: 268 / 1280, y: 390 / 800, w: 744 / 1280, h: 46 / 800, mode: 'solid', source: 'manual' },
          ],
          piiTypes: ['email', 'api_key'],
        },
        {
          kind: 'submit',
          label: isZh ? '发送工作区邀请' : 'Send workspace invite',
          note: isZh
            ? '箭头 → 悬浮小手 → 推进放大 → 按下点击手势 + 双层涟漪 + 高亮边框。'
            : 'Arrow → open hover hand → push-in zoom → pressed click hand + double ripple.',
          x: 373,
          y: 510,
          rect: { left: 268, top: 486, width: 210, height: 48 },
          viewport: { width: 1280, height: 800 },
          scale: 1.85,
          regions: [
            { x: 268 / 1280, y: 286 / 800, w: 744 / 1280, h: 46 / 800, mode: 'blur', source: 'manual' },
            { x: 268 / 1280, y: 390 / 800, w: 744 / 1280, h: 46 / 800, mode: 'pixelate', source: 'manual' },
          ],
          piiTypes: ['email', 'api_key'],
        },
        {
          kind: 'result',
          label: isZh ? '邀请已发送' : 'Invite sent',
          note: isZh ? '最终结果页以 1.0× 全景展示，无多余鼠标与框选。' : 'Final result pulls cleanly back to 1.0× overview.',
          x: 640,
          y: 400,
          viewport: { width: 1280, height: 800 },
          zoomEnabled: false,
          scale: 1,
          regions: [
            { x: 268 / 1280, y: 286 / 800, w: 744 / 1280, h: 46 / 800, mode: 'blur', source: 'manual' },
            { x: 268 / 1280, y: 390 / 800, w: 744 / 1280, h: 46 / 800, mode: 'pixelate', source: 'manual' },
          ],
          piiTypes: ['email', 'api_key'],
        },
      ],
    },
    frames: { f0: f1, f1: f2, f2: f2, f3: f3 },
  };

  const res = await api.send('IMPORT_BUNDLE', { bundle: sampleBundle });
  if (!res.ok) {
    toast('Could not create sample demo.', 'error');
    return;
  }
  await loadSessionList();
  await selectSession(res.session.id);
  toast(tr('toastSampleLoaded'));
}

el.loadSample?.addEventListener('click', () => createSampleDemo());

/* ------------------------------ other actions ------------------------------ */

el.refresh?.addEventListener('click', loadSessionList);

async function startStudioRecording(options = {}) {
  if (state.projectBusy) return;
  if (state.session && (!(await persistSession()) || state.dirty)) return;
  const res = await getPlatformAdapter().startNewRecording({ mode: state.recordMode || 'window', ...options });
  if (res?.status === 'needs_gesture') {
    $('handoff-summary').textContent = tr('recordingHandoff_' + (res.intent?.kind || 'new'));
    $('recording-handoff').showModal();
    return res;
  }
  if (!res?.ok) {
    const duration = res?.status === 'needs_gesture' ? 5600 : 5200;
    const kind = res?.status === 'unsupported' ? 'error' : 'ok';
    toast(res?.message || 'Could not start recording.', kind, duration);
    return;
  }
  if (res.message) toast(res.message);
  return res;
}

el.newDemo?.addEventListener('click', () => startStudioRecording());

$('handoff-ready')?.addEventListener('click', () => $('recording-handoff').close());
$('handoff-cancel')?.addEventListener('click', async () => {
  const res = await api.send('CANCEL_QUEUED_RECORDING');
  if (res?.ok) $('recording-handoff').close();
  else toast(res?.message || tr('projectError'), 'error');
});

el.recordModeSelect?.addEventListener('change', async () => {
  const next = ['window', 'region', 'display'].includes(el.recordModeSelect.value)
    ? el.recordModeSelect.value
    : 'window';
  state.recordMode = next;
  await api.send('SET_SETTINGS', { patch: { recordMode: next } });
});

el.deleteBtn?.addEventListener('click', async () => {
  if (!state.session) return;
  const ok = window.confirm(`Delete “${state.session.title}” and its ${state.session.steps.length} frame(s)? This cannot be undone.`);
  if (!ok) return;
  await saveQueue;
  const res = await api.send('DELETE_SESSION', { id: state.session.id });
  if (!res.ok) {
    toast('Delete failed.', 'error');
    return;
  }
  state.session = null;
  state.frames = {};
  state.images.clear();
  state.redactedCache.clear();
  state.undoStack = [];
  state.redoStack = [];
  syncHistoryButtons();
  await loadSessionList();
  if (!state.sessions.length) showEmpty();
  toast(tr('toastDeleted'));
});

el.importBtn?.addEventListener('click', () => el.importInput?.click());

const projects = createProjectController({
  api,
  getCurrent: () => state.session,
  async ensureSaved({ versioned = false } = {}) {
    if (state.session && versioned && !state.session.revisionId && !state.dirty) markDirty();
    if (!(await persistSession()) || state.dirty) throw new Error(tr('projectUnsaved'));
    return state.session;
  },
  async onChanged(id) {
    await loadSessionList();
    await selectSession(id);
  },
  tr,
  toast,
  formatDate,
  isDesktop: () => getPlatformAdapter().kind === 'desktop',
});

library = createLibraryController({
  api, tr, toast, getRows: () => state.sessions, getCurrent: () => state.session,
  selectProject: selectSession, reload: loadSessionList,
  ensureSaved: () => projects.ensureVersion(), perform: withProjectOperation,
  isBusy: () => state.projectBusy || !el.progress.hidden,
  platformKind: () => getPlatformAdapter().kind,
  saveFile: download, showProgress, setProgress, hideProgress, checkCancelled: checkExportCancelled,
  async prepareBackup(session, index) {
    session.steps.forEach(checkStepExport);
    const res = await api.send(getPlatformAdapter().kind === 'desktop' ? 'GET_PROJECT_FRAMES' : 'GET_SESSION_FRAMES', { id: session.id });
    if (!res?.ok) throw new Error(res?.message || tr('projectError'));
    const render = createFrameRenderer(res.frames, { verify: true });
    return createProjectBackup(session, res.frames, { index, transformAll: true,
      checkCancelled: checkExportCancelled,
      renderFrame: async (_url, _regions, { step }) => {
        const result = await render(step);
        return { dataUrl: result.canvas.toDataURL('image/webp', 0.86), report: result.report };
      },
    });
  },
});

const recordingActions = createRecordingActions({
  api, tr, toast, getSession: () => state.session, getStep: currentStep,
  isBusy: () => state.projectBusy,
  ensureVersion: () => projects.ensureVersion(), saveCheckpoint: (session) => projects.saveCheckpoint(session),
  startRecording: startStudioRecording,
  isDesktop: () => getPlatformAdapter().kind === 'desktop',
  canRecord: () => Boolean(getPlatformAdapter().capabilities?.canRecordDesktop || getPlatformAdapter().capabilities?.canRecordBrowserTab),
  async selectTarget(id, stepId) {
    await selectSession(id);
    if (state.session?.id !== id) throw new Error(tr('projectChanged'));
    if (stepId) {
      const index = state.session.steps.findIndex((step) => step.id === stepId);
      if (index < 0) throw new Error(tr('projectChanged'));
      setViewMode('demo');
      setInspectorTab('step');
      await goTo(index);
    }
  },
  async replaceCapture(target, sourceStep, frame) {
    return withProjectOperation(async () => {
      if (!matchesProjectBase(state.session, { ...target.base, exact: true })) throw new Error(tr('projectChanged'));
      await commitCaptureReplacement(target.stepId, frame, { width: sourceStep.viewport.width, height: sourceStep.viewport.height, sourceStep });
    });
  },
});

el.importInput?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    await projects.previewImport(JSON.parse(await file.text()));
  } catch (error) {
    toast(`${tr('projectError')} ${error.message}`, 'error', 5000);
  } finally {
    event.target.value = '';
  }
});

// Auto-refresh the demo list when a recording finishes in the host runtime.
getPlatformAdapter().subscribeRecordingComplete((sessionId, meta = {}) => {
  if (meta.warning) toast(meta.warning, 'error', 8000);
  if (meta?.discarded) {
    toast(tr('toastRecordingEmpty'), 'ok', 4200);
    return;
  }
  loadSessionList().then(async () => {
    if (sessionId) {
      await selectSession(sessionId);
      if (state.session?.retakeTarget && !state.session.retakeTarget.applied) await recordingActions.showRetake(sessionId);
      if (Number(meta?.stepCount) > 0) {
        const n = Number(meta.stepCount);
        toast(meta.initialStepCount > 0 ? tr('recordingAdded', { n: meta.newStepCount }) : tr('toastRecordingComplete', { n, s: pluralS(n) }), 'ok', 4600);
      }
    }
  }).catch(() => {});
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (!state.dirty) loadSessionList().catch(() => {});
    if (state.session && state.images.size === 0) renderStage().catch(() => {});
  }
});

/* ------------------------- desktop workspace modal ------------------------- */

createDesktopSettingsModalController({ el, api, tr, toast, beforeInstall: async () => (await persistSession()) && !state.dirty });

window.addEventListener('beforeunload', (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = '';
});

/* --------------------------------- startup -------------------------------- */

async function boot() {
  const adapter = getPlatformAdapter();
  if (adapter.capabilities?.canRecordDesktop) {
    if (el.newDemo) {
      el.newDemo.classList.add('record-btn');
      el.newDemo.setAttribute('data-i18n', 'btnRecordDesktop');
    }
    if (el.recordModeSelect) el.recordModeSelect.hidden = false;
    if (el.welcomeExtension) el.welcomeExtension.hidden = true;
    if (el.welcomeDesktop) el.welcomeDesktop.hidden = false;
    document.querySelectorAll('[data-record-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.getAttribute('data-record-mode') || 'window';
        state.recordMode = mode;
        if (el.recordModeSelect) el.recordModeSelect.value = mode;
        api.send('SET_SETTINGS', { patch: { recordMode: mode } }).catch(() => {});
        const res = await startStudioRecording({ mode });
        if (!res?.ok && res?.message) toast(res.message, 'error', 4200);
      });
    });
  }
  if (adapter.capabilities?.hasLocalWorkspace) {
    if (el.desktopSettingsBtn) el.desktopSettingsBtn.hidden = false;
    if (el.welcomeNote) el.welcomeNote.setAttribute('data-i18n', 'welcomeNoteDesktop');
  }
  adapter.subscribeDesktopEvents?.({
    onRecordingError(payload) {
      toast(payload?.message || tr('saveFailed'), 'error', 8000);
    },
    onWindowHidden() {
      if (state.playing) stopPlayback();
      state.images.clear();
      state.redactedCache.clear();
    },
    async onWorkspaceChanged() {
      selectionRevision += 1;
      clearTimeout(autosaveTimer);
      setSavePill(null);
      state.session = null;
      state.frames = {};
      state.images.clear();
      state.redactedCache.clear();
      state.undoStack = [];
      state.redoStack = [];
      state.dirty = false;
      syncHistoryButtons();
      await loadSessionList();
      toast(tr('toastWorkspaceChanged'));
    },
    onHotkeyToggle() {
      toast(tr('toastHotkeyReady'));
    },
    async onStepOcrUpdated(payload) {
      if (!payload?.sessionId || state.session?.id !== payload.sessionId) return;
      const [sessRes, framesRes] = await Promise.all([
        api.send('GET_SESSION', { id: payload.sessionId }),
        api.send('GET_SESSION_FRAMES', { id: payload.sessionId }),
      ]);
      if (sessRes?.ok && framesRes?.ok && state.session?.id === payload.sessionId) {
        const remote = sessRes.session?.steps.find((step) => step.id === payload.stepId);
        if (!remote || !['done', 'failed'].includes(remote.ocrStatus)) return;
        if ((state.savedProject?.revisionId || null) === (sessRes.session.revisionId || null)) {
          state.savedProject = sessRes.session;
          state.session.updatedAt = sessRes.session.updatedAt;
        }
        for (const snapshot of [{ session: state.session, frames: state.frames }, ...state.undoStack, ...state.redoStack]) {
          const step = snapshot.session.steps.find((item) => item.id === remote.id && item.ocrStatus === 'pending');
          if (!step) continue;
          const previousRegions = new Set(step.regions.map((region) => JSON.stringify(region)));
          step.regions.push(...remote.regions.filter((region) => region.baked && !previousRegions.has(JSON.stringify(region))));
          step.piiTypes = [...new Set([...step.piiTypes, ...remote.piiTypes])];
          const shouldAdoptTarget = remote.nRect
            && (!step.nRect || (step.desktop?.targetSource === 'contour' && remote.desktop?.targetSource === 'ocr'));
          if (shouldAdoptTarget) {
            step.nRect = remote.nRect;
            step.rect = remote.rect;
            step.zoomEnabled = remote.zoomEnabled;
            step.scale = remote.scale;
          }
          if (remote.desktop) {
            step.desktop = { ...(step.desktop || {}), ...remote.desktop };
          }
          if (remote.label && (!step.label || step.label === 'Click' || step.label.startsWith('Click in ')
            || step.label === 'Right-click' || step.label.startsWith('Right-click in '))) {
            step.label = remote.label;
          }
          snapshot.frames[step.id] = framesRes.frames[step.id];
          step.ocrStatus = remote.ocrStatus;
        }
        state.images.delete(remote.id);
        state.redactedCache.delete(remote.id);
        renderTimeline();
        renderInspector();
        recordingActions.refreshIfOpen();
        if (state.viewMode === 'blog') {
          await blogViewCtrl.render();
        } else {
          await renderStage();
        }
        if (Number(payload.regionCount) > 0) {
          toast(tr('toastOcrUpdated', { n: Number(payload.regionCount) }), 'ok', 3600);
        }
      }
    },
  });

  applyStudioLang(state.lang);
  applyStudioTheme(state.theme);
  const params = new URLSearchParams(location.search);
  if (params.get('welcome') === '1') el.welcome.hidden = false;

  const ping = await api.send('PING');
  if (!ping.ok) {
    toast(tr('popupHintWorkerDown'), 'error', 5000);
  } else {
    if (ping.recovery?.recoveredProjects?.length || ping.recovery?.interruptedProjects?.length) {
      toast(tr('recordingRecovered'), 'ok', 6500);
    }
    if (ping.recovery?.warnings?.length) toast(ping.recovery.warnings.join(' · '), 'error', 8000);
    const settingsRes = await api.send('GET_SETTINGS');
    await onboardingCtrl.initialize(settingsRes?.settings || {});
    if (settingsRes?.ok && settingsRes.settings?.lang) {
      applyStudioLang(settingsRes.settings.lang);
    }
    if (settingsRes?.ok && settingsRes.settings?.theme) {
      applyStudioTheme(settingsRes.settings.theme);
    }
    if (settingsRes?.ok && ['window', 'region', 'display'].includes(settingsRes.settings?.recordMode)) {
      state.recordMode = settingsRes.settings.recordMode;
      if (el.recordModeSelect) el.recordModeSelect.value = state.recordMode;
    }
    if (Array.isArray(ping.shortcutWarnings) && ping.shortcutWarnings.length) {
      toast(tr('toastShortcutConflict', {
        list: formatShortcutWarnings(ping.shortcutWarnings, tr('shortcutConflictFallback')),
      }), 'error', 6500);
    }
  }

  await loadSessionList();
  updateTransport();
  if (typeof ResizeObserver === 'function' && el.stageCanvasArea) {
    const ro = new ResizeObserver(() => {
      if (state.session && state.viewMode === 'demo' && !state.playing) {
        void renderStage();
      }
    });
    ro.observe(el.stageCanvasArea);
  }
}

boot().catch((error) => {
  toast(`Studio failed to start: ${error?.message || error}`, 'error', 8000);
});
