const { Engine, Bodies, Body, Composite, Events } = Matter;

// ===== 定数 =====
const W = 900;          // 論理幅
const H = 560;          // 論理高さ
const FLOOR = 520;      // カウンター上面の y
const TREMOR = 1;       // 手の震えの強さ
const SPOON_ACC = 0.45; // スプーンの最大加速度（1ステップあたり）

const TARGET_MIN = 10.0;
const TARGET_MAX = 10.3;
const STABLE_SHOW_FRAMES = 40;  // 「安定」表示に必要なフレーム数
const STABLE_CLEAR_FRAMES = 45; // クリア判定に必要なフレーム数
const BEAN_COUNT = 260;

// 衝突カテゴリ
const CAT_WALL = 1, CAT_SPOON = 2, CAT_BEAN = 4, CAT_DEAD = 8;
const WALL_FILTER = { group: 0, category: CAT_WALL, mask: CAT_BEAN | CAT_DEAD };

// 重さを量る範囲（器の内側）と、ビンの内側
const CUP = { x1: 600, x2: 780, y1: 368, y2: 470 };
const JAR = { x1: 70,  x2: 250, y1: 175, y2: 500 };

// 豆の種類（k: 名前, w: 重さg, rx/ry: 半径, p: 出現率, half: 割れ豆）
const KINDS = [
  { k: '大',   w: 0.18, rx: 7.6, ry: 5.2, p: 0.30 },
  { k: '中',   w: 0.15, rx: 6.9, ry: 4.7, p: 0.40 },
  { k: '小',   w: 0.12, rx: 6.2, ry: 4.2, p: 0.25 },
  { k: '割れ', w: 0.07, rx: 6.4, ry: 4.4, p: 0.05, half: true },
];
const BEAN_OPT = {
  friction: 0.12,
  frictionStatic: 0.3,
  restitution: 0.15,
  frictionAir: 0.006,
  density: 0.0012,
  slop: 0.03,
};

// ===== DOM / キャンバス =====
const $ = id => document.getElementById(id);
const cv = $('cv');
const ctx = cv.getContext('2d');
const dpr = Math.min(2, window.devicePixelRatio || 1);
cv.width = W * dpr;
cv.height = H * dpr;

// ===== 状態 =====
let engine;
let spoon;
let spoonOffset;           // スプーン重心から「くぼみの中心」へのずれ
let beans = [];
let state = 'ready';       // 'ready' | 'play' | 'clear' | 'fail'
let startTime = 0;
let endTime = 0;
let droppedCount = 0;      // こぼした豆の数
let smoothWeight = 0;      // 表示用になめらかにした重さ
let stableFrames = 0;
let frame = 0;
let shownWeight = 0;       // 実際に表示している重さ

let targetAngle = 0;
let buttonDir = 0;
const pointer = { x: 450, y: 200 };
const keys = {};

let best = null;
try {
  best = parseFloat(localStorage.getItem('cbg-best')) || null;
} catch (e) {}

// ===== ユーティリティ =====
const rotate = (v, a) => ({
  x: v.x * Math.cos(a) - v.y * Math.sin(a),
  y: v.x * Math.sin(a) + v.y * Math.cos(a),
});
const clampAngle = a => Math.max(-2, Math.min(2, a));
const inRect = (p, r) => p.x > r.x1 && p.x < r.x2 && p.y > r.y1 && p.y < r.y2;

// ===== 物体の生成 =====
function wall(x, y, w, h, label) {
  return Bodies.rectangle(x, y, w, h, {
    isStatic: true,
    label,
    friction: 0.3,
    collisionFilter: WALL_FILTER,
  });
}

function pickKind() {
  let r = Math.random();
  for (const k of KINDS) {
    if ((r -= k.p) <= 0) return k;
  }
  return KINDS[1];
}

