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