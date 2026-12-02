(() => {
  /**
   * Lightweight 3D-projected warped manifold echoing Plate 26's tri-axial red net.
   * Uses a close perspective camera grazing a folded organic ridge so foreground arcs
   * sweep wide while distant/folded seams compress into a dense vermilion lattice.
   */
  class RedMeshField {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: true });
      this.palette = options.palette || 'obsidian'; // 'obsidian' | 'paper'
      this.mode = options.mode || 'stage';          // 'stage' | 'field' | 'slit'
      this.reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.time = 0;
      this.visible = true;
      this.raf = null;
      this.targetFocus = { x: 0.25, y: -0.18, pinch: 1.0, tension: 1.0 };
      this.focus = { x: 0.25, y: -0.18, pinch: 1.0, tension: 1.0 };
      this.dpr = 1;
      this.w = 0;
      this.h = 0;

      this._resize = this.resize.bind(this);
      this._tick = this.tick.bind(this);

      this.ro = new ResizeObserver(this._resize);
      this.ro.observe(this.canvas);
      if (typeof IntersectionObserver !== 'undefined') {
        this.io = new IntersectionObserver(entries => {
          this.visible = entries.some(e => e.isIntersecting);
          if (this.visible && !this.reduceMotion) this.start();
          else this.stop();
        }, { threshold: 0.02 });
        this.io.observe(this.canvas);
      }
      this.resize();
      if (this.reduceMotion) this.render(0);
      else this.start();
    }

    setPalette(palette) {
      this.palette = palette;
      if (this.reduceMotion) this.render(this.time);
    }

    setFocus(nx, ny, pinch = 1.0, tension = 1.0) {
      this.targetFocus.x = nx;
      this.targetFocus.y = ny;
      this.targetFocus.pinch = pinch;
      this.targetFocus.tension = tension;
      if (this.reduceMotion) {
        this.focus = { ...this.targetFocus };
        this.render(this.time);
      }
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      this.w = Math.max(1, Math.round(rect.width));
      this.h = Math.max(1, Math.round(rect.height));
      this.canvas.width = Math.round(this.w * this.dpr);
      this.canvas.height = Math.round(this.h * this.dpr);
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      if (this.reduceMotion) this.render(this.time);
    }

    start() {
      if (this.raf || this.reduceMotion) return;
      this.lastTs = performance.now();
      this.raf = requestAnimationFrame(this._tick);
    }

    stop() {
      if (this.raf) {
        cancelAnimationFrame(this.raf);
        this.raf = null;
      }
    }

    tick(ts) {
      this.raf = null;
      if (!this.visible) return;
      const dt = Math.min(0.05, Math.max(0.001, (ts - (this.lastTs || ts)) / 1000));
      this.lastTs = ts;
      this.time += dt;
      const k = 1 - Math.exp(-dt * 4.5);
      this.focus.x += (this.targetFocus.x - this.focus.x) * k;
      this.focus.y += (this.targetFocus.y - this.focus.y) * k;
      this.focus.pinch += (this.targetFocus.pinch - this.focus.pinch) * k;
      this.focus.tension += (this.targetFocus.tension - this.focus.tension) * k;
      this.render(this.time);
      this.raf = requestAnimationFrame(this._tick);
    }

    // 3D warped manifold matching shader_new netBlob(p) + warp(p) curvature, angular kinks & ridge fold
    samplePoint(u, v, t) {
      const fx = this.focus.x;
      const fy = this.focus.y;
      const ten = this.focus.tension;

      let x = u * 2.55;
      let z = v * 2.45;
      const diag = (u * 0.76 + v * 0.65);
      const ridge = Math.exp(-Math.pow((diag - 0.12) * 1.95, 2));
      const craterDist = Math.hypot(u - (0.38 + fx * 0.24), v + (0.24 - fy * 0.24));
      const crater = Math.exp(-craterDist * craterDist * 3.8) * 0.72 * this.focus.pinch;

      let y = -0.30 * u + 0.22 * v + 0.52 * ridge - crater;

      // Multi-octave warp + sharp piecewise fold creases like Plate 26's left facets
      const w1 = Math.sin(u * 2.4 + v * 1.8 + t * 0.24) * 0.24 * ten;
      const w2 = Math.cos(v * 3.1 - u * 1.9 - t * 0.19) * 0.16 * ten;
      const kink = Math.abs(((u * 1.4 - v * 1.1 + 2.0) % 1.0) - 0.5) * 0.28 * ten;
      const fold = Math.abs(Math.sin(u * 1.85 - v * 2.15 + 0.55)) * 0.18;

      x += w2 * 0.9 + kink * 0.32;
      z += w1 * 0.85 - kink * 0.24;
      y += w1 * 0.52 - w2 * 0.42 + fold + kink * 0.25;

      const pull = Math.exp(-craterDist * 2.0) * 0.22 * this.focus.pinch;
      x -= (u - (0.38 + fx * 0.24)) * pull;
      z -= (v + (0.24 - fy * 0.24)) * pull;

      return [x, y, z];
    }

    project(pt) {
      const [px, py, pz] = pt;
      // Close grazing perspective so foreground lines sweep across lower-left to bottom edge
      const yaw = -0.62 + this.focus.x * 0.15;
      const pitch = 0.46 + this.focus.y * 0.12;
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);

      const x1 = px * cy - pz * sy;
      const z1 = px * sy + pz * cy;
      const y2 = py * cp - z1 * sp;
      const z2 = py * sp + z1 * cp + 2.15;

      if (z2 < 0.18) return null;
      const fov = Math.min(this.w, this.h) * (this.mode === 'slit' ? 1.72 : 1.24);
      const sx = this.w * (this.mode === 'field' ? 0.50 : 0.46) + (x1 / z2) * fov;
      const sy2 = this.h * (this.mode === 'slit' ? 0.54 : 0.58) - (y2 / z2) * fov;
      return [sx, sy2, z2];
    }

    render(t) {
      const ctx = this.ctx;
      const w = this.w;
      const h = this.h;
      if (w <= 0 || h <= 0) return;

      ctx.clearRect(0, 0, w, h);

      if (this.palette === 'obsidian') {
        const bg = ctx.createRadialGradient(w * 0.72, h * 0.24, w * 0.04, w * 0.35, h * 0.65, Math.max(w, h) * 1.0);
        bg.addColorStop(0, '#1a0c0c');
        bg.addColorStop(0.55, '#120809');
        bg.addColorStop(1, '#090709');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);
      }

      const isPaper = this.palette === 'paper';
      const baseRgb = isPaper ? '196, 31, 31' : '226, 42, 30';
      const glowRgb = isPaper ? '196, 31, 31' : '255, 68, 44';

      const uCount = this.mode === 'slit' ? 22 : 26;
      const vCount = this.mode === 'slit' ? 20 : 26;
      const dCount = 22;
      const steps = 54;

      const drawFamily = (samplesFn, count, weightScale = 1) => {
        for (let i = 0; i < count; i++) {
          const s = (i / (count - 1)) * 2.5 - 1.25;
          let prev = null;
          for (let j = 0; j <= steps; j++) {
            const p = (j / steps) * 2.5 - 1.25;
            const [u, v] = samplesFn(s, p);
            const pt = this.project(this.samplePoint(u, v, t));
            if (!pt) { prev = null; continue; }
            if (prev) {
              const zAvg = (prev[2] + pt[2]) * 0.5;
              const depth = Math.max(0, Math.min(1, 1 - (zAvg - 0.9) / 3.4));
              const alpha = isPaper
                ? (0.20 + depth * 0.44) * weightScale
                : (0.28 + depth * 0.68) * weightScale;
              const lw = (0.55 + depth * 1.25) * weightScale;
              ctx.beginPath();
              ctx.moveTo(prev[0], prev[1]);
              ctx.lineTo(pt[0], pt[1]);
              ctx.strokeStyle = `rgba(${depth > 0.62 ? glowRgb : baseRgb}, ${alpha.toFixed(3)})`;
              ctx.lineWidth = lw;
              ctx.stroke();
            }
            prev = pt;
          }
        }
      };

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      drawFamily((s, p) => [s, p], uCount, 1.0);
      drawFamily((s, p) => [p, s], vCount, 0.94);
      drawFamily((s, p) => {
        const u = p;
        const v = s * 1.35 - p * 0.78;
        return [Math.max(-1.28, Math.min(1.28, u)), Math.max(-1.28, Math.min(1.28, v))];
      }, dCount, 0.84);
    }

    destroy() {
      this.stop();
      this.ro.disconnect();
      this.io?.disconnect();
    }
  }

  window.RedMeshField = RedMeshField;
})();
