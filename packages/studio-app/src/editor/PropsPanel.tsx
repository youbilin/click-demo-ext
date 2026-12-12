import { useEffect, useState } from 'react';
import { studio, useStore } from '../state';
import { editorTimeline, normalizeDirector, resolveAspectViewport, sceneLabel } from '../core';
import { deleteVisualScene, reorderVisualScene } from '../../../core/editor-operations.js';
import { Field, Segmented } from '../components/ui';
import { Icon } from '../components/Icon';
import { SceneEditor } from './SceneEditor';

const FALLBACK_STYLES = [
  { id: 'obsidian-glass', name: '暗曜玻璃', source: 'builtin', grounds: { primary: { bg: '#090D16', accent: '#69D8EF' }, contrast: { bg: '#EEF3FA' } } },
  { id: 'apple-ceramic', name: '白瓷发布', source: 'builtin', grounds: { primary: { bg: '#F5F5F7', accent: '#0066CC' }, contrast: { bg: '#111216' } } },
  { id: 'editorial-paper', name: '社论纸感', source: 'builtin', grounds: { primary: { bg: '#F4F0E6', accent: '#1E5649' }, contrast: { bg: '#1B2A25' } } },
  { id: 'cyber-terminal', name: '极客终端', source: 'builtin', grounds: { primary: { bg: '#030906', accent: '#4ADE80' }, contrast: { bg: '#15120A' } } },
];

const TRANSITION_OPTIONS = [
  { id: 'cut', label: '硬切 (Cut)' },
  { id: 'zoom-through', label: '焦点穿镜 (Zoom Through)' },
  { id: 'iris', label: '焦点虹膜 (Iris Bloom)' },
  { id: 'whip-pan', label: '动态鞭摇 (Whip Pan)' },
  { id: 'slats', label: '百叶切片 (Slats)' },
  { id: 'grid', label: '像素网格 (Grid Flip)' },
  { id: 'push', label: '电影推镜 (Push)' },
  { id: 'slide-wipe', label: '方向擦除 (Slide Wipe)' },
  { id: 'ink-wipe', label: '水墨笔刷 (Ink Wipe)' },
  { id: 'glitch-cut', label: '故障闪切 (Glitch Cut)' },
  { id: 'crossfade', label: '平滑叠化 (Crossfade)' },
  { id: 'glow-dissolve', label: '光晕柔切 (Glow Dissolve)' },
  { id: 'zoom-push', label: '微缩推进 (Zoom Push)' },
];

const SFX_OPTIONS = [
  { id: 'auto', label: '调内自动 (Musical Auto)' },
  { id: 'none', label: '静音留白 (Silence)' },
  { id: 'bloom', label: '调内钟声 (Bloom)' },
  { id: 'glide', label: '音高滑升 (Glide)' },
  { id: 'harp', label: '调内扫弦 (Harp)' },
  { id: 'hatRoll', label: '踩镲滚奏 (Hat Roll)' },
  { id: 'swell', label: '反向渐强 (Swell)' },
  { id: 'glitch', label: '微故障粒 (Glitch)' },
  { id: 'impact', label: '重音落拍 (Impact)' },
  { id: 'softImpact', label: '柔和重音 (Soft Impact)' },
  { id: 'subtle-pop', label: '轻盈提示音 (Subtle Pop)' },
  { id: 'soft-whoosh', label: '柔和风声 (Soft Whoosh)' },
];

const captions = [
  { id: 'editorial-serif', label: '思源宋体' },
  { id: 'editorial-kai', label: '人文楷体' },
  { id: 'apple-glass', label: '玻璃字幕' },
  { id: 'minimal-outline', label: '极简描边' },
  { id: 'kinetic-pop', label: '柔和渐亮' },
  { id: 'dual-lang', label: '双语' },
  { id: 'sidebar-script', label: '侧边解说' },
];

