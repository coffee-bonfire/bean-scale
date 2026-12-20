import { roundGrams, judge, droppedYen, titleFor } from './rules.js';

// ===== 全体の流れ =====
// 1. 起動時に reset() で物理ワールド（壁・豆・スプーン）を作る
// 2. loop() が毎フレーム呼ばれ、物理を2ステップ進める → tick() で計量・判定 → draw() で描画
// 3. 物理ステップのたびに controlSpoon() がスプーンをポインタへ近づける（beforeUpdate イベント）
// 4. 豆が床などに触れたら collisionStart イベントで灰色（dead）にする
// 5. 物理ステップのたびに collectCupForce() が器にかかる力を集計する（afterUpdate イベント）→ tick() で重さに直す
// 座標はすべて論理座標（900×560）。CSS で縮小表示しても、物理と判定はこの座標系で動く

// Matter.js は CDN の <script> でグローバル変数 Matter として読み込まれる（import ではない）
// そのため HTML では matter.min.js を main.js より先に読み込む必要がある
const { Engine, Bodies, Body, Composite, Events } = Matter;

// ===== 定数 =====
const W = 900;          // 論理幅
const H = 560;          // 論理高さ
const FLOOR = 520;      // カウンター上面の y
const TREMOR = 1;       // 手の震えの強さ
const SPOON_ACC = 0.45; // スプーンの最大加速度（1ステップあたり）
const STEP_MS = 1000 / 120; // 物理1ステップで進める時間（ms）。重さの計算でも使う

// 目標範囲（mg）。下限は含み、上限は含まない（rules.js の judge に渡す）
// 表示を四捨五入するので、表示 10.0〜10.3g は 9950mg 以上 10350mg 未満になる
const TARGET_MIN = 9950;
const TARGET_MAX = 10350;
// 「安定」表示の少し後にクリアさせることで、ランプが点いたのをプレイヤーが目で見てからクリアになる
const STABLE_SHOW_FRAMES = 40;  // 「安定」表示に必要なフレーム数
const STABLE_CLEAR_FRAMES = 45; // クリア判定に必要なフレーム数
// ビンの豆の数。豆1粒は平均 147.5mg なので、110粒で約 16.2g
// 失格は残りが 9.95g 未満になったときなので、こぼせるのは約 6.3g（約 42粒）まで
// 雑に運ぶと2〜3回でピンチになり、「慎重に運ぶか、速く運ぶか」の判断がゲームになる
const BEAN_COUNT = 110;

// 衝突カテゴリ
// 値はビットフラグ（1, 2, 4, 8）。mask は「当たる相手のカテゴリ」を | でまとめたもの
// Matter.js では、A の mask に B のカテゴリが入り、かつ B の mask に A のカテゴリが入っているときだけ衝突する
// スプーンと壁（ビン・器・スケール・床）は、お互いの mask に相手のカテゴリを入れて衝突させる
// 以前はどちらにも入っておらず、スプーンが壁をすり抜けていた
const CAT_WALL = 1, CAT_SPOON = 2, CAT_BEAN = 4, CAT_DEAD = 8;
const WALL_FILTER = { group: 0, category: CAT_WALL, mask: CAT_SPOON | CAT_BEAN | CAT_DEAD };

// 器の内側と、ビンの内側
// 物理の物体ではなく、判定用の長方形。豆の中心がこの中にあるかで数える（inRect）
// 重さは器にかかる接触力から出すので、CUP は「器の豆が動いているか」の判定とスプーンの位置の判定にだけ使う
const CUP = { x1: 600, x2: 780, y1: 368, y2: 470 };
const JAR = { x1: 70,  x2: 250, y1: 175, y2: 500 };

// 豆の種類（k: 名前, w: 重さmg, rx/ry: 半径, p: 出現率, half: 割れ豆）
const KINDS = [
  { k: '大',   w: 180, rx: 7.6, ry: 5.2, p: 0.30 },
  { k: '中',   w: 150, rx: 6.9, ry: 4.7, p: 0.40 },
  { k: '小',   w: 120, rx: 6.2, ry: 4.2, p: 0.25 },
  { k: '割れ', w: 70, rx: 6.4, ry: 4.4, p: 0.05, half: true },
];
// p（出現率）の合計は 1.0 にする（pickKind が順に引いていくため）

