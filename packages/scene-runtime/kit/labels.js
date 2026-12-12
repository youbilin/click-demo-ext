const directions = { NE:[1,-1], E:[1,0], SE:[1,1], N:[0,-1], S:[0,1], NW:[-1,-1], W:[-1,0], SW:[-1,1] };
const overlap = (a,b) => a.x < b.x+b.w && b.x < a.x+a.w && a.y < b.y+b.h && b.y < a.y+a.h;
const priority = item => item.priority ?? ({ event:100, emphasized:90, unit:80, river:10 }[item.kind] ?? 60-(item.rank ?? 1));

// Obstacles and the subtitle band live in screen pixels; anchors live in world units.
export function createLabels(ctx, { subtitleFraction = 0.18, paper = '#f3edda', ink = '#2e332e' } = {}) {
  const items = new Map(), obstacles = [];
  let rows = [];
  function add(item) {
    if (!item.id || items.has(item.id) || !item.text || !Array.isArray(item.anchor) || item.anchor.length !== 2 || !item.anchor.every(Number.isFinite)) throw new Error('Invalid or duplicate label');
    items.set(item.id, { ...item, anchor: [...item.anchor] });
  }
  function obstacle(rect) {
    if (![rect.x,rect.y,rect.w,rect.h].every(Number.isFinite) || rect.w <= 0 || rect.h <= 0) throw new Error('Expected a screen rectangle');
    obstacles.push({ ...rect });
  }
  function layout({ center, zoom }) {
    const { width, height } = ctx.canvas, bottom = height*(1-subtitleFraction);
    const boxes = [...obstacles];
    ctx.save();
    rows = [...items.values()].sort((a,b) => priority(b)-priority(a)).map(item => {
      const { id, text, anchor } = item;
      const px = width/2 + (anchor[0]-center[0])*zoom, py = height/2 + (anchor[1]-center[1])*zoom;
      if (zoom < (item.minZoom ?? 0) || px < 0 || px > width || py < 0 || py > bottom) return { id, visible:false, reason:'outside-view' };
      const size = item.fontSize ?? (item.kind === 'event' ? 26 : 22);
      const font = `${size}px sans-serif`;
      ctx.font = font;
      const w = Math.ceil(ctx.measureText(text).width)+12, h = size+12;
      const order = new Set([...(item.prefer || []), ...Object.keys(directions)]);
      for (const gap of [7,32,56]) for (const key of order) {
        if (!Object.hasOwn(directions,key)) continue;
        const [dx,dy] = directions[key];
        const x = px + dx*(gap+w/2)-w/2, y = py + dy*(gap+h/2)-h/2;
        const box = {x,y,w,h};
        if (x < 0 || y < 0 || x+w > width || y+h > bottom || boxes.some(b => overlap(b,box))) continue;
        boxes.push(box);
        return { id, visible:true, text, font, box, leader: gap > 7 ? [px,py,px+dx*gap,py+dy*gap] : null };
      }
      return { id, visible:false, reason:'collision' };
    });
    ctx.restore();
    return rows;
  }
  function draw() {
    ctx.save(); ctx.setTransform(1,0,0,1,0,0);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    for (const { visible, text, font, box, leader } of rows) {
      if (!visible) continue;
      if (leader) {
        ctx.lineWidth = 0.8; ctx.strokeStyle = ink; ctx.beginPath();
        ctx.moveTo(leader[0],leader[1]); ctx.lineTo(leader[2],leader[3]); ctx.stroke();
      }
      const x = box.x+box.w/2, y = box.y+box.h/2;
      ctx.font = font; ctx.lineWidth = 3; ctx.strokeStyle = paper; ctx.fillStyle = ink;
      ctx.strokeText(text,x,y); ctx.fillText(text,x,y);
    }
    ctx.restore();
  }
  return { add, obstacle, layout, draw, report: () => rows.filter(row => !row.visible) };
}