function beanVertices(k) {
  const v = [];
  if (k.half) {
    // 割れ豆は半円
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * i / 10;
      v.push({ x: Math.cos(a) * k.rx, y: Math.sin(a) * k.ry });
    }
  } else {
    // 普通の豆は楕円
    for (let i = 0; i < 12; i++) {
      const a = Math.PI * 2 * i / 12;
      v.push({ x: Math.cos(a) * k.rx, y: Math.sin(a) * k.ry });
    }
  }
  return v;
}

function makeBean(x, y) {
  const k = pickKind();
  const b = Body.create({
    position: { x, y },
    vertices: beanVertices(k),
    collisionFilter: {
      group: 0,
      category: CAT_BEAN,
      mask: CAT_WALL | CAT_SPOON | CAT_BEAN | CAT_DEAD,
    },
    ...BEAN_OPT,
  });
  Body.setAngle(b, (Math.random() - 0.5) * 0.6);
  b.bean = {
    k,
    w: k.w,
    dead: false,
    s: 36 + Math.random() * 16, // 彩度
    l: 19 + Math.random() * 10, // 明度
  };
  return b;
}

function makeSpoon() {
  const x = 450, y = 200;
  const opt = {
    friction: 0.15,
    density: 0.03,
    collisionFilter: { group: 0, category: CAT_SPOON, mask: CAT_BEAN },
  };
  const s = Body.create({
    parts: [
      Bodies.rectangle(x,      y + 18, 136, 9, opt), // 底（幅広）
      Bodies.rectangle(x - 66, y - 2,  6,  44, opt), // 左のフチ（深め）
      Bodies.rectangle(x + 66, y - 2,  6,  44, opt), // 右のフチ（柄は当たり判定なしで描画だけ）
    ],
    frictionAir: 0,
    collisionFilter: opt.collisionFilter,
  });
  spoonOffset = { x: s.position.x - x, y: s.position.y - y };
  return s;
}

// スプーンのくぼみの中心（ポインタが指す位置）
function spoonBowl() {
  const r = rotate(spoonOffset, spoon.angle);
  return { x: spoon.position.x - r.x, y: spoon.position.y - r.y };
}

// ===== 豆の脱落 =====
function killBean(b) {
  if (b.bean.dead) return;
  b.bean.dead = true;
  b.collisionFilter = { group: 0, category: CAT_DEAD, mask: CAT_WALL | CAT_BEAN | CAT_DEAD };
  if (state === 'play') droppedCount++;
}

// 生きている豆が床・スケール・死んだ豆に触れたら脱落
function checkDrop(a, b) {
  if (!a.bean || a.bean.dead) return;
  const hitGround = b.label === 'floor' || b.label === 'scale' || (b.bean && b.bean.dead);
  if (hitGround) killBean(a);
}

// ===== 初期化 =====
function reset() {
  engine = Engine.create({ positionIterations: 10, velocityIterations: 8 });

  Composite.add(engine.world, [
    wall(450, 540, 2400, 40, 'floor'),
    // ビン
    wall(63,  350, 14,  340, 'jar'),
    wall(257, 350, 14,  340, 'jar'),
    wall(160, 510, 208, 20,  'jar'),
    // スケール
    wall(690, 500, 240, 40, 'scale'),
    // 器
    wall(690, 475, 196, 10,  'cup'),
    wall(596, 425, 8,   100, 'cup'),
    wall(784, 425, 8,   100, 'cup'),
  ]);

  // ビンに豆を詰める
  beans = [];
  for (let row = 0; beans.length < BEAN_COUNT; row++) {
    for (let c = 0; c < 11 && beans.length < BEAN_COUNT; c++) {
      beans.push(makeBean(80 + c * 16 + (Math.random() - 0.5) * 2, 490 - row * 12));
    }
  }
  Composite.add(engine.world, beans);

  spoon = makeSpoon();
  Composite.add(engine.world, spoon);

  Events.on(engine, 'collisionStart', e => {
    for (const p of e.pairs) {
      checkDrop(p.bodyA, p.bodyB);
      checkDrop(p.bodyB, p.bodyA);
    }
  });
  Events.on(engine, 'beforeUpdate', controlSpoon);

  droppedCount = 0;
  smoothWeight = 0;
  stableFrames = 0;
  targetAngle = 0;
  pointer.x = 450;
  pointer.y = 200;
}