// 物理上の質量 = ゲーム上の重さ w（mg）× MASS_PER_MG
// 質量を w に比例させないと、器にかかる力から重さを出したときに豆の種類で誤差が出る
// （面積×共通の密度だと、割れ豆は 1mg あたりの質量が大きい豆より約 6% 小さく、軽く量られてしまう）
// 0.00078 は、以前の共通の密度（0.0012）で決まっていた質量の平均に合わせた値。豆の動きの手ざわりはほぼ変わらない
const MASS_PER_MG = 0.00078;

// 重さは、直近 WEIGH_FRAMES フレーム分の「器にかかる力」の平均から出す
// 豆が止まって見えても、物理エンジンの中では細かく振動していて、1フレームだけだと ±0.2g ほどぶれる
// 30 フレーム（約 0.5 秒）の平均なら、止まった状態のぶれは ±0.02g 以内に収まる（Node 上で試して確認）
const WEIGH_FRAMES = 30;

// 豆の物理パラメータ
// friction を低め・restitution を少しにして「滑りやすく、少し跳ねる」＝こぼれやすくしている
// slop: 物体どうしのめり込みをどこまで許すか。小さいほど豆の山が沈み込みにくい
// density（密度）はここでは決めず、makeBean で質量を w に比例させる
const BEAN_OPT = {
  friction: 0.12,
  frictionStatic: 0.3,
  restitution: 0.15,
  frictionAir: 0.006,
  slop: 0.03,
};

// ===== DOM / キャンバス =====
const $ = id => document.getElementById(id);
const cv = $('cv');
const ctx = cv.getContext('2d');
// 高解像度画面（Retina など）でぼやけないよう、キャンバスの実ピクセル数を dpr 倍にする
// 描画時は setTransform(dpr, ...) で拡大するので、描画コードは論理座標のまま書ける
// 3倍の端末もあるが、描画が重くなるので最大2倍に抑えている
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
let droppedMg = 0;         // こぼした豆の重さの合計（mg）。結果画面で金額にする
let smoothWeight = 0;      // 表示用になめらかにした重さ（mg）
let stableFrames = 0;      // 器の豆が止まっている状態が何フレーム続いたか（動くと 0 に戻る）
let frame = 0;             // 手の震えの sin 波に使う時間。物理1ステップで 0.5、1フレームで 1 進む
let shownWeight = 0;       // 実際に表示している重さ（mg。表示するときに roundGrams で g に直す）
let cupImpulse = 0;        // 前回の tick() から、器が豆などから受けた下向きの力積の合計
let cupSteps = 0;          // 前回の tick() から進んだ物理ステップ数
let weighHistory = [];     // 直近のフレームの重さ（mg）。最大 WEIGH_FRAMES 個

let targetAngle = 0;       // スプーンの目標角度（ホイール・キー・ボタンで変わる）
let buttonDir = 0;         // 傾けるボタンを押している向き（-1 / 0 / 1）
const pointer = { x: 450, y: 200 }; // スプーンの目標位置（論理座標）
const keys = {};           // 押されているキー（小文字）

let best = null;
// localStorage はプライベートモードなどで例外を投げることがあるので try で囲む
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

// 出現率 p に従って豆の種類を選ぶ（重み付き抽選）
// 0〜1 の乱数から p を順に引き、0 以下になった種類を選ぶ。浮動小数の誤差で残ったときは「中」
function pickKind() {
  let r = Math.random();
  for (const k of KINDS) {
    if ((r -= k.p) <= 0) return k;
  }
  return KINDS[1];
}

// 豆の形を多角形の頂点で作る
// Matter.js には楕円の物体がないので、楕円を12角形で近似する（割れ豆は半円）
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
  // 質量を w に比例させる（密度 = 質量 ÷ 面積 は setMass が計算し直す）
  Body.setMass(b, k.w * MASS_PER_MG);
  // 少し傾けて置くことで、ビンの中で豆がきれいに積み重ならず、自然な山になる
  Body.setAngle(b, (Math.random() - 0.5) * 0.6);
  // ゲーム用の情報は Matter.js の物体に bean プロパティとして持たせる（物理エンジンは無視する）
  b.bean = {
    k,
    w: k.w,
    dead: false,
    s: 36 + Math.random() * 16, // 彩度
    l: 19 + Math.random() * 10, // 明度
  };
  return b;
}

// スプーンのくぼみの形（横から見た計量スプーン）
// くぼみは下半分の楕円。rx：横の半径（幅の半分）、ry：深さ、thick：金属の厚み、segments：楕円を何本の板で近似するか
// 以前は幅 138px の U 字型で、ビンの内側（180px）いっぱいだった。本物のスプーンに近づけるため幅 68px にした
// 1回ですくえる豆は減るので、往復の回数は増える。こぼれにくいよう、深さは幅の半分より少し小さい 30px にしている
const SPOON = { rx: 34, ry: 30, thick: 5, segments: 10 };

