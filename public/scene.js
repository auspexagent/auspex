// One fixed WebGL layer behind the page: a 3D starfield that streaks into warp lines with
// scroll speed. The hero film (video) sits above it with screen blending, so its black
// background lets the stars through.
import * as THREE from './vendor/three.module.min.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const holder = document.getElementById('scene');
const bus = (window.auspex = window.auspex || {});

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'high-performance' });
} catch {
  document.documentElement.classList.add('no-gl');
}

if (renderer) {
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));
  holder.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 200);
  camera.position.set(0, 0, 8);

  const N = 1400;
  const pos = new Float32Array(N * 6);
  const star = new Float32Array(N * 3);
  const col = new Float32Array(N * 6);
  for (let i = 0; i < N; i++) {
    star[i * 3] = (Math.random() - 0.5) * 70;
    star[i * 3 + 1] = (Math.random() - 0.5) * 44;
    star[i * 3 + 2] = -90 + Math.random() * 96;
    const ice = Math.random() < 0.12;
    const b = 0.35 + Math.random() * 0.65;
    for (let k = 0; k < 2; k++) {
      col[i * 6 + k * 3] = ice ? 0.56 * b : 0.93 * b;
      col[i * 6 + k * 3 + 1] = ice ? 0.9 * b : 0.9 * b;
      col[i * 6 + k * 3 + 2] = ice ? 1.0 * b : 0.86 * b;
    }
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  sg.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const stars = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 }));
  scene.add(stars);
  const pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.BufferAttribute(star, 3));
  scene.add(new THREE.Points(pg, new THREE.PointsMaterial({ color: 0xece7dc, size: 0.05, transparent: true, opacity: 0.6 })));

  const mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  addEventListener('pointermove', (e) => {
    mouse.tx = (e.clientX / innerWidth) * 2 - 1;
    mouse.ty = (e.clientY / innerHeight) * 2 - 1;
  }, { passive: true });

  let lastY = scrollY, vel = 0, warp = 0;
  addEventListener('scroll', () => { const y = scrollY; vel += y - lastY; lastY = y; }, { passive: true });

  function size() {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  }
  size();
  addEventListener('resize', size);

  let last = 0;
  function tick(t) {
    requestAnimationFrame(tick);
    if (document.hidden) { last = t; return; }
    const dt = last ? Math.min(t - last, 50) : 16;
    last = t;

    const v = Math.abs(vel) / Math.max(dt, 1);
    vel = 0;
    warp += ((reduced ? 0 : Math.min(v * 0.9, 6)) - warp) * 0.08;
    bus.warp = warp;
    camera.fov = 35 + warp * 3.2;
    camera.updateProjectionMatrix();

    mouse.x += (mouse.tx - mouse.x) * 0.06;
    mouse.y += (mouse.ty - mouse.y) * 0.06;
    camera.position.x = mouse.x * 0.35;
    camera.position.y = -mouse.y * 0.22;
    camera.lookAt(0, 0, 0);

    const speed = (reduced ? 0 : 0.004) + warp * 0.05;
    const len = 0.02 + warp * 2.4;
    for (let i = 0; i < N; i++) {
      let z = star[i * 3 + 2] + speed * dt;
      if (z > 7.5) { z = -90; star[i * 3] = (Math.random() - 0.5) * 70; star[i * 3 + 1] = (Math.random() - 0.5) * 44; }
      star[i * 3 + 2] = z;
      const x = star[i * 3], y = star[i * 3 + 1];
      pos[i * 6] = x; pos[i * 6 + 1] = y; pos[i * 6 + 2] = z;
      pos[i * 6 + 3] = x; pos[i * 6 + 4] = y; pos[i * 6 + 5] = z - len;
    }
    sg.attributes.position.needsUpdate = true;
    pg.attributes.position.needsUpdate = true;
    stars.material.opacity = Math.min(0.9, 0.15 + warp * 0.3);

    renderer.render(scene, camera);
  }
  requestAnimationFrame(tick);
  requestAnimationFrame(() => document.documentElement.classList.add('gl-ready'));
}
