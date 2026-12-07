import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  parseBerkeleyMenu, buildBerkeleyItem, berkeleyMealPeriod, berkeleyStationKind, berkeleyHours, eatecPlainOrder,
} from '../src/services/berkeleyParse.js';
import { passesHardRestrictions } from '../src/utils/mealOptimizer.js';
import { getUniversityConfig, BERKELEY_CONFIG } from '../src/services/menuFetcher.js';
import { UNIVERSITIES, universityOfItem } from '../src/data/universities.js';
import handler, { BERKELEY_LIVE, BERKELEY_FILES } from '../api/berkeley.js';

// Trimmed copies of Cal Dining's real exports: Café 3 on Tuesday 8 Dec 2026 (breakfast, lunch, dinner) and
// Crossroads on Saturday 12 Dec 2026 (brunch, dinner). Each keeps a few recipes from chosen categories.
const cafe3 = parseBerkeleyMenu(fs.readFileSync(new URL('./fixtures/berkeley-cafe3-2026-12-08.xml', import.meta.url), 'utf8'));
const crossroads = parseBerkeleyMenu(fs.readFileSync(new URL('./fixtures/berkeley-crossroads-2026-12-12.xml', import.meta.url), 'utf8'));
const find = (r, name) => Object.values(r.meals).flat().find((d) => d.name === name);

test('reads a dish: name, nutrition by header, serving, station', () => {
  const eggs = find(cafe3, 'Scrambled Eggs');
  assert.equal(eggs.id, 'ucb_scrambled_eggs');
  assert.equal(eggs.meal, 'breakfast');
  assert.deepEqual(eggs.nutrition, { calories: 185, protein: 14, carbs: 2, fat: 13, sodium: 167, fiber: 0, sugar: 0 });
  assert.equal(eggs.serving.unit, 'oz');
  assert.equal(eggs.stationName, 'Center Plate');
  assert.equal(eggs.station, 'entree');
  assert.ok(eggs.ingredients.includes('cage free whole eggs'));
});

test('allergens and diet choices come from the Yes/No answers', () => {
  const eggs = find(cafe3, 'Scrambled Eggs');
  assert.deepEqual(eggs.allergens, ['eggs']);
  assert.deepEqual(eggs.tags.sort(), ['glutenFree', 'vegetarian'], 'Gluten: No and Wheat: No make it gluten-free');
  assert.deepEqual(find(cafe3, 'Grilled Cajun Salmon').allergens, ['fish']);
  assert.ok(find(cafe3, 'Halal Ground Beef').tags.includes('halal'));
  const cookie = find(cafe3, 'Vegan Lemon Sugar Cookies');
  assert.ok(cookie.tags.includes('vegan') && cookie.tags.includes('vegetarian'), 'Vegan Option implies vegetarian');
  assert.ok(!cookie.tags.includes('glutenFree'));
  assert.deepEqual(cookie.allergens, ['wheat']);
});

test("Eatec's noun-first ingredient names do not trip the ingredient check", () => {
  assert.equal(eatecPlainOrder('Milk Coconut Unsweetened (Coconut extract)'), 'Coconut Milk Unsweetened (Coconut extract)');
  assert.equal(eatecPlainOrder('Meat Alternative Sausage Italian'), 'plant-based meat Sausage Italian');
  assert.equal(eatecPlainOrder('Patty JUST Egg VEGAN'), 'Patty plant-based egg VEGAN');
  assert.equal(eatecPlainOrder('Milk Whole'), 'Milk Whole', 'dairy stays dairy');
  const curry = find(cafe3, 'Thai Tofu Curry');
  assert.ok(curry.tags.includes('vegan'), 'coconut milk is not dairy');
  assert.ok(!curry.allergens.includes('milk'));
});

test('the ingredient check still makes a dish stricter', () => {
  const xml = `<recipe id="1" category="Center Plate" shortName="Vegan Pesto Pasta" servingSize="6" servingSizeUnit="oz" nutrients="300|">
    <allergens><allergen id="Milk">No</allergen><allergen id="Wheat">Yes</allergen><allergen id="Gluten">Yes</allergen></allergens>
    <dietaryChoices><dietaryChoice id="Vegan Option">Yes</dietaryChoice></dietaryChoices>
    <ingredients><![CDATA[ Pasta, Basil, Parmesan Cheese, Pine Nuts ]]></ingredients></recipe>`;
  const dish = buildBerkeleyItem(xml, { header: ['calories (kcal)'], mealPeriod: 'dinner' });
  assert.ok(dish.allergens.includes('milk') && dish.allergens.includes('tree nuts'));
  assert.ok(!dish.tags.includes('vegan'));
});