// ===== スプーンの操作（物理ステップごと） =====
function controlSpoon() {
  frame += 0.5;

  // 手の震えを加えた目標位置・角度
  const tremor = (state === 'play' ? 1 : 0.3) * TREMOR;
  const tx = pointer.x + (Math.sin(frame * 0.11) * 1.6 + Math.sin(frame * 0.037) * 1.2 + (Math.random() - 0.5) * 1.2) * tremor;
  const ty = pointer.y + (Math.cos(frame * 0.13) * 1.3 + (Math.random() - 0.5) * 1.2) * tremor;
  const ta = targetAngle + Math.sin(frame * 0.07) * 0.03 * tremor;

  // 目標への速度（上限 9）
  const r = rotate(spoonOffset, spoon.angle);
  let vx = (tx + r.x - spoon.position.x) * 0.4;
  let vy = (ty + r.y - spoon.position.y) * 0.4;
  const speed = Math.hypot(vx, vy);
  if (speed > 9) {
    vx *= 9 / speed;
    vy *= 9 / speed;
  }

  // 加速度を制限して急に動かないようにする
  const cur = spoon.velocity;
  let ax = vx - cur.x;
  let ay = vy - cur.y;
  const accel = Math.hypot(ax, ay);
  if (accel > SPOON_ACC) {
    ax *= SPOON_ACC / accel;
    ay *= SPOON_ACC / accel;
  }
  Body.setVelocity(spoon, { x: cur.x + ax, y: cur.y + ay });

  const angVel = (ta - spoon.angle) * 0.3;
  Body.setAngularVelocity(spoon, Math.max(-0.07, Math.min(0.07, angVel)));

  // 重力を打ち消して宙に浮かせる
  Body.applyForce(spoon, spoon.position, {
    x: 0,
    y: -spoon.mass * engine.gravity.y * engine.gravity.scale,
  });
}

// ===== 計量・判定（描画フレームごと） =====
function tick() {
  if (keys.a || keys.arrowleft  || buttonDir < 0) targetAngle = clampAngle(targetAngle - 0.045);
  if (keys.d || keys.arrowright || buttonDir > 0) targetAngle = clampAngle(targetAngle + 0.045);

  let cupWeight = 0;   // 器の中の豆の重さ
  let moving = 0;      // 器の中で動いている豆の数
  let energy = 0;      // 器の中の豆の速さの合計
  let liveWeight = 0;  // 生きている豆の重さの合計
  let jarCount = 0;    // ビンの中の豆の数

  for (const b of beans) {
    const d = b.bean;
    if (d.dead) continue;

    const p = b.position;
    if (p.y > H + 60 || p.x < -60 || p.x > W + 60) {
      killBean(b);
      Body.setStatic(b, true);
      continue;
    }

    liveWeight += d.w;
    if (inRect(p, CUP)) {
      cupWeight += d.w;
      if (b.speed > 0.22) moving++;
      energy += b.speed;
    } else if (inRect(p, JAR)) {
      jarCount++;
    }
  }

  // スケール表示（豆が動いている間はふらつく）
  smoothWeight += (cupWeight - smoothWeight) * 0.18;
  const settled = moving === 0 && Math.abs(smoothWeight - cupWeight) < 0.02;
  stableFrames = settled ? stableFrames + 1 : 0;

  const grams = Math.round(cupWeight * 10) / 10;
  const isStable = stableFrames >= STABLE_SHOW_FRAMES;
  shownWeight = isStable
    ? grams
    : Math.max(0, smoothWeight + (Math.random() - 0.5) * Math.min(energy * 0.04, 0.8));

  // HUD
  $('wv').textContent = shownWeight.toFixed(1);
  $('st').classList.toggle('on', isStable);
  $('dv').textContent = droppedCount + '粒';
  $('jv').textContent = jarCount + '粒';

  const elapsed =
    state === 'play'  ? (performance.now() - startTime) / 1000 :
    state === 'ready' ? 0 :
    endTime;
  $('tv').textContent = elapsed.toFixed(1);

  if (state !== 'play') return;

  // スプーンが器の上にある間はクリアにしない
  const bc = spoonBowl();
  const spoonOverCup =
    bc.x > CUP.x1 - 10 && bc.x < CUP.x2 + 10 &&
    bc.y > CUP.y1 - 30 && bc.y < CUP.y2;

  if (stableFrames >= STABLE_CLEAR_FRAMES && !spoonOverCup && grams >= TARGET_MIN && grams <= TARGET_MAX) {
    finish(true, grams, elapsed);
  } else if (liveWeight < TARGET_MIN - 1e-6) {
    finish(false, grams, elapsed);
  }
}

