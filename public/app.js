(() => {
  'use strict';
  const canvas = document.getElementById('view');
  const ctx = canvas.getContext('2d');
  const radar = document.getElementById('radar');
  const rctx = radar.getContext('2d');
  const $ = (id) => document.getElementById(id);

  const HIT_PX = 40;
  const RIPPLE_MS = 1600;
  const BASE_FOV = 66 * Math.PI / 180;
  const PITCH_MAX = 0.55;
  const ZOOM_MIN = 0.65, ZOOM_MAX = 3.8;
  const FRONT_DWELL_MS = 350;               // 画面中央に留まってから鳴らすまでの時間

  let W = 0, H = 0, dpr = 1;
  let spots = [];
  let pins = [];
  let yaw = 160 * Math.PI / 180;
  let pitch = 0;
  let zoom = 1;
  let velYaw = 0, velPitch = 0;

  let cfg = { printCooldownMs: 5000 };
  let selectedId = null;
  let audio = null;
  let audioPlaying = false;
  let ripples = [];
  let lastPrintAt = 0;
  let toastTimer = 0;
  let lastReceipt = null;
  let selectedByAuto = false;
  let frontCand = null, frontSince = 0;
  let manualLock = false;

  function layout() {
    const elevs = [12, -16, 4, 22, -8, 18, 34];
    pins = spots.map((sp, i) => ({
      spot: sp,
      e: sp.east_m,
      n: sp.north_m,
      d: Math.max(sp.distance_m, 10),
      yOff: elevs[i % elevs.length],
      x: 0, y: 0, r: 0, a: 0, vis: false,
    }));
  }

  function getFocal() {
    return (Math.min(W, H) / 2) / Math.tan((BASE_FOV / zoom) / 2);
  }

  function projectPoint(wx, wy, wz, f) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const rx = wx * cy - wz * sy;
    const rz = wx * sy + wz * cy;
    const ry = wy * cp - rz * sp;
    const fz = wy * sp + rz * cp;
    if (fz <= 1) return null;
    return { x: W / 2 + (rx / fz) * f, y: H / 2 - (ry / fz) * f, z: fz };
  }

  function project() {
    const f = getFocal();
    const maxD = Math.max(300, ...pins.map((p) => p.d));
    for (const p of pins) {
      const pr = projectPoint(p.e, p.yOff, p.n, f);
      p.vis = !!pr;
      if (!pr) continue;
      p.x = pr.x; p.y = pr.y;
      const baseR = 5.5 + 11 * Math.max(0, 1 - p.d / (maxD * 1.15));
      p.r = Math.max(4.5, Math.min(28, baseR * Math.pow(zoom, 0.72)));
      p.a = Math.max(0.42, Math.min(1, 1.08 - 0.62 * (p.d / maxD)));
    }
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }

  function drawHorizon(f) {
    const labels = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';

    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    let penDown = false;
    for (let deg = 0; deg <= 360; deg += 5) {
      const a = deg * Math.PI / 180;
      const pr = projectPoint(Math.sin(a) * 400, 0, Math.cos(a) * 400, f);
      if (pr && pr.x > -200 && pr.x < W + 200) {
        if (!penDown) { ctx.moveTo(pr.x, pr.y); penDown = true; }
        else ctx.lineTo(pr.x, pr.y);
      } else penDown = false;
    }
    ctx.stroke();

    for (let deg = 0; deg < 360; deg += 15) {
      const a = deg * Math.PI / 180;
      const pr = projectPoint(Math.sin(a) * 400, 0, Math.cos(a) * 400, f);
      if (!pr || pr.x < -40 || pr.x > W + 40) continue;
      const isMajor = deg % 45 === 0;
      ctx.strokeStyle = isMajor ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.09)';
      ctx.beginPath();
      ctx.moveTo(pr.x, pr.y - (isMajor ? 5 : 2.5));
      ctx.lineTo(pr.x, pr.y + (isMajor ? 5 : 2.5));
      ctx.stroke();
      if (labels[deg]) {
        ctx.font = '500 9px -apple-system, sans-serif';
        ctx.fillStyle = deg === 0 ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.22)';
        ctx.fillText(labels[deg], pr.x, pr.y + 16);
      }
    }
  }

  function drawRadar() {
    const rw = radar.width, rh = radar.height;
    const cx = rw / 2, cy = rh / 2, R = rw / 2 - 6;
    rctx.clearRect(0, 0, rw, rh);

    const halfFov = (BASE_FOV / zoom) / 2;
    const aCenter = yaw - Math.PI / 2;
    rctx.fillStyle = 'rgba(255,255,255,0.12)';
    rctx.beginPath();
    rctx.moveTo(cx, cy);
    rctx.arc(cx, cy, R, aCenter - halfFov, aCenter + halfFov);
    rctx.closePath();
    rctx.fill();

    rctx.fillStyle = 'rgba(255,255,255,0.4)';
    rctx.beginPath(); rctx.arc(cx, cy, 1.8, 0, Math.PI * 2); rctx.fill();

    const maxD = Math.max(300, ...pins.map((p) => p.d));
    for (const p of pins) {
      const rr = Math.sqrt(p.d / maxD) * (R - 4);
      const px = cx + (p.e / p.d) * rr;
      const py = cy - (p.n / p.d) * rr;
      const sel = p.spot.id === selectedId;
      rctx.fillStyle = sel ? '#fff' : 'rgba(255,255,255,0.6)';
      rctx.beginPath(); rctx.arc(px, py, sel ? 2.8 : 1.7, 0, Math.PI * 2); rctx.fill();
    }
  }

  function updateFront(now) {
    if (!pins.length) return;
    if (manualLock && selectedId) { frontCand = null; return; }
    const m = Math.min(W, H);
    const MARGIN = m * 0.02;
    const cx = W / 2, cy = H / 2;
    const score = (p) => {
      if (p.vis) return Math.hypot(p.x - cx, (p.y - cy) * 0.3);
      const rx = p.e * Math.cos(yaw) - p.n * Math.sin(yaw);
      const rz = p.e * Math.sin(yaw) + p.n * Math.cos(yaw);
      return 1e5 + Math.abs(Math.atan2(rx, rz));
    };
    let best = null, bs = Infinity;
    for (const p of pins) { const sc = score(p); if (sc < bs) { bs = sc; best = p; } }
    const cur = selectedId ? pins.find((p) => p.spot.id === selectedId) : null;
    const cs = cur ? score(cur) : Infinity;
    if (best && (!cur || (best !== cur && bs + MARGIN < cs))) {
      if (frontCand !== best) { frontCand = best; frontSince = now; }
      else if (now - frontSince >= FRONT_DWELL_MS) { selectPin(best, true); frontCand = null; }
    } else {
      frontCand = null;
    }
  }

  function frame(now) {
    if (ptrs.size === 0) {
      yaw += velYaw;
      pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, pitch + velPitch));
      velYaw *= 0.90; velPitch *= 0.88;
      if (Math.abs(velYaw) < 0.0001) velYaw = 0;
      if (Math.abs(velPitch) < 0.0001) velPitch = 0;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    const f = getFocal();
    drawHorizon(f);
    project();
    updateFront(now);

    ripples = ripples.filter((r) => now - r.t0 < RIPPLE_MS);
    for (const r of ripples) {
      if (!r.pin.vis || now < r.t0) continue;
      const t = (now - r.t0) / RIPPLE_MS;
      ctx.globalAlpha = 0.65 * (1 - t);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(r.pin.x, r.pin.y, r.pin.r + 8 + 90 * t, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.globalAlpha = 1;

    const order = pins.filter((p) => p.vis).sort((p, q) => q.d - p.d);
    for (const p of order) {
      const sel = p.spot.id === selectedId;
      const pulse = sel && audioPlaying ? 0.5 + 0.5 * Math.sin(now / 280) : 0;
      const r = sel ? p.r * 1.2 : p.r;

      const ground = projectPoint(p.e, 0, p.n, f);
      if (ground) {
        ctx.strokeStyle = sel ? 'rgba(255,255,255,0.32)' : `rgba(255,255,255,${p.a * 0.14})`;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(ground.x, ground.y); ctx.stroke();
      }

      ctx.globalAlpha = sel ? 1 : p.a;
      ctx.shadowColor = '#fff';
      ctx.shadowBlur = sel ? 22 + 20 * pulse : 6 + 10 * p.a;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;

      if (sel) {
        ctx.strokeStyle = '#fff'; ctx.globalAlpha = 0.78; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(p.x, p.y, r + 9 + 5 * pulse, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    const deg = Math.round(((yaw * 180 / Math.PI) % 360 + 360) % 360);
    const dirs8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    $('compass-readout').textContent = `${dirs8[Math.round(deg / 45) % 8]} ${String(deg).padStart(3, '0')}°`;
    drawRadar();
    requestAnimationFrame(frame);
  }

  // ---------- 音声：2本の<audio>をWeb AudioのGainに繋ぎ、フェードで切り替える ----------
  // iOS Safari は audio.volume が効かないため、Gain でフェードする。
  const FADE_IN_S = 0.9, FADE_OUT_S = 0.9, TAIL_FADE_S = 0.6;
  const SILENT = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
  let actx = null;
  const decks = [];            // {el, gain, gen, timer, tail}
  let curDeck = -1;
  let audioUnlocked = false;
  let playToken = 0;

  function initAudio() {
    if (actx) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (_) {}
    actx = new AC();
    for (let i = 0; i < 3; i++) {
      const el = new Audio();
      el.preload = 'auto';
      const gain = actx.createGain();
      gain.gain.value = 0;
      actx.createMediaElementSource(el).connect(gain);
      gain.connect(actx.destination);
      decks.push({ el, gain, gen: 0, timer: 0, tail: 0, url: '', tok: 0, next: -1 });
    }
    return true;
  }
  // 最初の操作で、再生許可（AudioContext と各<audio>）を取る
  function unlockAudio() {
    if (audioUnlocked || !initAudio()) return;
    audioUnlocked = true;
    actx.resume().catch(() => {});
    decks.forEach((d, i) => {
      if (i === curDeck) return;
      d.el.src = SILENT;
      const pr = d.el.play();
      if (pr && pr.catch) pr.catch((err) => { if (err && err.name === 'NotAllowedError') audioUnlocked = false; });
    });
  }
  ['touchend', 'click', 'pointerdown'].forEach((t) => document.addEventListener(t, unlockAudio, { passive: true }));

  // 音量は等パワー曲線で動かす（2つの音が重なっても、中間で音量が凹まない）
  function rampTo(d, value, secs) {
    const g = d.gain.gain, t = actx.currentTime, v0 = g.value;
    g.cancelScheduledValues(t);
    if (Math.abs(v0 - value) < 0.002 || secs <= 0.02) { g.setValueAtTime(value, t); return; }
    const n = 48, c = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const x = (k / (n - 1)) * Math.PI / 2;
      c[k] = value > v0 ? v0 + (value - v0) * Math.sin(x) : value + (v0 - value) * Math.cos(x);
    }
    g.setValueCurveAtTime(c, t, secs);
  }
  function fadeOutDeck(d, secs) {
    clearInterval(d.tail);
    const gen = ++d.gen;
    rampTo(d, 0, secs);
    clearTimeout(d.timer);
    d.timer = setTimeout(() => { if (d.gen === gen) { try { d.el.pause(); } catch (_) {} } }, secs * 1000 + 100);
  }
  // keep 以外の、鳴っているデッキをすべてフェードアウトする
  function fadeOutOthers(keep, secs) {
    decks.forEach((d, i) => { if (i !== keep && (d.gain.gain.value > 0.002 || !d.el.paused)) fadeOutDeck(d, secs); });
  }
  function pickDeck(excludeIdx) {
    let best = -1, bv = Infinity;
    decks.forEach((d, i) => {
      if (i === excludeIdx) return;
      const v = d.gain.gain.value;
      if (v < bv) { bv = v; best = i; }
    });
    return best;
  }

  const XFADE_S = 3;
  // 終わり際に、同じ録音を別のデッキで頭から重ね、等パワーでクロスフェードする（途切れなくループ）
  function crossLoop(d, gen, xf) {
    if (d.gen !== gen || d.tok !== playToken) return;
    const oi = d.next >= 0 ? d.next : pickDeck(decks.indexOf(d));
    const o = decks[oi];
    clearTimeout(o.timer);
    clearInterval(o.tail);
    const ogen = ++o.gen;
    o.url = d.url; o.tok = d.tok; o.next = -1;
    if (o.el.getAttribute('data-src') !== d.url) { o.el.src = d.url; o.el.setAttribute('data-src', d.url); }
    o.el.loop = false;
    try { o.el.currentTime = 0; } catch (_) {}
    o.gain.gain.cancelScheduledValues(actx.currentTime);
    o.gain.gain.setValueAtTime(0, actx.currentTime);
    o.el.onended = () => {
      if (o.gen !== ogen || o.tok !== playToken || curDeck !== oi) return;
      try { o.el.currentTime = 0; o.el.play(); } catch (_) {}
      rampTo(o, 1, FADE_IN_S);
      watchTail(o, ogen);
    };
    const go = () => {
      if (d.gen !== gen || o.gen !== ogen || d.tok !== playToken) { if (o.gen === ogen) { try { o.el.pause(); } catch (_) {} } return; }
      rampTo(o, 1, xf);
      rampTo(d, 0, xf);
      curDeck = oi;
      clearTimeout(d.timer);
      d.timer = setTimeout(() => { if (d.gen === gen) { try { d.el.pause(); } catch (_) {} } }, xf * 1000 + 120);
      watchTail(o, ogen);
    };
    const pr = o.el.play();
    if (pr && pr.then) pr.then(go).catch(() => {}); else go();
  }

  function watchTail(d, gen) {
    clearInterval(d.tail);
    let done = false, pre = false;
    d.tail = setInterval(() => {
      if (d.gen !== gen) { clearInterval(d.tail); return; }
      const el = d.el;
      if (done || !isFinite(el.duration) || el.duration <= 0) return;
      const left = el.duration - el.currentTime;
      if (el.duration > XFADE_S * 2.5) {
        if (!pre && left <= XFADE_S + 10) {            // 次に重ねる側を先に読み込んでおく
          pre = true;
          d.next = pickDeck(decks.indexOf(d));
          const o = decks[d.next];
          if (o.gain.gain.value < 0.002) { clearTimeout(o.timer); o.el.src = d.url; o.el.setAttribute('data-src', d.url); o.el.load(); }
          else d.next = -1;
        }
        if (left <= XFADE_S + 0.1) { done = true; crossLoop(d, gen, Math.max(0.5, left - 0.05)); }
      } else if (left <= TAIL_FADE_S + 0.05) {
        done = true;
        rampTo(d, 0, Math.max(0.05, left - 0.03));
      }
    }, 50);
  }

  function stopAudio() {
    playToken++;
    fadeOutOthers(-1, FADE_OUT_S);
    audioPlaying = false;
    updateAction();
  }
  function playSpot(spot) {
    const tok = ++playToken;
    audioPlaying = false;
    if (!spot || !spot.audio_url || !initAudio()) { fadeOutOthers(-1, FADE_OUT_S); updateAction(); return; }
    actx.resume().catch(() => {});
    // いま鳴っている音は、新しい音が鳴り始めてから、同時にフェードアウトさせる（間が空かない）
    const i = pickDeck(curDeck);
    const d = decks[i];
    curDeck = i;
    clearTimeout(d.timer);
    clearInterval(d.tail);
    const gen = ++d.gen;
    d.url = spot.audio_url; d.tok = tok; d.next = -1;
    const el = d.el;
    const g = d.gain.gain, t0 = actx.currentTime;
    g.cancelScheduledValues(t0);
    g.setValueAtTime(0, t0);
    el.onended = () => {
      if (d.gen !== gen || tok !== playToken || curDeck !== i) return;
      el.currentTime = 0;
      const p2 = el.play();
      if (p2 && p2.catch) p2.catch(() => {});
      rampTo(d, 1, FADE_IN_S);
      watchTail(d, gen);
    };
    el.loop = false;
    el.src = spot.audio_url;
    el.setAttribute('data-src', spot.audio_url);
    const pr = el.play();
    if (!pr || !pr.then) return;
    pr.then(() => {
      if (tok !== playToken || d.gen !== gen) { if (d.gen === gen) { try { el.pause(); } catch (_) {} } return; }
      rampTo(d, 1, FADE_IN_S);
      fadeOutOthers(i, FADE_OUT_S);
      watchTail(d, gen);
      audioPlaying = true;
      updateAction();
    }).catch((err) => {
      if (tok !== playToken || !err || err.name === 'AbortError') return;
      if (selectedByAuto) { clearSelection(); return; }
      toast('音声を再生できません');
    });
  }

  function toast(text, ms = 2200) {
    const el = $('toast');
    el.textContent = text; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }
  function selectedSpot() { return spots.find((s) => s.id === selectedId) || null; }
  function cooldownLeft() { return Math.max(0, cfg.printCooldownMs - (Date.now() - lastPrintAt)); }

  function updateAction() {
    const spot = selectedSpot();
    const box = $('action-minimal');
    box.hidden = !spot;
    if (!spot) return;
    $('min-dir').textContent = `${spot.direction_label}  ${Math.round(spot.distance_m)}M`;
    $('eq-bars').classList.toggle('playing', audioPlaying);
    const btn = $('btn-go');
    const left = cooldownLeft();
    btn.disabled = left > 0;
    btn.textContent = left > 0 ? `… ${Math.ceil(left / 1000)}s` : 'ここへ行く';
  }
  setInterval(updateAction, 250);

  function selectPin(pin, auto) {
    selectedByAuto = !!auto;
    manualLock = !auto;
    selectedId = pin.spot.id;
    const now = performance.now();
    ripples.push({ pin, t0: now });
    ripples.push({ pin, t0: now + 280 });
    playSpot(pin.spot);
    updateAction();
  }
  function clearSelection() {
    selectedId = null;
    selectedByAuto = false;
    stopAudio();
    updateAction();
  }

  const ptrs = new Map();
  let moved = 0, pinch0 = 0, zoom0 = 1;
  function pinchDist() { const [a, b] = [...ptrs.values()]; return Math.hypot(a.x - b.x, a.y - b.y); }
  function hitTest(x, y) {
    let best = null, bd = Infinity;
    for (const p of pins) {
      if (!p.vis) continue;
      const d = Math.hypot(x - p.x, y - p.y);
      if (d <= Math.max(HIT_PX, p.r + 14) && d < bd) { bd = d; best = p; }
    }
    return best;
  }

  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    velYaw = 0; velPitch = 0;
    if (ptrs.size === 1) moved = 0;
    if (ptrs.size === 2) { pinch0 = pinchDist(); zoom0 = zoom; moved = 99; }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (ptrs.size === 2) {
      if (pinch0 > 0) zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom0 * pinchDist() / pinch0));
      return;
    }
    moved += Math.abs(dx) + Math.abs(dy);
    if (moved > 14) manualLock = false;
    const sens = 0.0062 / Math.sqrt(zoom);
    const dyaw = -dx * sens;
    const dpitch = dy * sens * 0.7;
    yaw += dyaw;
    pitch = Math.min(PITCH_MAX, Math.max(-PITCH_MAX, pitch + dpitch));
    velYaw = dyaw * 0.65; velPitch = dpitch * 0.5;
  });

  function endPtr(e, cancelled) {
    if (!ptrs.has(e.pointerId)) return;
    const was = ptrs.size;
    ptrs.delete(e.pointerId);
    if (cancelled || was !== 1 || moved > 14) return;
    const best = hitTest(e.clientX, e.clientY);
    if (best) selectPin(best);
    else if (selectedId) clearSelection();
  }
  canvas.addEventListener('pointerup', (e) => endPtr(e, false));
  canvas.addEventListener('pointercancel', (e) => endPtr(e, true));

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * Math.exp(-e.deltaY * 0.0022)));
  }, { passive: false });

  $('btn-zoom-in').addEventListener('click', () => { zoom = Math.min(ZOOM_MAX, zoom * 1.35); });
  $('btn-zoom-out').addEventListener('click', () => { zoom = Math.max(ZOOM_MIN, zoom / 1.35); });
  $('btn-go').addEventListener('click', () => printSpot(selectedSpot()));

  // 接続確認（静かにバックグラウンドで）
  async function checkStatus(showToast) {
    try {
      const res = await fetch('/api/status');
      if (!res.ok) throw new Error('status');
      const st = await res.json();
      const pr = st.printer || {};
      $('status-dot').className = 'dot ' + (pr.connected ? 'ok' : 'warn');
      $('st-server').textContent = '接続OK';
      $('st-printer').textContent = pr.label || '未接続（画面排出モード）';
      $('st-detail').textContent = pr.detail || '—';
      $('st-lan').textContent = (st.lanUrls && st.lanUrls.length) ? st.lanUrls.join(', ') : location.origin;
      if (showToast) toast('接続状態を確認しました');
    } catch (e) {
      $('status-dot').className = 'dot err';
      $('st-server').textContent = '未接続（node server.js を再起動）';
      $('st-printer').textContent = '確認不可';
      if (showToast) toast('サーバーを再起動してください');
    }
  }
  setInterval(() => checkStatus(false), 12000);

  $('btn-status').addEventListener('click', () => { checkStatus(false); $('status-modal').hidden = false; });
  $('status-close').addEventListener('click', () => { $('status-modal').hidden = true; });
  $('btn-recheck').addEventListener('click', () => checkStatus(true));

  // レシート出力（OSプリントダイアログは絶対に出さない）
  async function printSpot(spot) {
    if (!spot || cooldownLeft() > 0) return;
    lastPrintAt = Date.now();
    updateAction();
    let r;
    try { r = await Receipt.render(spot); } catch (e) { toast('レシートを作れません'); return; }
    lastReceipt = { r, spot };
    try {
      const res = await fetch(`/api/print/${encodeURIComponent(spot.id)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ png: r.png, raster: r.raster, width: r.width, height: r.height }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.ok) { toast('レシートを印刷しました'); return; }
      if (j.reason === 'cooldown') { toast('少し待ってください'); return; }
    } catch (e) {}
    // プリンタ未接続時はOS印刷ダイアログを開かず、紙が下からせり上がる静かな画面表示へ
    showPreview();
  }

  function showPreview() {
    if (!lastReceipt) return;
    $('pv-img').src = lastReceipt.r.png;
    $('preview').hidden = false;
  }
  $('pv-close').addEventListener('click', () => { $('preview').hidden = true; });
  $('preview').addEventListener('click', (e) => { if (e.target === $('preview')) $('preview').hidden = true; });
  $('pv-save').addEventListener('click', () => {
    if (!lastReceipt) return;
    const a = document.createElement('a');
    a.href = lastReceipt.r.png; a.download = `dokoiku_${lastReceipt.spot.id}.png`;
    document.body.appendChild(a); a.click(); a.remove();
  });

  document.addEventListener('gesturestart', (e) => e.preventDefault());
  window.addEventListener('resize', resize);
  resize();
  checkStatus(false);
  // サーバー（node server.js）があればAPIから、無ければ（GitHub Pages等）同梱のspots.jsonから同じ値を計算して使う
  async function loadData() {
    try {
      return await Promise.all([fetch('/api/config').then((r) => r.json()), fetch('/api/spots').then((r) => r.json())]);
    } catch (_) { /* サーバーなし */ }
    const origin = { lat: 35.667744, lng: 139.756058 };
    const DIRS = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
    const raw = await (await fetch('../spots.json')).json();
    const list = raw.map((s) => {
      const n = (s.lat - origin.lat) * 111320;
      const e = (s.lng - origin.lng) * 111320 * Math.cos((origin.lat * Math.PI) / 180);
      const dist = Math.hypot(e, n);
      const bearing = ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360;
      return {
        ...s,
        audio_url: String(s.audio_url || '').replace(/^\//, ''),
        east_m: e,
        north_m: n,
        distance_m: dist,
        bearing_deg: bearing,
        walk_minutes: Math.max(1, Math.round(dist / 80)),
        direction_label: DIRS[Math.floor((bearing + 22.5) / 45) % 8],
      };
    });
    return [{ origin, printCooldownMs: 5000 }, list];
  }
  loadData()
    .then(([c, list]) => { cfg = c; spots = list; layout(); })
    .catch(() => toast('node server.js を起動してください', 8000));
  requestAnimationFrame(frame);
})();
