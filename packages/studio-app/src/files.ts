import { api } from './api';
import { studio } from './state';
export async function downloadAsset(projectId: string, src: string, filename = src.split('/').at(-1)!) {
  const blob = await api.blob(api.assetPath(projectId, src));
  if (window.__TAURI__) {
    const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(blob); });
    const result = await window.__TAURI__.core.invoke('desktop_save_file', { filename, base64, mime: blob.type });
    if (result.ok) studio.set({ notice: '文件已保存' }); return;
  }
  const url = URL.createObjectURL(blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function dragAsset(event: React.DragEvent, projectId: string, src: string) {
  if (window.__TAURI__) { event.preventDefault(); window.__TAURI__.core.invoke('desktop_drag_export', { projectId, src }).catch(studio.error); }
  else { event.preventDefault(); studio.set({ notice: '下载后可拖入其他应用；桌面版支持直接拖出文件。' }); }
}
export function revealAsset(projectId: string, src: string) {
  if (window.__TAURI__) return window.__TAURI__.core.invoke('desktop_reveal_export', { projectId, src }).catch(studio.error);
  return Promise.resolve();
}
