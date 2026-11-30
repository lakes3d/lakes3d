// GPX in and out. Reads tracks (<trk>, any number of segments) and routes (<rte>).

/** Parse GPX text into { name, coords: [[lon, lat], ...] }. Throws if there are no points. */
export function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('That file isn’t valid GPX.');
  const pick = (sel) => [...doc.getElementsByTagNameNS('*', sel)];
  let pts = pick('trkpt');
  if (!pts.length) pts = pick('rtept');
  const coords = [];
  for (const p of pts) {
    const lat = parseFloat(p.getAttribute('lat'));
    const lon = parseFloat(p.getAttribute('lon'));
    if (Number.isFinite(lat) && Number.isFinite(lon)) coords.push([lon, lat]);
  }
  // drop repeated points (common in watch tracks while standing still)
  const clean = coords.filter((c, i) => i === 0 || c[0] !== coords[i - 1][0] || c[1] !== coords[i - 1][1]);
  if (clean.length < 2) throw new Error('No track or route points found in that file.');
  // the file's own name, then the track's or route's; never a waypoint's
  const nameOf = (tag) => [...(pick(tag)[0]?.children ?? [])].find((el) => el.localName === 'name');
  const nameEl = nameOf('metadata') ?? nameOf('trk') ?? nameOf('rte');
  return { name: nameEl?.textContent?.trim() || 'Imported route', coords: clean };
}

const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

/** Build GPX text for a route. heights is optional (same length as coords). */
export function toGpx(name, coords, heights) {
  const pts = coords
    .map((c, i) => {
      const h = heights?.[i];
      const ele = h != null ? `<ele>${h.toFixed(1)}</ele>` : '';
      return `      <trkpt lat="${c[1].toFixed(7)}" lon="${c[0].toFixed(7)}">${ele}</trkpt>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Lakes 3D" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${esc(name)}</name></metadata>
  <trk>
    <name>${esc(name)}</name>
    <trkseg>
${pts}
    </trkseg>
  </trk>
</gpx>
`;
}

/** Hand the file to the phone's share sheet where possible (works in an installed iPhone app), else download it. */
export async function saveFile(filename, text) {
  const file = new File([text], filename, { type: 'application/gpx+xml' });
  const phone = matchMedia('(pointer: coarse)').matches;
  if (phone && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
