// One fixed canvas behind the page: a starfield drifting slowly toward the viewer. Plain 2D canvas with the
// same camera as before (35° field of view, eye at z = 8), so it needs no WebGL library.
// The hero film sits above it with screen blending, so its black background lets the stars through.
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const holder = document.getElementById('scene');
const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d', { alpha: true });

if (holder && ctx) {
  holder.append(canvas);
  const N = 1400;
  const EYE = 8, NEAR = 0.1, FAR = -90;
  const TAN = Math.tan((35 / 2) * Math.PI / 180);
  const xs = new Float32Array(N), ys = new Float32Array(N), zs = new Float32Array(N);
  const tint = new Array(N);
  const place = (i, z) => { xs[i] = (Math.random() - 0.5) * 70; ys[i] = (Math.random() - 0.5) * 44; zs[i] = z; };
  for (let i = 0; i < N; i++) {
    place(i, FAR + Math.random() * 96);
    const b = 0.35 + Math.random() * 0.65;
    // Most stars are bone white, about one in eight is ice blue, as in the old field.
    tint[i] = Math.random() < 0.12 ? `rgba(142,230,255,${(0.6 * b).toFixed(2)})` : `rgba(236,231,220,${(0.6 * b).toFixed(2)})`;
  }

  let w = 0, h = 0, dpr = 1, f = 0;
  function size() {
    dpr = Math.min(devicePixelRatio || 1, 1.75);
    w = innerWidth; h = innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = '100%'; canvas.style.height = '100%';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    f = (h / 2) / TAN;
  }
  size();
  addEventListener('resize', size);

  const mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  addEventListener('pointermove', (e) => {
    mouse.tx = (e.clientX / innerWidth) * 2 - 1;
    mouse.ty = (e.clientY / innerHeight) * 2 - 1;
  }, { passive: true });

  let last = 0;
  function tick(t) {
    requestAnimationFrame(tick);
    if (document.hidden) { last = t; return; }
    const dt = last ? Math.min(t - last, 50) : 16;
    last = t;
    mouse.x += (mouse.tx - mouse.x) * 0.06;
    mouse.y += (mouse.ty - mouse.y) * 0.06;
    const cx = mouse.x * 0.12, cy = -mouse.y * 0.08;
    const speed = reduced ? 0 : 0.004;

    ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < N; i++) {
      let z = zs[i] + speed * dt;
      if (z > 7.5) { place(i, FAR); z = FAR; }
      zs[i] = z;
      const d = EYE - z;
      if (d < NEAR) continue;
      const sx = w / 2 + (xs[i] - cx) * f / d;
      const sy = h / 2 - (ys[i] - cy) * f / d;
      if (sx < -4 || sy < -4 || sx > w + 4 || sy > h + 4) continue;
      // Same size rule as a 0.05-unit point with perspective: 0.05 × (h / 2) / depth, in CSS pixels.
      const s = Math.max(0.6, 0.05 * (h / 2) / d);
      ctx.fillStyle = tint[i];
      ctx.fillRect(sx - s / 2, sy - s / 2, s, s);
    }
  }
  requestAnimationFrame(tick);
  requestAnimationFrame(() => document.documentElement.classList.add('gl-ready'));
}
