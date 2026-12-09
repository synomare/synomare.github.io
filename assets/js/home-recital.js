(() => {
  function pad(n) { return n < 10 ? '0' + n : n; }
  const d = document.getElementById('d');
  if (d) {
    const now = new Date(Date.now() + (9 * 60 + new Date().getTimezoneOffset()) * 60000);
    d.textContent = now.getFullYear() + '.' + pad(now.getMonth() + 1) + '.' + pad(now.getDate());
  }
  const y = document.getElementById('year');
  if (y) y.textContent = new Date().getFullYear();

  const copy = document.querySelector('.copy');
  if (!copy) return;

  copy.classList.add('tight');
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.parentNode && n.parentNode.closest && n.parentNode.closest('.stage-mark')) {
        return NodeFilter.FILTER_REJECT;
      }
      return n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    }
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);

  function classify(cp) {
    if ((cp >= 0x0041 && cp <= 0x024F) || (cp >= 0x0030 && cp <= 0x0039)) return 'latin';
    if (cp >= 0x3040 && cp <= 0x309F) return 'hira';
    if (cp >= 0x30A0 && cp <= 0x30FF) return 'kata';
    if (cp >= 0x4E00 && cp <= 0x9FFF) return 'kanji';
    return 'other';
  }

  function intentFactor(start) {
    let ax = 1, ay = 1, at = 1;
    let el = start;
    while (el && el !== copy) {
      if (el.classList && el.classList.contains('muted')) { ax *= 0.75; ay *= 0.80; at *= 0.80; }
      const di = el.getAttribute && el.getAttribute('data-intent');
      if (di === 'calm') { ax *= 0.70; ay *= 0.78; at *= 0.78; }
      if (di === 'loud') { ax *= 1.35; ay *= 1.25; at *= 1.20; }
      if (el.nodeName === 'A' || di === 'link') { ax *= 0.95; ay *= 0.95; }
      el = el.parentNode;
    }
    return { ax, ay, at };
  }

  function quant(x, step) { return Math.round(x / step) * step; }
  const graphemeSegmenter = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
    ? new Intl.Segmenter('ja', { granularity: 'grapheme' })
    : null;

  function toGraphemes(str) {
    if (graphemeSegmenter) {
      return Array.from(graphemeSegmenter.segment(str), entry => entry.segment);
    }
    return Array.from(str);
  }

  const punctStr = '、。，．！？・：；（）［］｛｝「」『』—…‥,.!?;:(){}[]—–…‥';
  const stepS = 0.005, stepE = 0.002;
  let globalIndex = 0;
  let prevGlyph = null;      // last glyph created, across text nodes (for kinsoku)

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.parentNode && node.parentNode.nodeName === 'P') {
      // Cap delay per paragraph so lower stages never linger blurred with bare link underlines.
      globalIndex = Math.min(globalIndex, 40);
    }
    const text = node.nodeValue;
    const frag = document.createDocumentFragment();
    let lastGlyph = null;
    const chars = toGraphemes(text);
    for (let j = 0; j < chars.length; j++) {
      const ch = chars[j];
      const cp = ch.codePointAt(0);
      if (cp === 32 || cp === 9 || cp === 10 || cp === 13 || cp === 160) {
        frag.appendChild(document.createTextNode(ch));
        lastGlyph = null;   // never bind across a space (it would reorder the text)
        prevGlyph = null;
        continue;
      }
      const isPunct = punctStr.indexOf(ch) !== -1;
      const cls = classify(cp);
      const span = document.createElement('span');
      const r1 = (Math.abs(Math.sin((j + 1) * (cp + 1) * 12.9898)) * 43758.5453) % 1;
      const r2 = (Math.abs(Math.sin((j + 1) * (cp + 1) * 78.233)) * 96485.3321) % 1;
      const F = intentFactor(node.parentNode);
      let sxMin = 0.78, sxRange = 0.56, syMin = 0.82, syRange = 0.40;
      if (isPunct) { sxMin = 0.97; sxRange = 0.06; syMin = 0.97; syRange = 0.06; }
      else if (cls === 'latin') { sxMin = 0.86; sxRange = 0.38; syMin = 0.88; syRange = 0.30; }
      else if (cls === 'hira' || cls === 'kata') { sxMin = 0.76; sxRange = 0.52; syMin = 0.84; syRange = 0.36; }
      else if (cls === 'kanji') { sxMin = 0.72; sxRange = 0.56; syMin = 0.80; syRange = 0.40; }
      sxRange *= F.ax; syRange *= F.ay;
      let sx = quant(sxMin + sxRange * r1, stepS);
      let sy = quant(syMin + syRange * r2, stepS);
      let tx = quant((r1 - 0.5) * 0.026 * F.ax, stepE);
      let ty = quant((r2 - 0.5) * 0.056 * F.at, stepE);
      span.style.setProperty('--sx', sx.toFixed(3));
      span.style.setProperty('--sy', sy.toFixed(3));
      span.style.setProperty('--tx', tx.toFixed(3) + 'em');
      span.style.setProperty('--ty', ty.toFixed(3) + 'em');
      span.dataset.lensX = ((r1 * 2) - 1).toFixed(3);
      span.dataset.lensY = ((r2 * 2) - 1).toFixed(3);
      const r3 = (Math.abs(Math.sin((j + 1) * (cp + 1) * 192.456)) * 83521.123) % 1;
      const r4 = (Math.abs(Math.sin((j + 1) * (cp + 1) * 421.887)) * 274922.522) % 1;
      const geo = r3 > 0.68;
      span.dataset.lensMode = geo ? 'geo' : 'organic';
      span.dataset.lensStepX = (geo ? 0.22 + r3 * 0.28 : 0.16 + r3 * 0.10).toFixed(3);
      span.dataset.lensStepY = (geo ? 0.26 + r4 * 0.32 : 0.20 + r4 * 0.12).toFixed(3);
      span.dataset.lensBlend = (geo ? 0.58 + r4 * 0.24 : 0.18 + r4 * 0.20).toFixed(3);
      span.style.setProperty('--i', Math.min(globalIndex++, 90));
      let cn = 'c';
      if (isPunct) cn += ' punct';
      if (cls === 'latin') cn += ' latin';
      span.className = cn;
      span.textContent = ch;
      // kinsoku: every glyph is its own inline-block, so the browser cannot keep
      // punctuation off the start of a line. Bind a mark to the glyph before it.
      if (isPunct && lastGlyph && lastGlyph.parentNode === frag) {
        const bind = document.createElement('span');
        bind.className = 'kb';
        frag.replaceChild(bind, lastGlyph);
        bind.appendChild(lastGlyph);
        bind.appendChild(span);
      } else if (isPunct && lastGlyph && lastGlyph.parentNode && lastGlyph.parentNode.className === 'kb') {
        lastGlyph.parentNode.appendChild(span);      // runs like 「。」」 stay together
      } else if (isPunct && j === 0 && prevGlyph && prevGlyph.parentNode
          && !node.parentNode.closest('a') && !prevGlyph.closest('a')
          && prevGlyph.closest('p') === node.parentNode.closest('p')) {
        // the mark opens a new element (e.g. a grey .muted run): move it next to the
        // previous glyph and keep its own colour through the same class
        if (node.parentNode.closest('.muted') && !prevGlyph.closest('.muted')) span.classList.add('muted');
        let bind = prevGlyph.parentNode;
        if (bind.className !== 'kb') {
          bind = document.createElement('span');
          bind.className = 'kb';
          prevGlyph.parentNode.replaceChild(bind, prevGlyph);
          bind.appendChild(prevGlyph);
        }
        bind.appendChild(span);
      } else {
        frag.appendChild(span);
      }
      lastGlyph = span;
      prevGlyph = span;
    }
    node.parentNode.replaceChild(frag, node);
  }

  const letters = Array.prototype.slice.call(copy.querySelectorAll('.c'));
  if (!letters.length) return;
  let metrics = [];
  let metricsDirty = true;
  let raf = null;
  let activePointerId = null;
  const pointer = { x: 0, y: 0, targetX: 0, targetY: 0, strength: 0, active: false, type: 'mouse' };
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) return;

  function measure() {
    const scrollX = window.scrollX || window.pageXOffset;
    const scrollY = window.scrollY || window.pageYOffset;
    const prev = metrics;
    metrics = letters.map((el, idx) => {
      const rect = el.getBoundingClientRect();
      const old = prev[idx];
      // keep spring state across re-measures (fonts.ready / resize) so nothing snaps
      const keep = old && old.el === el
        ? {
          toggled: old.toggled, hovered: old.hovered,
          sx: old.sx, sy: old.sy, vx: old.vx, vy: old.vy,
          tx: old.tx, ty: old.ty, push: old.push, active: old.active,
          currentIntensity: old.currentIntensity,
          lastIx: old.lastIx, lastIy: old.lastIy, lastPx: old.lastPx,
          lastIz: old.lastIz, lastEntangled: old.lastEntangled, lastLive: old.lastLive
        }
        : null;
      const pushNow = keep && keep.push ? keep.push : 0;
      return Object.assign({
        el,
        id: idx,
        absX: rect.left + rect.width / 2 + scrollX - pushNow,
        absY: rect.top + rect.height / 2 + scrollY,
        // untransformed box, so measuring mid-animation does not inflate the base size
        baseW: Math.max(8, el.offsetWidth || rect.width),
        baseH: Math.max(10, el.offsetHeight || rect.height),
        seedX: parseFloat(el.dataset.lensX || 0),
        seedY: parseFloat(el.dataset.lensY || 0),
        mode: el.dataset.lensMode || 'organic',
        stepX: parseFloat(el.dataset.lensStepX || '0.28'),
        stepY: parseFloat(el.dataset.lensStepY || '0.34'),
        blend: parseFloat(el.dataset.lensBlend || '0.32'),
        sx: 1, sy: 1, vx: 0, vy: 0, tx: 1, ty: 1, push: 0, pushT: 0,
        active: false,
        toggled: false,
        hovered: false,
        currentIntensity: 0,
        lastIx: '', lastIy: '', lastPx: '', lastIz: '',
        lastEntangled: false, lastLive: false
      }, keep || {});
    });
    metricsDirty = false;
  }

  function emitActiveGlyphs(scrollX, scrollY) {
    if (typeof window.SYNOMARE_ON_ACTIVE_GLYPHS !== 'function') return;
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const activeList = [];
    for (let i = 0; i < metrics.length; i++) {
      const info = metrics[i];
      if (info.currentIntensity <= 0.06) continue;
      const sx = info.sx;
      const sy = info.sy;
      const cx = info.absX + (info.push || 0) - scrollX;
      // glyphs grow from a 78% origin, so their visual centre rises as they scale
      const cy = info.absY - scrollY - 0.28 * info.baseH * (sy - 1);
      const w = Math.max(10, info.baseW * sx);
      const h = Math.max(12, info.baseH * sy);
      activeList.push({
        id: info.id,
        x: cx,
        y: cy,
        w,
        h,
        seedX: info.seedX,
        seedY: info.seedY,
        intensity: info.currentIntensity,
        pageY: cy + scrollY,   // lets the mesh re-place this glyph at each frame's scroll
        nx: (cx / vw) * 2 - 1,
        ny: -((cy / vh) * 2 - 1)
      });
    }
    // v6: every enlarged glyph gets threads; mesh culls off-screen glyphs per frame
    // using pageY so scrolling never has to wake this loop.
    const MAX = 400;
    let selected = activeList;
    if (activeList.length > MAX) {
      const step = activeList.length / MAX;
      selected = [];
      for (let k = 0; k < MAX; k++) selected.push(activeList[Math.floor(k * step)]);
    }
    window.SYNOMARE_ON_ACTIVE_GLYPHS(selected, {
      x: pointer.x,
      y: pointer.y,
      strength: pointer.strength,
      active: pointer.active
    });
  }

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(update);
  }

  function scheduleMeasure() {
    metricsDirty = true;
    if (pointer.active || pointer.strength > 0.001) schedule();
  }

  // v6: frame-rate independent springs. Each glyph's X/Y stretch follows its own
  // slightly under-damped spring toward a target fixed at toggle time, so 'geo'
  // glyphs settle onto their stepped size instead of stair-jittering on the way.
  let lastT = 0;
  const STIFF = 120;   // spring stiffness (1/s^2)
  const DAMP = 15.5;   // ~0.7 damping ratio -> small organic overshoot, no wobble
  const PUSH = 0.42;   // share of a glyph's extra width handed to its line neighbours

  function targetStretch(info) {
    const directional = info.seedX * 0.5;
    let sx = 1 + (1.48 + info.seedX * 0.85 + directional * 0.42);
    let sy = 1 + (1.82 + info.seedY * 1.05 - directional * 0.36);
    if (info.mode === 'geo') {
      const blend = Math.min(0.94, Math.max(0.42, info.blend + 0.35));
      const sxStep = 1 + Math.round((sx - 1) / info.stepX) * info.stepX;
      const syStep = 1 + Math.round((sy - 1) / info.stepY) * info.stepY;
      sx = sx * (1 - blend) + sxStep * blend;
      sy = sy * (1 - blend) + syStep * blend;
    }
    return [Math.max(1, Math.min(8, sx)), Math.max(1, Math.min(9, sy))];
  }

  function stepSpring(info, dt) {
    const tx = info.toggled ? info.tx : 1;
    const ty = info.toggled ? info.ty : 1;
    // Fast skip when already converged at rest or target
    if (info.sx === tx && info.sy === ty && info.vx === 0 && info.vy === 0) {
      return false;
    }
    const ax = STIFF * (tx - info.sx) - DAMP * info.vx;
    const ay = STIFF * (ty - info.sy) - DAMP * info.vy;
    info.vx += ax * dt; info.vy += ay * dt;
    info.sx += info.vx * dt; info.sy += info.vy * dt;
    // never shrink below rest size (an undershoot reads as a twitch)
    if (info.sx < 1) { info.sx = 1; info.vx = Math.max(0, info.vx); }
    if (info.sy < 1) { info.sy = 1; info.vy = Math.max(0, info.vy); }
    const moving = Math.abs(tx - info.sx) + Math.abs(ty - info.sy) + Math.abs(info.vx) + Math.abs(info.vy) > 0.002;
    if (!moving) {
      info.sx = tx; info.sy = ty; info.vx = 0; info.vy = 0;
    }
    const span = Math.max(0.001, (info.tx || 2) - 1);
    info.currentIntensity = Math.max(0, Math.min(1.1, (info.sx - 1) / span));
    return moving;
  }

  let pushDirty = false;
  let lastEmitDirty = false;

  function update(now) {
    raf = null;
    if (metricsDirty) { measure(); pushDirty = true; lastEmitDirty = true; }
    const t = typeof now === 'number' ? now : performance.now();
    const dt = Math.min(0.034, Math.max(0.004, lastT ? (t - lastT) / 1000 : 0.016));
    lastT = t;
    const kP = 1 - Math.exp(-dt * 16);
    pointer.x += (pointer.targetX - pointer.x) * kP;
    pointer.y += (pointer.targetY - pointer.y) * kP;
    pointer.strength += ((pointer.active ? 1 : 0) - pointer.strength) * (1 - Math.exp(-dt * 10));
    if (!pointer.active && pointer.strength <= 0.002) pointer.strength = 0;

    // Hysteresis: toggle on entering r, re-arm only after leaving r * 1.35, so a hand
    // resting at a glyph's edge no longer flickers it on and off.
    const rIn = pointer.type === 'touch' ? 58 : 42;
    const rOut = rIn * 1.35;
    const rInSq = rIn * rIn;
    const rOutSq = rOut * rOut;
    const scrollX = window.scrollX || window.pageXOffset;
    const scrollY = window.scrollY || window.pageYOffset;
    let keepAnimating = pointer.active || pointer.strength > 0.002;
    let anySpringMoved = false;

    for (let i = 0; i < metrics.length; i++) {
      const info = metrics[i];
      if (pointer.active) {
        const dx = pointer.x - (info.absX + (info.push || 0) - scrollX);
        const dy = pointer.y - (info.absY - scrollY);
        const dSq = dx * dx + dy * dy;
        if (dSq < rInSq) {
          if (!info.hovered) {
            info.toggled = !info.toggled;
            info.hovered = true;
            if (info.toggled) { const s = targetStretch(info); info.tx = s[0]; info.ty = s[1]; }
          }
        } else if (dSq > rOutSq) {
          info.hovered = false;
        }
      } else if (info.hovered) {
        info.hovered = false;
      }
      if (stepSpring(info, dt)) {
        keepAnimating = true;
        anySpringMoved = true;
      }
    }

    if (anySpringMoved) pushDirty = true;

    // Neighbour push: an enlarged glyph gives part of its extra width back to the
    // glyphs beside it on the same line (decaying over three). Overprinting stays,
    // but it no longer collapses into an ink blot.
    if (pushDirty) {
      for (let i = 0; i < metrics.length; i++) metrics[i].pushT = 0;
      for (let i = 0; i < metrics.length; i++) {
        const a = metrics[i];
        if (a.sx <= 1.002) continue;
        const extra = a.baseW * (a.sx - 1) * 0.5 * PUSH;
        for (let k = 1; k <= 3; k++) {
          const fall = k === 1 ? 1 : k === 2 ? 0.55 : 0.22;
          const L = metrics[i - k], R = metrics[i + k];
          if (L && Math.abs(L.absY - a.absY) < a.baseH * 0.5) L.pushT -= extra * fall;
          if (R && Math.abs(R.absY - a.absY) < a.baseH * 0.5) R.pushT += extra * fall;
        }
      }
    }

    const kPush = 1 - Math.exp(-dt * 14);
    let anyPushMoving = false;
    let anyDomChanged = false;
    for (let i = 0; i < metrics.length; i++) {
      const info = metrics[i];
      if (pushDirty || Math.abs(info.pushT - info.push) > 0.05) {
        info.push += (info.pushT - info.push) * kPush;
        if (Math.abs(info.pushT - info.push) > 0.05) {
          anyPushMoving = true;
          keepAnimating = true;
        } else {
          info.push = info.pushT;
        }
      }
      const grown = info.sx > 1.001 || info.sy > 1.001;
      const pushed = Math.abs(info.push) > 0.05;
      if (!grown && !pushed) {
        if (info.active) {
          const st = info.el.style;
          st.removeProperty('--ix');
          st.removeProperty('--iy');
          st.removeProperty('--px');
          st.removeProperty('--iz');
          info.el.classList.remove('is-entangled', 'is-live');
          info.active = false;
          info.push = 0;
          info.lastIx = ''; info.lastIy = ''; info.lastPx = ''; info.lastIz = '';
          info.lastEntangled = false; info.lastLive = false;
          anyDomChanged = true;
        }
        continue;
      }
      const st = info.el.style;
      const ixStr = info.sx.toFixed(3);
      if (ixStr !== info.lastIx) { st.setProperty('--ix', ixStr); info.lastIx = ixStr; anyDomChanged = true; }
      const iyStr = info.sy.toFixed(3);
      if (iyStr !== info.lastIy) { st.setProperty('--iy', iyStr); info.lastIy = iyStr; anyDomChanged = true; }
      const pxStr = info.push.toFixed(2) + 'px';
      if (pxStr !== info.lastPx) { st.setProperty('--px', pxStr); info.lastPx = pxStr; anyDomChanged = true; }
      // larger glyphs sit above smaller ones, so collisions read as layering
      const izStr = String(grown ? 2 + Math.round(info.sy * 4) : 1);
      if (izStr !== info.lastIz) { st.setProperty('--iz', izStr); info.lastIz = izStr; anyDomChanged = true; }
      const ent = info.currentIntensity > 0.08;
      if (ent !== info.lastEntangled) { info.el.classList.toggle('is-entangled', ent); info.lastEntangled = ent; anyDomChanged = true; }
      if (!info.lastLive) { info.el.classList.add('is-live'); info.lastLive = true; anyDomChanged = true; }
      info.active = true;
    }
    pushDirty = anyPushMoving;

    if (anyDomChanged || anySpringMoved || anyPushMoving || lastEmitDirty) {
      emitActiveGlyphs(scrollX, scrollY);
      lastEmitDirty = false;
    }
    if (keepAnimating) schedule();
  }

  function setPointer(e) {
    pointer.targetX = e.clientX;
    pointer.targetY = e.clientY;
    if (e.pointerType) pointer.type = e.pointerType;
  }

  copy.addEventListener('pointerenter', e => { setPointer(e); pointer.active = true; schedule(); });
  copy.addEventListener('pointermove', e => {
    if (activePointerId !== null && e.pointerId !== activePointerId && e.pointerType !== 'mouse') return;
    setPointer(e);
    if (e.pointerType === 'mouse') pointer.active = true;
    schedule();
  }, { passive: true });
  copy.addEventListener('pointerdown', e => { activePointerId = e.pointerId; setPointer(e); pointer.active = true; schedule(); }, { passive: true });
  function endPointer(e) {
    if (activePointerId !== null && e.pointerId !== activePointerId && e.pointerType !== 'mouse') return;
    if (e.pointerId === activePointerId) activePointerId = null;
    pointer.active = false;
    schedule();
  }
  copy.addEventListener('pointerup', endPointer);
  copy.addEventListener('pointercancel', endPointer);
  copy.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') { pointer.active = false; schedule(); } });
  window.addEventListener('scroll', () => {
    if (!raf && pointer.active) schedule();
  }, { passive: true });
  window.addEventListener('resize', scheduleMeasure, { passive: true });
  document.fonts?.ready.then(scheduleMeasure);
  window.SYNOMARE_RECITAL_REMEASURE = scheduleMeasure;
  measure();
  setTimeout(scheduleMeasure, 400);
})();