// ===== 描画 =====
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

function polygon(v) {
  ctx.beginPath();
  ctx.moveTo(v[0].x, v[0].y);
  for (let i = 1; i < v.length; i++) ctx.lineTo(v[i].x, v[i].y);
  ctx.closePath();
}

function drawBackground() {
  // 壁
  let g = ctx.createLinearGradient(0, 0, 0, FLOOR);
  g.addColorStop(0, '#f1e3cc');
  g.addColorStop(1, '#d8bf9c');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, FLOOR);

  // 窓からの光
  const rg = ctx.createRadialGradient(740, 70, 10, 740, 70, 420);
  rg.addColorStop(0, '#fff8e8b0');
  rg.addColorStop(1, '#fff8e800');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, W, FLOOR);

  // 壁の横線
  ctx.strokeStyle = '#5a3a2214';
  ctx.lineWidth = 1;
  for (let y = 60; y < FLOOR - 40; y += 60) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
    ctx.stroke();
  }

  // 木のカウンター
  g = ctx.createLinearGradient(0, FLOOR, 0, H);
  g.addColorStop(0, '#8a5a36');
  g.addColorStop(0.2, '#6d4327');
  g.addColorStop(1, '#4a2c18');
  ctx.fillStyle = g;
  ctx.fillRect(0, FLOOR, W, H - FLOOR);
  ctx.fillStyle = '#c48a5a';
  ctx.fillRect(0, FLOOR, W, 2);

  // ビンとスケールの影
  ctx.fillStyle = '#3a22122e';
  ctx.beginPath();
  ctx.ellipse(160, FLOOR + 4, 118, 7, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(690, FLOOR + 4, 134, 7, 0, 0, Math.PI * 2);
  ctx.fill();

  // ビンの奥のガラス・器の内側
  ctx.fillStyle = '#ffffff30';
  roundRect(56, 180, 208, 340, 10);
  ctx.fill();
  ctx.fillStyle = '#e4ddd2';
  ctx.fillRect(600, 375, 180, 100);

  // ガイド
  ctx.fillStyle = '#5a3a22aa';
  ctx.font = '700 15px "M PLUS Rounded 1c",sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ここに 10.0〜10.3g', 690, 350);
  ctx.fillText('ビン', 160, 166);
}

function drawScale() {
  ctx.fillStyle = '#b9c0c6';
  roundRect(568, 478, 244, 7, 3);
  ctx.fill();
  ctx.fillStyle = '#3a3f44';
  roundRect(570, 484, 240, 36, 6);
  ctx.fill();

  // LCD
  ctx.fillStyle = '#1d2618';
  roundRect(640, 489, 104, 26, 4);
  ctx.fill();
  ctx.fillStyle = '#b8e986';
  ctx.font = '20px "Share Tech Mono",monospace';
  ctx.textAlign = 'right';
  ctx.fillText(shownWeight.toFixed(1) + ' g', 736, 509);

  // 安定ランプ
  ctx.fillStyle = stableFrames >= STABLE_SHOW_FRAMES ? '#b8e986' : '#b8e98633';
  ctx.beginPath();
  ctx.arc(650, 496, 3, 0, Math.PI * 2);
  ctx.fill();
}