function Range({ label, value, min, max, step = .01, suffix = '', onCommit }: { label: string; value: number; min: number; max: number; step?: number; suffix?: string; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(value); useEffect(() => setDraft(value), [value]);
  return <Field label={label}><div className="range-value"><input type="range" aria-label={label} min={min} max={max} step={step} value={draft} onChange={(event) => setDraft(Number(event.target.value))} onPointerUp={(event) => { const next = Number(event.currentTarget.value); if (next !== value) onCommit(next); }} onBlur={() => { if (draft !== value) onCommit(draft); }} onKeyUp={(event) => { if (event.key.startsWith('Arrow')) onCommit(draft); }}/><output>{Number(draft.toFixed(2))}{suffix}</output></div></Field>;
}

function TextEdit({ label, value, onCommit, disabled = false }: { label: string; value: string; onCommit: (value: string) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState(value); useEffect(() => setDraft(value), [value]);
  return <Field label={label}><textarea rows={3} value={draft} disabled={disabled} onChange={(event) => setDraft(event.target.value)} onBlur={() => { if (draft !== value) onCommit(draft); }}/></Field>;
}

export function PropsPanel() {
  const project = useStore((state) => state.project)!;
  const selection = useStore((state) => state.selection);
  const skills = useStore((state) => state.skills);
  const styles = useStore((state) => state.styles);
  const bgmTracks = useStore((state) => state.bgmTracks);
  const [editing, setEditing] = useState(false);

  const styleList = styles.length ? styles : FALLBACK_STYLES;
  const scene = selection?.track === 'visual' ? project.tracks.visual.find((s) => s.id === selection.id) : undefined;
  const timeline = editorTimeline(project);
  const camera = selection?.track === 'camera' ? timeline.cameraTrack.find((item: any) => item.id === selection.id) : null;
  const webcam = selection?.track === 'webcam' ? project.tracks.webcam.find((track) => track.id === selection.id) : null;
  const audio = selection?.track === 'voiceovers' || selection?.track === 'bgm' ? project.tracks.audio[selection.track].find((track) => track.id === selection.id) : null;
  const cue = selection?.track === 'captions' ? project.tracks.captions.find((c) => c.id === selection.id) : null;
  const dir = normalizeDirector(project.director);
  const score = project.tracks.audio.score || { enabled: false, preset: 'auto', intensity: 0.72, chapterArc: true, transitionSfxMode: 'musical-restrained', baseVolume: 0.24, duckingDb: -14 };
  const brand = project.canvas.brandOverride || { enabled: false, accent: '#7C3AED', brandName: '' };
  const [brandNameDraft, setBrandNameDraft] = useState(brand.brandName || '');
  useEffect(() => setBrandNameDraft(brand.brandName || ''), [brand.brandName]);

  const patchDirector = (patch: any) => studio.edit((p) => { p.director = normalizeDirector({ ...p.director, ...patch }); return p; });
  const changeScene = (patch: any) => studio.edit((p) => { const current = p.tracks.visual.find((c) => c.id === scene?.id); if (current) Object.assign(current, patch); return p; });
  const changeRegion = (index: number, patch: any) => studio.edit((p) => {
    const current = p.tracks.visual.find((c) => c.id === scene?.id), region = current?.regions?.[index]; if (!region) return p;
    Object.assign(region, patch); region.x = Math.max(0, Math.min(.99, region.x)); region.y = Math.max(0, Math.min(.99, region.y));
    region.w = Math.max(.01, Math.min(1 - region.x, region.w)); region.h = Math.max(.01, Math.min(1 - region.y, region.h)); return p;
  });
  const setCameraScale = (scale: number) => studio.edit((p) => {
    const intro = p.director?.intro?.enabled ? p.director.intro.durationMs : 0;
    let current = p.tracks.camera.find((item) => item.id === camera.id);
    if (!current) {
      current = { ...structuredClone(camera), source: 'manual', startMs: camera.startMs - intro, endMs: camera.endMs - intro, keyframes: camera.keyframes.map((frame: any) => ({ ...frame, timeMs: frame.timeMs - intro })) };
      p.tracks.camera.push(current!);
    }
    current!.source = 'manual';
    for (const keyframe of current!.keyframes) keyframe.scale = scale;
    return p;
  });

  const applyBrand = (patch: any) => studio.action('apply_style_preset', {
    styleId: project.canvas.theme,
    brandOverride: { ...brand, ...patch },
  });

  return <aside className="props-panel"><header><strong>{scene ? sceneLabel(scene) : camera ? '镜头缩放' : webcam ? '摄像头造型' : audio ? '音频属性' : cue ? '字幕内容' : '全局美学'}</strong>{selection ? <button className="text-button" onClick={() => studio.set({ selection: null })}>全局</button> : <Icon name="settings" size={15}/>}</header><div className="props-scroll">
    {scene ? <><section><div className="property-heading"><h3>{scene.type === 'capture-step' ? '实操步骤' : scene.type === 'code-scene' ? '视觉场景' : '连续录像'}</h3><span>{scene.type === 'capture-step' ? scene.kind : scene.skillId || ''}</span></div><TextEdit label="场景名称" value={sceneLabel(scene)} onCommit={(label) => changeScene({ label })}/>
      {scene.type === 'capture-step' ? <Range label="放大倍率" value={scene.scale || 1.65} min={1} max={2.6} suffix="×" onCommit={(scale) => changeScene({ scale })}/> : <button className="secondary full" onClick={() => setEditing(true)}><Icon name="code" size={15}/>编辑场景内容</button>}
      <div className="parallel-actions"><button className="secondary" onClick={() => { const index = project.tracks.visual.findIndex((item) => item.id === scene.id); studio.edit((p) => reorderVisualScene(p as any, scene.id, Math.max(0, index - 1)) as any); }}>前移</button><button className="secondary" onClick={() => { const index = project.tracks.visual.findIndex((item) => item.id === scene.id); studio.edit((p) => reorderVisualScene(p as any, scene.id, Math.min(p.tracks.visual.length - 1, index + 1)) as any); }}>后移</button></div>
    </section>
    <section><h3>镜头底色与节奏</h3>
      <Field label="底色轮转"><select value={scene.groundVariant || 'auto'} onChange={(e) => changeScene({ groundVariant: e.target.value })}>
        <option value="auto">自动轮转 (Auto)</option>
        <option value="primary">主底 (Primary)</option>
        <option value="alt">辅底 (Alt)</option>
        <option value="contrast">反白对比 (Contrast)</option>
        <option value="accent">强调色底 (Accent)</option>
      </select></Field>
      <Field label="章节能量"><select value={scene.energyLevel || 'lead'} onChange={(e) => changeScene({ energyLevel: e.target.value })}>
        <option value="intro">开场铺垫 (Intro)</option>
        <option value="lead">主力高能 (Lead)</option>
        <option value="deep-dive">深度讲解半拍 (Deep-Dive)</option>
        <option value="climax">高潮强调 (Climax)</option>
        <option value="outro">收尾呼吸 (Outro)</option>
      </select></Field>
      <Range label="J-cut 提前进声" value={scene.audioLeadMs || 0} min={0} max={450} step={10} suffix="ms" onCommit={(audioLeadMs) => changeScene({ audioLeadMs })}/>
    </section>
    <section><h3>切场转场</h3><Field label="转场效果"><select value={scene.transition?.type || 'cut'} onChange={(event) => { const type = event.target.value as any; changeScene({ transition: type === 'cut' ? { type: 'cut', durationMs: 0, sfx: 'none' } : { type, durationMs: scene.transition?.durationMs || 440, easing: scene.transition?.easing || 'smooth', sfx: scene.transition?.sfx || 'auto' } }); }}>{TRANSITION_OPTIONS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></Field>{scene.transition?.type && scene.transition.type !== 'cut' ? <><Range label="转场时长" value={scene.transition.durationMs || 440} min={80} max={1200} step={20} suffix="ms" onCommit={(durationMs) => changeScene({ transition: { ...scene.transition, durationMs } })}/><Field label="切场音效"><select value={scene.transition.sfx || 'auto'} onChange={(event) => changeScene({ transition: { ...scene.transition, sfx: event.target.value } })}>{SFX_OPTIONS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></Field></> : null}</section>
    {scene.input ? <section><h3>打字回放</h3><TextEdit label={scene.input.masked ? '已保护的输入' : '输入文字'} value={scene.input.typedText} disabled={scene.input.masked} onCommit={(typedText) => studio.action('update_input_step', { stepId: scene.id, typedText })}/><Segmented label="打字模式" value={scene.input.renderMode} options={[{ id: 'style-typewriter', label: '样式打字机' }, ...(scene.input.microFrames?.length ? [{ id: 'micro-clip', label: '局部微帧' }] : [])]} onChange={(renderMode) => studio.action('update_input_step', { stepId: scene.id, renderMode })}/><Range label="每字间隔" value={scene.input.charDelayMs} min={12} max={400} step={1} suffix="ms" onCommit={(charDelayMs) => studio.action('update_input_step', { stepId: scene.id, charDelayMs })}/></section> : null}
    {scene.type === 'capture-step' ? <section><h3>隐私遮挡</h3>{(scene.regions || []).map((region, index) => <details className="region-editor" key={region.id || index}><summary>遮挡 {index + 1} · {region.mode === 'solid' ? '纯色' : region.mode === 'pixelate' ? '像素' : '模糊'}</summary><Field label={`遮挡${index + 1}方式`}><select value={region.mode} onChange={(event) => changeRegion(index, { mode: event.target.value })}><option value="blur">模糊遮挡</option><option value="pixelate">像素遮挡</option><option value="solid">纯色遮挡</option></select></Field>{[{ key: 'x', label: '左侧', min: 0, max: 99 }, { key: 'y', label: '顶部', min: 0, max: 99 }, { key: 'w', label: '宽度', min: 1, max: Math.round((1 - region.x) * 100) }, { key: 'h', label: '高度', min: 1, max: Math.round((1 - region.y) * 100) }].map((field) => <Range key={field.key} label={`遮挡${index + 1}${field.label}`} min={field.min} max={field.max} step={1} value={region[field.key] * 100} suffix="%" onCommit={(value) => changeRegion(index, { [field.key]: value / 100 })}/>)}<button className="text-button danger-text" onClick={() => changeScene({ regions: scene.regions?.filter((_, i) => i !== index) })}>移除遮挡</button></details>)}<button className="secondary full" onClick={() => changeScene({ regions: [...(scene.regions || []), { id: `reg_${Date.now()}`, x: .1, y: .1, w: .3, h: .12, mode: 'blur', source: 'manual' }] })}>添加遮挡框</button></section> : null}
    <button className="danger-text" onClick={() => { studio.edit((p) => deleteVisualScene(p as any, scene.id) as any); studio.set({ selection: null }); }}><Icon name="trash" size={15}/>移除场景</button></> : null}
    {camera ? <section><h3>{camera.source === 'manual' ? '手动镜头' : '自动区域锁定'}</h3><p className="muted">同一区域保持倍率，移动目标时平滑跟随。</p><Range label="放大倍率" value={camera.keyframes.at(-1)?.scale || 1.65} min={1} max={2.6} suffix="×" onCommit={setCameraScale}/><button className="secondary full" onClick={() => { studio.edit((p) => { p.tracks.camera = p.tracks.camera.filter((item) => item.id !== camera.id); return p; }); studio.set({ selection: null }); }}>恢复自动规划</button></section> : null}
    {webcam ? <><section><h3>窗口造型</h3><div className="visual-choices camera-shapes">{[{ id: 'circle', icon: 'circle', label: '圆形' }, { id: 'rounded-rect', icon: 'square', label: '圆角' }, { id: 'none', icon: 'monitor', label: '原画面' }].map((mask) => <button key={mask.id} className={webcam.mask === mask.id ? 'selected' : ''} onClick={() => studio.action('set_webcam_layout', { trackId: webcam.id, mask: mask.id })}><Icon name={mask.icon} size={24}/><span>{mask.label}</span></button>)}</div><Range label="出镜大小" value={webcam.layout?.sizeFraction || .22} min={.08} max={.8} suffix="" onCommit={(sizeFraction) => studio.action('set_webcam_layout', { trackId: webcam.id, layout: { sizeFraction } })}/></section><section><h3>停靠位置</h3><div className="corner-grid">{['top-left', 'top-right', 'bottom-left', 'bottom-right'].map((corner, index) => <button key={corner} aria-label={['左上角', '右上角', '左下角', '右下角'][index]} className={`${corner}${webcam.layout?.defaultCorner === corner ? ' selected' : ''}`} onClick={() => studio.action('set_webcam_layout', { trackId: webcam.id, layout: { defaultCorner: corner } })}><span/></button>)}</div><label className="toggle"><span>自动避让操作目标</span><input type="checkbox" checked={webcam.layout?.autoDodgeTarget !== false} onChange={(event) => studio.action('set_webcam_layout', { trackId: webcam.id, layout: { autoDodgeTarget: event.target.checked } })}/></label></section></> : null}
    {audio ? <section><h3>{selection?.track === 'bgm' ? '背景音乐' : '解说与录音'}</h3><Range label="音量" min={0} max={1} value={audio.volume ?? audio.baseVolume ?? 1} onCommit={(volume) => studio.edit((p) => { const target = p.tracks.audio[selection!.track as 'voiceovers' | 'bgm'].find((item) => item.id === audio.id)!; if (selection?.track === 'bgm') target.baseVolume = volume; else target.volume = volume; return p; })}/>{selection?.track === 'bgm' ? <Range label="人声闪避" value={audio.duckingDb ?? -14} min={-40} max={0} step={1} suffix="dB" onCommit={(duckingDb) => studio.action('set_bgm_and_sfx', { duckingDb })}/> : <button className="secondary full" onClick={() => studio.job('asr', { trackId: audio.id, removeSilence: true }).catch(studio.error)}>生成字幕并去气口</button>}</section> : null}
    {cue ? <section><h3>字幕文本</h3><TextEdit label="这一句字幕" value={cue.text} onCommit={(text) => studio.edit((p) => { const target = p.tracks.captions.find((item) => item.id === cue.id)!; target.text = text; const words = [...new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(text)].filter((item) => item.isWordLike); target.words = words.map((item, index) => ({ word: item.segment, startMs: target.startMs + (target.endMs - target.startMs) * index / words.length, endMs: target.startMs + (target.endMs - target.startMs) * (index + 1) / words.length })); return p; })}/></section> : null}
    {!selection ? <>
      <section><h3>目标受众 (Checkpoint 0)</h3>
        <Segmented label="目标受众" value={project.brief?.audience || 'general-public'} options={[{ id: 'general-public', label: '零基础大众' }, { id: 'tech-curious', label: '科技爱好者' }, { id: 'engineer', label: '专业工程师' }]} onChange={(audience) => studio.action('plan_story_brief', { audience })}/>
      </section>
      <section><h3>风格体系 (Style Skills)</h3>
        <div className="visual-choices theme-choices" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
          {styleList.map((st: any) => {
            const pBg = st.grounds?.primary?.bg || '#090D16';
            const cBg = st.grounds?.contrast?.bg || '#F5F5F7';
            const acc = st.grounds?.primary?.accent || '#38BDF8';
            return <button key={st.id} className={`${st.id}${project.canvas.theme === st.id ? ' selected' : ''}`} onClick={() => studio.action('apply_style_preset', { styleId: st.id })}>
              <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', marginBottom: 4 }}>
                <i style={{ width: 12, height: 12, borderRadius: 99, background: pBg, border: '1px solid rgba(255,255,255,.25)' }}/>
                <i style={{ width: 12, height: 12, borderRadius: 99, background: cBg, border: '1px solid rgba(255,255,255,.25)' }}/>
                <i style={{ width: 12, height: 12, borderRadius: 99, background: acc }}/>
              </span>
              <small style={{ lineHeight: 1.25 }}>{String(st.name || st.id).split('·')[0].trim()}</small>
              <span className="muted" style={{ fontSize: 10 }}>{st.source === 'user' ? '本地' : '内置'}</span>
            </button>;
          })}
        </div>
        <details className="region-editor" style={{ marginTop: 10 }}>
          <summary>品牌覆写 (Brand Override)</summary>
          <label className="toggle"><span>启用品牌覆写</span><input type="checkbox" checked={Boolean(brand.enabled)} onChange={(e) => applyBrand({ enabled: e.target.checked })}/></label>
          <Field label="品牌强调色"><input type="color" value={brand.accent || '#7C3AED'} onChange={(e) => applyBrand({ enabled: true, accent: e.target.value })}/></Field>
          <Field label="品牌名称"><input value={brandNameDraft} placeholder="Acme Cloud" onChange={(e) => setBrandNameDraft(e.target.value)} onBlur={() => applyBrand({ enabled: Boolean(brand.enabled || brandNameDraft), brandName: brandNameDraft })}/></Field>
        </details>
      </section>
      <section><h3>程序化配乐 (Score Engine)</h3>
        <label className="toggle"><span>启用共享时间轴编曲</span><input type="checkbox" checked={Boolean(score.enabled)} onChange={(e) => studio.action('configure_score', { enabled: e.target.checked })}/></label>
        {score.enabled ? <>
          <Range label="节奏速度 (BPM)" value={score.bpm || 104} min={72} max={150} step={2} suffix="" onCommit={(bpm) => studio.action('configure_score', { enabled: true, bpm })}/>
          <Range label="编曲强度" value={score.intensity ?? 0.72} min={0.2} max={1} step={0.05} suffix="" onCommit={(intensity) => studio.action('configure_score', { enabled: true, intensity })}/>
          <label className="toggle"><span>章节能量弧线 (Lead / Deep-Dive)</span><input type="checkbox" checked={score.chapterArc !== false} onChange={(e) => studio.action('configure_score', { enabled: true, chapterArc: e.target.checked })}/></label>
        </> : bgmTracks.length ? <Field label="或选择本地 BGM"><select value={project.tracks.audio.bgm?.[0]?.trackId || ''} onChange={(e) => e.target.value && studio.action('set_bgm_and_sfx', { bgmTrackId: e.target.value })}>
          <option value="">-- 选择曲目 --</option>
          {bgmTracks.map((tr) => <option key={tr.id} value={tr.id}>{tr.name}{tr.bpm ? ` · ${tr.bpm} BPM` : ''}</option>)}
        </select></Field> : null}
      </section>
      <section><h3>画面比例</h3><div className="ratio-choices">{['16:9', '9:16', '3:4', '1:1'].map((ratio) => <button key={ratio} className={project.canvas.aspectRatio === ratio ? 'selected' : ''} onClick={() => studio.edit((p) => { p.canvas = { ...p.canvas, aspectRatio: ratio, ...resolveAspectViewport(ratio) }; p.director = { ...p.director, aspectRatio: ratio }; return p; })}><span style={{ aspectRatio: ratio.replace(':', '/') }}/><small>{ratio}</small></button>)}</div></section>
      <section><h3>镜头策略</h3><Segmented label="镜头策略" value={dir.cameraPolicy.mode} options={[{ id: 'calm', label: '沉稳' }, { id: 'dynamic-pan', label: '跟拍' }, { id: 'classic', label: '经典' }]} onChange={(mode) => studio.action('plan_camera_clusters', { mode })}/><Range label="默认倍率" min={1} max={2.6} value={dir.cameraPolicy.defaultScale} suffix="×" onCommit={(defaultScale) => studio.action('plan_camera_clusters', { policy: { defaultScale } })}/></section>
      <section><h3>实操背景</h3><div className="backdrop-swatches">{['style-auto', 'aurora', 'midnight', 'pearl', 'ocean', 'emerald', 'sunset', 'none'].map((preset) => <button key={preset} aria-label={`背景 ${preset}`} title={preset === 'style-auto' ? '自动联动当前 Style Skill' : preset} className={`${preset}${dir.backdrop.preset === preset ? ' selected' : ''}`} onClick={() => patchDirector({ backdrop: { ...dir.backdrop, preset } })}/>)}</div><Range label="画面留白" min={0} max={64} step={1} value={dir.backdrop.padding} suffix="px" onCommit={(padding) => patchDirector({ backdrop: { ...dir.backdrop, padding } })}/></section>
    </> : null}
    {!selection || cue ? <section><h3>词级字幕</h3><div className="caption-choices">{captions.map((caption) => <button key={caption.id} className={`${caption.id}${dir.captionStyle.template === caption.id ? ' selected' : ''}`} onClick={() => patchDirector({ captionStyle: { ...dir.captionStyle, template: caption.id } })}><span>讲清楚 <b>关键内容</b></span><small>{caption.label}</small></button>)}</div><Field label="强调色"><div className="parallel-actions">{['#38bdf8', '#ddf53d', '#a855f7', '#34d399', '#fbbf24', '#f472b6'].map((color) => <button key={color} aria-label={`字幕强调色 ${color}`} className={dir.captionStyle.accentColor === color ? 'primary' : 'secondary'} style={{ background: color, color: '#090d16', minWidth: 28, height: 28, padding: 0 }} onClick={() => patchDirector({ captionStyle: { ...dir.captionStyle, accentColor: color } })}>{dir.captionStyle.accentColor === color ? '✓' : ''}</button>)}</div></Field><Range label="字幕字号" value={dir.captionStyle.fontSize || 44} min={28} max={72} step={2} suffix="px" onCommit={(fontSize) => patchDirector({ captionStyle: { ...dir.captionStyle, fontSize } })}/><Field label="字幕位置"><Segmented label="字幕位置" value={dir.captionStyle.position?.startsWith('top') ? 'top-center' : 'bottom-center'} options={[{ id: 'bottom-center', label: '底部居中' }, { id: 'top-center', label: '顶部居中' }]} onChange={(position) => patchDirector({ captionStyle: { ...dir.captionStyle, position } })}/></Field><label className="toggle"><span>字幕避让操作区域</span><input type="checkbox" checked={dir.captionStyle.autoAvoidTarget} onChange={(event) => patchDirector({ captionStyle: { ...dir.captionStyle, autoAvoidTarget: event.target.checked } })}/></label></section> : null}
  </div>{editing && scene ? <SceneEditor scene={scene} skill={skills.find((s) => s.id === scene.skillId)} onClose={() => setEditing(false)}/> : null}</aside>;
}
