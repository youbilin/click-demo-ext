/**
 * Unified 1.5px stroke SVG icon helper for ClickVideo Studio.
 * Zero external dependencies — keeps every button crisp in dark & light themes.
 */

const ICON_PATHS = {
  play: '<polygon points="6.5,4.5 16,10 6.5,15.5" fill="currentColor" stroke="none"/>',
  pause: '<rect x="5.5" y="4.5" width="3" height="11" rx="1" fill="currentColor" stroke="none"/><rect x="11.5" y="4.5" width="3" height="11" rx="1" fill="currentColor" stroke="none"/>',
  prev: '<path d="M12.5 4.5 7 10l5.5 5.5"/>',
  next: '<path d="M7.5 4.5 13 10l-5.5 5.5"/>',
  close: '<path d="M5.5 5.5 14.5 14.5M14.5 5.5 5.5 14.5"/>',
  trash: '<path d="M4.5 6h11M8 6V4.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V6m1.5 0-.7 9.2a1.2 1.2 0 0 1-1.2 1.1H8.4a1.2 1.2 0 0 1-1.2-1.1L6.5 6"/>',
  copy: '<rect x="7" y="7" width="9" height="9" rx="1.6"/><path d="M13 7V5.4A1.4 1.4 0 0 0 11.6 4H5.4A1.4 1.4 0 0 0 4 5.4v6.2A1.4 1.4 0 0 0 5.4 13H7"/>',
  edit: '<path d="M13.8 4.2a1.6 1.6 0 0 1 2.2 2.2L7.4 15l-3.2.8.8-3.2 8.8-8.4z"/>',
  window: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M3 7.5h14"/>',
  keyboard: '<rect x="2.5" y="5" width="15" height="10" rx="2"/><path d="M6 8.5h1M9.5 8.5h1M13 8.5h1M6.5 12h7"/>',
  shield: '<path d="M10 3.2 16 5.6v4.2c0 3.7-2.6 6.6-6 7.6-3.4-1-6-3.9-6-7.6V5.6l6-2.4z"/>',
  themeAuto: '<circle cx="10" cy="10" r="6"/><path d="M10 4a6 6 0 0 0 0 12V4z" fill="currentColor" stroke="none"/>',
  themeLight: '<circle cx="10" cy="10" r="3.4"/><path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7l1.3 1.3M14 14l1.3 1.3M15.3 4.7 14 6M6 14l-1.3 1.3"/>',
  themeDark: '<path d="M15.8 12.2A6.5 6.5 0 0 1 7.8 4.2a6.6 6.6 0 1 0 8 8z"/>',
  image: '<rect x="3" y="4" width="14" height="12" rx="2"/><circle cx="7.2" cy="8.2" r="1.2" fill="currentColor" stroke="none"/><path d="m3.5 14 3.8-3.5 2.7 2.5 2.2-1.8 4.3 3.4"/>',
  code: '<path d="M7.5 6.5 4 10l3.5 3.5M12.5 6.5 16 10l-3.5 3.5M11 5.2l-2 9.6"/>',
  eye: '<path d="M2.5 10s2.8-4.8 7.5-4.8S17.5 10 17.5 10s-2.8 4.8-7.5 4.8S2.5 10 2.5 10z"/><circle cx="10" cy="10" r="2.2"/>',
  eyeOff: '<path d="M3 3l14 14M8.4 5.4A7.7 7.7 0 0 1 10 5.2c4.7 0 7.5 4.8 7.5 4.8a13.4 13.4 0 0 1-2.3 2.9M5.3 7.3A13.6 13.6 0 0 0 2.5 10s2.8 4.8 7.5 4.8c1.1 0 2.1-.2 3-.6"/>',
  arrowLeft: '<path d="M12.5 5 7.5 10l5 5"/>',
  arrowRight: '<path d="M7.5 5l5 5-5 5"/>',
  arrowUp: '<path d="M5 12.5 10 7.5l5 5"/>',
  arrowDown: '<path d="M5 7.5 10 12.5l5-5"/>',
};

export function iconSvg(name, size = 14) {
  const body = ICON_PATHS[name] || '';
  return `<svg viewBox="0 0 20 20" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function setIconButtonContent(button, iconName, label = '', size = 14) {
  if (!button) return;
  const svg = iconSvg(iconName, size);
  button.innerHTML = label ? `${svg}<span>${label}</span>` : svg;
}
