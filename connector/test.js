// Quick checks of the planner against known walks. Run: npm test (needs data/build from the pipeline).
import assert from 'node:assert/strict';
import { fromDisk } from './node-data.js';
import { configure, planRoute, searchPlaces } from './planner.js';

configure({ loadData: fromDisk });

const show = (r) => console.log(`${r.name}: ${r.km} km, ${r.ascent_m} m up, ${r.walking_time}; hardest: ${r.hardest_ground}; steepest: ${r.steepest_section}\n  warnings: ${r.warnings.join(' | ') || 'none'}`);

const s = await searchPlaces({ query: 'helvelin' });
assert.equal(s.results[0].name, 'Helvellyn');
assert.ok(s.results[0].spelling_guess);

// Fairfield Horseshoe: published at about 17 km and 1,000 to 1,100 m of ascent
const ff = await planRoute({ stops: ['Ambleside', 'Nab Scar', 'Heron Pike', 'Great Rigg', 'Fairfield', 'Hart Crag', 'Dove Crag', 'High Pike', 'Low Pike'], round_trip: true, name: 'Fairfield Horseshoe' });
show(ff);
assert.ok(ff.km > 15.5 && ff.km < 19.5, `Fairfield length ${ff.km}`);
assert.ok(ff.ascent_m > 900 && ff.ascent_m < 1200, `Fairfield ascent ${ff.ascent_m}`);

// Helvellyn from Glenridding, with and without Striding Edge
const edge = await planRoute({ stops: ['Glenridding', 'Hole-in-the-Wall', 'Striding Edge', 'Helvellyn'] });
show(edge);
const noEdge = await planRoute({ stops: ['Glenridding', 'Helvellyn'], avoid: ['Striding Edge'], avoid_scrambles: true });
show(noEdge);
console.log('  link:', noEdge.open_in_lakes_3d.slice(0, 160), `… (${noEdge.open_in_lakes_3d.length} chars)`);

// a grid reference and a raw point as stops
const gr = await planRoute({ stops: ['NY 386 169', { lat: 54.5272, lon: -3.0165, name: 'Helvellyn top' }] });
show(gr);

// far corners
show(await planRoute({ stops: ['Wasdale Head', 'Scafell Pike'], round_trip: true }));
show(await planRoute({ stops: ['Coniston', 'Old Man of Coniston'] }));

await assert.rejects(planRoute({ stops: ['Ambleside', 'Xqzzvville'] }), /no place called/);
console.log('ok');
