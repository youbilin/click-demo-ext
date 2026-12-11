import { clamp01, lerp, smoothstep, spring, stagger } from '../runtime/motion.js';
const escape = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const format = (value) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, notation: value >= 100000 ? 'compact' : 'standard' }).format(value);
const enter = (element, amount, distance = 32) => { element.style.opacity = clamp01(amount); element.style.transform = `translateY(${(1 - amount) * distance}px)`; };
const asset = (path, context) => !path ? '' : /^(data:image\/|http:\/\/127\.0\.0\.1:)/.test(path) ? path : new URL(path, context.assetsBaseUrl).href;
const image = (path, context) => new Promise((resolve, reject) => { const img = new Image(); img.crossOrigin = 'anonymous'; img.onload = () => resolve(img); img.onerror = () => reject(new Error('Scene image could not be loaded.')); img.src = asset(path, context); });
const waitImg = async (img) => {
  if (!img.complete) {
    await new Promise((resolve, reject) => {
      img.addEventListener('load', () => resolve(), { once: true });
      img.addEventListener('error', () => reject(new Error('Scene image could not be loaded.')), { once: true });
    });
  }
  if (!(img.naturalWidth > 0)) throw new Error('Scene image could not be loaded.');
  const probe = document.createElement('canvas'); probe.width = 1; probe.height = 1;
  probe.getContext('2d').drawImage(img, 0, 0, 1, 1);
};
const windowBar = (title) => `<div class="window-bar"><i class="window-dot"></i><i class="window-dot"></i><i class="window-dot"></i><span class="meta">${escape(title)}</span></div>`;

function ambient(canvas, timeMs, context, energy = 0) {
  const ctx = canvas.getContext('2d'); canvas.width = context.width; canvas.height = context.height;
  const colors = context.theme === 'apple-ceramic' ? ['#d9e5f5', '#e6eaf6'] : context.theme === 'editorial-paper' ? ['#e4dfc8', '#dedbc4'] : ['#173955', '#24294c'];
  const boost = clamp01(energy);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < 2; i++) {
    const x = canvas.width * (.72 + Math.sin(timeMs / 6200 + i * 2.1) * .15);
    const y = canvas.height * (.42 + Math.cos(timeMs / 7400 + i * 1.3) * .28);
    const radius = canvas.width * (.40 + boost * .08 + Math.sin(timeMs / 2400 + i) * .02);
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    const alphaHex = Math.round(168 + boost * 52).toString(16).padStart(2, '0');
    gradient.addColorStop(0, `${colors[i]}${alphaHex}`);
    gradient.addColorStop(1, `${colors[i]}00`);
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.strokeStyle = context.theme === 'apple-ceramic' || context.theme === 'editorial-paper' ? '#00000007' : '#ffffff06'; ctx.lineWidth = 1;
  for (let x = 0; x < canvas.width; x += 48) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, canvas.height); ctx.stroke(); }
  for (let y = 0; y < canvas.height; y += 48) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(canvas.width, y); ctx.stroke(); }
}

