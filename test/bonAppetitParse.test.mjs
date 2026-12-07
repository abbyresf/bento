import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  parseBonAppetitPage, readBamco, bonAppetitMealPeriod, bonAppetitStationKind, bonAppetitHours, titleCase, buildBonAppetitItem,
} from '../src/services/bonAppetitParse.js';
import { passesHardRestrictions } from '../src/utils/mealOptimizer.js';
import { getUniversityConfig, MIT_CONFIG, EMERSON_CONFIG, STONEHILL_CONFIG } from '../src/services/menuFetcher.js';
import { UNIVERSITIES, universityOfItem } from '../src/data/universities.js';
import handler, { BON_APPETIT_SCHOOLS } from '../api/bonappetit.js';

// Cut-down copies of real MIT pages for 8 Dec 2026, built by keeping a few stations of each daypart and the items
// they list. Maseeh has breakfast, lunch, dinner and late night. New Vassar has brunch.
const maseeh = fs.readFileSync(new URL('./fixtures/mit-maseeh-2026-12-08.html', import.meta.url), 'utf8');
const newVassar = fs.readFileSync(new URL('./fixtures/mit-new-vassar-2026-12-08.html', import.meta.url), 'utf8');
const parse = (html) => parseBonAppetitPage(html, { prefix: 'mit_' });
const all = (r) => Object.values(r.meals).flat();

test('reads the embedded menu objects', () => {
  const b = readBamco(maseeh);
  assert.equal(Object.keys(b.items).length, 21);
  assert.deepEqual(b.dayparts.map((d) => d.label), ['Breakfast', 'Lunch', 'Dinner', 'Late Night']);
});

test('a page with no menu is a closed day, not an error', () => {
  const closed = parse('<html><body><p>Closed for renovations</p></body></html>');
  assert.equal(closed.isOpen, false);
  assert.deepEqual(closed.meals, { breakfast: [], lunch: [], dinner: [] });
});

test('reads a dish: name, nutrition, serving, tags, allergens, ingredients', () => {
  const eggs = parse(maseeh).meals.breakfast.find((d) => d.name === 'Scrambled Eggs');
  assert.equal(eggs.id, 'mit_scrambled_eggs');
  assert.equal(eggs.meal, 'breakfast');
  assert.equal(eggs.stationName, 'Breakfast');
  assert.equal(eggs.station, 'breakfast');
  assert.equal(eggs.nutrition.calories, 150);
  assert.ok(eggs.nutrition.protein > 0);
  assert.equal(eggs.nutrition.carbs, 0, '"< 1" g reads as 0');
  assert.equal(eggs.serving.unit, 'oz');
  assert.ok(eggs.tags.includes('vegetarian'));
  assert.ok(eggs.allergens.includes('eggs'));
  assert.ok(eggs.ingredients.includes('cage-free egg'));
});

test('vegan implies vegetarian, and halal and kosher labels carry over', () => {
  const r = parse(maseeh);
  const chorizo = r.meals.breakfast.find((d) => d.name === 'Vegan Chorizo');
  assert.deepEqual(chorizo.tags.sort(), ['vegan', 'vegetarian']);
  assert.ok(r.meals.lunch.find((d) => d.name === 'Grilled Chicken Breast').tags.includes('halal'));
  const piccata = r.meals.lunch.find((d) => d.name === 'Chicken Piccata');
  assert.ok(piccata.tags.includes('kosher'));
  assert.ok(piccata.allergens.includes('wheat'), 'Wheat/Gluten is the wheat allergen');
  assert.equal(piccata.stationName, 'Kosher');
});

test('drops what cannot go on a plate', () => {
  const names = all(parse(maseeh)).map((d) => d.name);
  assert.ok(!names.some((n) => !n.trim()), 'blank placeholder rows');
  assert.ok(!names.includes('Franks Hot Sauce'), 'condiment stations');
  assert.ok(!names.some((n) => /broccolini/i.test(n)), 'a dish with no nutrition');
  assert.ok(!names.some((n) => /sufganiyot/i.test(n)), 'a batch total listed as one serving (8,550 calories)');
  assert.ok(names.includes('Fruit Salad'), 'its neighbour in the same station stays');
});

