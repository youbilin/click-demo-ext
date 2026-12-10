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
function ambient(canvas, timeMs, context) {
  const ctx = canvas.getContext('2d'); canvas.width = context.width; canvas.height = context.height;
  const colors = context.theme === 'apple-ceramic' ? ['#d9e5f5', '#e6eaf6'] : context.theme === 'editorial-paper' ? ['#e4dfc8', '#dedbc4'] : ['#173955', '#24294c'];
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < 2; i++) {
    const x = canvas.width * (.75 + Math.sin(timeMs / 7000 + i * 2) * .13), y = canvas.height * (.4 + Math.cos(timeMs / 8000 + i) * .3), radius = canvas.width * .4;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius); gradient.addColorStop(0, `${colors[i]}b0`); gradient.addColorStop(1, `${colors[i]}00`);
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
        view.classList.add('hero'); view.innerHTML = `<canvas class="ambient"></canvas>${props.badge ? `<div class="badge">${escape(props.badge)}</div>` : ''}<h1>${words.map((word) => `<span class="hero-word">${escape(word)}</span>`).join('')}</h1><p>${escape(props.subtitle || '')}</p>`;
        update = (t) => { ambient(view.querySelector('canvas'), t, context); [...view.querySelectorAll('.hero-word')].forEach((el, i) => enter(el, stagger(t, i, 110))); if (view.querySelector('.badge')) enter(view.querySelector('.badge'), spring(t)); enter(view.querySelector('p'), spring(t, { delayMs: 280 })); };
      } else if (kind === 'ranking-board') {
        const items = props.items || [];
        view.classList.add('rank-layout'); view.innerHTML = `<div class="rank-heading"><div class="meta">${escape(props.edition || '')}</div><h1>${escape(props.title || '本周开源榜单')}</h1><p>${escape(props.subtitle || '')}</p></div><div class="ranking">${items.map((item, i) => `<article class="rank-row ${i === (props.activeIndex ?? 0) ? 'selected' : ''}"><span class="rank-number mono">${i + 1}</span><div><div class="rank-name">${escape(item.name)}</div><div class="rank-desc">${escape(item.description || '')}</div></div><span class="meta mono">${escape(item.stars !== undefined ? format(item.stars) : item.value || '')}</span></article>`).join('')}</div>`;
        update = (t) => { enter(view.querySelector('.rank-heading'), spring(t)); [...view.querySelectorAll('.rank-row')].forEach((el, i) => { const p = stagger(t, i, 95); el.style.opacity = clamp01(p); el.style.transform = `translateX(${(1 - p) * 65}px) scale(${i === (props.activeIndex ?? 0) ? 1 + .03 * smoothstep((t - 900) / 600) : 1})`; }); };
      } else if (kind === 'github-repo-showcase') {
        view.classList.add('repo'); view.innerHTML = `<div class="repo-copy"><div class="meta">${escape(props.owner || 'GitHub')}</div><h1>${escape(props.name || '开源项目')}</h1><p>${escape(props.description || '')}</p><div class="tags">${(props.highlights || []).map((tag) => `<span class="tag">${escape(tag)}</span>`).join('')}</div></div><div class="repo-visual"><div class="meta">GitHub Stars</div><div class="star-number"></div><canvas class="chart"></canvas><div class="language-bar">${(props.languages || []).map((lang) => `<span style="flex:${Math.max(0, Number(lang.percent) || 0)};background:${/^#[0-9a-f]{6}$/i.test(lang.color) ? lang.color : 'var(--cv-accent)'}"></span>`).join('')}</div><div class="tags">${(props.languages || []).map((lang) => `<span class="meta">${escape(lang.name)} ${escape(lang.percent)}%</span>`).join('')}</div></div>`;
        update = (t) => {
          const p = clamp01(spring(t, { delayMs: 150 })); enter(view.querySelector('.repo-copy'), spring(t));
          const panel = view.querySelector('.repo-visual'); panel.style.opacity = p; panel.style.transform = `perspective(1600px) rotateY(${lerp(-9, -2, p)}deg) translateY(${(1 - p) * 35}px)`;
          view.querySelector('.star-number').textContent = format((props.stars || 0) * smoothstep(t / 1400));
          const chart = view.querySelector('canvas'), c = chart.getContext('2d'), data = props.history || [0, props.stars || 1]; chart.width = 600; chart.height = 280;
          c.clearRect(0, 0, 600, 280); c.strokeStyle = getComputedStyle(view).getPropertyValue('--cv-accent'); c.lineWidth = 4; c.beginPath();
          const max = Math.max(1, ...data), end = clamp01(t / 1500) * (data.length - 1);
          for (let i = 0; i <= Math.ceil(end); i++) { const index = Math.min(i, end), left = Math.floor(index), value = lerp(data[left], data[Math.min(left + 1, data.length - 1)], index - left), x = index / Math.max(1, data.length - 1) * 590 + 5, y = 260 - value / max * 235; i ? c.lineTo(x, y) : c.moveTo(x, y); } c.stroke();
        };
      } else if (kind === 'code-magic-move') {
        const { getHighlighter } = await import('../runtime/dist/shiki.js'), highlighter = await getHighlighter();
        const lang = props.language || 'javascript', theme = context.theme === 'apple-ceramic' || context.theme === 'editorial-paper' ? 'github-light' : 'github-dark';
        const code = String(props.before || '').slice(0, 2400), after = String(props.after ?? props.before ?? '').slice(0, 2400);
        const tokenize = (text) => { const tokens = highlighter.codeToTokens(text, { lang, theme }).tokens; return tokens.flatMap((line, row) => { let col = 0; return line.flatMap((token) => Array.from(token.content, (character) => ({ character, row, col: col++, color: token.color }))); }); };
        const beforeChars = tokenize(code), afterChars = tokenize(after), available = new Map();
        afterChars.forEach((item) => { if (!available.has(item.character)) available.set(item.character, []); available.get(item.character).push(item); });
        view.classList.add('code-scene'); view.innerHTML = `<h2>${escape(props.title || '让代码更清晰')}</h2><div class="code-window">${windowBar(props.fileName || `example.${lang === 'typescript' ? 'ts' : 'js'}`)}<div class="code-body"><div class="line-focus"></div></div></div>`;
        const body = view.querySelector('.code-body'), glyphs = [];
        for (const from of beforeChars) { const to = available.get(from.character)?.shift(); const el = document.createElement('span'); el.className = 'code-char'; el.textContent = from.character; el.style.color = from.color; body.append(el); glyphs.push({ el, from, to }); }
        for (const list of available.values()) for (const to of list) { const el = document.createElement('span'); el.className = 'code-char'; el.textContent = to.character; el.style.color = to.color; body.append(el); glyphs.push({ el, to }); }
        update = (t, state) => {
          const fallbackFont = context.width < context.height ? context.width * .027 : Math.min(32, Math.max(13, context.width * .0155));
          const computedFont = parseFloat(getComputedStyle(body).fontSize);
          const morph = smoothstep((state.progress - .3) / .35), font = computedFont >= 6 ? computedFont : fallbackFont, cw = font * .6, lh = font * 1.65;
          for (const { el, from, to } of glyphs) { const first = from || to, last = to || from; el.style.transform = `translate(${lerp(first.col, last.col, morph) * cw}px,${lerp(first.row, last.row, morph) * lh}px)`; el.style.opacity = from && to ? 1 : from ? 1 - morph : morph; if (to && morph > .5) el.style.color = to.color; else if (from) el.style.color = from.color; }
          const focus = view.querySelector('.line-focus'); focus.style.top = `${Math.max(0, (props.focusLine || 1) - 1) * lh}px`; focus.style.height = `${lh}px`; enter(view.querySelector('.code-window'), spring(t));
        };
      } else if (kind === 'terminal-replay') {
        view.classList.add('code-scene'); view.innerHTML = `<h2>${escape(props.title || '从命令开始')}</h2><div class="code-window">${windowBar(props.windowTitle || 'Terminal')}<div class="terminal"></div></div>`;
        const commands = props.commands || [], delays = commands.map((item, i) => item.startMs ?? i * 1900);
        const ansi = (text) => { let color = 'var(--cv-muted)'; return String(text).split(/(\x1b\[[0-9;]*m)/).map((part) => { if (part.startsWith('\x1b[')) { const n = Number(part.slice(2, -1)); color = ({ 31: '#ed8796', 32: '#a6da95', 33: '#eed49f', 34: '#8aadf4', 36: '#91d7e3' })[n] || 'var(--cv-muted)'; return ''; } return `<span style="color:${color}">${escape(part)}</span>`; }).join(''); };
        update = (t) => { view.querySelector('.terminal').innerHTML = commands.map((item, i) => { const local = t - delays[i]; if (local < 0) return ''; const chars = Array.from(item.command || ''), k = Math.min(chars.length, Math.floor(local / (props.charDelayMs || 45))); return `<div class="terminal-command"><span style="color:var(--cv-accent)">$ </span>${escape(chars.slice(0, k).join(''))}${k < chars.length ? `<span class="terminal-caret" style="opacity:${.4 + .6 * (Math.cos(t / 530 * Math.PI * 2) + 1) / 2}">&nbsp;</span>` : ''}</div>${local > chars.length * (props.charDelayMs || 45) + 150 ? `<div class="terminal-output">${ansi(item.output || '')}</div>` : ''}`; }).join(''); enter(view.querySelector('.code-window'), spring(t)); };
      } else if (kind === 'metric-counter') {
        view.classList.add('metric'); view.innerHTML = `<div><div class="meta">${escape(props.label || '')}</div><div class="metric-value"></div><h2>${escape(props.title || '看见变化')}</h2><p>${escape(props.subtitle || '')}</p></div><canvas class="chart"></canvas>`;
        const { line, curveMonotoneX } = await import('../runtime/dist/d3-shape.js');
        update = (t) => { const p = smoothstep(t / 1600); view.querySelector('.metric-value').textContent = `${format(lerp(props.from || 0, props.value || 0, p))}${props.unit || ''}`;
          const canvas = view.querySelector('canvas'), c = canvas.getContext('2d'), data = props.series || [props.from || 0, props.value || 1]; canvas.width = 600; canvas.height = 400; const max = Math.max(1, ...data);
          c.strokeStyle = getComputedStyle(view).getPropertyValue('--cv-accent'); c.lineWidth = 5; c.save(); c.beginPath(); c.rect(0, 0, 600 * p, 400); c.clip(); const path = line((_, i) => i / Math.max(1, data.length - 1) * 570 + 15, (d) => 360 - d / max * 300).curve(curveMonotoneX)(data); c.stroke(new Path2D(path)); c.restore(); };
      } else if (kind === 'device-3d-stage') {
        const THREE = await import('../runtime/dist/three.js');
        view.classList.add('device'); view.innerHTML = `<h2>${escape(props.title || '聚焦产品')}</h2><p>${escape(props.subtitle || '')}</p><div class="device-viewport"></div>`;
        const container = view.querySelector('.device-viewport'), renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(1); renderer.setSize(container.clientWidth, container.clientHeight); container.append(renderer.domElement);
        const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, container.clientWidth / container.clientHeight, .1, 100); camera.position.set(0, .15, 6);
        const group = new THREE.Group(), ratio = props.device === 'phone' ? 9 / 16 : 16 / 10, w = props.device === 'phone' ? 1.5 : 3.7, h = w / ratio;
        const glass = new THREE.MeshPhysicalMaterial({ color: 0x6e8399, metalness: .4, roughness: .24, transparent: true, opacity: .78 });
        const frame = new THREE.Mesh(new THREE.BoxGeometry(w + .15, h + .15, .12), glass); group.add(frame);
        let texture;
        if (props.screenshot) { const img = await image(props.screenshot, context); texture = new THREE.Texture(img); texture.needsUpdate = true; }
        else { const placeholder = document.createElement('canvas'); placeholder.width = 800; placeholder.height = 500; const c = placeholder.getContext('2d'); c.fillStyle = '#152233'; c.fillRect(0, 0, 800, 500); c.strokeStyle = '#375574'; c.lineWidth = 2; c.strokeRect(50, 50, 700, 400); c.fillStyle = '#cad7e7'; c.font = '24px sans-serif'; c.textAlign = 'center'; c.fillText('Product screenshot', 400, 250); texture = new THREE.CanvasTexture(placeholder); }
        texture.colorSpace = THREE.SRGBColorSpace;
        const screenMaterial = new THREE.MeshBasicMaterial({ map: texture }), screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), screenMaterial); screen.position.z = .065; group.add(screen); scene.add(group);
        scene.add(new THREE.AmbientLight(0xffffff, 1.7)); const light = new THREE.DirectionalLight(0xffffff, 3); light.position.set(1, 3, 5); scene.add(light);
        update = (t, state) => { const p = clamp01(spring(t)); group.rotation.set(-.08, lerp(-.28, -.08, smoothstep(state.progress)), .02); group.position.y = (1 - p) * -.5; camera.position.z = lerp(6.5, 5.7, smoothstep(state.progress)); renderer.render(scene, camera); };
        resources.push(() => { frame.geometry.dispose(); glass.dispose(); screen.geometry.dispose(); screenMaterial.dispose(); texture.dispose(); renderer.dispose(); renderer.forceContextLoss(); });
      } else if (kind === 'split-compare') {
        view.classList.add('compare'); view.innerHTML = `<h2>${escape(props.title || '前后变化，一眼看清')}</h2><div class="compare-frame"><div class="compare-pane"><span>${escape(props.beforeLabel || 'Before')}</span>${props.beforeImage ? `<img src="${escape(asset(props.beforeImage, context))}">` : ''}<div class="compare-label">${escape(props.beforeLabel || 'Before')}</div></div><div class="compare-pane after"><span>${escape(props.afterLabel || 'After')}</span>${props.afterImage ? `<img src="${escape(asset(props.afterImage, context))}">` : ''}<div class="compare-label">${escape(props.afterLabel || 'After')}</div></div><div class="compare-handle"></div></div>`;
        await Promise.all([...view.querySelectorAll('img')].map(waitImg));
        update = (t, state) => { const position = lerp(.15, .85, smoothstep(state.progress)); view.querySelector('.after').style.clipPath = `inset(0 0 0 ${position * 100}%)`; view.querySelector('.compare-handle').style.left = `${position * 100}%`; enter(view.querySelector('.compare-frame'), spring(t)); };
      } else if (kind === 'news-editorial') {
        view.classList.add('editorial'); view.innerHTML = `<div class="editorial-copy"><div class="meta">${escape(props.source || '')}</div><h1>${escape(props.title || '值得关注的新进展')}</h1><p>${escape(props.summary || '')}</p></div><div class="editorial-data"><div class="quote"><span class="quote-mark"></span><span class="quote-text">${escape(props.quote || '')}</span></div><div class="tags">${(props.facts || []).map((fact) => `<span class="tag">${escape(fact)}</span>`).join('')}</div></div>`;
        update = (t) => { enter(view.querySelector('.editorial-copy'), spring(t)); enter(view.querySelector('.editorial-data'), spring(t, { delayMs: 180 })); view.querySelector('.quote-mark').style.width = `${clamp01((t - 700) / 1000) * 100}%`; };
      } else if (kind === 'outro-cta') {
        view.classList.add('outro'); view.innerHTML = `${props.logo ? `<img class="brand-logo" src="${escape(asset(props.logo, context))}">` : ''}<h1>${escape(props.title || '现在，开始你的演示')}</h1><p>${escape(props.subtitle || '')}</p>${props.url ? `<div class="outro-address mono">${escape(props.url)}</div>` : ''}`;
        await Promise.all([...view.querySelectorAll('img')].map(waitImg));
        update = (t, state) => { [...view.children].forEach((el, i) => enter(el, stagger(t, i, 100))); view.style.opacity = 1 - smoothstep((state.progress - .88) / .12); };
      } else throw new Error(`Unknown visual skill: ${kind}`);
      await document.fonts.ready;
    },
    seek(timeMs, frameState) { update(timeMs, frameState); },
    destroy() { for (const dispose of resources) dispose(); resources = []; root?.replaceChildren(); },
  };
}
