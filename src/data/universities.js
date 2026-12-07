export const UNIVERSITIES = [
  {
    id:           'brandeis',
    name:         'Brandeis University',
    abbreviation: 'Brandeis',
    location:     'Waltham, MA',
    available:    true,
    aliases:      ['brandeis'],
    hasKosher:    true,
    labelHalal:   false,
    itemPrefix:   'bh_',
    // Whether the dining hall works with Bento and sees Pulse. Only then may the
    // app say the dining team reads what students confirm and rate (see
    // voiceMessage in src/utils/bentoSays.js). Off until it is true.
    diningPartner: false,
    diningTeamName: 'Brandeis Dining',
  },
  {
    id:           'tufts',
    name:         'Tufts University',
    abbreviation: 'Tufts',
    location:     'Medford, MA',
    // Paused 13 Oct 2026 until Tufts Dining agrees to Bento showing its menu. The menu feed
    // (tufts.api.nutrislice.com) disallows crawlers in robots.txt. Set back to true to turn
    // it on, and restore the Tufts lines in warm-menu-cache.yml and api/health.js.
    available:    false,
    aliases:      ['tufts', 'jumbos'],
    hasKosher:    false,
    labelHalal:   false,
    itemPrefix:   'tu_',
    diningPartner: false,
    diningTeamName: 'Tufts Dining',
  },
  {
    id:           'bu',
    name:         'Boston University',
    abbreviation: 'BU',
    location:     'Boston, MA',
    // BU Dining agreed to Bento showing its menu (Nov 2026).
    available:    true,
    aliases:      ['bu', 'boston university', 'terriers'],
    hasKosher:    false,
    labelHalal:   true,
    itemPrefix:   'bu_',
    diningPartner: false,
    diningTeamName: 'BU Dining',
  },
  {
    id:           'rutgers',
    name:         'Rutgers University\u2013New Brunswick',
    abbreviation: 'Rutgers',
    location:     'New Brunswick, NJ',
    // Off until Rutgers Dining agrees to Bento showing its menu. The menu feed (rutgers.api.nutrislice.com)
    // disallows crawlers in robots.txt, the same as Tufts. The parser, /api/rutgers and tests are built and
    // waiting. To turn it on: set this true, set RUTGERS_LIVE in api/rutgers.js and api/health.js, restore the
    // RUTGERS line in warm-menu-cache.yml, and run migration 070.
    available:    false,
    aliases:      ['rutgers', 'scarlet knights', 'ru', 'new brunswick', 'rutgers new brunswick'],
    hasKosher:    false,
    labelHalal:   false,
    itemPrefix:   'ru_',
    diningPartner: false,
    diningTeamName: 'Rutgers Dining',
  },
  {
    id: 'mit',
    name: 'Massachusetts Institute of Technology',
    abbreviation: 'MIT',
    location: 'Cambridge, MA',
    // Built (Dec 2026), off until it is launched. The menu feed is Bon Appétit (mit.cafebonappetit.com), whose
    // robots.txt allows it. To turn it on: set this true, set `live` for mit in api/bonappetit.js and MIT_LIVE in
    // api/health.js, and fill in MIT in warm-menu-cache.yml. Migration 083 must be applied first.
    available: false,
    aliases: ['mit', 'massachusetts institute of technology', 'massachusetts', 'mass', 'beavers'],
    hasKosher: false,
    labelHalal: true,
    itemPrefix: 'mit_',
    diningPartner: false,
    diningTeamName: 'MIT Dining',
  },
  {
    id: 'emerson',
    name: 'Emerson College',
    abbreviation: 'Emerson',
    location: 'Boston, MA',
    // Built (Dec 2026), off until it is launched. Bon Appétit (emerson.cafebonappetit.com), robots.txt allows it.
    // Many Dining Center specials publish no nutrition and are left out, so the menu is thinner than MIT's.
    // To turn it on: set this true, `live` for emerson in api/bonappetit.js, EMERSON_LIVE in api/health.js,
    // and fill in EMERSON in warm-menu-cache.yml. Migration 084 must be applied first.
    available: false,
    aliases: ['emerson', 'emerson college', 'lions'],
    hasKosher: false,
    labelHalal: true,
    itemPrefix: 'em_',
    diningPartner: false,
    diningTeamName: 'Emerson Dining',
  },
  {
    id: 'stonehill',
    name: 'Stonehill College',
    abbreviation: 'Stonehill',
    location: 'Easton, MA',
    // Built (Dec 2026), off until Stonehill Dining agrees to Bento showing its menu. The feed
    // (stonehill.cafebonappetit.com) disallows every crawler in robots.txt, the same as Tufts and Rutgers.
    // To turn it on: the same four switches as Emerson, with STONEHILL in the workflow. Migration 084 first.
    available: false,
    aliases: ['stonehill', 'stonehill college', 'skyhawks', 'easton'],
    hasKosher: false,
    labelHalal: false,
    itemPrefix: 'sh_',
    diningPartner: false,
    diningTeamName: 'Stonehill Dining',
  },
  {
    id: 'wentworth',
    name: 'Wentworth Institute of Technology',
    abbreviation: 'WIT',
    location: 'Boston, MA',
    available: false,
    aliases: ['wit', 'wentworth'],
  },
  {
    id: 'sjsu',
    name: 'San Jose State University',
    abbreviation: 'SJSU',
    location: 'San Jose, CA',
    available: false,
    aliases: ['sjsu', 'san jose', 'san jose state'],
  },
  {
    id: 'uc-berkeley',
    name: 'UC Berkeley',
    abbreviation: 'UCB',
    location: 'Berkeley, CA',
    // Built (Dec 2026), off until it is launched. Cal Dining's daily XML files (dining.berkeley.edu), whose
    // robots.txt is empty. The first school outside the Eastern time zone. To turn it on: set this true,
    // BERKELEY_LIVE in api/berkeley.js and api/health.js, and fill in BERKELEY in warm-menu-cache.yml.
    // Migration 085 must be applied first.
    available: false,
    aliases: ['ucb', 'berkeley', 'cal', 'uc berkeley', 'university of california berkeley', 'golden bears'],
    hasKosher: true,
    labelHalal: true,
    itemPrefix: 'ucb_',
    diningPartner: false,
    diningTeamName: 'Cal Dining',
  },
];

// The school a menu item belongs to, from its id prefix (bu_, tu_, mit_...). Brandeis ids carry no fixed prefix,
// so anything unmatched is Brandeis, as it always was.
export function universityOfItem(itemId = '') {
  const match = UNIVERSITIES.find((u) => u.itemPrefix && u.id !== 'brandeis' && String(itemId ?? '').startsWith(u.itemPrefix));
  return match?.id ?? 'brandeis';
}

// A made-up campus for design work and App Store screenshots, so no real school is on show. It exists only in a
// build made with VITE_UI_MOCK=true. Marker: BENTO_UI_MOCK_ACTIVE
if (typeof import.meta.env !== 'undefined' && import.meta.env.VITE_UI_MOCK) {
  UNIVERSITIES.push({
    id: 'demo', name: 'Maple State University', abbreviation: 'Maple', location: 'Anytown, USA', available: true,
    aliases: ['maple'], hasKosher: false, labelHalal: false, itemPrefix: 'demo_',
    diningPartner: true, diningTeamName: 'Maple Dining',
  });
}
