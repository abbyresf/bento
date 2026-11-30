// Tests the rows /api/dining writes to menu_log (migration 081).
//
//   node --test test/menuLog.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { menuLogRows } from '../api/_menuLog.js';

const where = { university: 'brandeis', hall: 'Sherman', date: '2026-11-30' };

test('one row per dish and meal, with the hall and date', () => {
  const rows = menuLogRows({
    meals: {
      breakfast: [{ name: 'Scrambled Eggs', stationName: 'Grill' }],
      lunch: [{ name: 'Baked Cod', stationName: 'Entrees' }, { name: 'Steamed White Rice' }],
      dinner: [],
    },
  }, where);
  assert.deepEqual(rows, [
    { university: 'brandeis', date: '2026-11-30', hall: 'Sherman', meal: 'breakfast', item_name: 'Scrambled Eggs', station: 'Grill' },
    { university: 'brandeis', date: '2026-11-30', hall: 'Sherman', meal: 'lunch', item_name: 'Baked Cod', station: 'Entrees' },
    { university: 'brandeis', date: '2026-11-30', hall: 'Sherman', meal: 'lunch', item_name: 'Steamed White Rice', station: null },
  ]);
});

test('a dish at two stations is logged once per meal, but again at another meal', () => {
  const rows = menuLogRows({
    meals: {
      lunch: [{ name: 'Rice', stationName: 'A' }, { name: 'Rice', stationName: 'B' }],
      dinner: [{ name: 'Rice', stationName: 'A' }],
    },
  }, where);
  assert.deepEqual(rows.map(r => `${r.meal}:${r.item_name}`), ['lunch:Rice', 'dinner:Rice']);
});

test('blank names, closed halls and missing meals produce no rows', () => {
  assert.deepEqual(menuLogRows({ meals: { lunch: [{ name: '  ' }, {}] } }, where), []);
  assert.deepEqual(menuLogRows({ meals: { breakfast: [], lunch: [], dinner: [] }, isOpen: false }, where), []);
  assert.deepEqual(menuLogRows(null, where), []);
});
