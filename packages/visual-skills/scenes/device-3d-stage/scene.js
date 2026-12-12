import { clamp01, createDevice3DRig, lerp, smoothstep, springPreset } from 'cv/kit';
import { escape, loadImage, mountSceneShell } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, rig = null;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'device', context, props);
      content = shell.content;

      content.innerHTML = `
        <div class="device-head">
          <h2>${escape(props.title || '聚焦产品')}</h2>
          ${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}
        </div>
        <div class="device-viewport"></div>
      `;
      const vp = content.querySelector('.device-viewport');
      const rect = vp.getBoundingClientRect();
      const vw = Math.max(320, Math.round(rect.width || context.width * 0.86));
      const vh = Math.max(220, Math.round(rect.height || context.height * 0.68));
      const accent = getComputedStyle(shell.view).getPropertyValue('--cv-accent').trim() || '#38bdf8';

      // Build crisp placeholder screen if no screenshot supplied
      let screenSource = null;
      if (props.screenshot) {
        screenSource = await loadImage(props.screenshot, context);
      } else {
        const placeholder = document.createElement('canvas');
        placeholder.width = 960;
        placeholder.height = 600;
        const c = placeholder.getContext('2d');
        c.fillStyle = '#0f172a';
        c.fillRect(0, 0, 960, 600);
        c.fillStyle = '#1e293b';
        c.fillRect(42, 42, 220, 516);
        c.fillRect(290, 42, 628, 120);
        c.fillRect(290, 190, 628, 368);
        c.fillStyle = accent;
        c.fillRect(322, 84, 180, 18);
        c.fillStyle = '#94a3b8';
        c.fillRect(322, 114, 320, 12);
        screenSource = placeholder;
      }

      const isPhone = props.device === 'phone' || props.variant === 'phone-float';
      rig = createDevice3DRig({
        width: vw,
        height: vh,
        context,
        device: isPhone ? 'phone' : 'laptop',
        chassisColor: context.theme === 'apple-ceramic' ? '#d4d8e0' : '#1f2937',
        accentColor: accent,
      });
      rig.setScreenSource(screenSource);
      vp.append(rig.canvas);
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? 0);
      const head = content.querySelector('.device-head');
      const hp = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      head.style.opacity = hp.toFixed(4);
      head.style.transform = `translate(0, ${((1 - hp) * 18).toFixed(2)}px)`;

      const focusCue = shell.ch.atCue('focus', { fallbackRatio: 0.45, durationMs: 700, preset: 'quart' });
      const fp = clamp01(focusCue(timeMs));
      const yaw = lerp(-0.34, 0.16, smoothstep(prog));
      const pitch = lerp(0.10, 0.04, fp);
      const zoom = lerp(0.95, 1.18, smoothstep(prog) * 0.65 + fp * 0.35);
      rig?.render(timeMs, { orbitYaw: yaw, orbitPitch: pitch, zoom, floatAmp: 0.045 });
    },
    getFocusAnchor() {
      return rig?.getScreenBounds?.() || { x: 0.2, y: 0.22, w: 0.6, h: 0.56, cx: 0.5, cy: 0.5, kind: 'screen' };
    },
    destroy() {
      rig?.dispose?.();
      rig = null;
      document.getElementById('root')?.replaceChildren();
    },
  };
}
