/**
 * mg を 0.1g 単位の g に丸める（四捨五入）。画面表示用。
 * 100mg 単位の値にしてから丸め、g に直す（.5 は浮動小数でも正確に表せるので、境界で誤差が出ない）
 */
export function roundGrams(mg) {
  return Math.round(mg / 100) / 10;
}

/**
 * 計量の判定
 *
 * 目標範囲は mg の半開区間 [minMg, maxMg) で受け取る（下限は含み、上限は含まない）。
 * 表示 10.0〜10.3 にしたいなら minMg = 9950、maxMg = 10350 を渡す。
 * 両端が roundGrams の丸めの境目と一致するので、重さが小数（10349.5mg など）でも
 * 「表示は範囲内なのにクリアしない」という食い違いが起きない。
 *
 * @param {object} p
 * @param {number} p.cupMg         器に入っている豆の重さ（mg）
 * @param {number} p.liveMg        まだ使える豆の全部（器の中も含む）（mg）
 * @param {boolean} p.isStable     はかりの表示が安定しているか
 * @param {boolean} p.spoonOverCup スプーンが器の上にあるか
 * @param {number} p.minMg         目標範囲の下限（mg、この値を含む）
 * @param {number} p.maxMg         目標範囲の上限（mg、この値を含まない）
 * @returns {'clear' | 'fail' | 'continue'}
 */
export function judge({ cupMg, liveMg, isStable, spoonOverCup, minMg, maxMg }) {
  // 使える豆を全部器に入れても下限に届かなければ失格
  if (liveMg < minMg) return 'fail';

  const inRange = minMg <= cupMg && cupMg < maxMg;
  if (inRange && isStable && !spoonOverCup) return 'clear';

  return 'continue';
}
/**
 * こぼした豆の金額（円）。スペシャルティの豆を 1g ＝ 10円 として計算する
 * 1mg は 0.01円なので、mg ÷ 100 を四捨五入する（例：4300mg → ¥43）
 */
export function droppedYen(mg) {
  return Math.round(mg / 100);
}

/** 称号の条件 */
// 豆 110粒では約 44粒こぼすと失格になるので、50 だとクリアでは出ない。30 にして「失格寸前でクリアした人」にも出るようにした
export const TITLE_FLOOR_DROPS = 30; // こぼした豆がこの粒数を「超えたら」床で淹れる人

/**
 * 結果画面に出す称号。当てはまらなければ null
 * 表示された値（roundGrams）で決めるので、表示 10.0 なら 9950〜10049mg、表示 10.3 なら 10250〜10349mg が対象
 * 失格のときも呼ぶ（失格なら器は 10g 未満なので、出るのは「床で淹れる人」だけ）
 * いちばん目立つ「床で淹れる人」を、重さの称号より優先する
 *
 * @param {object} p
 * @param {number} p.cupMg        器の豆の重さ（mg）
 * @param {number} p.droppedCount こぼした豆の粒数
 * @returns {string | null}
 */
export function titleFor({ cupMg, droppedCount }) {
  if (droppedCount > TITLE_FLOOR_DROPS) return '床で淹れる人';
  // 0.1g 単位の整数にして比べる（10.0 → 100、10.3 → 103）。小数どうしを === で比べないため
  const tenths = Math.round(cupMg / 100);
  if (tenths === 100) return '神の手';
  if (tenths === 103) return 'ギリギリバリスタ';
  return null;
}