test('keeps one copy of a dish a station lists twice', () => {
  const onions = parse(maseeh).meals.breakfast.filter((d) => d.name === 'Onion');
  assert.equal(onions.length, 1);
  assert.equal(onions[0].nutrition.calories, 5, 'the first listing wins');
});

test('late night is left out, and every dish has a position', () => {
  const r = parse(maseeh);
  assert.ok(!all(r).some((d) => d.name === 'Grilled Tofu'), 'Grilled Tofu is only on the late night menu');
  for (const meal of Object.values(r.meals)) meal.forEach((d, i) => assert.equal(d.position, i));
});

test("reads the hall's hours for each meal", () => {
  assert.deepEqual(parse(maseeh).hours, { breakfast: { start: 8, end: 11 }, lunch: { start: 11, end: 15 }, dinner: { start: 17, end: 21 } });
  assert.deepEqual(bonAppetitHours('17:30', '20:30'), { start: 17.5, end: 20.5 });
  assert.equal(bonAppetitHours('22:00', '01:00'), null, 'a span past midnight is not a meal here');
  assert.equal(bonAppetitHours('', ''), null);
});

test('brunch is breakfast when it starts before 11am, lunch from 11am', () => {
  assert.equal(bonAppetitMealPeriod('Brunch', '09:30'), 'breakfast');
  assert.equal(bonAppetitMealPeriod('Brunch', '11:00'), 'lunch');
  assert.equal(bonAppetitMealPeriod('Late Night', '22:00'), null);
  const r = parse(newVassar);
  assert.ok(r.meals.breakfast.some((d) => /scrambled tofu/i.test(d.name)));
  assert.equal(r.meals.lunch.length, 0);
  assert.deepEqual(r.hours.breakfast, { start: 9.5, end: 14.5 });
});

test('station kinds', () => {
  assert.equal(bonAppetitStationKind('Oasis'), 'allgood');
  assert.equal(bonAppetitStationKind('Omelet'), 'breakfast');
  assert.equal(bonAppetitStationKind('Stockpot'), 'soup');
  assert.equal(bonAppetitStationKind('Kosher Salad'), 'salad');
  assert.equal(bonAppetitStationKind('Grill Special'), 'grill');
  assert.equal(bonAppetitStationKind('Desserts'), 'bakery');
  assert.equal(bonAppetitStationKind('Pan-Asian'), 'entree');
});

test('names are title cased, small words aside', () => {
  assert.equal(titleCase('breakfast potatoes with peppers and onions'), 'Breakfast Potatoes with Peppers and Onions');
  assert.equal(titleCase('korean-inspired spicy beef soup'), 'Korean-Inspired Spicy Beef Soup');
  assert.equal(titleCase('sufganiyot (jelly donut)'), 'Sufganiyot (Jelly Donut)');
});

test('a dish with no ingredients is checked by its name', async () => {
  const { buildBonAppetitItem } = await import('../src/services/bonAppetitParse.js');
  const raw = { label: 'shredded chicken with cilantro and lime', ingredients: '', cor_icon: { 4: 'Vegan' }, nutrition_details: { calories: { value: '180' } } };
  const dish = buildBonAppetitItem(raw, { prefix: 'mit_', stationLabel: 'pan-asian', mealPeriod: 'dinner' });
  assert.ok(!dish.tags.includes('vegan'));
  assert.equal(dish.noIngredients, true);
  // With ingredients, the name is not read: "(No Sesame)" is not sesame.
  const sushi = buildBonAppetitItem({ ...raw, label: 'vegetable sushi roll (no sesame)', ingredients: 'sushi rice, cucumber, avocado, nori', cor_icon: { 4: 'Vegan' } }, { prefix: 'mit_', stationLabel: 'global', mealPeriod: 'lunch' });
  assert.ok(!sushi.allergens.includes('sesame'));
  assert.ok(sushi.tags.includes('vegan'));
});

