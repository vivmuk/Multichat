/* catalog.js — the model catalogue.
 *
 * The page arrives with the model list already in it (a JSON block the server
 * writes into the HTML), so the first paint is the catalogue, not a spinner.
 * Everything the visitor does is reflected in the URL and in the browser
 * history: Back closes a sheet or returns to the previous tab before it ever
 * leaves the site.
 */
(function () {
  'use strict';
  var C = window.VCore, A = window.VApp, esc = A.esc, icon = A.icon;
  var $ = function (id) { return document.getElementById(id); };
  var VENICE = 'https://api.venice.ai/api/v1';
  var CACHE_KEY = 'mc_catalog_v2';
  var CLIP_EXT = { 'tts-chatterbox-hd': 'wav', 'tts-gradium-v1': 'wav', 'tts-inworld-1-5-max': 'wav', 'tts-orpheus': 'wav', 'tts-elevenlabs-turbo-v2-5': 'mp3', 'tts-gemini-3-1-flash': 'mp3', 'tts-kokoro': 'mp3', 'tts-minimax-speech-02-hd': 'mp3', 'tts-qwen3-0-6b': 'mp3', 'tts-qwen3-1-7b': 'mp3', 'tts-xai-v1': 'mp3' };
  var SORTS = C.SORTS;
  var SORT_SHORT = { newest: 'Newest', oldest: 'Oldest', price: 'Cheapest', 'price-desc': 'Priciest', in: 'Input $', out: 'Output $', params: 'Largest', 'params-asc': 'Smallest', context: 'Context', name: 'A–Z' };
  // Price ceilings, per 1M tokens. Each chip says how many models it leaves.
  var IN_STEPS = [0.1, 0.25, 0.5, 1, 3, 10];
  var OUT_STEPS = [0.5, 1, 2, 5, 15, 40];
  var FLAGS = [
    { key: 'uncensored', label: 'Uncensored', test: function (r) { return r.uncensored; } },
    { key: 'recommended', label: 'Venice pick', test: function (r) { return r.recommended; } },
    { key: 'beta', label: 'Beta', test: function (r) { return r.beta; } },
    { key: 'online', label: 'Hide offline', test: function (r) { return !r.offline; } },
  ];
  // A policy filter value → the ratings it lets through.
  var POL_OPTS = {
    rated: [['allowed', 'Allowed', ['open', 'limited']], ['open', 'Open', ['open']], ['limited', 'Limited', ['limited']], ['blocked', 'Blocked', ['blocked']]],
    yesno: [['yes', 'Yes', ['open']], ['no', 'No', ['blocked']]],
  };
  var POL_KIND = { likeness: 'rated', nsfw: 'rated', voice: 'yesno', filter: 'yesno' };
  var POL_LABEL = { likeness: 'Likeness / IP', nsfw: 'Adult / NSFW', voice: 'Native audio', filter: 'No provider filter' };

  var rows = [], byId = {}, fetchedAt = 0, version = '';
  var S = blank();
  var nodes = {};          // id → rendered card
  var renderToken = 0;
  var audio = null, audioBtn = null;

  function blank() { return { type: 'all', q: '', sort: 'newest', caps: {}, flags: {}, privacy: '', provider: '', mode: '', pol: {}, maxIn: null, maxOut: null, sizes: {} }; }

  // ------------------------------------------------------------------ data
  function install(payload, from) {
    if (!payload || !payload.models || !payload.models.length) return false;
    if (payload.version && payload.version === version) { fetchedAt = payload.fetchedAt || fetchedAt; stamp(); return true; }
    rows = C.build(payload.models, payload.videoPrices || {});
    byId = {};
    rows.forEach(function (r) { byId[r.id] = r; });
    fetchedAt = payload.fetchedAt || Date.now();
    version = payload.version || String(fetchedAt);
    nodes = {};
    if (from !== 'cache') { try { localStorage.setItem(CACHE_KEY, JSON.stringify(payload)); } catch (e) { /* too big or blocked: fine */ } }
    return true;
  }

  function fromServer() {
    return fetch('api/catalog.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  // No server behind the page (plain static hosting): read Venice directly. The
  // model list is public, so this still needs no key.
  function fromVenice() {
    return Promise.all([
      fetch(VENICE + '/models?type=all').then(function (r) { if (!r.ok) throw new Error('Venice returned HTTP ' + r.status); return r.json(); }),
      fetch('https://docs.venice.ai/pricing.md').then(function (r) { return r.ok ? r.text() : ''; }).catch(function () { return ''; }),
    ]).then(function (res) {
      return { fetchedAt: Date.now(), version: '', models: res[0].data, videoPrices: res[1] ? C.parseVideoPrices(res[1]) : {} };
    });
  }
  function refresh(quiet) {
    return fromServer().catch(fromVenice).then(function (p) {
      var before = version;
      if (install(p) && version !== before) { apply(); if (quiet && before) A.toast('Model list updated'); }
      return true;
    });
  }

  // ------------------------------------------------------------------ URL ⇄ state
  function readUrl() {
    var q = new URLSearchParams(location.search), s = blank();
    s.type = q.get('type') || 'all';
    s.q = q.get('q') || '';
    s.sort = SORTS.some(function (x) { return x.key === q.get('sort'); }) ? q.get('sort') : 'newest';
    var mi = parseFloat(q.get('in')), mo = parseFloat(q.get('out'));
    if (mi > 0) s.maxIn = mi;
    if (mo > 0) s.maxOut = mo;
    (q.get('size') || '').split(',').forEach(function (z) { if (C.SIZES.some(function (x) { return x.key === z; })) s.sizes[z] = 1; });
    (q.get('cap') || '').split(',').forEach(function (c) { if (C.CAP_BY_KEY[c]) s.caps[c] = 1; });
    (q.get('flag') || '').split(',').forEach(function (f) { if (FLAGS.some(function (x) { return x.key === f; })) s.flags[f] = 1; });
    s.privacy = q.get('privacy') || '';
    s.provider = q.get('provider') || '';
    s.mode = q.get('mode') || '';
    Object.keys(POL_KIND).forEach(function (k) { if (q.get(k)) s.pol[k] = q.get(k); });
    return s;
  }
  function urlFor(s, hash) {
    var q = new URLSearchParams();
    if (s.type !== 'all') q.set('type', s.type);
    if (s.q) q.set('q', s.q);
    if (s.sort !== 'newest') q.set('sort', s.sort);
    var caps = Object.keys(s.caps); if (caps.length) q.set('cap', caps.join(','));
    var flags = Object.keys(s.flags); if (flags.length) q.set('flag', flags.join(','));
    if (s.privacy) q.set('privacy', s.privacy);
    if (s.provider) q.set('provider', s.provider);
    if (s.mode) q.set('mode', s.mode);
    Object.keys(s.pol).forEach(function (k) { q.set(k, s.pol[k]); });
    if (s.maxIn) q.set('in', s.maxIn);
    if (s.maxOut) q.set('out', s.maxOut);
    var sizes = Object.keys(s.sizes); if (sizes.length) q.set('size', sizes.join(','));
    var qs = q.toString();
    return location.pathname + (qs ? '?' + qs : '') + (hash || '');
  }
  // push = a step the Back button should undo (a tab, a sheet); otherwise the
  // current entry is rewritten, so typing in the search box never piles up history.
  function go(s, hash, push) {
    var url = urlFor(s, hash);
    try {
      if (push) history.pushState({ mc: 1 }, '', url);
      else history.replaceState(history.state, '', url);
    } catch (e) { /* sandboxed frame */ }
    apply();
  }
  // A sheet is opened by an ordinary fragment navigation (#m/<id>, #filters),
  // the same thing a plain in-page link does. Every browser, and every in-app
  // browser, records that as a history entry, so Back closes the sheet.
  var sheetsOpened = 0, pendingSort = '';
  function openSheet(hash) {
    if (location.hash === hash) { apply(); return; }
    sheetsOpened++;
    location.hash = hash;          // fires hashchange → apply()
  }
  function closeSheet() {
    if (sheetsOpened > 0) history.back();                        // we opened it: step back (popstate keeps count)
    else go(S, '', false);                                       // arrived by deep link: just clear it
  }

  // ------------------------------------------------------------------ filtering
  function polPass(r, key, val) {
    var opt = (POL_OPTS[POL_KIND[key]] || []).filter(function (o) { return o[0] === val; })[0];
    if (!opt) return true;
    return !!(r.policy && r.policy[key] && opt[2].indexOf(r.policy[key].state) !== -1);
  }
  function matches(r, s, skip) {
    if (s.type !== 'all' && r.type !== s.type) return false;
    if (s.q) {
      var terms = s.q.toLowerCase().split(/\s+/);
      for (var i = 0; i < terms.length; i++) if (terms[i] && r.hay.indexOf(terms[i]) === -1) return false;
    }
    for (var c in s.caps) if (skip !== 'cap:' + c && r.caps.indexOf(c) === -1) return false;
    for (var f = 0; f < FLAGS.length; f++) if (s.flags[FLAGS[f].key] && skip !== 'flag:' + FLAGS[f].key && !FLAGS[f].test(r)) return false;
    if (s.privacy && skip !== 'privacy' && r.privacy !== s.privacy) return false;
    if (s.provider && skip !== 'provider' && r.provider !== s.provider) return false;
    if (s.mode && skip !== 'mode' && r.mode !== s.mode) return false;
    for (var k in s.pol) if (skip !== 'pol:' + k && !polPass(r, k, s.pol[k])) return false;
    if (s.maxIn && skip !== 'in' && !(r.pin !== null && r.pin <= s.maxIn)) return false;
    if (s.maxOut && skip !== 'out' && !(r.pout !== null && r.pout <= s.maxOut)) return false;
    var zs = Object.keys(s.sizes);
    if (zs.length && skip !== 'size' && !s.sizes[r.size]) return false;
    return true;
  }
  function visible() { return C.sortRows(rows.filter(function (r) { return matches(r, S); }), S.sort); }
  // How many models an option would leave standing, given everything else that is set.
  function countIf(skip, test) {
    var n = 0;
    for (var i = 0; i < rows.length; i++) if (matches(rows[i], S, skip) && test(rows[i])) n++;
    return n;
  }
  function activeFilterCount() {
    return Object.keys(S.caps).length + Object.keys(S.flags).length + Object.keys(S.pol).length + Object.keys(S.sizes).length +
      (S.privacy ? 1 : 0) + (S.provider ? 1 : 0) + (S.mode ? 1 : 0) + (S.maxIn ? 1 : 0) + (S.maxOut ? 1 : 0);
  }

  // ------------------------------------------------------------------ cards
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function shortDate(ts) {
    if (!ts) return '';
    var d = new Date(ts * 1000), now = new Date();
    return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + (d.getUTCFullYear() !== now.getUTCFullYear() ? ', ' + d.getUTCFullYear() : '');
  }
  function isNew(r) { return r.created && (fetchedAt / 1000 - r.created) < 14 * 86400; }
  // The model's own logo in its brand colours, on a light tile like an app icon.
  function hueOf(s) { var h = 0; s = String(s || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360; return h; }
  function mark(r, big) {
    var cls = 'mark' + (big ? ' big' : '');
    return r.brand
      ? '<span class="' + cls + '" aria-hidden="true"><img src="assets/brands/' + r.brand + '.svg" alt="" width="20" height="20" loading="lazy" decoding="async"></span>'
      : '<span class="' + cls + ' none" style="--h:' + hueOf(r.provider || r.name) + '" aria-hidden="true">' + esc((r.provider || r.name).charAt(0).toUpperCase()) + '</span>';
  }
  function sizeText(r) {
    var p = r.params;
    if (!p || !p.total) return '';
    return C.fmtParams(p.total) + (p.active ? ' · ' + C.fmtParams(p.active) + ' active' : '');
  }
  function tags(r) {
    var t = '';
    if (isNew(r)) t += '<span class="tag new">New</span>';
    if (r.offline) t += '<span class="tag bad">Offline</span>';
    if (r.retires) t += '<span class="tag warn">Retiring</span>';
    if (r.beta) t += '<span class="tag mute">Beta</span>';
    return t;
  }
  function subline(r) {
    var bits = [];
    if (r.provider) bits.push(r.provider);
    if (r.params && r.params.total) bits.push(sizeText(r));
    if (r.type === 'video' && r.mode) bits.push(r.mode);   // the type itself is the coloured tag below
    if (r.ctx) bits.push(C.fmtTokens(r.ctx) + (r.type === 'embedding' ? ' in' : ' ctx'));
    if (r.voices && r.voices.length) bits.push(r.voices.length + ' voices');
    bits.push(shortDate(r.created));
    return bits.filter(Boolean).join(' · ');
  }
  function priceCells(r, max) {
    var cells = r.price.cells.slice(0, max || 9);
    if (!cells.length) return '<span class="pc"><b>—</b><span>Not listed</span></span>';
    return cells.map(function (c) {
      return '<span class="pc' + (c.s ? ' soft' : '') + '"><b>' + esc(C.cellText(c)) + '</b><span>' + esc(c.k) + '</span></span>';
    }).join('');
  }
  var POL_TAG = { open: 'ok', limited: 'warn', blocked: 'bad', unrated: 'mute' };
  // One hue per model type and per capability, so a card can be told apart
  // before a word of it is read. The colours themselves live in catalog.css.
  var TYPE_HUE = { text: 245, image: 212, video: 22, tts: 150, music: 335, asr: 44, inpaint: 275, upscale: 190, embedding: 172, decision: 300 };
  var CAP_HUE = { vision: 212, reasoning: 275, tools: 22, web: 190, code: 150, schema: 245, audio: 335, video: 44, xsearch: 200, tee: 172, e2ee: 160, logprobs: 300 };
  function hueTag(hue, label, extra) {
    return hue === undefined ? '<span class="tag' + (extra || '') + '">' + esc(label) + '</span>'
      : '<span class="tag hue' + (extra || '') + '" style="--h:' + hue + '">' + esc(label) + '</span>';
  }
  function typeTag(r) { return hueTag(TYPE_HUE[r.type], C.typeLabel(r.type), ' type'); }
  function chipsFor(r) {
    var out = typeTag(r);
    if (r.type === 'text') {
      out += r.caps.slice(0, 6).map(function (k) { return hueTag(CAP_HUE[k], C.CAP_BY_KEY[k].label); }).join('');
      if (r.caps.length > 6) out += '<span class="tag mute">+' + (r.caps.length - 6) + '</span>';
    } else if (r.policy) {
      out += (C.POLICY_AXES[r.policy.kind] || []).map(function (a) {
        var v = r.policy[a.key];
        return '<span class="tag ' + POL_TAG[v.state] + (v.inferred ? ' dashed' : '') + '">' + C.axisText(a.key, v.state, a.short) + '</span>';
      }).join('');
    }
    if (r.uncensored) out += '<span class="tag accent">Uncensored</span>';
    if (r.privacy === 'private') out += '<span class="tag">Private</span>';
    return out;
  }
  function cardHtml(r) {
    var href = '#m/' + esc(encodeURIComponent(r.id));
    return '<a class="m-head" href="' + href + '" data-open="' + esc(r.id) + '">' + mark(r) +
        '<span class="m-name">' + esc(r.name) + '</span><span class="m-tags">' + tags(r) + '</span>' +
        '<span class="m-sub">' + esc(subline(r)) + '</span>' + icon('chevron', 'sm m-go') + '</a>' +
      '<button class="copy" type="button" data-copy="' + esc(r.id) + '" aria-label="Copy model ID ' + esc(r.id) + '"><code>' + esc(r.id) + '</code><span class="copy-cta">' + icon('copy', 'sm') + 'Copy</span></button>' +
      '<a class="m-price" href="' + href + '" data-open="' + esc(r.id) + '" aria-label="Price: ' + esc(r.price.text || 'not listed') + '">' + priceCells(r, 3) + '<span class="unit">' + esc(r.price.unit) + '</span></a>' +
      '<div class="m-chips">' + chipsFor(r) + '</div>';
  }
  function node(r) {
    var n = nodes[r.id];
    if (!n) {
      n = document.createElement('article');
      n.className = 'm' + (r.offline ? ' off' : '');
      n.innerHTML = cardHtml(r);
      nodes[r.id] = n;
    }
    return n;
  }

  // ------------------------------------------------------------------ rendering
  function renderTabs() {
    var counts = { all: 0 };
    var s2 = Object.assign({}, S, { type: 'all' });
    rows.forEach(function (r) { if (matches(r, s2)) { counts.all++; counts[r.type] = (counts[r.type] || 0) + 1; } });
    var types = ['all'].concat(C.TYPE_ORDER.filter(function (t) { return rows.some(function (r) { return r.type === t; }); }));
    rows.forEach(function (r) { if (types.indexOf(r.type) === -1) types.push(r.type); });
    $('types').innerHTML = types.map(function (t) {
      return '<button class="chip" type="button" role="tab" data-type="' + esc(t) + '" aria-selected="' + (S.type === t) + '">' +
        (TYPE_HUE[t] !== undefined ? '<i class="dot" style="--h:' + TYPE_HUE[t] + '"></i>' : '') +
        (t === 'all' ? 'All' : esc(C.typeLabel(t))) + ' <b>' + (counts[t] || 0) + '</b></button>';
    }).join('');
    var on = $('types').querySelector('[aria-selected="true"]');
    if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  function renderList() {
    var list = visible(), el = $('list'), token = ++renderToken;
    var n = activeFilterCount();
    $('count').textContent = list.length + (list.length === 1 ? ' model' : ' models');
    $('filterCount').hidden = !n; $('filterCount').textContent = n;
    $('filterBtn').classList.toggle('on', !!n);
    $('sortLabel').textContent = SORT_SHORT[S.sort] || 'Sort';
    $('sortBtn').classList.toggle('on', S.sort !== 'newest');
    renderActive();
    if (!list.length) {
      el.innerHTML = '<div class="empty"><h2>No model matches</h2><p>' +
        (S.q ? 'Nothing matches “' + esc(S.q) + '” with these filters. ' : 'These filters leave nothing standing. ') +
        '</p><button class="btn" type="button" data-act="clear">Clear search and filters</button></div>';
      return;
    }
    // Paint one screenful now, then fill in the rest without blocking the thumb.
    var first = document.createDocumentFragment();
    list.slice(0, 24).forEach(function (r) { first.appendChild(node(r)); });
    el.replaceChildren(first);
    var i = 24;
    (function more() {
      if (token !== renderToken || i >= list.length) return;
      var frag = document.createDocumentFragment();
      list.slice(i, i + 80).forEach(function (r) { frag.appendChild(node(r)); });
      el.appendChild(frag);
      i += 80;
      setTimeout(more, 0);
    })();
  }

  // What is set, as pills that undo themselves, so nothing is hidden in a sheet.
  function renderActive() {
    var pills = [];
    var pill = function (attrs, label) { pills.push('<button class="pill" type="button" ' + attrs + ' aria-label="Remove ' + esc(label) + '">' + esc(label) + A.icon('close', 'sm') + '</button>'); };
    if (S.q) pill('data-act="qclear"', '“' + S.q + '”');
    if (S.maxIn) pill('data-rm="in"', 'Input ≤ ' + C.fmtUsd(S.maxIn));
    if (S.maxOut) pill('data-rm="out"', 'Output ≤ ' + C.fmtUsd(S.maxOut));
    Object.keys(S.sizes).forEach(function (z) { pill('data-rm="size:' + z + '"', 'Size ' + C.SIZES.filter(function (x) { return x.key === z; })[0].label); });
    Object.keys(S.caps).forEach(function (c) { pill('data-rm="cap:' + c + '"', C.CAP_BY_KEY[c].label); });
    Object.keys(S.flags).forEach(function (f) { pill('data-rm="flag:' + f + '"', FLAGS.filter(function (x) { return x.key === f; })[0].label); });
    if (S.privacy) pill('data-rm="privacy"', S.privacy === 'private' ? 'Private' : 'Anonymized');
    if (S.provider) pill('data-rm="provider"', S.provider);
    if (S.mode) pill('data-rm="mode"', S.mode);
    Object.keys(S.pol).forEach(function (k) { pill('data-rm="pol:' + k + '"', POL_LABEL[k] + ': ' + S.pol[k]); });
    if (pills.length > 1) pills.push('<button class="pill clear" type="button" data-act="clear">Clear all</button>');
    $('activeChips').innerHTML = pills.join('');
  }

  // ------------------------------------------------------------------ sort sheet
  var SORT_ICON = { Date: 'M8 3v4M16 3v4M4 10h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z', Price: 'M12 3v18M16.5 7.5C16 5.9 14.3 5 12 5c-2.8 0-4.5 1.3-4.5 3.2 0 4.6 9 2.4 9 7 0 2-1.8 3.3-4.5 3.3-2.4 0-4.2-1-4.8-2.8', Size: 'M4 20h4V12H4ZM10 20h4V7h-4ZM16 20h4V3h-4Z', Context: 'M4 6h16M4 10h16M4 14h10M4 18h7', Name: 'M4 18 8 6l4 12M5.5 14h5M14 6h6l-6 12h6' };
  function renderSort() {
    var pool = rows.filter(function (r) { return S.type === 'all' || r.type === S.type; });
    var have = {
      in: pool.some(function (r) { return r.pin !== null; }),
      out: pool.some(function (r) { return r.pout !== null; }),
      params: pool.some(function (r) { return r.params.total; }),
      context: pool.some(function (r) { return r.ctx; }),
    };
    have['params-asc'] = have.params;
    var groups = [];
    SORTS.forEach(function (o) {
      var g = groups.filter(function (x) { return x.name === o.group; })[0];
      if (!g) { g = { name: o.group, opts: [] }; groups.push(g); }
      if (have[o.key] === false) return;
      g.opts.push(o);
    });
    $('sortBody').innerHTML = groups.filter(function (g) { return g.opts.length; }).map(function (g) {
      return '<div class="sgroup"><h3><svg class="ico sm" viewBox="0 0 24 24" aria-hidden="true"><path d="' + SORT_ICON[g.name] + '"/></svg>' + g.name + '</h3><div class="sopts">' + g.opts.map(function (o) {
        var on = S.sort === o.key;
        return '<button class="sopt" type="button" role="radio" aria-checked="' + on + '" data-sort="' + o.key + '"><span>' + esc(o.label) + (o.hint ? '<small>' + esc(o.hint) + '</small>' : '') + '</span>' + (on ? A.icon('check', 'sm') : '') + '</button>';
      }).join('') + '</div></div>';
    }).join('') + '<p class="hint">Models with no figure for the chosen order go last.</p>';
  }
  function placeSort() {
    var el = $('sort'), b = $('sortBtn').getBoundingClientRect();
    if (window.matchMedia('(min-width: 860px)').matches) {
      el.style.top = Math.round(b.bottom + 6) + 'px';
      el.style.left = Math.round(Math.max(12, Math.min(b.right - 320, window.innerWidth - 332))) + 'px';
    } else { el.style.top = ''; el.style.left = ''; }
  }

  function stamp() {
    var el = $('fresh');
    if (!el || !fetchedAt) return;
    var mins = Math.max(0, Math.round((Date.now() - fetchedAt) / 60000));
    el.textContent = 'live from Venice, ' + (mins < 1 ? 'just now' : mins < 60 ? mins + ' min ago' : Math.round(mins / 60) + ' h ago');
  }

  // ------------------------------------------------------------------ filter sheet
  function optChip(attrs, label, n, on) {
    return '<button class="chip" type="button" ' + attrs + ' aria-pressed="' + !!on + '"' + (!n && !on ? ' disabled' : '') + '>' + esc(label) + ' <b>' + n + '</b></button>';
  }
  function renderFilters() {
    var html = '';
    var inType = function (r) { return true; };
    var has = function (test) { return rows.some(function (r) { return (S.type === 'all' || r.type === S.type) && test(r); }); };

    if (has(function (r) { return r.pin !== null; })) {
      var priceRow = function (key, steps, label, test) {
        return '<div class="opt-row"><span>' + label + '</span><div class="opts">' + steps.map(function (v) {
          return optChip('data-' + key + '="' + v + '"', '≤ ' + C.fmtUsd(v), countIf(key, function (r) { return test(r, v); }), S[key === 'in' ? 'maxIn' : 'maxOut'] === v);
        }).join('') + '</div></div>';
      };
      html += '<section class="sec"><h3>Price per 1M tokens</h3>' +
        priceRow('in', IN_STEPS, 'Input', function (r, v) { return r.pin !== null && r.pin <= v; }) +
        (has(function (r) { return r.pout !== null; }) ? priceRow('out', OUT_STEPS, 'Output', function (r, v) { return r.pout !== null && r.pout <= v; }) : '') +
        '<p class="hint">Applies to models priced by the token. Image, video and audio models have no input or output rate, so they drop out.</p></section>';
    }
    if (has(function (r) { return r.params.total; })) {
      html += '<section class="sec"><h3>Size <span class="unit">total parameters</span></h3><div class="opts">' + C.SIZES.map(function (z) {
        return optChip('data-size="' + z.key + '"', z.label, countIf('size', function (r) { return r.size === z.key; }), S.sizes[z.key]);
      }).join('') + '</div><p class="hint">Read from the model name, Venice\'s description or the maker\'s model card. Closed models do not publish a size.</p></section>';
    }
    if (has(function (r) { return r.caps.length; })) {
      html += '<section class="sec"><h3>Can do</h3><div class="opts">' + C.CAPS.map(function (c) {
        return optChip('data-cap="' + c.key + '" style="--h:' + CAP_HUE[c.key] + '"', c.label, countIf('cap:' + c.key, function (r) { return r.caps.indexOf(c.key) !== -1; }), S.caps[c.key]);
      }).join('') + '</div></section>';
    }
    if (has(function (r) { return r.type === 'video'; })) {
      var modes = {};
      rows.forEach(function (r) { if (r.mode) modes[r.mode] = 1; });
      html += '<section class="sec"><h3>Video input</h3><div class="opts">' + Object.keys(modes).sort().map(function (m) {
        return optChip('data-mode="' + esc(m) + '"', m, countIf('mode', function (r) { return r.mode === m; }), S.mode === m);
      }).join('') + '</div></section>';
    }
    var axes = S.type === 'image' ? ['likeness', 'filter', 'nsfw'] : S.type === 'video' ? ['likeness', 'voice', 'nsfw'] : S.type === 'all' ? ['likeness', 'nsfw'] : [];
    Object.keys(S.pol).forEach(function (k) { if (axes.indexOf(k) === -1) axes.push(k); });
    if (axes.length) {
      html += '<section class="sec"><h3>Content policy</h3>' + axes.map(function (k) {
        return '<div class="opt-row"><span>' + POL_LABEL[k] + '</span><div class="opts">' + POL_OPTS[POL_KIND[k]].map(function (o) {
          return optChip('data-pol="' + k + '" data-val="' + o[0] + '"', o[1], countIf('pol:' + k, function (r) { return polPass(r, k, o[0]) && !!r.policy; }), S.pol[k] === o[0]);
        }).join('') + '</div></div>';
      }).join('') + '<p class="hint">Ratings are curated by hand, not promised by the provider. “Allowed” means not blocked. A dashed mark was inferred from the privacy tier.</p></section>';
    }
    html += '<section class="sec"><h3>Privacy</h3><div class="opts">' + [['private', 'Private (Venice-hosted)'], ['anonymized', 'Anonymized (proxied)']].map(function (p) {
      return optChip('data-privacy="' + p[0] + '"', p[1], countIf('privacy', function (r) { return r.privacy === p[0]; }), S.privacy === p[0]);
    }).join('') + '</div></section>';
    html += '<section class="sec"><h3>More</h3><div class="opts">' + FLAGS.map(function (f) {
      return optChip('data-flag="' + f.key + '"', f.label, countIf('flag:' + f.key, f.test), S.flags[f.key]);
    }).join('') + '</div></section>';

    var vendors = {};
    rows.forEach(function (r) { if (r.provider && matches(r, S, 'provider')) vendors[r.provider] = (vendors[r.provider] || 0) + 1; });
    if (S.provider && !vendors[S.provider]) vendors[S.provider] = 0;
    var vbrand = {};
    rows.forEach(function (r) { if (r.provider && !vbrand[r.provider]) vbrand[r.provider] = r; });
    html += '<section class="sec"><h3>Built by</h3><div class="opts vendors">' + Object.keys(vendors).sort().map(function (v) {
      return '<button class="chip" type="button" data-vendor="' + esc(v) + '" aria-pressed="' + (S.provider === v) + '">' + mark(vbrand[v] || { provider: v, name: v }) + esc(v) + ' <b>' + vendors[v] + '</b></button>';
    }).join('') + '</div></section>';

    $('filterBody').innerHTML = html;
    var n = visible().length;
    $('filterDone').textContent = 'Show ' + n + (n === 1 ? ' model' : ' models');
  }

  // ------------------------------------------------------------------ detail sheet
  function snippet(r) {
    var body = null, ep = '';
    if (r.type === 'text') { ep = '/chat/completions'; body = { model: r.id, messages: [{ role: 'user', content: 'Hello' }] }; }
    else if (r.type === 'image') { ep = '/image/generate'; body = { model: r.id, prompt: 'A lighthouse at dawn' }; }
    else if (r.type === 'embedding') { ep = '/embeddings'; body = { model: r.id, input: 'Text to embed' }; }
    else if (r.type === 'tts') { ep = '/audio/speech'; body = { model: r.id, input: 'Hello from Venice', voice: (r.voices && r.voices[0]) || undefined }; }
    if (!body) return '';
    return 'curl ' + VENICE + ep + ' \\\n  -H "Authorization: Bearer $VENICE_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d \'' + JSON.stringify(body) + '\'';
  }
  function budgetHtml(r, budget) {
    if (!r.price.buys.length) return '';
    return r.price.buys.map(function (b) {
      return '<li><b>' + C.fmtCount(budget / b.per * b.scale) + '</b> ' + esc(b.label) + '</li>';
    }).join('');
  }
  function renderDetail(r) {
    var meta = C.TYPE_META[r.type] || {};
    $('dTitle').innerHTML = mark(r, true) + '<span>' + esc(r.name) + '</span>';
    $('dSub').textContent = [r.provider, C.typeLabel(r.type), r.mode, sizeText(r)].filter(Boolean).join(' · ');
    var h = '';
    var t = typeTag(r) + tags(r) + (r.uncensored ? '<span class="tag accent">Uncensored</span>' : '') + (r.recommended ? '<span class="tag">Venice pick</span>' : '') +
      '<span class="tag">' + (r.privacy === 'private' ? 'Private, Venice-hosted' : r.privacy === 'anonymized' ? 'Anonymized, proxied' : esc(r.privacy)) + '</span>';
    h += '<div class="d-tags">' + t + '</div>';
    h += '<button class="copy big" type="button" data-copy="' + esc(r.id) + '" aria-label="Copy model ID"><code>' + esc(r.id) + '</code><span class="copy-cta">' + icon('copy', 'sm') + 'Copy ID</span></button>';

    // Price first: it is what people open this sheet for.
    h += '<section class="sec"><h3>Price <span class="unit">' + esc(r.price.unit) + '</span></h3><div class="d-price">' + priceCells(r) + '</div>';
    if (r.price.note) h += '<p class="hint">' + esc(r.price.note) + '</p>';
    r.price.tables.forEach(function (tb) {
      h += '<details class="ptable"><summary>' + esc(tb.title) + '</summary><dl class="kv">' + tb.rows.map(function (x) {
        return '<dt>' + esc(x[0]) + '</dt><dd class="mono">' + C.fmtUsd(x[1]) + '</dd>';
      }).join('') + '</dl></details>';
    });
    if (r.price.buys.length) {
      var budget = Number(A.store.get('mc_budget')) || 48;
      h += '<div class="budget"><label for="budget">What <span class="money">$<input id="budget" type="number" inputmode="decimal" min="0" step="1" value="' + budget + '" aria-label="Budget in dollars"></span> buys</label><ul id="buys">' + budgetHtml(r, budget) + '</ul></div>';
    }
    h += '</section>';

    var snip = snippet(r);
    h += '<section class="sec"><h3>Use it</h3>';
    if (meta.endpoint) h += '<p class="endpoint"><code>' + esc(meta.endpoint) + '</code></p>';
    h += '<div class="acts">';
    if (snip) h += '<button class="btn sm" type="button" data-copy="' + esc(snip) + '" data-copy-label="Copied curl request">' + icon('copy', 'sm') + 'Copy curl</button>';
    if (r.type === 'text') h += '<a class="btn sm" href="chat.html?model=' + encodeURIComponent(r.id) + '">' + icon('chat', 'sm') + 'Open in chat</a>';
    h += '<button class="btn sm" type="button" data-act="share" data-id="' + esc(r.id) + '">' + icon('share', 'sm') + 'Share</button>';
    if (meta.doc) h += '<a class="btn sm" href="https://docs.venice.ai/' + meta.doc + '" target="_blank" rel="noopener">' + icon('ext', 'sm') + 'Endpoint docs</a>';
    h += '<a class="btn sm" href="models/' + r.id.split('/').map(encodeURIComponent).join('/') + '.md" target="_blank" rel="noopener">' + icon('doc', 'sm') + 'Markdown</a>';
    h += '</div></section>';

    if (r.desc) h += '<section class="sec"><h3>About</h3><p class="desc">' + esc(r.desc) + '</p></section>';

    if (r.caps.length) {
      h += '<section class="sec"><h3>Capabilities</h3><ul class="caplist">' + r.caps.map(function (k) {
        return '<li>' + hueTag(CAP_HUE[k], C.CAP_BY_KEY[k].label) + '<span>' + C.CAP_BY_KEY[k].long + '</span></li>';
      }).join('') + '</ul></section>';
    }
    if (r.policy) {
      h += '<section class="sec"><h3>Content policy</h3>' + (C.POLICY_AXES[r.policy.kind] || []).map(function (a) {
        var v = r.policy[a.key];
        return '<div class="pol"><div class="pol-top"><b>' + a.label + '</b><span class="tag ' + POL_TAG[v.state] + (v.inferred ? ' dashed' : '') + '">' + C.axisText(a.key, v.state) + (v.inferred ? ', inferred' : '') + '</span></div>' +
          '<p>' + esc(v.note) + '</p>' + (v.source ? '<p class="src">Basis: ' + esc(v.source) + '</p>' : '') + '</div>';
      }).join('') + '<p class="hint">Curated by hand, not promised by the provider. “Open” means not blocked, never guaranteed to render.</p></section>';
    }
    if (r.voices && r.voices.length) {
      var ext = CLIP_EXT[r.id];
      h += '<section class="sec"><h3>Voices <span class="unit">' + r.voices.length + (ext ? ', play to hear, tap a name to copy it' : ', tap a name to copy it') + '</span></h3><div class="voices">' + r.voices.map(function (v) {
        return ext
          ? '<span class="voice"><button type="button" class="v-play" data-voice="' + esc(v) + '" data-model="' + esc(r.id) + '" data-ext="' + ext + '" aria-label="Play ' + esc(v) + '">' + icon('play', 'sm') + '</button><button type="button" class="v-name" data-copy="' + esc(v) + '">' + esc(v) + '</button></span>'
          : '<span class="voice"><button type="button" class="v-name solo" data-copy="' + esc(v) + '">' + esc(v) + '</button></span>';
      }).join('') + '</div></section>';
    }
    if (r.facts.length) {
      h += '<section class="sec"><h3>Specifications</h3><dl class="kv">' + r.facts.map(function (f) { return '<dt>' + esc(f[0]) + '</dt><dd>' + esc(f[1]) + '</dd>'; }).join('') + '</dl></section>';
    }
    if (r.source) h += '<section class="sec"><a class="btn sm ghost" href="' + esc(r.source) + '" target="_blank" rel="noopener">' + icon('ext', 'sm') + 'Model source</a></section>';
    $('dBody').innerHTML = h;
    $('dBody').scrollTop = 0;
    $('detail').setAttribute('data-id', r.id);
  }

  function stopAudio() {
    if (audio) { audio.pause(); audio = null; }
    if (audioBtn) { audioBtn.innerHTML = icon('play', 'sm'); audioBtn.classList.remove('on'); audioBtn = null; }
  }
  function playVoice(btn) {
    if (audioBtn === btn) { stopAudio(); return; }
    stopAudio();
    audio = new Audio('assets/voice-clips/' + btn.dataset.model + '/' + encodeURIComponent(btn.dataset.voice) + '.' + btn.dataset.ext);
    audioBtn = btn;
    btn.innerHTML = icon('stop', 'sm'); btn.classList.add('on');
    audio.addEventListener('ended', stopAudio);
    audio.addEventListener('error', function () { stopAudio(); A.toast('No sample recorded for ' + btn.dataset.voice); });
    audio.play().catch(function () { stopAudio(); });
  }

  // ------------------------------------------------------------------ apply: URL → screen
  var lastSheet = '';
  function setSheet(which) {
    ['detail', 'filters', 'sort'].forEach(function (id) {
      var open = id === which;
      $(id).classList.toggle('open', open);
      $(id).setAttribute('aria-hidden', String(!open));
      if ('inert' in $(id)) $(id).inert = !open;
    });
    $('scrim').classList.toggle('open', !!which);
    $('scrim').classList.toggle('light', which === 'sort');
    document.documentElement.style.overflow = which ? 'hidden' : '';
    if (!which) stopAudio();
    if (which && which !== lastSheet) { var c = $(which).querySelector('.sheet-close'); if (c) c.focus({ preventScroll: true }); }
    lastSheet = which;
  }
  function apply() {
    var prevKey = JSON.stringify(S);
    S = readUrl();
    var changed = JSON.stringify(S) !== prevKey || !$('list').firstChild;
    var hash = location.hash;
    var input = $('q');
    if (document.activeElement !== input) input.value = S.q;
    $('qClear').hidden = !S.q;
    if (changed) { renderTabs(); renderList(); }
    stamp();
    if (hash.indexOf('#m/') === 0) {
      var id; try { id = decodeURIComponent(hash.slice(3)); } catch (e) { id = ''; }
      var r = byId[id];
      if (r) { if ($('detail').getAttribute('data-id') !== id || lastSheet !== 'detail') renderDetail(r); setSheet('detail'); document.title = r.name + ' · ' + r.id; return; }
    }
    document.title = 'Venice AI models and prices · V’s MultiGen AI Chat';
    if (hash === '#filters') { renderFilters(); setSheet('filters'); return; }
    if (hash === '#sort') { renderSort(); placeSort(); setSheet('sort'); return; }
    setSheet('');
  }

  // ------------------------------------------------------------------ events
  function mutate(fn, push) { var s = readUrl(); fn(s); go(s, location.hash === '#filters' ? '#filters' : '', push); }
  function remove(key) {
    mutate(function (s) {
      var p = key.split(':');
      if (p[0] === 'in') s.maxIn = null;
      else if (p[0] === 'out') s.maxOut = null;
      else if (p[0] === 'size') delete s.sizes[p[1]];
      else if (p[0] === 'cap') delete s.caps[p[1]];
      else if (p[0] === 'flag') delete s.flags[p[1]];
      else if (p[0] === 'pol') delete s.pol[p[1]];
      else s[p[0]] = '';
    });
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    var open = t.closest('[data-open]');
    if (open && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
      e.preventDefault();
      openSheet('#m/' + encodeURIComponent(open.getAttribute('data-open')));
      return;
    }
    var type = t.closest('[data-type]');
    if (type) { var v = type.getAttribute('data-type'); if (v !== S.type) { mutate(function (s) { s.type = v; s.mode = ''; s.pol = {}; s.caps = v === 'all' || v === 'text' ? s.caps : {}; }, true); window.scrollTo(0, 0); } return; }
    var el;
    if ((el = t.closest('[data-cap]'))) return mutate(function (s) { var k = el.getAttribute('data-cap'); if (s.caps[k]) delete s.caps[k]; else s.caps[k] = 1; });
    if ((el = t.closest('[data-flag]'))) return mutate(function (s) { var k = el.getAttribute('data-flag'); if (s.flags[k]) delete s.flags[k]; else s.flags[k] = 1; });
    if ((el = t.closest('[data-privacy]'))) return mutate(function (s) { var k = el.getAttribute('data-privacy'); s.privacy = s.privacy === k ? '' : k; });
    if ((el = t.closest('[data-mode]'))) return mutate(function (s) { var k = el.getAttribute('data-mode'); s.mode = s.mode === k ? '' : k; });
    if ((el = t.closest('[data-pol]'))) return mutate(function (s) { var k = el.getAttribute('data-pol'), val = el.getAttribute('data-val'); if (s.pol[k] === val) delete s.pol[k]; else s.pol[k] = val; });
    if ((el = t.closest('[data-in]'))) return mutate(function (s) { var v = parseFloat(el.getAttribute('data-in')); s.maxIn = s.maxIn === v ? null : v; });
    if ((el = t.closest('[data-out]'))) return mutate(function (s) { var v = parseFloat(el.getAttribute('data-out')); s.maxOut = s.maxOut === v ? null : v; });
    if ((el = t.closest('[data-size]'))) return mutate(function (s) { var k = el.getAttribute('data-size'); if (s.sizes[k]) delete s.sizes[k]; else s.sizes[k] = 1; });
    if ((el = t.closest('[data-vendor]'))) return mutate(function (s) { var k = el.getAttribute('data-vendor'); s.provider = s.provider === k ? '' : k; });
    if ((el = t.closest('[data-rm]'))) return remove(el.getAttribute('data-rm'));
    if ((el = t.closest('[data-sort]'))) {
      var sk = el.getAttribute('data-sort');
      // Pick and go: the sheet closes on the choice, and the URL keeps it.
      var s2 = readUrl(); s2.sort = sk;
      if (sheetsOpened > 0) { pendingSort = sk; history.back(); }   // popstate lands it on the entry below
      else go(s2, '', false);
      window.scrollTo(0, 0);
      return;
    }
    if ((el = t.closest('.v-play'))) return playVoice(el);
    var act = t.closest('[data-act]');
    if (!act) return;
    switch (act.getAttribute('data-act')) {
      case 'filters': openSheet('#filters'); break;
      case 'sort': openSheet('#sort'); break;
      case 'close': closeSheet(); break;
      case 'clear': mutate(function (s) { var keep = { type: s.type, sort: s.sort }; Object.assign(s, blank(), keep); }); $('q').value = ''; break;
      case 'qclear': $('q').value = ''; mutate(function (s) { s.q = ''; }); $('q').focus(); break;
      case 'share': {
        var r = byId[act.getAttribute('data-id')];
        var url = location.origin + location.pathname + '#m/' + encodeURIComponent(r.id);
        if (navigator.share) navigator.share({ title: r.name, text: r.name + ' (' + r.id + '): ' + r.price.text, url: url }).catch(function () {});
        else A.copy(url).then(function (ok) { A.toast(ok ? 'Link copied' : 'Could not copy the link'); });
        break;
      }
    }
  });

  var typing;
  $('q').addEventListener('input', function () {
    var v = this.value;
    clearTimeout(typing);
    typing = setTimeout(function () { mutate(function (s) { s.q = v.trim(); }); }, 90);
  });
  $('q').addEventListener('keydown', function (e) { if (e.key === 'Enter') this.blur(); });
  document.addEventListener('input', function (e) {
    if (e.target.id !== 'budget') return;
    var b = Number(e.target.value);
    if (!(b > 0)) return;
    A.store.set('mc_budget', String(b));
    var r = byId[$('detail').getAttribute('data-id')];
    if (r) $('buys').innerHTML = budgetHtml(r, b);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && lastSheet) { e.preventDefault(); closeSheet(); }
    else if (e.key === '/' && !lastSheet && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) { e.preventDefault(); $('q').focus(); }
  });
  window.addEventListener('popstate', function () {
    if (lastSheet && !location.hash && sheetsOpened > 0) sheetsOpened--;
    // Leaving the filter sheet with Back keeps what was chosen in it.
    if (lastSheet === 'filters' && location.hash !== '#filters') {
      try { history.replaceState(history.state, '', urlFor(S, location.hash)); } catch (e) { /* sandboxed */ }
    }
    if (pendingSort) {
      var s3 = readUrl(); s3.sort = pendingSort; pendingSort = '';
      try { history.replaceState(history.state, '', urlFor(s3, location.hash)); } catch (e) { /* sandboxed */ }
    }
    apply();
  });
  window.addEventListener('hashchange', apply);
  // Left open on a phone for an hour? Pick up new models when the tab comes back.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - fetchedAt > 5 * 60000) refresh(true).catch(function () {});
  });
  window.addEventListener('pageshow', function (e) { if (e.persisted && Date.now() - fetchedAt > 5 * 60000) refresh(true).catch(function () {}); });
  setInterval(stamp, 60000);

  // ------------------------------------------------------------------ start
  // On a phone the search bar tucks away while scrolling down the list and comes back on the way up.
  var lastY = window.scrollY, tools = $('tools');
  window.addEventListener('scroll', function () {
    var y = window.scrollY;
    if (Math.abs(y - lastY) < 6) return;
    tools.classList.toggle('tucked', y > lastY && y > 160 && !lastSheet && document.activeElement !== $('q'));
    lastY = y;
  }, { passive: true });
  var boot = $('boot'), started = false;
  if (boot) { try { started = install(JSON.parse(boot.textContent), 'boot'); } catch (e) { started = false; } }
  if (!started) { try { started = install(JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'), 'cache'); } catch (e) { started = false; } }
  if (started) {
    apply();
    if (!boot || Date.now() - fetchedAt > 5 * 60000) refresh(true).catch(function () {});
  } else {
    $('list').innerHTML = '<div class="empty"><h2>Loading the model list</h2><p>Reading it from Venice.</p></div>';
    refresh(false).catch(function (err) {
      $('list').innerHTML = '<div class="empty"><h2>The model list did not load</h2><p>' + esc(err.message || 'Network error') +
        '. Venice may be unreachable from this network.</p><button class="btn primary" type="button" onclick="location.reload()">Try again</button></div>';
    });
  }
})();
