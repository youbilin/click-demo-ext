import { useEffect, useState } from 'react';
import { api } from '../api';
import { Icon } from './Icon';
export function useAsset(projectId: string, src?: string) {
  const [url, setUrl] = useState('');
  useEffect(() => { if (!src) { setUrl(''); return; } if (src.startsWith('data:') || src.startsWith('blob:')) { setUrl(src); return; }
    const controller = new AbortController(); let objectUrl = ''; setUrl('');
    api.blob(api.assetPath(projectId, src), controller.signal).then((blob) => { if (!controller.signal.aborted) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl); } }).catch(() => {});
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [projectId, src]); return url;
}
export function AssetImage({ projectId, src, alt, className = '' }: { projectId: string; src?: string; alt: string; className?: string }) { const url = useAsset(projectId, src); return url ? <img src={url} alt={alt} className={className} loading="lazy"/> : <div className={`asset-placeholder ${className}`}><Icon name="image"/></div>; }