test('MIT allergens work with the restrictions filter', () => {
  const r = parse(maseeh);
  const eggs = r.meals.breakfast.find((d) => d.name === 'Scrambled Eggs');
  assert.equal(passesHardRestrictions(eggs, { eggs: true }), false);
  assert.equal(passesHardRestrictions(eggs, { vegan: true }), false);
  const piccata = r.meals.lunch.find((d) => d.name === 'Chicken Piccata');
  assert.equal(passesHardRestrictions(piccata, { glutenFree: true }), false);
  for (const a of all(r).flatMap((d) => d.allergens)) {
    assert.ok(['milk', 'eggs', 'wheat', 'soy', 'fish', 'shellfish', 'tree nuts', 'peanuts', 'sesame'].includes(a), a);
  }
});

test('MIT is wired in and switched on', async () => {
  const mit = UNIVERSITIES.find((u) => u.id === 'mit');
  assert.equal(mit.itemPrefix, 'mit_');
  assert.equal(mit.available, true);
  assert.equal(BON_APPETIT_SCHOOLS.mit.live, true);
  assert.equal(getUniversityConfig('mit'), MIT_CONFIG);
  assert.ok(!('mccormick' in MIT_CONFIG.locations), 'McCormick is closed for renovations');
  for (const loc of Object.values(MIT_CONFIG.locations)) assert.ok(BON_APPETIT_SCHOOLS.mit.slugs.has(loc.slug), loc.slug);
  assert.match(MIT_CONFIG.getDiningUrl('baker', '2026-12-08'), /\/api\/bonappetit\?school=mit&slug=baker&date=2026-12-08$/);
  assert.equal(MIT_CONFIG.parseLocationPage(JSON.stringify(parse(maseeh))).isOpen, true);

  // A school that is off (Stonehill) is refused before anything is fetched.
  let status = null;
  const res = { status(s) { status = s; return this; }, json() { return this; }, setHeader() {}, send() { return this; } };
  await handler({ url: '/api/bonappetit?school=stonehill&slug=commons&date=2026-12-08' }, res);
  assert.equal(status, 404);
  await handler({ url: '/api/bonappetit?school=__proto__&slug=baker' }, res);
  assert.equal(status, 404);
});

test('ratings are filed under the school the dish came from', () => {
  assert.equal(universityOfItem('mit_scrambled_eggs'), 'mit');
  assert.equal(universityOfItem('bu_crispy_chicken'), 'bu');
  assert.equal(universityOfItem('tu_pasta'), 'tufts');
  assert.equal(universityOfItem('lower-usdan-123'), 'brandeis');
  assert.equal(universityOfItem(undefined), 'brandeis');
});

// ── Emerson and Stonehill ─────────────────────────────────────────────────────

// Cut-down copies of the real pages for 8 Dec 2026. Emerson has a Light Lunch daypart and whole pizzas listed
// in slices. Stonehill uses Bon Appétit's branded station names.
const emerson = fs.readFileSync(new URL('./fixtures/emerson-dining-center-2026-12-08.html', import.meta.url), 'utf8');
const stonehill = fs.readFileSync(new URL('./fixtures/stonehill-commons-2026-12-08.html', import.meta.url), 'utf8');
const em = parseBonAppetitPage(emerson, { prefix: 'em_' });
const sh = parseBonAppetitPage(stonehill, { prefix: 'sh_' });

test('a whole pizza listed in slices is read as one slice', () => {
  const pizza = em.meals.dinner.find((d) => d.name === 'Cheese Pizza');
  assert.equal(pizza.id, 'em_cheese_pizza');
  assert.equal(pizza.nutrition.calories, Math.round(2380 / 8));
  assert.equal(pizza.serving.label, '1 slice');
  assert.equal(em.meals.dinner.filter((d) => d.name === 'Cheese Pizza').length, 1, 'the copy with no nutrition is dropped');
  assert.equal(em.meals.dinner.find((d) => d.name === 'Garlic Knots').nutrition.calories, 170, 'a single item is not divided');
  assert.equal(em.meals.dinner.find((d) => d.name === 'Cheese Pizza').station, 'pizza');
});