function drawBeans() {
  for (const b of beans) {
    const d = b.bean;
    polygon(b.vertices);
    ctx.fillStyle = d.dead ? 'rgba(128,112,100,.55)' : `hsl(24,${d.s}%,${d.l}%)`;
    ctx.fill();

    if (d.k.half) continue;

    // センターライン
    ctx.save();
    ctx.translate(b.position.x, b.position.y);
    ctx.rotate(b.angle);
    ctx.strokeStyle = d.dead ? 'rgba(70,60,52,.45)' : '#1b0f08';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(-d.k.rx * 0.7, 0);
    ctx.quadraticCurveTo(0, d.k.ry * 0.4, d.k.rx * 0.7, 0);
    ctx.stroke();

    // ハイライト
    if (!d.dead) {
      ctx.fillStyle = '#ffffff22';
      ctx.beginPath();
      ctx.ellipse(-d.k.rx * 0.25, -d.k.ry * 0.45, d.k.rx * 0.35, d.k.ry * 0.2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawCupAndJar() {
  // 器（陶器）
  ctx.fillStyle = '#fbf8f3';
  ctx.strokeStyle = '#b3a796';
  ctx.lineWidth = 1.5;
  for (const [x, y, w, h] of [[592, 375, 8, 110], [780, 375, 8, 110], [592, 470, 196, 10]]) {
    roundRect(x, y, w, h, 3);
    ctx.fill();
    ctx.stroke();
  }

  // ビンのガラス
  ctx.fillStyle = '#e6f2f5b0';
  ctx.strokeStyle = '#9fb9c0';
  for (const [x, y, w, h] of [[56, 180, 14, 340], [250, 180, 14, 340], [56, 500, 208, 20]]) {
    roundRect(x, y, w, h, 5);
    ctx.fill();
    ctx.stroke();
  }
  ctx.fillStyle = '#ffffffaa';
  ctx.fillRect(60, 190, 3, 296);
  ctx.fillRect(254, 190, 3, 296);
}

function drawSpoon() {
  ctx.fillStyle = '#d4d9dd';
  ctx.strokeStyle = '#7f878e';
  ctx.lineWidth = 1.2;

  // 柄（描画のみ）
  const bc = spoonBowl();
  ctx.save();
  ctx.translate(bc.x, bc.y);
  ctx.rotate(spoon.angle);
  roundRect(66, -26, 120, 8, 4);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(178, -22, 10, 6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // 底とフチ（parts[0] は複合ボディ本体なので除く）
  for (const p of spoon.parts.slice(1)) {
    polygon(p.vertices);
    ctx.fill();
    ctx.stroke();
  }
}

function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawBackground();
  drawScale();
  drawBeans();
  drawCupAndJar();
  drawSpoon();
}

// ===== メインループ =====
const FRAME_MS = 16.667;
let last = performance.now();
let acc = 0;

function loop(now) {
  acc += Math.min(now - last, 100);
  last = now;

  // 60fps 1フレームにつき 120Hz で2回物理を進める（最大3フレーム分まで）
  let n = 0;
  while (acc >= FRAME_MS && n < 3) {
    Engine.update(engine, 1000 / 120);
    Engine.update(engine, 1000 / 120);
    acc -= FRAME_MS;
    n++;
  }
  if (n === 3) acc = 0;

  tick();
  draw();
  requestAnimationFrame(loop);
}

// ===== ゲームの開始・終了 =====
function showBest() {
  $('bestS').textContent = best ? `ベストタイム ${best.toFixed(1)} 秒` : '';
}

function start() {
  if (state !== 'ready') reset();
  state = 'play';
  startTime = performance.now();
  droppedCount = 0;
  $('ov').hidden = true;
}

function finish(ok, grams, elapsed) {
  state = ok ? 'clear' : 'fail';
  endTime = elapsed;

  let newBest = false;
  if (ok && (!best || elapsed < best)) {
    best = elapsed;
    newBest = true;
    try {
      localStorage.setItem('cbg-best', String(elapsed));
    } catch (e) {}
  }

  const share = `コーヒー豆 10gチャレンジ ${grams.toFixed(1)}g / ${elapsed.toFixed(1)}秒 / 犠牲になった豆 ${droppedCount}粒 #クソアプリ`;

  const card = $('card');
  card.innerHTML = ok
    ? `<h2>クリア！ ${grams.toFixed(1)}g</h2>
       <p>タイム ${elapsed.toFixed(1)} 秒${newBest ? '（ベスト更新）' : ''}</p>
       <p>犠牲になった豆 ${droppedCount} 粒</p>
       <p style="opacity:.85">お湯 ${Math.round(grams * 16)}ml で抽出しました ☕</p>`
    : `<h2>失格…</h2>
       <p>残りの豆を全部集めても 10g に届きません。</p>
       <p>犠牲になった豆 ${droppedCount} 粒</p>`;

  const row = document.createElement('div');
  row.style.marginTop = '12px';

  const retry = document.createElement('button');
  retry.className = 'go';
  retry.textContent = 'もう一度';
  retry.onclick = start;
  row.append(retry);

  if (ok) {
    // X の投稿画面を文面入りで開く
    const post = document.createElement('a');
    post.className = 'ghost';
    post.textContent = 'Xでポスト';
    post.href = 'https://x.com/intent/post?' + new URLSearchParams({ text: share, url: location.href });
    post.target = '_blank';
    post.rel = 'noopener';
    row.append(post);

    // スマホでは OS の共有メニューも使えるようにする
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      const shareBtn = document.createElement('button');
      shareBtn.className = 'ghost';
      shareBtn.textContent = 'シェア';
      shareBtn.onclick = () => {
        navigator.share({ text: share, url: location.href }).catch(() => {});
      };
      row.append(shareBtn);
    }
  }

  card.append(row);
  $('ov').hidden = false;
}

// ===== 入力 =====
function setPointer(e) {
  const r = cv.getBoundingClientRect();
  const touchLift = e.pointerType === 'touch' ? 45 : 0; // 指で隠れないよう少し上に
  pointer.x = Math.max(20, Math.min(W - 20, (e.clientX - r.left) * W / r.width));
  pointer.y = Math.max(30, Math.min(485, (e.clientY - r.top) * H / r.height - touchLift));
}

cv.addEventListener('pointermove', setPointer);
cv.addEventListener('pointerdown', e => {
  setPointer(e);
  try {
    cv.setPointerCapture(e.pointerId);
  } catch (_) {}
});
cv.addEventListener('wheel', e => {
  e.preventDefault();
  targetAngle = clampAngle(targetAngle + Math.sign(e.deltaY) * 0.12);
}, { passive: false });

addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  keys[k] = true;
  if (k === 's') targetAngle = 0;
  if (k.startsWith('arrow') && state === 'play') e.preventDefault();
});
addEventListener('keyup', e => {
  keys[e.key.toLowerCase()] = false;
});

for (const b of document.querySelectorAll('[data-dir]')) {
  b.addEventListener('pointerdown', () => {
    buttonDir = +b.dataset.dir;
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
    b.addEventListener(ev, () => {
      buttonDir = 0;
    });
  }
}
$('lvB').onclick = () => {
  targetAngle = 0;
};
$('startB').onclick = start;

// ===== 起動 =====
showBest();
reset();
requestAnimationFrame(loop);
