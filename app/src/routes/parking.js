// Where to leave the car: the car parks named on the map that are closest to the start of a walk,
// each with a link that opens directions to it in Google Maps. Used by the app and the AI connector.
//
// The map only knows a car park's name and position, not who may use it or what it costs.

import { dist } from './geo.js';

/** Directions to a spot in Google Maps. Only the destination is in the link, never where you are. */
export const mapsLink = (c) => `https://www.google.com/maps/dir/?api=1&destination=${c[1].toFixed(5)},${c[0].toFixed(5)}`;

/**
 * Car parks within `within` metres of `start` ([lon, lat]), nearest first.
 * `places` is the place index (see places.js). Returns [{ name, c, metres, link }].
 */
export function parkingNear(places, start, within = 1500, limit = 1) {
  if (!start || !places?.length) return [];
  return places
    .filter((p) => p.kind === 'Car park')
    .map((p) => ({ name: p.name, c: p.c, metres: dist(p.c, start) }))
    .filter((p) => p.metres <= within)
    .sort((a, b) => a.metres - b.metres)
    .slice(0, limit)
    .map((p) => ({ ...p, link: mapsLink(p.c) }));
}