test('a dish with no ingredients and no allergen labels is kept from every allergy', () => {
  const pizza = em.meals.dinner.find((d) => d.name === 'Sausage Pizza');
  assert.equal(pizza.allergensUnverified, true);
  for (const key of ['milk', 'eggs', 'wheat', 'soy', 'fish', 'shellfish', 'treeNuts', 'peanuts', 'sesame']) {
    assert.equal(passesHardRestrictions(pizza, { [key]: true }), false, key);
  }
  assert.equal(passesHardRestrictions(pizza, {}), true, 'a student with no allergy still sees it');
  // Diet labels alone do not count: the stew says gluten-free and halal, but nothing about milk or soy.
  assert.equal(em.meals.lunch.find((d) => /curry stew/i.test(d.name)).allergensUnverified, true);
  // An allergen label does count, even with no ingredient list.
  const labeled = buildBonAppetitItem({ label: 'cheese pizza', ingredients: '', cor_icon: { 258: 'Milk', 257: 'Wheat/Gluten' }, nutrition_details: { calories: { value: '300' } } }, { prefix: 'em_', stationLabel: 'Wood & Stone', mealPeriod: 'dinner' });
  assert.equal(labeled.allergensUnverified, undefined);
  assert.deepEqual(labeled.allergens.sort(), ['milk', 'wheat']);
  // So does an ingredient list with no allergen label.
  const fruit = buildBonAppetitItem({ label: 'fruit salad', ingredients: 'cantaloupe, grapes', cor_icon: { 4: 'Vegan' }, nutrition_details: { calories: { value: '50' } } }, { prefix: 'em_', stationLabel: 'salad bar', mealPeriod: 'lunch' });
  assert.deepEqual(fruit.allergens, []);
});

test("Emerson's gluten-free label and halal tag carry over, Light Lunch is skipped", () => {
  const stew = em.meals.lunch.find((d) => /curry stew/i.test(d.name));
  assert.deepEqual(stew.tags.sort(), ['glutenFree', 'halal']);
  assert.equal(stew.station, 'allgood');
  assert.ok(!Object.values(em.meals).flat().some((d) => d.name === 'Steamed White Rice'), 'only on Light Lunch');
  assert.deepEqual(em.hours.lunch, { start: 11.5, end: 14.5 });
});

test("Stonehill's branded stations map to the planner's kinds", () => {
  const kind = (name) => Object.values(sh.meals).flat().find((d) => d.name === name).station;
  assert.equal(kind('Blueberry Muffin Oatmeal'), 'soup');
  assert.equal(kind('Cheerios'), 'breakfast');
  assert.equal(kind('Cilantro Rice'), 'allgood');
  assert.equal(kind('Chicken Ceasar Wrap'), 'deli');
  assert.equal(kind('Lettuce'), 'salad');
  assert.equal(kind('Ultimate Grilled Cheese'), 'grill');
  assert.equal(kind('Chocolate Ice Cream'), 'bakery');
  assert.ok(!Object.values(sh.meals).flat().some((d) => d.name === 'Hot Sauce'), 'condiments');
  assert.equal(bonAppetitStationKind('Blend & Fuel'), 'beverage');
  assert.equal(bonAppetitStationKind('Wood & Stone'), 'pizza');
});

test('Emerson is on, Stonehill is wired in and off', async () => {
  for (const [id, config, prefix, slug, on] of [['emerson', EMERSON_CONFIG, 'em_', 'dining-center', true], ['stonehill', STONEHILL_CONFIG, 'sh_', 'commons', false]]) {
    const u = UNIVERSITIES.find((x) => x.id === id);
    assert.equal(u.available, on, id);
    assert.equal(u.itemPrefix, prefix);
    assert.equal(BON_APPETIT_SCHOOLS[id].prefix, prefix);
    assert.equal(BON_APPETIT_SCHOOLS[id].live, on, id);
    assert.equal(getUniversityConfig(id), config);
    assert.deepEqual(Object.values(config.locations).map((l) => l.slug), [slug]);
    assert.ok(BON_APPETIT_SCHOOLS[id].slugs.has(slug));
    assert.match(config.getDiningUrl(slug, '2026-12-08'), new RegExp(`/api/bonappetit\\?school=${id}&slug=${slug}&date=2026-12-08$`));
    assert.equal(universityOfItem(`${prefix}cheese_pizza`), id);
  }
  // Every school's prefix is its own.
  const prefixes = UNIVERSITIES.map((u) => u.itemPrefix).filter(Boolean);
  assert.equal(new Set(prefixes).size, prefixes.length);
});