test('a missing allergen block gives every allergen, a pork answer clears halal and vegetarian', () => {
  const bare = buildBerkeleyItem('<recipe id="2" category="Grill" shortName="Mystery Patty" nutrients="250|"><ingredients></ingredients></recipe>', { header: ['calories (kcal)'], mealPeriod: 'lunch' });
  assert.equal(bare.allergensUnverified, true);
  assert.equal(passesHardRestrictions(bare, { peanuts: true }), false);
  assert.ok(!bare.tags.includes('glutenFree'), 'no answer is not a No');
  const pork = buildBerkeleyItem(`<recipe id="3" category="Grill" shortName="Sausage" nutrients="250|">
    <allergens><allergen id="Pork">Yes</allergen><allergen id="Milk">No</allergen></allergens>
    <dietaryChoices><dietaryChoice id="Halal">Yes</dietaryChoice><dietaryChoice id="Vegetarian Option">Yes</dietaryChoice></dietaryChoices>
    <ingredients><![CDATA[ Sausage ]]></ingredients></recipe>`, { header: ['calories (kcal)'], mealPeriod: 'lunch' });
  assert.deepEqual(pork.tags, []);
});

test('drops what cannot go on a plate', () => {
  const header = ['calories (kcal)'];
  assert.equal(buildBerkeleyItem('<recipe id="4" category="Dessert" shortName="Sheet Cake" nutrients="4800|"></recipe>', { header, mealPeriod: 'dinner' }), null, 'a batch total');
  assert.equal(buildBerkeleyItem('<recipe id="5" category="Dessert" shortName="Cake" nutrients="|"></recipe>', { header, mealPeriod: 'dinner' }), null, 'no calories');
  assert.equal(buildBerkeleyItem('<recipe id="6" category="Dessert" shortName="  " nutrients="100|"></recipe>', { header, mealPeriod: 'dinner' }), null, 'no name');
});

test('meal periods, brunch and hours', () => {
  assert.equal(berkeleyMealPeriod('Fall - Breakfast', '07:00'), 'breakfast');
  assert.equal(berkeleyMealPeriod('Spring - Lunch', '11:00'), 'lunch');
  assert.equal(berkeleyMealPeriod('Fall - Brunch', '11:00'), 'lunch');
  assert.equal(berkeleyMealPeriod('Fall - Brunch', '09:30'), 'breakfast');
  assert.equal(berkeleyMealPeriod('Late Night', '21:00'), null);
  assert.deepEqual(cafe3.hours, { breakfast: { start: 7, end: 10 }, lunch: { start: 11, end: 15 }, dinner: { start: 16.5, end: 21 } });
  assert.equal(crossroads.meals.breakfast.length, 0);
  assert.ok(find(crossroads, 'Belgian Waffle').meal === 'lunch', 'Saturday brunch from 11am is lunch');
  assert.deepEqual(crossroads.hours.lunch, { start: 11, end: 16 });
  assert.equal(berkeleyHours('21:00', '01:00'), null);
});

test('every dish has a position, and an empty file is a closed day', () => {
  for (const meal of Object.values(cafe3.meals)) meal.forEach((d, i) => assert.equal(d.position, i));
  const closed = parseBerkeleyMenu('<EatecExchange></EatecExchange>');
  assert.equal(closed.isOpen, false);
});

test('station kinds', () => {
  assert.equal(berkeleyStationKind('Allergen Friendly'), 'allgood');
  assert.equal(berkeleyStationKind('Pure Plates'), 'allgood');
  assert.equal(berkeleyStationKind('Iron &  Ember'), 'grill');
  assert.equal(berkeleyStationKind('Griddle/Grill'), 'grill');
  assert.equal(berkeleyStationKind('Fire & Flour'), 'pizza');
  assert.equal(berkeleyStationKind('Hot Cereal/Grains'), 'breakfast');
  assert.equal(berkeleyStationKind('Soft Serve'), 'bakery');
  assert.equal(berkeleyStationKind('Kosher Station'), 'entree');
});

test('UC Berkeley is wired in and switched on', async () => {
  const ucb = UNIVERSITIES.find((u) => u.id === 'uc-berkeley');
  assert.equal(ucb.available, true);
  assert.equal(ucb.itemPrefix, 'ucb_');
  assert.equal(BERKELEY_LIVE, true);
  assert.equal(getUniversityConfig('uc-berkeley'), BERKELEY_CONFIG);
  for (const loc of Object.values(BERKELEY_CONFIG.locations)) assert.ok(Object.hasOwn(BERKELEY_FILES, loc.slug), loc.slug);
  assert.match(BERKELEY_CONFIG.getDiningUrl('cafe-3', '2026-12-08'), /\/api\/berkeley\?slug=cafe-3&date=2026-12-08$/);
  assert.equal(BERKELEY_CONFIG.parseLocationPage(JSON.stringify(cafe3)).isOpen, true);
  assert.equal(universityOfItem('ucb_scrambled_eggs'), 'uc-berkeley');

  let status = null;
  const res = { status(s) { status = s; return this; }, json() { return this; }, setHeader() {}, send() { return this; } };
  await handler({ url: '/api/berkeley?slug=dwinelle&date=2026-12-08' }, res);
  assert.equal(status, 400, 'only the four dining commons');
  await handler({ url: '/api/berkeley?slug=__proto__&date=2026-12-08' }, res);
  assert.equal(status, 400);
});