export function createPresetScene(kind) {
  let props, context, root, resources = [], update = () => {};
  return {
    async init(input, ctx) {
      props = input; context = ctx; root = document.getElementById('root'); root.replaceChildren();
      const view = document.createElement('section'); view.className = `scene ${kind}`; root.append(view);
      if (kind === 'hero-title') {
        const words = String(props.title || '把产品故事讲清楚').split(/(\s+|(?<=[。！？]))/u).filter(Boolean);
        view.classList.add('hero');
        view.innerHTML = `<canvas class="ambient"></canvas>${props.badge ? `<div class="badge">${escape(props.badge)}</div>` : ''}<h1>${words.map((word) => `<span class="hero-word">${escape(word)}</span>`).join('')}</h1><p>${escape(props.subtitle || '')}</p>`;
        update = (t, state = {}) => {
          const energy = clamp01(state.audioEnergy || 0), prog = clamp01(state.progress || 0);
          ambient(view.querySelector('canvas'), t, context, energy);
          const drift = lerp(0, -10, smoothstep(prog));
          [...view.querySelectorAll('.hero-word')].forEach((el, i) => {
            const p = clamp01(stagger(t, i, 110));
            el.style.opacity = p;
            el.style.transform = `translateY(${((1 - p) * 32 + drift * 0.4).toFixed(2)}px) scale(${(1 + energy * 0.012).toFixed(4)})`;
          });
          if (view.querySelector('.badge')) enter(view.querySelector('.badge'), spring(t));
          const sub = view.querySelector('p');
          const sp = clamp01(spring(t, { delayMs: 280 }));
          sub.style.opacity = sp;
          sub.style.transform = `translateY(${((1 - sp) * 28 + drift * 0.6).toFixed(2)}px)`;
        };
      } else if (kind === 'ranking-board') {
        const items = props.items || [];
        view.classList.add('rank-layout');
        view.innerHTML = `<div class="rank-heading"><div class="meta">${escape(props.edition || '')}</div><h1>${escape(props.title || '本周开源榜单')}</h1><p>${escape(props.subtitle || '')}</p></div><div class="ranking">${items.map((item, i) => `<article class="rank-row"><span class="rank-number mono">${i + 1}</span><div><div class="rank-name">${escape(item.name)}</div><div class="rank-desc">${escape(item.description || '')}</div></div><span class="meta mono">${escape(item.stars !== undefined ? format(item.stars) : item.value || '')}</span></article>`).join('')}</div>`;
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0), energy = clamp01(state.audioEnergy || 0);
          enter(view.querySelector('.rank-heading'), spring(t));
          const rows = [...view.querySelectorAll('.rank-row')];
          const activeIdx = props.activeIndex !== undefined
            ? props.activeIndex
            : (rows.length ? Math.min(rows.length - 1, Math.floor(clamp01((prog - 0.18) / 0.72) * rows.length)) : 0);
          rows.forEach((el, i) => {
            const p = stagger(t, i, 95);
            const isSelected = i === activeIdx && t > 350;
            el.classList.toggle('selected', isSelected);
            const focusScale = isSelected ? 1 + (0.028 + energy * 0.01) * smoothstep((t - 450) / 450) : 1;
            el.style.opacity = clamp01(p);
            el.style.transform = `translateX(${((1 - p) * 65).toFixed(2)}px) scale(${focusScale.toFixed(4)})`;
          });
        };
      } else if (kind === 'github-repo-showcase') {
        view.classList.add('repo');
        view.innerHTML = `<div class="repo-copy"><div class="meta">${escape(props.owner || 'GitHub')}</div><h1>${escape(props.name || '开源项目')}</h1><p>${escape(props.description || '')}</p><div class="tags">${(props.highlights || []).map((tag) => `<span class="tag">${escape(tag)}</span>`).join('')}</div></div><div class="repo-visual"><div class="meta">GitHub Stars</div><div class="star-number"></div><canvas class="chart"></canvas><div class="language-bar">${(props.languages || []).map((lang) => `<span style="flex:${Math.max(0, Number(lang.percent) || 0)};background:${/^#[0-9a-f]{6}$/i.test(lang.color) ? lang.color : 'var(--cv-accent)'}"></span>`).join('')}</div><div class="tags">${(props.languages || []).map((lang) => `<span class="meta">${escape(lang.name)} ${escape(lang.percent)}%</span>`).join('')}</div></div>`;
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0), energy = clamp01(state.audioEnergy || 0);
          const p = clamp01(spring(t, { delayMs: 150 })); enter(view.querySelector('.repo-copy'), spring(t));
          const panel = view.querySelector('.repo-visual'); panel.style.opacity = p;
          panel.style.transform = `perspective(1600px) rotateY(${lerp(-9, -1.5, clamp01(p * 0.75 + prog * 0.25)).toFixed(2)}deg) translateY(${((1 - p) * 35).toFixed(2)}px)`;
          view.querySelector('.star-number').textContent = format((props.stars || 0) * smoothstep(t / 1400));
          const chart = view.querySelector('canvas'), c = chart.getContext('2d'), data = props.history || [0, props.stars || 1]; chart.width = 600; chart.height = 280;
          const accent = getComputedStyle(view).getPropertyValue('--cv-accent').trim() || '#38bdf8';
          c.clearRect(0, 0, 600, 280); c.strokeStyle = accent; c.lineWidth = 4; c.beginPath();
          const max = Math.max(1, ...data), end = clamp01(t / 1500) * (data.length - 1);
          let tipX = 5, tipY = 260;
          for (let i = 0; i <= Math.ceil(end); i++) {
            const index = Math.min(i, end), left = Math.floor(index), value = lerp(data[left], data[Math.min(left + 1, data.length - 1)], index - left);
            const x = index / Math.max(1, data.length - 1) * 580 + 10, y = 260 - value / max * 230;
            tipX = x; tipY = y;
            i ? c.lineTo(x, y) : c.moveTo(x, y);
          }
          c.stroke();
          // Glowing beacon pulse along the chart tip
          const pulseR = 6 + energy * 4 + Math.sin(prog * Math.PI * 6) * 1.5;
          c.fillStyle = `${accent}44`; c.beginPath(); c.arc(tipX, tipY, pulseR * 2.1, 0, Math.PI * 2); c.fill();
          c.fillStyle = accent; c.beginPath(); c.arc(tipX, tipY, pulseR * 0.85, 0, Math.PI * 2); c.fill();
        };
      } else if (kind === 'code-magic-move') {
        const { getHighlighter } = await import('../runtime/dist/shiki.js'), highlighter = await getHighlighter();
        const lang = props.language || 'javascript', theme = context.theme === 'apple-ceramic' || context.theme === 'editorial-paper' ? 'github-light' : 'github-dark';
        const code = String(props.before || '').slice(0, 2400), after = String(props.after ?? props.before ?? '').slice(0, 2400);
        const lineCount = Math.max(1, after.split('\n').length);
        const tokenize = (text) => { const tokens = highlighter.codeToTokens(text, { lang, theme }).tokens; return tokens.flatMap((line, row) => { let col = 0; return line.flatMap((token) => Array.from(token.content, (character) => ({ character, row, col: col++, color: token.color }))); }); };
        const beforeChars = tokenize(code), afterChars = tokenize(after), available = new Map();
        afterChars.forEach((item) => { if (!available.has(item.character)) available.set(item.character, []); available.get(item.character).push(item); });
        view.classList.add('code-scene');
        view.innerHTML = `<h2>${escape(props.title || '让代码更清晰')}</h2><div class="code-window">${windowBar(props.fileName || `example.${lang === 'typescript' ? 'ts' : 'js'}`)}<div class="code-body"><div class="line-focus"></div></div></div>`;
        const body = view.querySelector('.code-body'), glyphs = [];
        for (const from of beforeChars) { const to = available.get(from.character)?.shift(); const el = document.createElement('span'); el.className = 'code-char'; el.textContent = from.character; el.style.color = from.color; body.append(el); glyphs.push({ el, from, to }); }
        for (const list of available.values()) for (const to of list) { const el = document.createElement('span'); el.className = 'code-char'; el.textContent = to.character; el.style.color = to.color; body.append(el); glyphs.push({ el, to }); }
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0);
          const fallbackFont = context.width < context.height ? context.width * .027 : Math.min(32, Math.max(13, context.width * .0155));
          const computedFont = parseFloat(getComputedStyle(body).fontSize);
          const morph = smoothstep((prog - .28) / .34), font = computedFont >= 6 ? computedFont : fallbackFont, cw = font * .6, lh = font * 1.65;
          for (const { el, from, to } of glyphs) { const first = from || to, last = to || from; el.style.transform = `translate(${(lerp(first.col, last.col, morph) * cw).toFixed(2)}px,${(lerp(first.row, last.row, morph) * lh).toFixed(2)}px)`; el.style.opacity = from && to ? 1 : from ? 1 - morph : morph; if (to && morph > .5) el.style.color = to.color; else if (from) el.style.color = from.color; }
          const focus = view.querySelector('.line-focus');
          const baseLine = Math.max(0, (props.focusLine || 1) - 1);
          const sweepLine = props.focusLine !== undefined ? baseLine : Math.min(lineCount - 1, Math.floor(prog * lineCount));
          focus.style.top = `${sweepLine * lh}px`; focus.style.height = `${lh}px`;
          const win = view.querySelector('.code-window');
          const ep = clamp01(spring(t));
          win.style.opacity = ep;
          win.style.transform = `translateY(${((1 - ep) * 26).toFixed(2)}px) scale(${(1 + smoothstep(prog) * 0.018).toFixed(4)})`;
        };
      } else if (kind === 'terminal-replay') {
        view.classList.add('code-scene');
        view.innerHTML = `<h2>${escape(props.title || '从命令开始')}</h2><div class="code-window">${windowBar(props.windowTitle || 'Terminal')}<div class="terminal"></div></div>`;
        const commands = props.commands || [];
        const totalDur = Math.max(1500, context.durationMs || 4500);
        const adaptiveGap = commands.length > 1 ? Math.max(900, Math.floor((totalDur * 0.72) / commands.length)) : 0;
        const delays = commands.map((item, i) => item.startMs ?? i * adaptiveGap);
        const ansi = (text) => { let color = 'var(--cv-muted)'; return String(text).split(/(\x1b\[[0-9;]*m)/).map((part) => { if (part.startsWith('\x1b[')) { const n = Number(part.slice(2, -1)); color = ({ 31: '#ed8796', 32: '#a6da95', 33: '#eed49f', 34: '#8aadf4', 36: '#91d7e3' })[n] || 'var(--cv-muted)'; return ''; } return `<span style="color:${color}">${escape(part)}</span>`; }).join(''); };
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0);
          view.querySelector('.terminal').innerHTML = commands.map((item, i) => {
            const local = t - delays[i]; if (local < 0) return '';
            const chars = Array.from(item.command || '');
            const perChar = props.charDelayMs || Math.max(28, Math.min(62, Math.floor((totalDur * 0.45) / Math.max(1, commands.length * Math.max(8, chars.length)))));
            const k = Math.min(chars.length, Math.floor(local / perChar));
            return `<div class="terminal-command"><span style="color:var(--cv-accent)">$ </span>${escape(chars.slice(0, k).join(''))}${k < chars.length ? `<span class="terminal-caret" style="opacity:${(.4 + .6 * (Math.cos(t / 530 * Math.PI * 2) + 1) / 2).toFixed(3)}">&nbsp;</span>` : ''}</div>${local > chars.length * perChar + 140 ? `<div class="terminal-output">${ansi(item.output || '')}</div>` : ''}`;
          }).join('');
          const win = view.querySelector('.code-window'), ep = clamp01(spring(t));
          win.style.opacity = ep; win.style.transform = `translateY(${((1 - ep) * 28).toFixed(2)}px) scale(${(1 + smoothstep(prog) * 0.014).toFixed(4)})`;
        };
      } else if (kind === 'metric-counter') {
        view.classList.add('metric');
        view.innerHTML = `<div><div class="meta">${escape(props.label || '')}</div><div class="metric-value"></div><h2>${escape(props.title || '看见变化')}</h2><p>${escape(props.subtitle || '')}</p></div><canvas class="chart"></canvas>`;
        const { line, curveMonotoneX } = await import('../runtime/dist/d3-shape.js');
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0), energy = clamp01(state.audioEnergy || 0);
          const p = smoothstep(t / 1600);
          const valEl = view.querySelector('.metric-value');
          valEl.textContent = `${format(lerp(props.from || 0, props.value || 0, p))}${props.unit || ''}`;
          valEl.style.transform = `scale(${(1 + energy * 0.03).toFixed(4)})`;
          const canvas = view.querySelector('canvas'), c = canvas.getContext('2d'), data = props.series || [props.from || 0, props.value || 1];
          canvas.width = 600; canvas.height = 400; const max = Math.max(1, ...data);
          const accent = getComputedStyle(view).getPropertyValue('--cv-accent').trim() || '#38bdf8';
          c.clearRect(0, 0, 600, 400);
          c.strokeStyle = accent; c.lineWidth = 5; c.save(); c.beginPath(); c.rect(0, 0, 600 * p, 400); c.clip();
          const path = line((_, i) => i / Math.max(1, data.length - 1) * 570 + 15, (d) => 360 - d / max * 300).curve(curveMonotoneX)(data);
          c.stroke(new Path2D(path)); c.restore();
          // Traveling highlight dot along curve after entrance
          const trackIdx = clamp01(p < 1 ? p : 0.25 + prog * 0.75) * (data.length - 1);
          const lo = Math.floor(trackIdx), hi = Math.min(data.length - 1, lo + 1), frac = trackIdx - lo;
          const dx = (trackIdx / Math.max(1, data.length - 1)) * 570 + 15;
          const dy = 360 - (lerp(data[lo], data[hi], frac) / max) * 300;
          c.fillStyle = `${accent}40`; c.beginPath(); c.arc(dx, dy, 14 + energy * 6, 0, Math.PI * 2); c.fill();
          c.fillStyle = accent; c.beginPath(); c.arc(dx, dy, 6, 0, Math.PI * 2); c.fill();
        };
      } else if (kind === 'device-3d-stage') {
        const THREE = await import('../runtime/dist/three.js');
        view.classList.add('device'); view.innerHTML = `<h2>${escape(props.title || '聚焦产品')}</h2><p>${escape(props.subtitle || '')}</p><div class="device-viewport"></div>`;
        const container = view.querySelector('.device-viewport'), renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(1); renderer.setSize(container.clientWidth, container.clientHeight); container.append(renderer.domElement);
        const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, container.clientWidth / container.clientHeight, .1, 100); camera.position.set(0, .15, 6);
        const group = new THREE.Group(), ratio = props.device === 'phone' ? 9 / 16 : 16 / 10, w = props.device === 'phone' ? 1.5 : 3.7, h = w / ratio;
        const glass = new THREE.MeshPhysicalMaterial({ color: 0x6e8399, metalness: .45, roughness: .2, transparent: true, opacity: .82 });
        const frame = new THREE.Mesh(new THREE.BoxGeometry(w + .15, h + .15, .12), glass); group.add(frame);
        let texture;
        if (props.screenshot) { const img = await image(props.screenshot, context); texture = new THREE.Texture(img); texture.needsUpdate = true; }
        else { const placeholder = document.createElement('canvas'); placeholder.width = 800; placeholder.height = 500; const c = placeholder.getContext('2d'); c.fillStyle = '#152233'; c.fillRect(0, 0, 800, 500); c.strokeStyle = '#375574'; c.lineWidth = 2; c.strokeRect(50, 50, 700, 400); c.fillStyle = '#cad7e7'; c.font = '24px sans-serif'; c.textAlign = 'center'; c.fillText('Product screenshot', 400, 250); texture = new THREE.CanvasTexture(placeholder); }
        texture.colorSpace = THREE.SRGBColorSpace;
        const screenMaterial = new THREE.MeshBasicMaterial({ map: texture }), screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), screenMaterial); screen.position.z = .065; group.add(screen); scene.add(group);
        scene.add(new THREE.AmbientLight(0xffffff, 1.7));
        const light = new THREE.DirectionalLight(0xffffff, 3.2); light.position.set(1, 3, 5); scene.add(light);
        update = (t, state = {}) => {
          const p = clamp01(spring(t)), prog = clamp01(state.progress || 0), energy = clamp01(state.audioEnergy || 0);
          group.rotation.set(lerp(-.10, -.04, smoothstep(prog)), lerp(-.30, .12, smoothstep(prog)), Math.sin(prog * Math.PI) * .025);
          group.position.y = (1 - p) * -.5 + Math.sin(prog * Math.PI * 2) * .04;
          camera.position.z = lerp(6.6, 5.45, smoothstep(prog)) - energy * 0.08;
          light.position.x = lerp(-2.5, 3.0, prog);
          renderer.render(scene, camera);
        };
        resources.push(() => { frame.geometry.dispose(); glass.dispose(); screen.geometry.dispose(); screenMaterial.dispose(); texture.dispose(); renderer.dispose(); renderer.forceContextLoss(); });
      } else if (kind === 'split-compare') {
        view.classList.add('compare');
        view.innerHTML = `<h2>${escape(props.title || '前后变化，一眼看清')}</h2><div class="compare-frame"><div class="compare-pane"><span>${escape(props.beforeLabel || 'Before')}</span>${props.beforeImage ? `<img src="${escape(asset(props.beforeImage, context))}">` : ''}<div class="compare-label">${escape(props.beforeLabel || 'Before')}</div></div><div class="compare-pane after"><span>${escape(props.afterLabel || 'After')}</span>${props.afterImage ? `<img src="${escape(asset(props.afterImage, context))}">` : ''}<div class="compare-label">${escape(props.afterLabel || 'After')}</div></div><div class="compare-handle"></div></div>`;
        await Promise.all([...view.querySelectorAll('img')].map(waitImg));
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0);
          // Smooth sweep with deliberate mid-frame pause so viewer can read both sides
          const sweep = prog < 0.45 ? lerp(.16, .84, smoothstep(prog / 0.45)) : prog < 0.65 ? .84 : lerp(.84, .22, smoothstep((prog - 0.65) / 0.35));
          view.querySelector('.after').style.clipPath = `inset(0 0 0 ${sweep * 100}%)`;
          view.querySelector('.compare-handle').style.left = `${sweep * 100}%`;
          enter(view.querySelector('.compare-frame'), spring(t));
        };
      } else if (kind === 'news-editorial') {
        view.classList.add('editorial');
        view.innerHTML = `<div class="editorial-copy"><div class="meta">${escape(props.source || '')}</div><h1>${escape(props.title || '值得关注的新进展')}</h1><p>${escape(props.summary || '')}</p></div><div class="editorial-data"><div class="quote"><span class="quote-mark"></span><span class="quote-text">${escape(props.quote || '')}</span></div><div class="tags">${(props.facts || []).map((fact) => `<span class="tag">${escape(fact)}</span>`).join('')}</div></div>`;
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0);
          enter(view.querySelector('.editorial-copy'), spring(t));
          enter(view.querySelector('.editorial-data'), spring(t, { delayMs: 180 }));
          view.querySelector('.quote-mark').style.width = `${(clamp01((t - 600) / 950) * 100).toFixed(2)}%`;
          [...view.querySelectorAll('.tag')].forEach((tag, i, all) => {
            const active = all.length > 0 && Math.floor(prog * all.length) === i && prog > 0.3;
            tag.style.borderColor = active ? 'var(--cv-accent)' : 'var(--cv-line)';
            tag.style.transform = active ? 'translateY(-3px) scale(1.03)' : 'none';
          });
        };
      } else if (kind === 'outro-cta') {
        view.classList.add('outro');
        view.innerHTML = `<canvas class="ambient"></canvas>${props.logo ? `<img class="brand-logo" src="${escape(asset(props.logo, context))}">` : ''}<h1>${escape(props.title || '现在，开始你的演示')}</h1><p>${escape(props.subtitle || '')}</p>${props.url ? `<div class="outro-address mono">${escape(props.url)}</div>` : ''}`;
        await Promise.all([...view.querySelectorAll('img')].map(waitImg));
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0), energy = clamp01(state.audioEnergy || 0);
          ambient(view.querySelector('canvas'), t, context, energy);
          [...view.children].filter((el) => el.tagName !== 'CANVAS').forEach((el, i) => enter(el, stagger(t, i, 100)));
          const addr = view.querySelector('.outro-address');
          if (addr) addr.style.boxShadow = `0 0 ${Math.round(14 + energy * 24)}px color-mix(in srgb, var(--cv-accent) ${Math.round(18 + energy * 30)}%, transparent)`;
          view.style.opacity = 1 - smoothstep((prog - .88) / .12);
        };
      } else if (kind === 'bento-feature-grid') {
        const items = (props.items || []).slice(0, 6);
        view.classList.add('bento');
        view.innerHTML = `<canvas class="ambient"></canvas><div class="bento-head">${props.badge ? `<div class="badge">${escape(props.badge)}</div>` : ''}<h2>${escape(props.title || '核心能力一览')}</h2>${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}</div><div class="bento-grid cols-${items.length <= 3 ? items.length || 3 : items.length === 4 ? 2 : 3}">${items.map((item, i) => `<article class="bento-card${item.span === 2 ? ' span-2' : ''}"><div class="bento-top">${item.tag ? `<span class="tag">${escape(item.tag)}</span>` : `<span class="meta mono">0${i + 1}</span>`}${item.metric ? `<strong class="bento-metric mono">${escape(item.metric)}</strong>` : ''}</div><h3>${escape(item.title)}</h3>${item.description ? `<p>${escape(item.description)}</p>` : ''}</article>`).join('')}</div>`;
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0), energy = clamp01(state.audioEnergy || 0);
          ambient(view.querySelector('canvas'), t, context, energy);
          enter(view.querySelector('.bento-head'), spring(t));
          const cards = [...view.querySelectorAll('.bento-card')];
          const spotIdx = cards.length ? Math.min(cards.length - 1, Math.floor(clamp01((prog - 0.2) / 0.72) * cards.length)) : -1;
          cards.forEach((card, i) => {
            const p = clamp01(stagger(t, i, 95));
            const lit = prog > 0.22 && i === spotIdx;
            card.classList.toggle('spotlight', lit);
            card.style.opacity = p;
            card.style.transform = `translateY(${((1 - p) * 36 + (lit ? -5 : 0)).toFixed(2)}px) scale(${(lit ? 1.028 + energy * 0.01 : 1).toFixed(4)})`;
          });
        };
      } else if (kind === 'flow-architecture') {
        const steps = (props.steps || []).slice(0, 6);
        view.classList.add('flow');
        view.innerHTML = `<canvas class="ambient"></canvas><div class="flow-head"><h2>${escape(props.title || '系统工作流')}</h2>${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}</div><div class="flow-stage"><svg class="flow-lines" viewBox="0 0 1000 120" preserveAspectRatio="none"><line class="flow-track" x1="80" y1="60" x2="920" y2="60"/><line class="flow-progress" x1="80" y1="60" x2="920" y2="60"/><circle class="flow-pulse" cx="80" cy="60" r="9"/></svg><div class="flow-nodes">${steps.map((step, i) => `<article class="flow-node"><div class="flow-step-num mono">0${i + 1}</div>${step.badge ? `<span class="badge">${escape(step.badge)}</span>` : ''}<h3>${escape(step.title)}</h3>${step.detail ? `<p>${escape(step.detail)}</p>` : ''}</article>`).join('')}</div></div>`;
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0), energy = clamp01(state.audioEnergy || 0);
          ambient(view.querySelector('canvas'), t, context, energy);
          enter(view.querySelector('.flow-head'), spring(t));
          const flowP = smoothstep(clamp01((prog - 0.08) / 0.82));
          const lineEl = view.querySelector('.flow-progress');
          const pulseEl = view.querySelector('.flow-pulse');
          const x2 = 80 + 840 * flowP;
          lineEl.setAttribute('x2', x2.toFixed(1));
          pulseEl.setAttribute('cx', x2.toFixed(1));
          pulseEl.setAttribute('r', (8 + energy * 4).toFixed(2));
          const nodes = [...view.querySelectorAll('.flow-node')];
          nodes.forEach((node, i) => {
            const threshold = nodes.length > 1 ? i / (nodes.length - 1) : 0;
            const lit = flowP + 0.06 >= threshold;
            const active = Math.abs(flowP - threshold) < (0.6 / Math.max(1, nodes.length));
            const p = clamp01(stagger(t, i, 100));
            node.classList.toggle('lit', lit);
            node.classList.toggle('active', active);
            node.style.opacity = p;
            node.style.transform = `translateY(${((1 - p) * 32 + (active ? -6 : 0)).toFixed(2)}px) scale(${(active ? 1.03 : 1).toFixed(4)})`;
          });
        };
      } else if (kind === 'problem-solution-split') {
        const problems = (props.problems || []).slice(0, 5), solutions = (props.solutions || []).slice(0, 5);
        view.classList.add('ps-split');
        view.innerHTML = `<div class="ps-head"><h2>${escape(props.title || '痛点与方案对比')}</h2></div><div class="ps-columns"><div class="ps-col ps-problem"><div class="ps-col-title"><span class="ps-dot bad"></span>${escape(props.problemTitle || '传统痛点')}</div><ul>${problems.map((text) => `<li class="ps-item"><span class="ps-mark">✕</span><span class="ps-text">${escape(text)}<i class="ps-strike"></i></span></li>`).join('')}</ul></div><div class="ps-col ps-solution"><div class="ps-col-title"><span class="ps-dot good"></span>${escape(props.solutionTitle || '升级方案')}</div><ul>${solutions.map((text) => `<li class="ps-item"><span class="ps-mark">✓</span><span class="ps-text">${escape(text)}</span></li>`).join('')}</ul></div></div>${props.takeaway ? `<div class="ps-takeaway">${escape(props.takeaway)}</div>` : ''}`;
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0);
          enter(view.querySelector('.ps-head'), spring(t));
          enter(view.querySelector('.ps-problem'), spring(t, { delayMs: 80 }));
          enter(view.querySelector('.ps-solution'), spring(t, { delayMs: 220 }));
          [...view.querySelectorAll('.ps-problem .ps-item')].forEach((el, i) => {
            const p = clamp01(stagger(t, i, 100));
            const strikeP = smoothstep(clamp01((prog - 0.35 - i * 0.08) / 0.18));
            el.querySelector('.ps-strike').style.width = `${(strikeP * 100).toFixed(1)}%`;
            el.style.opacity = (p * lerp(1, 0.52, strikeP)).toFixed(3);
          });
          [...view.querySelectorAll('.ps-solution .ps-item')].forEach((el, i) => {
            const p = clamp01(stagger(t - 260, i, 110));
            el.style.opacity = p.toFixed(3);
            el.style.transform = `translateX(${((1 - p) * 28).toFixed(2)}px)`;
          });
          const take = view.querySelector('.ps-takeaway');
          if (take) {
            const tp = clamp01(spring(t, { delayMs: Math.round((context.durationMs || 5000) * 0.56) }));
            take.style.opacity = tp;
            take.style.transform = `translateY(${((1 - tp) * 22).toFixed(2)}px) scale(${(0.95 + tp * 0.05).toFixed(4)})`;
          }
        };
      } else if (kind === 'kinetic-quote-card') {
        const quote = String(props.quote || '把复杂留给工具，把表达还给内容。');
        const hi = String(props.highlight || '').trim();
        const renderedQuote = hi && quote.includes(hi)
          ? quote.split(hi).map(escape).join(`<span class="kq-highlight">${escape(hi)}<i class="kq-underline"></i></span>`)
          : escape(quote);
        view.classList.add('kinetic-quote');
        view.innerHTML = `<canvas class="ambient"></canvas><div class="kq-inner">${props.kicker ? `<div class="badge">${escape(props.kicker)}</div>` : ''}<blockquote class="kq-text">${renderedQuote}</blockquote>${props.author ? `<div class="kq-author meta">— ${escape(props.author)}</div>` : ''}</div>`;
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0), energy = clamp01(state.audioEnergy || 0);
          ambient(view.querySelector('canvas'), t, context, energy);
          const inner = view.querySelector('.kq-inner');
          const p = clamp01(spring(t));
          inner.style.opacity = p;
          inner.style.transform = `translateY(${((1 - p) * 32).toFixed(2)}px) scale(${(lerp(0.98, 1.03, smoothstep(prog)) + energy * 0.015).toFixed(4)})`;
          const under = view.querySelector('.kq-underline');
          if (under) under.style.width = `${(smoothstep(clamp01((prog - 0.22) / 0.36)) * 100).toFixed(2)}%`;
        };
      } else if (kind === 'product-spotlight-card') {
        const fx = props.focusX ?? 0.5, fy = props.focusY ?? 0.48, fw = props.focusW ?? 0.34, fh = props.focusH ?? 0.28;
        view.classList.add('spotlight-card');
        view.innerHTML = `<canvas class="ambient"></canvas><div class="sp-head">${props.badge ? `<span class="badge">${escape(props.badge)}</span>` : ''}<h2>${escape(props.title || '核心功能聚焦')}</h2>${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}</div><div class="sp-window">${windowBar(props.windowTitle || 'Live Preview')}<div class="sp-canvas">${props.screenshot ? `<img class="sp-img" src="${escape(asset(props.screenshot, context))}">` : `<div class="sp-placeholder"><div class="sp-mock-grid"><span></span><span></span><span></span><span></span></div></div>`}<div class="sp-scanline"></div><div class="sp-reticle" style="left:${((fx - fw / 2) * 100).toFixed(2)}%;top:${((fy - fh / 2) * 100).toFixed(2)}%;width:${(fw * 100).toFixed(2)}%;height:${(fh * 100).toFixed(2)}%">${props.callout ? `<span class="sp-callout">${escape(props.callout)}</span>` : ''}</div></div></div>`;
        await Promise.all([...view.querySelectorAll('img')].map(waitImg));
        update = (t, state = {}) => {
          const prog = clamp01(state.progress || 0), energy = clamp01(state.audioEnergy || 0);
          ambient(view.querySelector('canvas'), t, context, energy);
          enter(view.querySelector('.sp-head'), spring(t));
          const win = view.querySelector('.sp-window'), wp = clamp01(spring(t, { delayMs: 120 }));
          win.style.opacity = wp;
          win.style.transform = `translateY(${((1 - wp) * 34).toFixed(2)}px) scale(${(1 + smoothstep(prog) * 0.025).toFixed(4)})`;
          const scan = view.querySelector('.sp-scanline');
          const scanY = (prog * 140 - 20) % 120;
          scan.style.top = `${scanY.toFixed(2)}%`;
          scan.style.opacity = (0.35 + Math.sin(prog * Math.PI) * 0.55).toFixed(3);
          const reticle = view.querySelector('.sp-reticle');
          const rp = smoothstep(clamp01((prog - 0.18) / 0.22));
          reticle.style.opacity = rp.toFixed(3);
          reticle.style.transform = `scale(${(lerp(1.16, 1, rp) + energy * 0.02).toFixed(4)})`;
        };
      } else throw new Error(`Unknown visual skill: ${kind}`);
      await document.fonts.ready;
    },
    seek(timeMs, frameState) { update(timeMs, frameState); },
    destroy() { for (const dispose of resources) dispose(); resources = []; root?.replaceChildren(); },
  };
}
