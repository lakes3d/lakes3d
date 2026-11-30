// Draws the route card from a tool result. Used by card.js (inside an AI chat) and by tests.
/* eslint-disable */
export function makeRenderer(openLink, fetchTiles, markSvg) {
  var COLOURS = ['#c6f04f', '#f2cf4a', '#ff9a3d', '#ff5a4a', '#e86bff'];
  var BAND_NAMES = ['Gentle', 'Moderate', 'Steep', 'Very steep', 'Extreme'];
  var NS = 'http://www.w3.org/2000/svg';
  var routeUrl = null;

  function el(name, attrs, text) {
    var n = document.createElementNS(NS, name);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }
  function h(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /** The picture data comes beside the report; if the app didn't pass it on, fall back to the report itself. */
  function readData(result) {
    var p = result && ((result.structuredContent && result.structuredContent.preview) || (result._meta && result._meta['lakes3d/preview']));
    if (p) return p;
    try {
      var r = JSON.parse(result.content[0].text);
      var pts = decodeURIComponent((r.open_in_lakes_3d.split('p=')[1] || '').split('&')[0]).split(';').map(function (s) { return s.split(',').map(Number); });
      var xs = pts.map(function (c) { return c[0]; }), ys = pts.map(function (c) { return c[1]; });
      return { name: r.name, km: r.km, ascent_m: r.ascent_m, walking_time: r.walking_time, url: r.open_in_lakes_3d,
        box: [Math.min.apply(0, xs) - 0.01, Math.min.apply(0, ys) - 0.006, Math.max.apply(0, xs) + 0.01, Math.max.apply(0, ys) + 0.006],
        line: pts.map(function (c) { return [c[0], c[1], -1]; }), profile: [], context: [], flags: [],
        stops: (r.stops || []).map(function (s) { return { name: s.name, c: [s.lon, s.lat] }; }),
        warnings: (r.checks || []).filter(function (c) { return c.level === 'warning'; }).map(function (c) { return c.text; }) };
    } catch (e) { return null; }
  }

  // Some chat apps (the phone app, for one) won't let the card load pictures from the web. When a
  // picture fails, ask for it through the chat app instead, which passes it on from the connector.
  var pending = {}, timer = null;
  function retryThroughChat(img, key) {
    return function () {
      if (!fetchTiles || img.getAttribute('data-retried')) return;
      img.setAttribute('data-retried', '1');
      (pending[key] = pending[key] || []).push(img);
      clearTimeout(timer);
      timer = setTimeout(flush, 150);
    };
  }
  function flush() {
    var keys = Object.keys(pending), batch = pending;
    pending = {};
    for (var i = 0; i < keys.length; i += 6) {
      (function (part) {
        fetchTiles(part).then(function (got) {
          part.forEach(function (k) {
            if (got && got[k]) batch[k].forEach(function (im) { im.setAttribute('href', 'data:image/webp;base64,' + got[k]); });
          });
        }, function () { /* no map then: the route still shows on the dark ground */ });
      })(keys.slice(i, i + 6));
    }
  }

  function render(result) {
    var card = document.getElementById('card');
    var d = readData(result);
    card.textContent = '';
    if (!d || !d.line || d.line.length < 2) { card.appendChild(h('div', 'wait', 'No route to show.')); return; }
    routeUrl = d.url;

    var head = h('header');
    if (markSvg) {
      var mark = h('span', 'mark');
      mark.innerHTML = markSvg;
      mark.setAttribute('aria-hidden', 'true');
      head.appendChild(mark);
    }
    var title = h('div', 'title');
    head.appendChild(title);
    title.appendChild(h('h1', '', d.name));
    var nums = h('div', 'nums');
    [[d.km, 'km'], [d.ascent_m, 'm up'], [String(d.walking_time).replace(' min', '').replace(' h ', ':'), 'h walking']].forEach(function (n) {
      var w = h('div'); w.appendChild(h('b', '', String(n[0]))); w.appendChild(h('span', '', n[1])); nums.appendChild(w);
    });
    title.appendChild(nums);
    card.appendChild(head);

    // ---- the map: north up, true to shape ----
    var W = 720, box = d.box, cos = Math.cos(((box[1] + box[3]) / 2) * Math.PI / 180);
    var gw = (box[2] - box[0]) * cos, gh = box[3] - box[1];
    var H = Math.max(240, Math.min(460, Math.round(W * gh / gw)));
    var s = Math.min(W / gw, H / gh), ox = (W - gw * s) / 2, oy = (H - gh * s) / 2;
    function X(lon) { return ox + (lon - box[0]) * cos * s; }
    function Y(lat) { return H - oy - (lat - box[1]) * s; }
    var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'map', role: 'img', 'aria-label': 'Map of the route ' + d.name });

    // The real map behind the route: satellite photo tiles from the Lakes 3D site, laid out square by
    // square. If the chat app won't load them the card still works, on its plain dark ground.
    if (d.tiles) {
      var n2 = function (z) { return Math.pow(2, z); };
      var tx = function (lon, z) { return (lon + 180) / 360 * n2(z); };
      var ty = function (lat, z) { var r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n2(z); };
      var lonOf = function (x, z) { return x / n2(z) * 360 - 180; };
      var latOf = function (y, z) { return Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n2(z)))) * 180 / Math.PI; };
      // the most detailed zoom that needs no more than 30 tiles (the photo goes down to zoom 14)
      // everything the picture shows, which is wider or taller than the route's own box
      var view = [box[0] - ox / (cos * s), box[1] - oy / s, box[2] + ox / (cos * s), box[3] + oy / s];
      var z = 14, x0, x1, y0, y1;
      for (; z >= 8; z--) {
        x0 = Math.floor(tx(view[0], z)); x1 = Math.floor(tx(view[2], z));
        y0 = Math.floor(ty(view[3], z)); y1 = Math.floor(ty(view[1], z));
        if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 30) break;
      }
      var clip = el('clipPath', { id: 'frame' });
      clip.appendChild(el('rect', { x: 0, y: 0, width: W, height: H }));
      svg.appendChild(clip);
      var layer = el('g', { 'clip-path': 'url(#frame)' });
      for (var tyi = y0; tyi <= y1; tyi++) for (var txi = x0; txi <= x1; txi++) {
        var left = X(lonOf(txi, z)), right = X(lonOf(txi + 1, z)), top = Y(latOf(tyi, z)), bottom = Y(latOf(tyi + 1, z));
        // half a pixel of overlap hides the seams between squares
        var key = z + '/' + txi + '/' + tyi;
        var img = el('image', { href: d.tiles + '/imagery/' + key, x: left - 0.5, y: top - 0.5, width: right - left + 1, height: bottom - top + 1, preserveAspectRatio: 'none' });
        img.addEventListener('error', retryThroughChat(img, key));
        layer.appendChild(img);
      }
      svg.appendChild(layer);
      // a light veil so the route and names stay readable over a busy photo
      svg.appendChild(el('rect', { x: 0, y: 0, width: W, height: H, fill: 'rgba(16,20,19,0.28)' }));
    }

    (d.context || []).forEach(function (p) {
      var x = X(p.c[0]), y = Y(p.c[1]);
      if (p.kind === 'Fell') svg.appendChild(el('path', { d: 'M' + (x - 4) + ' ' + (y + 3) + 'L' + x + ' ' + (y - 4) + 'L' + (x + 4) + ' ' + (y + 3) + 'Z', fill: d.tiles ? '#f1f3ee' : '#59635d', stroke: '#161a19', 'stroke-width': d.tiles ? 1 : 0 }));
      else if (!d.tiles || (p.kind !== 'Lake' && p.kind !== 'Tarn')) svg.appendChild(el('circle', { cx: x, cy: y, r: 2.5, fill: d.tiles ? '#f1f3ee' : '#59635d' }));
      svg.appendChild(el('text', { x: x + 7, y: y + 4, class: d.tiles ? 'lbl on-map' : 'lbl' }, p.name + (p.ele && p.kind === 'Fell' ? ' ' + p.ele + ' m' : '')));
    });

    var all = d.line.map(function (p) { return X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1); });
    svg.appendChild(el('polyline', { points: all.join(' '), fill: 'none', stroke: '#0c0f0e', 'stroke-width': 9, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    // runs of the same steepness, drawn as one line each
    // (each point carries the band of the section that ends at it)
    var first = 1;
    for (var i = 2; i <= d.line.length; i++) {
      if (i === d.line.length || d.line[i][2] !== d.line[first][2]) {
        var band = d.line[first][2];
        var attrs = { points: all.slice(first - 1, i).join(' '), fill: 'none', 'stroke-width': 4.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', stroke: band < 0 ? '#f1f3ee' : COLOURS[band] };
        if (band < 0) attrs['stroke-dasharray'] = '7 7';
        svg.appendChild(el('polyline', attrs));
        first = i;
      }
    }
    (d.flags || []).forEach(function (f) {
      var x = X(f.at[0]), y = Y(f.at[1]);
      svg.appendChild(el('path', { d: 'M' + x + ' ' + (y - 9) + 'L' + (x + 8) + ' ' + (y + 5) + 'L' + (x - 8) + ' ' + (y + 5) + 'Z', fill: '#ff9a3d', stroke: '#161a19', 'stroke-width': 2 }));
    });
    var stops = d.stops || [], shown = {};
    stops.forEach(function (p, i) {
      var x = X(p.c[0]), y = Y(p.c[1]), first = i === 0, last = i === stops.length - 1;
      if (first) svg.appendChild(el('rect', { x: x - 6, y: y - 6, width: 12, height: 12, fill: '#c6f04f', stroke: '#161a19', 'stroke-width': 2.5, transform: 'rotate(45 ' + x + ' ' + y + ')' }));
      else if (last) svg.appendChild(el('rect', { x: x - 6, y: y - 6, width: 12, height: 12, rx: 2, fill: '#161a19', stroke: '#c6f04f', 'stroke-width': 2.5 }));
      else svg.appendChild(el('circle', { cx: x, cy: y, r: 5, fill: '#fff', stroke: '#161a19', 'stroke-width': 2.5 }));
      if (shown[p.name]) return; // a round walk ends where it starts: one label
      shown[p.name] = true;
      var right = x < W - 150;
      svg.appendChild(el('text', { x: right ? x + 11 : x - 11, y: y + 4, class: 'stop', 'text-anchor': right ? 'start' : 'end' }, p.name));
    });
    // scale bar and north
    var kmPx = s / 111, bar = [0.5, 1, 2, 5, 10].filter(function (k) { return k * kmPx < 170; }).pop() || 0.5;
    svg.appendChild(el('path', { d: 'M16 ' + (H - 16) + 'h' + (bar * kmPx).toFixed(0), stroke: '#c6f04f', 'stroke-width': 2 }));
    svg.appendChild(el('text', { x: 16, y: H - 22, class: 'tiny' }, bar + ' km'));
    svg.appendChild(el('path', { d: 'M' + (W - 22) + ' 30l6 -18 6 18 -6 -4z', fill: '#aab2ad' }));
    svg.appendChild(el('text', { x: W - 16, y: 44, class: 'tiny', 'text-anchor': 'middle' }, 'N'));
    card.appendChild(svg);

    var key = h('div', 'key');
    var bands = {};
    d.line.forEach(function (p) { if (p[2] >= 0) bands[p[2]] = 1; });
    Object.keys(bands).sort().forEach(function (b) { var k = h('span', '', BAND_NAMES[b]); var sw = h('i'); sw.style.background = COLOURS[b]; k.insertBefore(sw, k.firstChild); key.appendChild(k); });
    if (d.line.some(function (p) { return p[2] < 0; })) key.appendChild(h('span', '', 'Dashed: not on a mapped path'));
    card.appendChild(key);

    // ---- climb profile ----
    if (d.profile && d.profile.length > 2) {
      var PW = 720, PH = 90, pr = d.profile, maxKm = pr[pr.length - 1][0] || 1;
      var lo = Math.min.apply(0, pr.map(function (p) { return p[1]; })), hi = Math.max.apply(0, pr.map(function (p) { return p[1]; }));
      if (hi - lo < 40) hi = lo + 40;
      var px = function (k) { return 8 + k / maxKm * (PW - 16); }, py = function (v) { return 8 + (1 - (v - lo) / (hi - lo)) * (PH - 16); };
      var pts = pr.map(function (p) { return px(p[0]).toFixed(1) + ',' + py(p[1]).toFixed(1); });
      var ps = el('svg', { viewBox: '0 0 ' + PW + ' ' + PH, role: 'img', 'aria-label': 'Climb profile' });
      ps.appendChild(el('polygon', { points: px(0) + ',' + (PH - 4) + ' ' + pts.join(' ') + ' ' + px(maxKm) + ',' + (PH - 4), fill: 'rgba(255,255,255,0.07)' }));
      ps.appendChild(el('polyline', { points: pts.join(' '), fill: 'none', stroke: '#c6f04f', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));
      var wrap = h('div', 'prof');
      wrap.appendChild(h('small', '', 'Climb along the route: ' + Math.round(hi - lo) + ' m between the lowest and highest points'));
      wrap.appendChild(ps);
      card.appendChild(wrap);
    }

    if (d.warnings && d.warnings.length) {
      var ul = h('ul', 'warn');
      d.warnings.slice(0, 5).forEach(function (w) { ul.appendChild(h('li', '', w)); });
      card.appendChild(ul);
    }

    if (d.walks && d.walks.length) {
      var wrapW = h('section', 'walks');
      wrapW.appendChild(h('h2', '', 'Walks nearby'));
      d.walks.forEach(function (w) {
        var row = h('div', 'walk');
        var t = h('div', 'wt');
        t.appendChild(h('b', '', w.name));
        t.appendChild(h('span', '', w.km + ' km · ' + w.kind));
        row.appendChild(t);
        var links = h('div', 'wl');
        if (w.app) { var a = h('button', 'link', 'Open'); a.type = 'button'; a.addEventListener('click', function () { openLink(w.app); }); links.appendChild(a); }
        if (w.page) { var b = h('button', 'link', 'Details'); b.type = 'button'; b.addEventListener('click', function () { openLink(w.page); }); links.appendChild(b); }
        row.appendChild(links);
        wrapW.appendChild(row);
      });
      card.appendChild(wrapW);
    }

    var foot = h('footer');
    var btn = h('button', '', 'Open in Lakes 3D');
    btn.type = 'button';
    btn.addEventListener('click', function () {
      openLink(routeUrl);
    });
    foot.appendChild(btn);
    foot.appendChild(h('small', '', 'Preview only, not a map to walk by. Paths © OpenStreetMap contributors; climb from Environment Agency LIDAR; photo contains modified Copernicus Sentinel data 2022, 2023, 2025 and 2026.'));
    card.appendChild(foot);
  }

  return render;
}
