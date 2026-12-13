import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { roundGrams, judge } from './rules.js';

// 範囲内で、他の条件はすべて満たしている状態
// liveMg は器の中も含む全量なので、cupMg 以上かつ minMg 以上にしておく
const base = {
  cupMg: 10000,
  liveMg: 15000,
  isStable: true,
  spoonOverCup: false,
  minMg: 9950,
  maxMg: 10350, // 上限は含まない（cupMg < maxMg）
};

describe('roundGrams', () => {
  test('9949mg → 9.9（切り捨て側の境界）', () => {
    assert.equal(roundGrams(9949), 9.9);
  });
  test('9950mg → 10.0（切り上げ側の境界）', () => {
    assert.equal(roundGrams(9950), 10.0);
  });
  test('10349mg → 10.3（切り捨て側の境界）', () => {
    assert.equal(roundGrams(10349), 10.3);
  });
  test('10350mg → 10.4（切り上げ側の境界）', () => {
    assert.equal(roundGrams(10350), 10.4);
  });
});

describe('judge', () => {
  describe('クリア', () => {
    test('器 9949mg・安定・スプーンなし → continue（下限の外）', () => {
      assert.equal(judge({ ...base, cupMg: 9949 }), 'continue');
    });
    test('器 9950mg・安定・スプーンなし → clear（下限ちょうど）', () => {
      assert.equal(judge({ ...base, cupMg: 9950 }), 'clear');
    });
    test('器 10349mg・安定・スプーンなし → clear（上限ぎりぎり）', () => {
      assert.equal(judge({ ...base, cupMg: 10349 }), 'clear');
    });
    test('器 10349.5mg・安定・スプーンなし → clear（表示は 10.3。課題B で重さが小数になる場合）', () => {
      assert.equal(judge({ ...base, cupMg: 10349.5 }), 'clear');
    });
    test('器 10350mg・安定・スプーンなし → continue（上限の外）', () => {
      assert.equal(judge({ ...base, cupMg: 10350 }), 'continue');
    });
    test('範囲内でも安定していない → continue', () => {
      assert.equal(judge({ ...base, isStable: false }), 'continue');
    });
    test('範囲内でもスプーンが器の上にある → continue', () => {
      assert.equal(judge({ ...base, spoonOverCup: true }), 'continue');
    });
  });

  describe('失格', () => {
    test('残り 9949mg → fail', () => {
      assert.equal(judge({ ...base, cupMg: 0, liveMg: 9949 }), 'fail');
    });
    test('残り 9950mg → continue（全部入れれば 10.0 になるので続行）', () => {
      assert.equal(judge({ ...base, cupMg: 0, liveMg: 9950 }), 'continue');
    });
  });
});