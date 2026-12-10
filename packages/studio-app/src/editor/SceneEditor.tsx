import { useEffect, useState } from 'react';
import { api } from '../api';
import { studio, useStore } from '../state';
import { Field, Modal } from '../components/ui';
import type { VisualScene, VisualSkill } from '../types';
const labels: Record<string, string> = { title: '标题', subtitle: '副标题', badge: '标记', name: '名称', owner: '作者', description: '说明', items: '列表内容', value: '数值', unit: '单位', before: '调整前', after: '调整后', url: '链接', commands: '终端内容', code: '代码', history: '历史数据', highlights: '重点', summary: '摘要', source: '来源' };
export function initialProps(schema: any, title: string): any {
  if (schema.type === 'string') return title;
  if (schema.type === 'number') return schema.minimum ?? 1;
  if (schema.type === 'boolean') return true;
  if (schema.type === 'array') return Array.from({ length: schema.minItems || 1 }, () => initialProps(schema.items, title));
  return Object.fromEntries((schema.required || []).map((key: string) => [key, initialProps(schema.properties[key], title)]));
}
export function SceneEditor({ skill, scene, index, onClose }: { skill?: VisualSkill; scene?: VisualScene; index?: number; onClose: () => void }) {
  const project = useStore((state) => state.project)!, busy = useStore((state) => state.busy), [props, setProps] = useState<Record<string, any>>(() => scene?.props || (skill ? initialProps(skill.propsSchema, project.title) : {}));
  const [source, setSource] = useState('<!doctype html><html><head><style>body{margin:0;background:#111521;color:#fff;font:700 72px sans-serif;display:grid;place-items:center;height:100vh}</style></head><body><div id="title"></div><script>window.__CLICKVIDEO_SCENE__={init(props,ctx){this.props=props;this.ctx=ctx},seek(timeMs){document.getElementById("title").textContent=this.props.title||"ClickVideo"},destroy(){}};</script></body></html>');
  const [custom, setCustom] = useState(!skill), [duration, setDuration] = useState((scene?.durationMs || skill?.durationMs || 4000) / 1000), [error, setError] = useState('');
  const [jsonFields, setJsonFields] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(scene?.props || (skill ? initialProps(skill.propsSchema, project.title) : {})).map(([key, value]) => [key, JSON.stringify(value, null, 2)])));
  const [params, setParams] = useState(() => JSON.stringify(props, null, 2));
  useEffect(() => { if (scene?.entry) api.request(`/v1/projects/${project.projectId}/scene-source?sceneId=${scene.id}`).then((value) => setSource(value.source)).catch(studio.error); }, [scene?.id, project.projectId]);
  const save = async (event: React.FormEvent) => { event.preventDefault(); setError('');
    let parsed = { ...props };
    try { if (custom) { parsed = JSON.parse(params); if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error(); } else for (const [key, schema] of Object.entries(skill!.propsSchema.properties) as [string, any][]) { if (schema.type === 'array' || schema.type === 'object') parsed[key] = JSON.parse(jsonFields[key] || (schema.type === 'array' ? '[]' : '{}')); } }
    catch { setError('场景参数需要有效 JSON，请检查后再保存。'); return; }
    await studio.action(custom ? 'add_code_scene' : 'add_preset_scene', { ...(custom ? { source } : { skillId: skill?.id }), props: parsed, durationMs: Math.round(duration * 1000), index, replaceSceneId: scene?.id });
    if (studio.state.error) setError(studio.state.error); else onClose();
  };
  return <Modal title={scene ? '编辑场景' : skill?.name || '自定义场景'} open onClose={onClose} wide={custom}><form onSubmit={save}><div className="scene-editor-body">
    <Field label="场景时长（秒）"><input type="number" min=".1" max="1800" step=".1" value={duration} onChange={(event) => setDuration(Number(event.target.value))}/></Field>
    {skill && !custom ? Object.entries(skill.propsSchema.properties).map(([name, schema]: [string, any]) => <Field key={name} label={labels[name] || name}>
      {schema.type === 'string' ? <input value={props[name] || ''} maxLength={schema.maxLength} onChange={(event) => setProps({ ...props, [name]: event.target.value })}/> : schema.type === 'number' ? <input type="number" min={schema.minimum} max={schema.maximum} value={props[name] ?? schema.minimum ?? 0} onChange={(event) => setProps({ ...props, [name]: Number(event.target.value) })}/> : schema.type === 'boolean' ? <input type="checkbox" checked={props[name] !== false} onChange={(event) => setProps({ ...props, [name]: event.target.checked })}/> : <textarea className="code-input" rows={4} value={jsonFields[name] ?? (schema.type === 'array' ? '[]' : '{}')} onChange={(event) => setJsonFields({ ...jsonFields, [name]: event.target.value })}/>}</Field>) : null}
    {custom ? <><Field label="HTML 场景源码" hint="使用 init / seek(timeMs) / destroy，在任意时间都能复现同一画面。"><textarea className="code-input source-editor" value={source} onChange={(event) => setSource(event.target.value)} spellCheck={false}/></Field><Field label="场景参数（JSON）"><textarea className="code-input" rows={3} value={params} onChange={(event) => setParams(event.target.value)}/></Field></> : <button className="text-button" type="button" onClick={() => { setParams(JSON.stringify(props, null, 2)); setCustom(true); }}>查看 / 编辑场景源码</button>}
    {error ? <p className="error-text" role="alert">{error}</p> : null}</div><footer><span className="muted">保存前检查三帧画面和倒拖一致性</span><button className="primary" disabled={busy > 0}>{busy ? '正在验证画面…' : '验证并保存'}</button></footer></form></Modal>;
}
