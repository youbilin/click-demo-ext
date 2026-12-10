import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { studio, useStore } from './state';
import { Hub } from './Hub';
import { Editor } from './editor/Editor';
import { Settings } from './settings/Settings';
import { Icon } from './components/Icon';

export function App() {
  const connected = useStore((state) => state.connected), theme = useStore((state) => state.theme), settings = useStore((state) => state.settings);
  const project = useStore((state) => state.project), view = useStore((state) => state.view), error = useStore((state) => state.error), notice = useStore((state) => state.notice);
  const [code, setCode] = useState(''), [connecting, setConnecting] = useState(true), started = useRef(false);
  const initialize = () => { setConnecting(true); studio.initialize().catch(studio.error).finally(() => setConnecting(false)); };
  useEffect(() => { if (!started.current) { started.current = true; initialize(); } }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; document.documentElement.style.colorScheme = theme; }, [theme]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => studio.set({ notice: '' }), 6500); return () => clearTimeout(timer); }, [notice]);
  return <div className="app-shell">{connected ? project && view !== 'hub' ? <Editor/> : <Hub/> : <main className="connection-screen"><div className="brand-mark"><Icon name="film" size={30}/></div><h1>ClickVideo Studio</h1><p>连接本机 Engine，开始编辑你的作品。</p>{connecting ? <div className="connection-wait"><span className="spinner"/>正在连接工作台…</div> : <form onSubmit={(event) => { event.preventDefault(); setConnecting(true); api.pair(code).then(() => studio.initialize()).catch(studio.error).finally(() => setConnecting(false)); }}><label className="field"><span>桌面配对码</span><input autoFocus value={code} onChange={(event) => setCode(event.target.value)} placeholder="粘贴 Engine 提供的配对码" required autoComplete="off"/></label><button className="primary full">连接工作台</button><button className="text-button" type="button" onClick={initialize}>重新连接</button></form>}</main>}
    {settings && connected ? <Settings onClose={() => studio.set({ settings: false })}/> : null}
    {error ? <div className="toast error-toast" role="alert"><Icon name="close"/><span>{error}</span><button aria-label="关闭错误提示" onClick={() => studio.set({ error: '' })}><Icon name="close" size={15}/></button></div> : notice ? <div className="toast" role="status"><Icon name="check" size={16}/><span>{notice}</span><button aria-label="关闭提示" onClick={() => studio.set({ notice: '' })}><Icon name="close" size={15}/></button></div> : null}
  </div>;
}
