// レシート画像（幅384px・白黒・203dpi）— エディトリアル＆実街路マップ版
(function (root) {
  'use strict';
  const WIDTH = 384;
  const PAD = 22;
  const INNER = WIDTH - PAD * 2;
  const MAP_H = 150;
  const SERIF = '"Hiragino Mincho ProN","YuMincho","Noto Serif JP",serif';
  const SANS = '"Hiragino Sans","Noto Sans JP","Yu Gothic",sans-serif';
  const MONO = '"Courier New",ui-monospace,monospace';

  const ORIGIN = { lat: 35.667744, lng: 139.756058 };
  const M_PER_LAT = 111320;
  const M_PER_LNG = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

  function toMeters(lat, lng) {
    return {
      e: (lng - ORIGIN.lng) * M_PER_LNG,
      n: (lat - ORIGIN.lat) * M_PER_LAT,
    };
  }

  // 堀ビル周辺の実際の主要道路・鉄道（緯度経度ポリライン）
  const ROADS = [
    // 外堀通り（東西・堀ビル正面）
    { w: 3.2, pts: [[35.6708, 139.7495], [35.6683, 139.7548], [35.6677, 139.7562], [35.6672, 139.7586], [35.6665, 139.7618]] },
    // 赤レンガ通り（堀ビル横・南北）
    { w: 2.0, pts: [[35.6677, 139.7562], [35.6656, 139.7556], [35.6632, 139.7549]] },
    // 日比谷通り（西側幹線）
    { w: 3.0, pts: [[35.6745, 139.7562], [35.6705, 139.7545], [35.6672, 139.7533], [35.6635, 139.7520]] },
    // 第一京浜・中央通り（東側幹線）
    { w: 2.8, pts: [[35.6718, 139.7615], [35.6666, 139.7592], [35.6625, 139.7575]] },
    // 愛宕通り（西・愛宕山方面）
    { w: 2.2, pts: [[35.6700, 139.7505], [35.6665, 139.7492], [35.6630, 139.7480]] },
    // 烏森通り（新橋駅西口〜烏森）
    { w: 1.8, pts: [[35.6664, 139.7584], [35.6666, 139.7561], [35.6670, 139.7533]] },
    // 柳通り・新橋仲通り
    { w: 1.4, pts: [[35.6652, 139.7580], [35.6655, 139.7556], [35.6659, 139.7528]] },
    // 内幸町・日比谷公園南縁
    { w: 2.0, pts: [[35.6716, 139.7576], [35.6719, 139.7548], [35.6722, 139.7515]] },
    // 汐留・旧新橋停車場方面道路
    { w: 1.8, pts: [[35.6668, 139.7590], [35.6654, 139.7616], [35.6630, 139.7632]] },
  ];

  // JR線高架（線路ハッチング描画）
  const JR_RAIL = [
    [35.6735, 139.7606],
    [35.6696, 139.7590],
    [35.6666, 139.7582],
    [35.6630, 139.7574],
  ];

  // 街区補助ランドマーク（薄いラベル）
  const LANDMARKS = [
    { label: 'JR新橋駅', lat: 35.6665, lng: 139.7583 },
    { label: '日比谷公園', lat: 35.6732, lng: 139.7552 },
    { label: '外堀通り', lat: 35.6682, lng: 139.7544 },
  ];

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image load failed: ' + url));
      img.src = url;
    });
  }

  function wrap(ctx, text, maxW) {
    const lines = [];
    let cur = '';
    for (const ch of Array.from(String(text || ''))) {
      if (cur && ctx.measureText(cur + ch).width > maxW) { lines.push(cur); cur = ch; }
      else cur += ch;
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [''];
  }

  function dither(imageData) {
    const { width: w, height: h, data } = imageData;
    const g = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) g[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const old = g[i];
        const nv = old < 128 ? 0 : 255;
        const err = old - nv;
        g[i] = nv;
        if (x + 1 < w) g[i + 1] += (err * 7) / 16;
        if (y + 1 < h) {
          if (x > 0) g[i + w - 1] += (err * 3) / 16;
          g[i + w] += (err * 5) / 16;
          if (x + 1 < w) g[i + w + 1] += err / 16;
        }
      }
    }
    for (let i = 0; i < w * h; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = g[i]; data[i * 4 + 3] = 255; }
    return imageData;
  }

  function drawImageDithered(ctx, img, x, y, w, h) {
    const t = document.createElement('canvas');
    t.width = w; t.height = h;
    const tc = t.getContext('2d', { willReadFrequently: true });
    tc.fillStyle = '#fff'; tc.fillRect(0, 0, w, h);
    const s = Math.min(w / img.width, h / img.height);
    const dw = img.width * s, dh = img.height * s;
    tc.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    tc.putImageData(dither(tc.getImageData(0, 0, w, h)), 0, 0);
    ctx.drawImage(t, x, y);
  }

  // エディトリアル風モノクロ新橋街路マップ
  function drawEditorialMap(ctx, spot, x, y, w, h) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();

    ctx.fillStyle = '#fff';
    ctx.fillRect(x, y, w, h);

    // 堀ビル(0,0) と 目的地(spot.east_m, spot.north_m) が両方綺麗に収まる表示範囲を計算
    const te = spot.east_m || 0;
    const tn = spot.north_m || 0;
    const midE = te * 0.5;
    const midN = tn * 0.5;
    const spanE = Math.max(Math.abs(te) * 1.65, 280);
    const spanN = Math.max(Math.abs(tn) * 1.65, 240);
    const scale = Math.min((w - 56) / spanE, (h - 56) / spanN);

    const cx = x + w / 2;
    const cy = y + h / 2;
    const proj = (e, n) => ({
      px: cx + (e - midE) * scale,
      py: cy - (n - midN) * scale,
    });

    // 1. 薄い街区方眼（2値化時に繊細な点線グリッドになる）
    ctx.fillStyle = '#000';
    for (let gx = x + 16; gx < x + w; gx += 28) {
      for (let gy = y + 16; gy < y + h; gy += 28) {
        ctx.fillRect(gx, gy, 1, 1);
      }
    }

    // 2. 実道路網（白抜き二重線風にしておしゃれな地図感を出す）
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const road of ROADS) {
      const pts = road.pts.map(([la, ln]) => { const m = toMeters(la, ln); return proj(m.e, m.n); });
      ctx.strokeStyle = '#000';
      ctx.lineWidth = road.w + 1.8;
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py)));
      ctx.stroke();

      ctx.strokeStyle = '#fff';
      ctx.lineWidth = Math.max(1.2, road.w - 0.6);
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py)));
      ctx.stroke();
    }

    // 3. JR線路（白黒破線の鉄道記号）
    const railPts = JR_RAIL.map(([la, ln]) => { const m = toMeters(la, ln); return proj(m.e, m.n); });
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    railPts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py)));
    ctx.stroke();
    ctx.save();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([7, 7]);
    ctx.beginPath();
    railPts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py)));
    ctx.stroke();
    ctx.restore();

    // 4. ランドマーク小ラベル
    ctx.font = `600 11px ${SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const lm of LANDMARKS) {
      const m = toMeters(lm.lat, lm.lng);
      const p = proj(m.e, m.n);
      if (p.px < x + 36 || p.px > x + w - 36 || p.py < y + 20 || p.py > y + h - 20) continue;
      const tw = ctx.measureText(lm.label).width + 8;
      ctx.fillStyle = '#fff';
      ctx.fillRect(p.px - tw / 2, p.py - 8, tw, 16);
      ctx.fillStyle = '#000';
      ctx.fillText(lm.label, p.px, p.py);
    }

    // 5. 堀ビル → 目的地ルート（破線＋くっきり黒線）
    const pStart = proj(0, 0);
    const pEnd = proj(te, tn);
    const pMid = Math.abs(te) >= Math.abs(tn) ? { px: pEnd.px, py: pStart.py } : { px: pStart.px, py: pEnd.py };

    ctx.save();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(pStart.px, pStart.py); ctx.lineTo(pMid.px, pMid.py); ctx.lineTo(pEnd.px, pEnd.py); ctx.stroke();
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 3.2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(pStart.px, pStart.py); ctx.lineTo(pMid.px, pMid.py); ctx.lineTo(pEnd.px, pEnd.py); ctx.stroke();
    ctx.restore();

    // スタート：堀ビル（四角い黒バッジ）
    ctx.fillStyle = '#000';
    ctx.beginPath(); ctx.arc(pStart.px, pStart.py, 5.5, 0, Math.PI * 2); ctx.fill();
    const syLabel = pStart.py > pEnd.py ? pStart.py + 18 : pStart.py - 18;
    const sxLabel = Math.max(x + 34, Math.min(x + w - 34, pStart.px));
    ctx.fillStyle = '#000';
    ctx.fillRect(sxLabel - 26, syLabel - 9, 52, 18);
    ctx.fillStyle = '#fff';
    ctx.font = `700 11px ${SANS}`;
    ctx.fillText('堀ビル', sxLabel, syLabel);

    // ゴール：目的地（洗練された二重丸ピン）
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.arc(pEnd.px, pEnd.py, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#000';
    ctx.beginPath(); ctx.arc(pEnd.px, pEnd.py, 4, 0, Math.PI * 2); ctx.fill();

    // 方位コンパス（右上）
    ctx.fillStyle = '#fff';
    ctx.fillRect(x + w - 38, y + 6, 32, 30);
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x + w - 38, y + 6, 32, 30);
    ctx.fillStyle = '#000';
    ctx.font = `700 12px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.fillText('N', x + w - 22, y + 16);
    ctx.beginPath();
    ctx.moveTo(x + w - 22, y + 22);
    ctx.lineTo(x + w - 26, y + 31);
    ctx.lineTo(x + w - 18, y + 31);
    ctx.closePath();
    ctx.fill();

    // 縮尺バー（左下）
    const barM = Math.round(100 / scale) > 250 ? 200 : 100;
    const barPx = Math.max(28, Math.min(72, barM * scale));
    ctx.fillStyle = '#fff';
    ctx.fillRect(x + 6, y + h - 24, barPx + 14, 18);
    ctx.fillStyle = '#000';
    ctx.fillRect(x + 12, y + h - 10, barPx, 2);
    ctx.fillRect(x + 12, y + h - 14, 1.5, 6);
    ctx.fillRect(x + 12 + barPx - 1.5, y + h - 14, 1.5, 6);
    ctx.font = `700 10px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText(`${barM}m`, x + 12, y + h - 18);

    ctx.restore();

    // 外枠（細くシャープに）
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(x + 0.8, y + 0.8, w - 1.6, h - 1.6);
  }

  // スポット固有のミニマルな音の波形モチーフ
  function drawWaveMotif(ctx, seedStr, x, y, w, h) {
    let seed = 17;
    for (const ch of String(seedStr || '01')) seed = (seed * 31 + ch.charCodeAt(0)) % 997;
    const bars = 42;
    const step = w / bars;
    ctx.fillStyle = '#000';
    for (let i = 0; i < bars; i++) {
      seed = (seed * 16807) % 2147483647;
      const env = Math.sin((i / (bars - 1)) * Math.PI);
      const bh = Math.max(2, Math.round((0.2 + (seed % 100) / 120) * h * env));
      ctx.fillRect(Math.round(x + i * step), Math.round(y + (h - bh) / 2), 2.5, bh);
    }
  }

  function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function formatNow() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }


  // 細い線が2値化で消えないよう、塗りに縁取りを重ねて太らせる
  function inkText(ctx, text, x, y) {
    ctx.fillText(text, x, y);
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 0.35;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    ctx.restore();
  }

  async function render(spot) {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const scratch = document.createElement('canvas').getContext('2d');

    const NAME_FONT = `700 23px ${SERIF}`;
    const NAME_LH = 33;
    const DESC_FONT = `700 16px ${SANS}`;
    const DESC_LH = 27;

    scratch.font = NAME_FONT;
    const nameLines = wrap(scratch, spot.name, INNER);
    scratch.font = DESC_FONT;
    const descLines = [];
    for (const line of spot.description || []) descLines.push(...wrap(scratch, line, INNER));

    const headerY = 24;
    const mapY = 66;
    const tagY = mapY + MAP_H + 18;
    const nameY = tagY + 30;
    const descY = nameY + nameLines.length * NAME_LH + 12;
    const waveY = descY + descLines.length * DESC_LH + 18;
    const footY = waveY + 34;
    const height = footY + 46;

    const c = document.createElement('canvas');
    c.width = WIDTH; c.height = height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, WIDTH, height);
    ctx.fillStyle = '#000';

    // 1. ミニマル・エディトリアルヘッダー
    ctx.font = `700 17px ${MONO}`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    inkText(ctx, 'D O K O I K U ?', PAD, headerY);
    ctx.font = `700 13px ${MONO}`;
    ctx.textAlign = 'right';
    inkText(ctx, `NO.${spot.id}`, WIDTH - PAD, headerY + 2);
    ctx.fillRect(PAD, 50, INNER, 1.5);

    // 2. マップ（カスタム画像があればディザ描画、なければ実街路ベクターマップ）
    let drawn = false;
    if (spot.map_image_url) {
      try { drawImageDithered(ctx, await loadImage(spot.map_image_url), PAD, mapY, INNER, MAP_H); drawn = true; } catch (e) {}
    }
    if (!drawn) drawEditorialMap(ctx, spot, PAD, mapY, INNER, MAP_H);

    // 3. 方角・距離・徒歩のミニマルバッジ行
    const dist = Math.round(spot.distance_m || 0);
    const walk = spot.walk_minutes || 1;
    const badge = `${spot.direction_label || ''}  /  ${dist}M  /  WALK ${walk} MIN`;
    ctx.font = `700 12px ${MONO}`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(badge, PAD, tagY + 4);
    ctx.fillRect(PAD, tagY + 22, INNER, 1);

    // 4. 場所名（明朝体で品よく）
    ctx.font = NAME_FONT;
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    nameLines.forEach((l, i) => inkText(ctx, l, PAD, nameY + i * NAME_LH));

    // 5. 3行説明
    ctx.font = DESC_FONT;
    descLines.forEach((l, i) => inkText(ctx, l, PAD, descY + i * DESC_LH));

    // 6. 音の波形モチーフ
    drawWaveMotif(ctx, spot.id + spot.name, PAD, waveY, INNER, 20);

    // 7. フッター
    ctx.fillRect(PAD, footY - 8, INNER, 1);
    ctx.font = `600 11px ${MONO}`;
    ctx.textAlign = 'left';
    inkText(ctx, 'HORI BLDG. SHIMBASHI', PAD, footY);
    ctx.textAlign = 'right';
    inkText(ctx, formatNow(), WIDTH - PAD, footY);

    // 2値化（384px / 1bitラスタ）
    const img = ctx.getImageData(0, 0, WIDTH, height);
    const wb = WIDTH / 8;
    const raster = new Uint8Array(wb * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const i = (y * WIDTH + x) * 4;
        const lum = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
        const black = lum < 175;
        const v = black ? 0 : 255;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
        if (black) raster[y * wb + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    ctx.putImageData(img, 0, 0);
    return { png: c.toDataURL('image/png'), raster: toBase64(raster), width: WIDTH, height };
  }

  root.Receipt = { render, WIDTH };
})(window);