// スプーンは、下半分の楕円に沿って細い長方形（板）を並べた複合ボディ
// Matter.js には曲がった物体がないので、短い板を少しずつ傾けてつなぎ、なめらかなくぼみに近づける
// 板どうしのすき間から豆が抜けないよう、板の長さを 2px 長くして重ねている
function makeSpoon() {
  const x = 450, y = 200; // くぼみの中心（フチの高さ）
  const opt = {
    friction: 0.15,
    density: 0.03,
    collisionFilter: { group: 0, category: CAT_SPOON, mask: CAT_WALL | CAT_BEAN },
  };
  const parts = [];
  for (let i = 0; i < SPOON.segments; i++) {
    // 角度 0（右のフチ）→ π/2（いちばん深いところ）→ π（左のフチ）。canvas は y が下向きなので sin が正だと下になる
    const a0 = Math.PI * i / SPOON.segments;
    const a1 = Math.PI * (i + 1) / SPOON.segments;
    const p0 = { x: x + Math.cos(a0) * SPOON.rx, y: y + Math.sin(a0) * SPOON.ry };
    const p1 = { x: x + Math.cos(a1) * SPOON.rx, y: y + Math.sin(a1) * SPOON.ry };
    const len = Math.hypot(p1.x - p0.x, p1.y - p0.y) + 2;
    parts.push(Bodies.rectangle((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, len, SPOON.thick, {
      ...opt,
      angle: Math.atan2(p1.y - p0.y, p1.x - p0.x),
    }));
  }
  const s = Body.create({
    parts,
    frictionAir: 0,
    collisionFilter: opt.collisionFilter,
  });
  // 複合ボディの position は「重心」で、くぼみの分だけ中心（フチの高さ）より下にずれる
  // ポインタがくぼみの中心を指すように、このずれを覚えておいて controlSpoon で補正する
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
  // カテゴリを CAT_DEAD に変え、mask から CAT_SPOON を外す → スプーンが素通りして、すくえなくなる
  // 壁や豆とは引き続き当たるので、その場に残って積もる
  b.collisionFilter = { group: 0, category: CAT_DEAD, mask: CAT_WALL | CAT_BEAN | CAT_DEAD };
  // スタート前の画面でも物理は動いているので、プレイ中に落ちた分だけ数える
  if (state === 'play') {
    droppedCount++;
    droppedMg += b.bean.w;
  }
}

// 生きている豆が床・スケール・死んだ豆に触れたら脱落
// 死んだ豆に触れても脱落させるのは、床に積もった豆の山の上に落ちた豆も「床に落ちた」扱いにするため
// 接触ペアの bodyA / bodyB のどちらが豆かは決まっていないので、呼び出し側で両方向に呼ぶ
function checkDrop(a, b) {
  if (!a.bean || a.bean.dead) return;
  const hitGround = b.label === 'floor' || b.label === 'scale' || (b.bean && b.bean.dead);
  if (hitGround) killBean(a);
}

// ===== 計量（物理ステップごと） =====
// 器（label が 'cup' の壁）が、触れている物体から受けた力の下向きの成分を足す
// 豆を直接数えるのではなく力を量るので、豆の山の上の豆も、スプーンで押した分も、本物のスケールのように重さに出る
//
// Matter.js 0.19 の仕組み:
// - 接触ペアの contact.normalImpulse（押す向き）と contact.tangentImpulse（摩擦の向き）に、
//   そのステップで加えた力積が入っている。速度の計算が終わった afterUpdate の時点で読む
// - 力積は bodyB に +、bodyA に - の向きで加わる。器が A なら符号を反転して「器が受けた力」にする
// - 器の側面に寄りかかった豆も、摩擦（tangentImpulse）を通して重さを器に預けるので、摩擦の分も足す
// collisionActive イベントは「前のステップから続いている接触」しか含まないので、使わずにペアの一覧を直接見る
// （新しく触れたステップの力を取りこぼさないため）
function collectCupForce() {
  for (const pair of engine.pairs.list) {
    if (!pair.isActive) continue;
    const a = pair.collision.parentA;
    const b = pair.collision.parentB;
    const aIsCup = a.label === 'cup';
    const bIsCup = b.label === 'cup';
    // 器どうし（器の底と側面）や、器と関係のない接触は飛ばす
    if (aIsCup === bIsCup) continue;

    const { normal, tangent } = pair.collision;
    let impulseY = 0;
    for (const c of pair.activeContacts) {
      impulseY += normal.y * c.normalImpulse + tangent.y * c.tangentImpulse;
    }
    cupImpulse += aIsCup ? -impulseY : impulseY;
  }
  cupSteps++;
}

// 1ステップ分の力積を mg に直す
// Matter.js の重力は1ステップで 質量 × gravity.y × gravity.scale × STEP_MS² の力積になる
// 止まっている豆なら、器が受ける力積はちょうどこの重力の分なので、割り算すると w の合計（mg）に戻る
function impulseToMg(impulse) {
  const g = engine.gravity;
  return impulse / (MASS_PER_MG * g.y * g.scale * STEP_MS * STEP_MS);
}

// ===== 初期化 =====
// リトライのたびにエンジンごと作り直す（豆の位置を1つずつ戻すより確実で簡単）
// 古いエンジンに登録したイベントは、エンジンごと捨てられるので解除しなくてよい
function reset() {
  // 反復回数を既定値（6 / 4）より増やして、豆が何百粒も積み重なっても沈み込みや震えが起きにくくする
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
  // 1段11粒で下から積む。x を少しずらすことで、落ちたときに崩れて自然に詰まる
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
  // 描画フレームごとではなく物理ステップごとに操作するため、beforeUpdate で呼ぶ
  Events.on(engine, 'beforeUpdate', controlSpoon);
  Events.on(engine, 'afterUpdate', collectCupForce);

  droppedCount = 0;
  droppedMg = 0;
  smoothWeight = 0;
  stableFrames = 0;
  cupImpulse = 0;
  cupSteps = 0;
  weighHistory = [];
  targetAngle = 0;
  pointer.x = 450;
  pointer.y = 200;
}

// ===== スプーンの操作（物理ステップごと） =====
// スプーンの位置を直接書き換えず、「目標へ向かう速度」を設定して物理エンジンに動かしてもらう
// 位置を直接動かすと物理的にはワープになり、豆にめり込んで弾き飛ばしたり、すり抜けたりするため
function controlSpoon() {
  frame += 0.5;

  // 手の震えを加えた目標位置・角度
  // 周期の違う sin 波を重ねると、規則的に見えない揺れになる。乱数で細かいブレも足す
  // スタート前の画面では震えを弱くする
  const tremor = (state === 'play' ? 1 : 0.3) * TREMOR;
  const tx = pointer.x + (Math.sin(frame * 0.11) * 1.6 + Math.sin(frame * 0.037) * 1.2 + (Math.random() - 0.5) * 1.2) * tremor;
  const ty = pointer.y + (Math.cos(frame * 0.13) * 1.3 + (Math.random() - 0.5) * 1.2) * tremor;
  const ta = targetAngle + Math.sin(frame * 0.07) * 0.03 * tremor;

  // 目標への速度（上限 9）
  // 目標との差の 0.4 倍を速度にする（離れているほど速く、近づくと遅くなる）
  // 上限があるのは、速すぎると1ステップで豆を飛び越えてすり抜けるため
  // 重心と目標の差は、スプーンの傾きに合わせて回した spoonOffset で補正する
  const r = rotate(spoonOffset, spoon.angle);
  let vx = (tx + r.x - spoon.position.x) * 0.4;
  let vy = (ty + r.y - spoon.position.y) * 0.4;
  const speed = Math.hypot(vx, vy);
  if (speed > 9) {
    vx *= 9 / speed;
    vy *= 9 / speed;
  }

  // 加速度を制限して急に動かないようにする
  // 急発進・急停止すると、慣性で豆がスプーンから飛び出したり、豆を強く弾いたりするため
  const cur = spoon.velocity;
  let ax = vx - cur.x;
  let ay = vy - cur.y;
  const accel = Math.hypot(ax, ay);
  if (accel > SPOON_ACC) {
    ax *= SPOON_ACC / accel;
    ay *= SPOON_ACC / accel;
  }
  Body.setVelocity(spoon, { x: cur.x + ax, y: cur.y + ay });

  // 角度も同じく、目標との差に比例した角速度で回す（上限あり）
  // 豆が当たって回されても、毎ステップ上書きするので目標の角度に戻る
  const angVel = (ta - spoon.angle) * 0.3;
  Body.setAngularVelocity(spoon, Math.max(-0.07, Math.min(0.07, angVel)));

  // 重力を打ち消して宙に浮かせる
  // スプーンを isStatic にすると豆を押せなくなるので、普通の物体のまま、重力と同じ大きさで上向きの力をかける
  // Matter.js の重力は「質量 × gravity.y × gravity.scale」の力なので、その逆向きを加える
  Body.applyForce(spoon, spoon.position, {
    x: 0,
    y: -spoon.mass * engine.gravity.y * engine.gravity.scale,
  });
}

// ===== 計量・判定（描画フレームごと） =====
// 物理ステップごとではなく描画フレームごと（約60回/秒）に、重さの集計・表示・クリア/失格判定を行う
function tick() {
  if (keys.a || keys.arrowleft  || buttonDir < 0) targetAngle = clampAngle(targetAngle - 0.045);
  if (keys.d || keys.arrowright || buttonDir > 0) targetAngle = clampAngle(targetAngle + 0.045);

  let moving = 0;      // 器の中で動いている豆の数
  let energy = 0;      // 器の中の豆の速さの合計
  let liveWeight = 0;  // 生きている豆の重さの合計（mg）
  let jarCount = 0;    // ビンの中の豆の数

  for (const b of beans) {
    const d = b.bean;
    if (d.dead) continue;

    // 画面の外に飛び出した豆は脱落させ、static にして物理計算から外す（落ち続けて計算を無駄にしないため）
    const p = b.position;
    if (p.y > H + 60 || p.x < -60 || p.x > W + 60) {
      killBean(b);
      Body.setStatic(b, true);
      continue;
    }

    // 生きている豆（ビン・スプーン・器の中）の合計。失格判定に使う
    // w は mg の整数なので、何百回足しても浮動小数の誤差がたまらない
    liveWeight += d.w;
    // 器の中の豆が動いているかを調べる（安定ランプとふらつきに使う。重さは数えない）
    // 0.22 は「止まっている」とみなす速さの閾値。完全に 0 にはならないので少し余裕を持たせる
    if (inRect(p, CUP)) {
      if (b.speed > 0.22) moving++;
      energy += b.speed;
    } else if (inRect(p, JAR)) {
      jarCount++;
    }
  }

  // 器にかかる力から重さを出す
  // 前回の tick() から物理が進んでいれば、1ステップあたりの平均を履歴に足す
  // 120Hz の画面では物理が進まない tick() もある（loop を参照）ので、そのときは履歴を変えない
  if (cupSteps > 0) {
    weighHistory.push(impulseToMg(cupImpulse / cupSteps));
    if (weighHistory.length > WEIGH_FRAMES) weighHistory.shift();
    cupImpulse = 0;
    cupSteps = 0;
  }
  // 器の重さ（mg）。履歴の平均で、小数になる。力の計算の都合でわずかに負になることがあるので 0 で止める
  const cupWeight = weighHistory.length
    ? Math.max(0, weighHistory.reduce((sum, w) => sum + w, 0) / weighHistory.length)
    : 0;

  // スケール表示（豆が動いている間はふらつく）
  // smoothWeight は本当の重さに毎フレーム 18% ずつ近づく値（指数移動平均）
  // 豆が入った瞬間に数値が跳ねず、本物のスケールのようにじわっと上がる
  smoothWeight += (cupWeight - smoothWeight) * 0.18;
  // 「器の豆が全部止まっている」かつ「表示が本当の重さに追いついた」ときだけ、安定に向けて数える
  // 20mg（0.02g）以内まで追いついたら「追いついた」とみなす
  const settled = moving === 0 && Math.abs(smoothWeight - cupWeight) < 20;
  stableFrames = settled ? stableFrames + 1 : 0;

  const isStable = stableFrames >= STABLE_SHOW_FRAMES;
  // 安定したら本当の重さをそのまま表示し、それまでは豆の動きの激しさ（energy）に応じて数値をふらつかせる
  // ふらつきの幅は最大 800mg（0.8g）
  shownWeight = isStable
    ? cupWeight
    : Math.max(0, smoothWeight + (Math.random() - 0.5) * Math.min(energy * 40, 800));

  // HUD
  // 表示も判定も rules.js の roundGrams で丸めるので、「表示は 10.3 なのにクリアしない」といった食い違いが起きない
  $('wv').textContent = roundGrams(shownWeight).toFixed(1);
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
  // スプーンで器の豆を押していると、その分だけ重く量られるため、スプーンを器から離すまで待つ
  const bc = spoonBowl();
  const spoonOverCup =
    bc.x > CUP.x1 - 10 && bc.x < CUP.x2 + 10 &&
    bc.y > CUP.y1 - 30 && bc.y < CUP.y2;

  // クリア・失格の判定は rules.js の judge に任せる（Matter.js に依存しないので node --test でテストできる）
  // クリア判定には「安定」表示より少し長い STABLE_CLEAR_FRAMES を使う
  const result = judge({
    cupMg: cupWeight,
    liveMg: liveWeight,
    isStable: stableFrames >= STABLE_CLEAR_FRAMES,
    spoonOverCup,
    minMg: TARGET_MIN,
    maxMg: TARGET_MAX,
  });
  // finish には mg のまま渡す（表示用の g への丸めと称号の判定は finish の中で行う）
  if (result === 'clear') finish(true, cupWeight, elapsed);
  else if (result === 'fail') finish(false, cupWeight, elapsed);
}

// ===== 描画 =====
// 毎フレーム全体を描き直す（背景 → スケール → 豆 → スプーンの柄 → 器とビン → スプーンのすくう部分の順。後に描いたものが手前）
// 器とビンの壁を豆より後に描くことで、豆が壁にめり込んで見えても、壁の後ろに隠れる

// ctx.roundRect は古いブラウザにないので、なければ角の丸くない四角で代用する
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
  ctx.fillText(roundGrams(shownWeight).toFixed(1) + ' g', 736, 509);

  // 安定ランプ
  ctx.fillStyle = stableFrames >= STABLE_SHOW_FRAMES ? '#b8e986' : '#b8e98633';
  ctx.beginPath();
  ctx.arc(650, 496, 3, 0, Math.PI * 2);
  ctx.fill();
}

function drawBeans() {
  for (const b of beans) {
    const d = b.bean;
    // b.vertices は Matter.js が回転・移動を反映済みのワールド座標なので、そのまま描ける
    polygon(b.vertices);
    ctx.fillStyle = d.dead ? 'rgba(128,112,100,.55)' : `hsl(24,${d.s}%,${d.l}%)`;
    ctx.fill();

    if (d.k.half) continue;

    // センターライン
    // 豆のローカル座標で描くため、save → 豆の位置へ移動・回転 → 描画 → restore で元に戻す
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

// スプーンの柄（描画のみ。当たり判定はない）
// 右のフチから斜め上に HANDLE_TILT（約 29°）傾けて伸ばす。根元は細く、先に向かって太くなる（本物のスプーンの柄の形）
// 柄が水平だと、ビンや器の中ですくったときに柄の先が壁を突き抜けて見えていた
// 斜めにしても、深くすくうと柄の途中が壁と重なる。そこで draw() で壁より先に描き、壁（ガラス）の奥を通っているように見せる
// 当たり判定を付けないのは、付けると柄が縁に引っかかって、ビンの底のほうの豆がすくえなくなるため
const HANDLE_TILT = -0.5;
const HANDLE_LEN = 120;
function drawSpoonHandle() {
  ctx.fillStyle = '#d4d9dd';
  ctx.strokeStyle = '#7f878e';
  ctx.lineWidth = 1.2;

  const bc = spoonBowl();
  ctx.save();
  ctx.translate(bc.x, bc.y);
  ctx.rotate(spoon.angle);
  ctx.translate(SPOON.rx, 0); // 右のフチ
  ctx.rotate(HANDLE_TILT);
  // 根元の幅 4px → 先の幅 9px の細長い形。先は丸くする
  const L = HANDLE_LEN;
  ctx.beginPath();
  ctx.moveTo(-2, -2);
  ctx.lineTo(L - 14, -4.5);
  ctx.quadraticCurveTo(L + 4, -6, L + 4, 0);
  ctx.quadraticCurveTo(L + 4, 6, L - 14, 4.5);
  ctx.lineTo(-2, 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

// スプーンのくぼみ（当たり判定のある部分）
// 物理の板をそのまま描くと角ばって見えるので、同じ楕円に沿った三日月形をなめらかに描く
// 中の豆が見えるよう、くぼみの内側は塗らず、金属の厚みの部分だけを描く
function drawSpoonBowl() {
  const bc = spoonBowl();
  const h = SPOON.thick / 2;
  ctx.save();
  ctx.translate(bc.x, bc.y);
  ctx.rotate(spoon.angle);

  // 金属の厚みの部分：外側の楕円を右→下→左、内側の楕円を左→下→右とたどって閉じる
  ctx.fillStyle = '#d4d9dd';
  ctx.strokeStyle = '#7f878e';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.ellipse(0, 0, SPOON.rx + h, SPOON.ry + h, 0, 0, Math.PI);
  ctx.ellipse(0, 0, SPOON.rx - h, SPOON.ry - h, 0, Math.PI, 0, true);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // 金属のつや（外側に沿った細い明るい線）
  ctx.strokeStyle = '#ffffffb0';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.ellipse(0, 0, SPOON.rx + h - 1.5, SPOON.ry + h - 1.5, 0, Math.PI * 0.6, Math.PI * 0.9);
  ctx.stroke();
  ctx.restore();
}

function draw() {
  // setTransform は変換を「上書き」する（scale は前の変換に「掛け算」で積み重なる）
  // 毎フレーム呼んでも dpr 倍のまま変わらず、途中で変換が残っていてもここで元に戻る
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawBackground();
  drawScale();
  drawBeans();
  drawSpoonHandle(); // 柄は壁の奥を通って見えるよう、ビンと器より先に描く
  drawCupAndJar();
  drawSpoonBowl();
}

// ===== メインループ =====
// 固定タイムステップ: 画面の更新間隔（60Hz / 120Hz / カクつき）に関係なく、物理は常に一定の速さで進める
// 経過時間を acc にためて、16.667ms たまるごとに物理を1フレーム分進める
// 120Hz の画面では2回に1回しか物理が進まないが、ゲームの速さは60Hz の画面と同じになる
const FRAME_MS = 16.667;
let last = performance.now();
let acc = 0;

function loop(now) {
  // 別タブから戻ったときなどに、たまった時間を一気に処理しないよう 100ms で打ち切る
  acc += Math.min(now - last, 100);
  last = now;

  // 60fps 1フレームにつき 120Hz で2回物理を進める（最大3フレーム分まで）
  // 1回で 16.7ms 進めるより、8.3ms を2回のほうが、小さな豆がすり抜けにくい（サブステップ）
  // 端末が遅くて追いつけないときは、3フレーム分で諦めて残りを捨てる
  // （捨てないと処理が遅れる → さらに多く処理する → さらに遅れる、の悪循環になる）
  let n = 0;
  while (acc >= FRAME_MS && n < 3) {
    Engine.update(engine, STEP_MS);
    Engine.update(engine, STEP_MS);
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

// 初回は起動時に reset() 済みで、スタート画面の間に豆がビンの中で落ち着いているので作り直さない
// リトライ時だけ reset() で作り直す
function start() {
  if (state !== 'ready') reset();
  state = 'play';
  startTime = performance.now();
  droppedCount = 0;
  droppedMg = 0;
  $('ov').hidden = true;
  // スマホでは、遊び方を見てスクロールしたままだと HUD やボタンが画面の外に残るので、ゲームを画面の上端に合わせる
  // （条件は index.html のスマホ用の @media 2つと同じ）
  if (matchMedia('(max-width: 600px), (orientation: landscape) and (max-height: 500px)').matches) {
    $('housing').scrollIntoView();
  }
}

function finish(ok, cupMg, elapsed) {
  state = ok ? 'clear' : 'fail';
  const grams = roundGrams(cupMg);
  const yen = droppedYen(droppedMg);
  const title = titleFor({ cupMg, droppedCount });
  endTime = elapsed;

  let newBest = false;
  if (ok && (!best || elapsed < best)) {
    best = elapsed;
    newBest = true;
    try {
      localStorage.setItem('cbg-best', String(elapsed));
    } catch (e) {}
  }

  // シェアの文面。称号があれば先頭に付ける
  const share = (title ? `【${title}】` : '') +
    `コーヒー豆 10gチャレンジ ${grams.toFixed(1)}g / ${elapsed.toFixed(1)}秒 / 床にこぼした豆 ${droppedCount}粒（¥${yen}分） #クソアプリ`;

  // innerHTML に入れているのは数値と固定の文字列だけ（ユーザーが入力した文字列はない）なので、XSS の心配はない
  // 称号とこぼした金額は、クリアでも失格でも出す
  const titleHtml = title ? `<p class="title">称号「${title}」</p>` : '';
  const lossHtml = `<p>あなたは ¥${yen} 分の豆を床にこぼしました（${droppedCount} 粒）</p>`;
  const card = $('card');
  card.innerHTML = ok
    ? `<h2>クリア！ ${grams.toFixed(1)}g</h2>
       ${titleHtml}
       <p>タイム ${elapsed.toFixed(1)} 秒${newBest ? '（ベスト更新）' : ''}</p>
       ${lossHtml}`
    : `<h2>失格…</h2>
       ${titleHtml}
       <p>残りの豆を全部集めても 10g に届きません。</p>
       ${lossHtml}`;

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
// マウス・タッチ・ペンを Pointer Events でまとめて扱う
// 画面上の座標（CSS ピクセル）を、キャンバスの表示サイズとの比率で論理座標（900×560）に変換する
// 範囲を制限しているのは、スプーンを画面の外やカウンターの下に持っていけないようにするため
const POINTER_MAX_Y = 485;

// 指で隠れないよう、スプーンを指より TOUCH_LIFT_PX だけ上に出す
// 論理座標ではなく画面上のピクセルで決めるので、キャンバスがどの大きさで表示されても、見た目のずれは同じになる
// （以前は論理座標で 45 だったので、幅 360px の端末では 17px しかずれず、指の下に隠れていた）
const TOUCH_LIFT_PX = 48;
// ただし、いつも 48px ずらすと、スプーンをビンの底まで下ろすのに、指をキャンバスの下へはみ出させる必要がある
// 横画面ではキャンバスのすぐ下が画面の端なので、底に届かない
// そこで、下の TOUCH_EASE の範囲ではずれを少しずつ減らし、指が TOUCH_BOTTOM に来たときにちょうど底へ届くようにする
const TOUCH_BOTTOM = H - 10; // 指の y（論理座標）
const TOUCH_EASE = 200;      // ずれを減らし始める範囲（論理座標）

// 指の y（論理座標）から、上へずらす量（論理座標）を求める。scale は「画面上の px ÷ 論理座標」
function touchLift(y, scale) {
  const lift = TOUCH_LIFT_PX / scale;
  const liftAtBottom = Math.min(lift, TOUCH_BOTTOM - POINTER_MAX_Y);
  const t = Math.max(0, Math.min(1, (y - (TOUCH_BOTTOM - TOUCH_EASE)) / TOUCH_EASE));
  return lift + (liftAtBottom - lift) * t;
}

function setPointer(e) {
  const r = cv.getBoundingClientRect();
  const x = (e.clientX - r.left) * W / r.width;
  const y = (e.clientY - r.top) * H / r.height;
  const lift = e.pointerType === 'touch' ? touchLift(y, r.height / H) : 0;
  pointer.x = Math.max(20, Math.min(W - 20, x));
  pointer.y = Math.max(30, Math.min(POINTER_MAX_Y, y - lift));
}

cv.addEventListener('pointermove', setPointer);
// setPointerCapture: 指やマウスがキャンバスの外に出ても、離すまで pointermove を受け取り続ける
cv.addEventListener('pointerdown', e => {
  setPointer(e);
  try {
    cv.setPointerCapture(e.pointerId);
  } catch (_) {}
});
// ホイールでページがスクロールしないよう preventDefault する
// passive なリスナーでは preventDefault が無視される。ブラウザの既定に頼らず passive: false を明示しておく
// 傾ける量はスクロール量（deltaY）に比例させ、1回あたり最大 0.12 ラジアンに抑える
// 以前は Math.sign で向きだけを見て毎回 0.12 傾けていたが、Mac のトラックパッドは二本指で1回なでるだけで
// wheel イベントが数十回届くため、一気に真横まで倒れてしまっていた
// マウスのホイールは1目盛りで deltaY が 100 前後なので、今までとほぼ同じ 0.12 になる
// deltaMode が 1（行単位。Firefox のマウスホイールなど）のときは、1行を 33px 相当とみなしてピクセルに直す
// スタート画面と結果画面ではオーバーレイがキャンバスを覆っているので、このイベントはプレイ中にしか届かない
cv.addEventListener('wheel', e => {
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
  const step = Math.max(-0.12, Math.min(0.12, dy * 0.0012));
  targetAngle = clampAngle(targetAngle + step);
}, { passive: false });

// キーは押している間だけ傾けたいので、押下状態を keys に記録し、tick() で毎フレーム見る
// プレイ中は矢印キーでページがスクロールしないようにする
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  keys[k] = true;
  if (k === 's') targetAngle = 0;
  if (k.startsWith('arrow') && state === 'play') e.preventDefault();
});
addEventListener('keyup', e => {
  keys[e.key.toLowerCase()] = false;
});

// 傾けるボタンは押している間だけ有効
// 指がボタンの外へずれたとき（pointerleave）や、OS に操作を奪われたとき（pointercancel）にも止める
// これがないと、ボタンから指を離したのに傾き続けることがある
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
// <a href="#how"> にすると URL に #how が付き、シェアの URL（location.href）にも混ざるので、ボタンにしている
$('howB').onclick = () => $('how').scrollIntoView();

// ===== 起動 =====
// スタート画面の裏でも物理とループは動かしておき、豆がビンの中で落ち着いた状態から始められるようにする
showBest();
reset();
requestAnimationFrame(loop);
