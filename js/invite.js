/* Request an invite. A generic renderer: every question, option, list and line of copy
   lives in form-tree.json. This file only knows how to draw the node types and move between cards.

   Saving: the draft always lives in localStorage. Set window.INVITE_API_BASE (before this script)
   to also sync it with a server. With the default (empty) there are no network calls except
   fetching form-tree.json. */
const API_BASE = window.INVITE_API_BASE || '';

(function () {
  'use strict';

  var KEY = 'bbs-invite-draft-v1';
  var root = document.getElementById('invite');
  var app = root.querySelector('#invite-app');

  var TREE = null;          // form-tree.json, once loaded
  var treeLoading = null;
  var A;                    // shortcut for S.answers, kept in sync by setAnswers()
  var CUR = null;           // the card on screen (an entry of TREE.cards)
  var nameTimer = null;

  var S = {
    answers: {}, cardKey: null, view: 'cover', status: 'in_progress',
    startedAt: null, completedAt: null, updatedAt: 0,
    saved: false,           // a save has been asked for in this visit
    answeredHere: false,    // the person answered (or started over) in this visit: server copies must not overwrite it
    serverReady: false,     // the first server read has finished
    open: false, opener: null, inVT: false, timer: null, sending: false
  };
  setAnswers({});

  function setAnswers(a) { S.answers = a; A = a; }
  function $(id) { return root.querySelector('#' + id); }
  function calm() { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function fine() { return !!(window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function stamp(x) { return typeof x === 'number' ? x : (Date.parse(x) || 0); }
  function firstName() { return ((A.name || '').trim().split(/\s+/)[0] || ''); }

  function luxHTML(id, text, cls) {
    return '<button type="button" class="lux ' + (cls || '') + '" id="' + id + '"><span class="lux-in"><i class="orn" aria-hidden="true"></i>' + esc(text) + '<i class="orn" aria-hidden="true"></i></span></button>';
  }
  var ICON = {
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };

  /* ================= The question tree ================= */

  function loadTree() {
    if (TREE) return Promise.resolve(TREE);
    if (!treeLoading) {
      treeLoading = fetch('form-tree.json', { cache: 'no-cache' })
        .then(function (r) { if (!r.ok) throw new Error('form-tree.json ' + r.status); return r.json(); })
        .then(function (t) { prepare(t); TREE = t; return t; })
        .catch(function (e) { treeLoading = null; throw e; });   // so the next open tries again
    }
    return treeLoading;
  }

  // Groups the questions into cards. TREE.cards is a list of { id, title, section, kicker?, photo?, keys:[…] };
  // each key is a top-level question (its follow-ups come along); "consent" is the closing question.
  function prepare(t) {
    var by = {}, secs = {};
    t.sections.forEach(function (s) { secs[s.id] = s; s.nodes.forEach(function (n) { by[n.key] = n; }); });
    by[t.last.key] = t.last;
    if (!t.cards) {
      t.cards = t.sections.map(function (s, i) {
        var keys = s.nodes.map(function (n) { return n.key; });
        if (i === t.sections.length - 1) keys.push(t.last.key);
        return { id: s.id, title: s.name, section: s.id, keys: keys };
      });
    }
    t.legacy = {};   // a question key (as an older draft stored it) → the card that holds it
    function deep(c, nodes) {
      (nodes || []).forEach(function (n) {
        t.legacy[n.key] = c.id; t.legacy[n.key + 'Other'] = c.id;
        if (Array.isArray(n.options)) n.options.forEach(function (x) { if (x && x.next) deep(c, x.next); });
      });
    }
    t.cards.forEach(function (c) {
      c.nodes = (c.keys || []).map(function (k) { return by[k]; }).filter(Boolean);
      c.sec = secs[c.section] || t.sections[0];
      deep(c, c.nodes);
    });
  }
  function photoOf(c) { return c.photo || c.sec.photo; }

  // Conditions: { key, in:[…] } { key, truthy:true } { key, anyIn:[…] } { not:{…} }
  function test(c) {
    if (!c) return true;
    if (c.not) return !test(c.not);
    var v = A[c.key];
    if (c.in) return c.in.indexOf(v) >= 0;
    if ('truthy' in c) return !!v === !!c.truthy;
    if (c.anyIn) return Array.isArray(v) && v.some(function (x) { return c.anyIn.indexOf(x) >= 0; });
    return true;
  }

  function countryName() { return A.residence === 'Somewhere else' ? (A.residenceCountry || '') : (A.residence || ''); }

  // Option lists: a plain array, { ifResidence, then, else }, optionsFrom, or optionsBy.
  function rawOptions(n) {
    var L = TREE.lists;
    if (n.optionsFrom) {
      var all = L.countries;
      if (n.optionsFrom === 'countries.passport') return all.filter(function (c) { return c !== 'India'; });
      // countries.residence: everything except the main countries, which are the keys of clubsLocal
      return all.filter(function (c) { return !(((L.short[c]) || c) in L.clubsLocal); });
    }
    if (n.optionsBy) return (L[n.optionsBy.from] || {})[A[n.optionsBy.key]] || [];
    var o = n.options;
    if (o && !Array.isArray(o)) return A.residence === o.ifResidence ? o.then : o['else'];
    return o || [];
  }
  function optionsOf(n) { return rawOptions(n).map(function (x) { return typeof x === 'string' ? { value: x } : x; }); }

  function groupsOf(n) {
    var L = TREE.lists, g = [];
    if (n.groupsFrom === 'clubs') {
      var local = L.clubsLocal[A.residence] || [], t = n.groupTitles || {};
      if (local.length) g.push({ title: t.local.replace('{place}', L.place[A.residence] || A.residence), options: local });
      g.push({ title: local.length ? t.global : '', options: L.clubsGlobal.filter(function (c) { return local.indexOf(c) < 0; }) });
    } else if (n.groupsFrom === 'labels') {
      (A.drinks || []).filter(function (d) { return L.labels[d]; }).forEach(function (d) { g.push({ title: d, options: L.labels[d] }); });
    } else {
      return [{ title: '', options: optionsOf(n).map(function (x) { return x.value; }) }];
    }
    g.push({ title: '', options: [n.none], gap: true });
    return g;
  }

  function placeLine(h) {
    var city = A.city === 'Other' ? (A.cityOther || '').trim() : A.city;
    if (A.residence === 'India') {
      if (city && h.byCity && h.byCity[city]) return h.byCity[city];
      return city ? h.india.replace('{city}', city) : '';
    }
    var where = city || countryName();
    return where ? h.abroad.replace('{city}', where) : '';
  }
  function hintOf(n) {
    var h = n.hint;
    if (!h) return '';
    if (typeof h === 'string') return h;
    if (h.special === 'placeLine') return placeLine(h) || h.fallback || '';
    if (h.ifAbroad) return (A.residence && A.residence !== 'India') ? h.ifAbroad : h['else'];
    return '';
  }
  function qOf(n) {
    if (n.q.indexOf('{firstName}') < 0) return n.q;
    var f = firstName();
    return f ? n.q.replace('{firstName}', f) : (n.qFallback || n.q.replace('{firstName}', ''));
  }

  var isSingle = function (n) { return n.type === 'single' || n.type === 'singleOrText' || n.type === 'select'; };
  var shown = function (n) { return test(n.when); };
  function picked(n) { return isSingle(n) ? optionsOf(n).filter(function (x) { return x.value === A[n.key]; })[0] : null; }

  // The questions a card shows right now, depth first: each question, then the follow-up its answer opened.
  function flat(nodes, depth, out) {
    (nodes || []).forEach(function (n) {
      if (!shown(n)) return;
      out.push({ node: n, depth: depth });
      var p = picked(n);
      if (p && p.next) flat(p.next, depth + 1, out);
    });
    return out;
  }
  // Every answer key that lives under some follow-up list (used to clear answers of a branch no longer chosen).
  function keysUnder(nodes) {
    var ks = {};
    (nodes || []).forEach(function (n) {
      ks[n.key] = 1; ks[n.key + 'Other'] = 1; ks[n.key + 'Record'] = 1;
      if (n.panToggle) ks.noPan = 1;
      (Array.isArray(n.options) ? n.options : []).forEach(function (x) {
        if (x && x.next) Object.keys(keysUnder(x.next)).forEach(function (k) { ks[k] = 1; });
      });
    });
    return ks;
  }
  function prune(n, value) {
    var opts = optionsOf(n);
    var hit = opts.filter(function (x) { return x.value === value; })[0];
    var keep = keysUnder(hit && hit.next);
    opts.forEach(function (x) {
      if (x.value !== value && x.next) Object.keys(keysUnder(x.next)).forEach(function (k) { if (!keep[k]) delete A[k]; });
    });
  }
  function answered(n) {
    var v = A[n.key];
    switch (n.type) {
      case 'phone': return !!(v && String(v.number || '').replace(/\D/g, '').length);
      case 'multi': return Array.isArray(v) && v.length > 0;
      case 'consent': return v === true;
      case 'singleOrText': return !!v && (v !== 'Other' || !!(A[n.key + 'Other'] || '').trim());
      default: return typeof v === 'string' ? v.trim().length > 0 : !!v;
    }
  }
  // Index of the card to show: the saved one (a card id, or a question key from an older draft), else the first one with nothing answered.
  function locate() {
    var cs = TREE.cards, id = S.cardKey, i = -1;
    if (id && !cs.some(function (c) { return c.id === id; })) id = TREE.legacy[id];
    cs.forEach(function (c, k) { if (i < 0 && c.id === id) i = k; });
    if (i < 0) { cs.forEach(function (c, k) { if (i < 0 && !c.nodes.some(answered)) i = k; }); if (i < 0) i = 0; }
    return i;
  }
  function hasAnswers() { return Object.keys(A).length > 0; }
  // Something to come back to: an answer, or a card past the first.
  function hasProgress() { return hasAnswers() || (!!S.cardKey && !!TREE && locate() > 0); }

  /* ================= Photo behind the card ================= */

  var portrait = window.matchMedia ? matchMedia('(max-aspect-ratio: 1/1)') : { matches: false };
  var BG = { name: null, src: null, front: 'bgA' };
  function srcOf(img) { return portrait.matches ? (img.t || img.w) : img.w; }
  function setBg(img) {
    if (!img) return;
    var src = srcOf(img);
    if (BG.src === src) return;
    var front = $(BG.front), backId = BG.front === 'bgA' ? 'bgB' : 'bgA', back = $(backId);
    back.style.objectPosition = portrait.matches ? (img.pt || img.p) : img.p;
    back.src = src;
    back.classList.remove('on'); void back.offsetWidth; back.classList.add('on');
    front.classList.remove('on');
    BG.front = backId; BG.name = img; BG.src = src;
  }
  if (portrait.addEventListener) portrait.addEventListener('change', function () { var n = BG.name; BG.src = null; if (n) setBg(n); });
  var preloaded = false;
  function preload() {
    if (preloaded || !TREE) return; preloaded = true;
    [TREE.nightPhoto].concat(TREE.cards.map(photoOf)).forEach(function (i) { var im = new Image(); im.src = srcOf(i); });
  }

  /* ================= Saving ================= */

  function lsGet() { try { var r = localStorage.getItem(KEY); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
  function lsSet(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) {} }
  function draft() {
    return { answers: S.answers, cardKey: S.cardKey || '', status: S.status, startedAt: S.startedAt, completedAt: S.completedAt || null, updatedAt: Date.now() };
  }
  function apply(d) {
    setAnswers(d.answers || {});
    S.cardKey = d.cardKey || null;
    S.status = d.status || 'in_progress';
    S.startedAt = d.startedAt || null; S.completedAt = d.completedAt || null;
    S.updatedAt = stamp(d.updatedAt);
  }

  var saveTimer = null, dirty = false, chain = Promise.resolve();
  function save(soon) {
    S.saved = true;
    if (!S.startedAt) S.startedAt = Date.now();
    dirty = true; clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, soon ? 300 : 1000);
  }
  function flush() { chain = chain.then(doFlush); return chain; }   // one save at a time, in order
  async function doFlush() {
    if (!dirty) return;
    dirty = false;
    var d = draft(); S.updatedAt = d.updatedAt; lsSet(d);
    if (!API_BASE || !S.serverReady) return;   // RULE 3: nothing goes to the server before the first read has finished
    try {
      var r = await api('PATCH', '/api/applications/me', d);
      if (r.status === 409) adoptServer(await r.json());   // the server holds a newer copy; adoptServer applies rules 2 and 4
    } catch (e) {}
  }

  /* ================= Optional server ================= */

  function api(method, path, body) {
    return fetch(API_BASE + path, {
      method: method, credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
  }
  // A copy from the server replaces what is on screen only when:
  //   RULE 2: nothing has been answered in this visit, and
  //   RULE 4: its updatedAt is newer than ours.
  // When it is applied, the screen is redrawn so the screen and the state agree.
  function adoptServer(copy) {
    var d = copy && (copy.draft || copy);
    if (!d || !d.answers) return;
    if (S.answeredHere) return;                       // rule 2
    if (stamp(d.updatedAt) <= S.updatedAt) return;    // rule 4
    apply(d);
    lsSet(d);
    if (S.open) { if (hasAnswers() && S.status !== 'completed') S.view = 'cover'; render(); }
  }
  async function readServer() {
    try {
      var r = await api('GET', '/api/applications/me');
      if (r.status === 404) await api('POST', '/api/applications', { source: 'landing-page' });
      else if (r.ok) adoptServer(await r.json());
    } catch (e) {}
    S.serverReady = true;                             // the first read has finished: saves may now go out
    if (S.saved) { dirty = true; flush(); }
  }

  /* ================= Moving between cards ================= */

  function show() {
    var run = function () { try { render(); } catch (e) { console.error('[invite]', e); } };
    var animated = !calm() && document.startViewTransition && !S.inVT;
    if (animated) {
      S.inVT = true;
      try {
        var t = document.startViewTransition(run);
        t.finished.finally(function () { S.inVT = false; });
      } catch (e) { S.inVT = false; run(); }
    } else run();
    root.scrollTop = 0;
  }

  // RULE 1: Back and Continue always move from the card on screen (fromKey is its id), never from a stored position.
  function go(fromKey, dir) {
    clearTimeout(S.timer); clearTimeout(nameTimer);
    var cs = TREE.cards, i = -1;
    cs.forEach(function (c, k) { if (c.id === fromKey) i = k; });
    if (i < 0) i = locate();
    var j = i + dir;
    if (j < 0) { S.view = 'cover'; S.cardKey = fromKey; }
    else if (j >= cs.length) { finish(fromKey); return; }
    else { S.cardKey = cs[j].id; S.view = 'sheet'; }
    save(true);
    show();
  }

  async function finish(fromKey) {
    if (S.sending) return;
    if (API_BASE) {
      if (A.consent !== true) { say('Please tick the box so we can look at your request.'); return; }
      S.sending = true; say('');
      try {
        S.cardKey = fromKey; dirty = true; clearTimeout(saveTimer); await flush();
        var r = await api('POST', '/api/applications/me/submit', { consent: true, consentVersion: String(TREE.version) });
        if (!r.ok) throw new Error('submit ' + r.status);
      } catch (e) { S.sending = false; say('That did not go through. Please try again.'); return; }
      S.sending = false;
    }
    S.status = 'completed'; S.completedAt = Date.now(); S.cardKey = fromKey;
    save(true);
    show();
  }
  function say(text) { var n = $('note'); if (n) n.textContent = text; }

  function closeCard() { S.view = 'cover'; save(true); show(); }

  function startOver() {
    setAnswers({}); S.cardKey = null; S.status = 'in_progress'; S.startedAt = Date.now(); S.completedAt = null;
    S.answeredHere = true; S.view = 'sheet'; preload(); save(true); show();
  }

  /* ================= Screens ================= */

  function render() {
    if (!TREE) return;
    if (S.status === 'completed') return renderNight('done');
    if (S.view === 'sheet') return renderCard();
    return renderNight(hasProgress() ? 'back' : 'cover');
  }

  // After a redraw the old focus is gone; keep it inside the overlay.
  function keepFocus() {
    var f = document.activeElement;
    if (S.open && (!f || f === document.body || !root.contains(f))) root.focus({ preventScroll: true });
  }

  var WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  function renderNight(kind) {
    setBg(TREE.nightPhoto);
    var left = TREE.cards.length - locate(), name = firstName();
    var done = kind === 'done';
    var card = {
      cover: '<div class="seal" aria-hidden="true">B</div>' +
        '<p class="kicker">By invitation only</p>' +
        '<h1>Request an invite.</h1>' +
        '<p class="lead">Bastian Beachfront Suites is an invite-only club. Tell us a little about yourself, and we’ll be in touch.</p>' +
        '<div class="acts">' + luxHTML('go', 'REQUEST AN INVITE', 'wide') + '<p class="fine">About two minutes, in eight short steps. Your details stay private.</p></div>',
      back: '<div class="seal" aria-hidden="true">B</div>' +
        '<p class="kicker">Welcome back' + (name ? ', ' + esc(name) : '') + '</p>' +
        '<h1>Pick up where you left off.</h1>' +
        '<p class="lead">Your answers are saved. ' + (left > 1 ? (WORDS[left] || left) + ' short steps to go.' : 'Just one step to go.') + '</p>' +
        '<div class="acts">' + luxHTML('go', 'CONTINUE', 'wide') + '<button type="button" class="textbtn" id="restart">Start over</button></div>',
      done: '<div class="seal" aria-hidden="true">B</div>' +
        '<p class="kicker">Request received</p>' +
        '<h1>Thank you' + (name ? ', ' + esc(name) : '') + '.</h1>' +
        '<p class="lead">Your request is in. Invitations go out in small groups, and we’ll be in touch on the number you shared.</p>' +
        (API_BASE ? '' : '<p class="preview">Preview only: this form is not connected yet, so nothing was sent.</p>' +
          '<div class="acts"><button type="button" class="textbtn" id="restart">Testing? Start a new request</button></div>')
    }[kind];
    app.innerHTML = '<section class="screen center">' +
      '<div class="tb"><span class="rb-gap" aria-hidden="true"></span><span class="mark">Bastian Beachfront Suites</span>' +
      '<button type="button" class="rb" id="invite-exit" aria-label="Back to the film">' + ICON.close + '</button></div>' +
      '<div class="mid"><div class="card invite" role="' + (done ? 'status' : 'region') + '" aria-label="Invitation">' + card + '</div>' +
      '<p class="legal"><b>BASTIAN BEACHFRONT SUITES</b><b>CURATED BY LIGHTHOUSE LUXURY</b>Membership is by invitation.</p></div>' +
      '</section>';
    $('invite-exit').addEventListener('click', closeInvite);
    var g = $('go');
    if (g) g.addEventListener('click', function () {
      preload();
      S.cardKey = TREE.cards[locate()].id;
      S.view = 'sheet'; save(true); show();
    });
    var r = $('restart'); if (r) r.addEventListener('click', startOver);
    keepFocus();
  }

  function renderCard() {
    var cs = TREE.cards, i = locate(), c = cs[i], last = i === cs.length - 1;
    S.cardKey = c.id; CUR = c;
    setBg(photoOf(c));
    var left = cs.length - i;
    var time = left <= 2 ? 'Almost there' : 'About ' + Math.max(1, Math.round(left * 0.28)) + ' min left';
    app.innerHTML = '<section class="screen">' +
      '<div class="tb">' +
        '<button type="button" class="rb" id="back" aria-label="Back">' + ICON.back + '</button>' +
        '<span class="mark">Bastian Beachfront Suites</span>' +
        '<button type="button" class="rb" id="close" aria-label="Save and close">' + ICON.close + '</button>' +
      '</div>' +
      '<div class="card sheet ' + (S.inVT || calm() ? '' : 'enter') + '" role="group" aria-labelledby="q" data-card="' + esc(c.id) + '">' +
        '<div class="ctop"><p class="kicker">' + esc(c.kicker || c.sec.kicker) + '</p><span class="left">' + time + '</span></div>' +
        '<div class="bar" aria-hidden="true"><i style="width:' + Math.max(3, Math.round(100 * i / cs.length)) + '%"></i></div>' +
        '<h1 class="q" id="q" tabindex="-1">' + esc(c.title) + '</h1>' +
        '<div class="qs" id="qs"></div>' +
        '<div class="acts">' + luxHTML('next', last ? 'REQUEST AN INVITE' : 'CONTINUE', 'wide') + '<p class="note" id="note" role="alert"></p></div>' +
      '</div></section>';
    // Buttons are wired before the answers are drawn, so they always work.
    var id = c.id;
    $('back').addEventListener('click', function () { go(id, -1); });
    $('close').addEventListener('click', closeCard);
    $('next').addEventListener('click', function () { go(id, 1); });
    try { sync(false); } catch (e) { console.error('[invite]', e); }
    var f = fine() && $('qs').querySelector('input:not([type=checkbox]),select');
    if (f) f.focus({ preventScroll: true }); else $('q').focus({ preventScroll: true });
    keepFocus();
  }

  /* ---- Question blocks: one per visible question; follow-ups appear below their parent as answers come in ---- */

  function sigOf(n) { return n.key + '|' + n.q; }
  // What decides whether a question's controls must be drawn again (the choices on offer, or the phone code).
  function fieldSig(n) {
    switch (n.type) {
      case 'single': case 'singleOrText': case 'select': return JSON.stringify(optionsOf(n).map(function (x) { return x.value; }));
      case 'multi': return JSON.stringify(groupsOf(n));
      case 'phone': return (A.mobile && A.mobile.number) ? 'n' : codeFor();
      default: return '';
    }
  }
  function setText(el, t) { if (el.textContent !== t) el.textContent = t; }
  function makeBlock(n) {
    var el = document.createElement('section');
    el.className = 'qb'; el.dataset.q = n.key; el._sig = sigOf(n);
    el.setAttribute('role', 'group'); el.setAttribute('aria-labelledby', 'qh-' + n.key);
    el.innerHTML = '<h2 class="qh" id="qh-' + n.key + '"></h2><p class="hint" hidden></p><div class="ans"></div>';
    return el;
  }
  function refresh(el, it) {
    var n = it.node;
    el.classList.toggle('sub', it.depth > 0);
    setText(el.querySelector('.qh'), qOf(n));
    var h = hintOf(n), hp = el.querySelector('.hint');
    setText(hp, h); hp.hidden = !h;
    var fs = fieldSig(n);
    if (fs !== el._fs) {
      el._fs = fs;
      var ans = el.querySelector('.ans');
      ans.innerHTML = '';
      try { ans.appendChild(field(n)); } catch (e) { console.error('[invite]', e); }
    }
  }
  // Brings the card's questions in line with the answers: adds, removes and updates blocks without touching the ones that stay.
  function sync(userAction) {
    var host = $('qs');
    if (!host || !CUR) return;
    var items = [];
    CUR.nodes.forEach(function (n) { flat([n], 0, items); });
    var want = {}, have = {}, fresh = [];
    items.forEach(function (it) { want[sigOf(it.node)] = 1; });
    Array.prototype.slice.call(host.children).forEach(function (el) { if (want[el._sig]) have[el._sig] = el; else host.removeChild(el); });
    items.forEach(function (it, idx) {
      var sig = sigOf(it.node), el = have[sig];
      if (!el) { el = makeBlock(it.node); if (userAction) el.classList.add('in'); fresh.push(el); }
      refresh(el, it);
      if (host.children[idx] !== el) host.insertBefore(el, host.children[idx] || null);
    });
    // A new question that landed off screen is brought into view, gently; nothing above it moves.
    if (userAction && fresh.length) fresh[0].scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
  }

  /* ================= Answer controls ================= */

  function setAnswer(k, v) {
    A[k] = v; S.answeredHere = true; save(false);
    // the name question's follow-ups read the first name, so let a half-typed name settle first
    if (k === 'name') { clearTimeout(nameTimer); nameTimer = setTimeout(function () { sync(false); }, 500); }
    else sync(true);
  }
  // Enter moves to the next field on the card (the Continue button after the last one); it never skips the card.
  function onEnter(el) {
    el.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var all = Array.prototype.filter.call($('qs').querySelectorAll('input:not([type=checkbox]),select'), function (x) { return !x.closest('[hidden]'); });
      var nx = all[all.indexOf(el) + 1];
      if (nx) nx.focus(); else { el.blur(); var b = $('next'); if (b) b.focus(); }
    });
    el.addEventListener('focus', function () { if (!fine()) setTimeout(function () { el.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' }); }, 350); });
  }
  function codeFor() {
    var L = TREE.lists, name = A.residence === 'Somewhere else' ? (L.short[A.residenceCountry] || A.residenceCountry) : A.residence;
    var hit = L.codes.filter(function (x) { return x[1] === name; })[0];
    return hit ? hit[0] : '+91';
  }
  // What a changed answer also does, as declared on the node: clears:[…] and resetsPhone.
  function changed(n, v) {
    prune(n, v);
    (n.clears || []).forEach(function (k) { delete A[k]; });
    if (n.resetsPhone && !(A.mobile && A.mobile.number)) delete A.mobile;
    if (n.keepOnly) {
      // e.g. drinks → labels: keep only labels that belong to the drinks still picked
      var k = n.keepOnly, ok = (v || []).reduce(function (all, d) { return all.concat(TREE.lists[k.from][d] || []); }, k.also || []);
      if (Array.isArray(A[k.key])) A[k.key] = A[k.key].filter(function (x) { return ok.indexOf(x) >= 0; });
    }
  }

  function field(n) {
    var w = document.createElement('div');
    var key = n.key, id = 'in-' + key, lab = 'qh-' + key;

    if (n.type === 'text') {
      var search = n.companySearch && API_BASE;
      w.innerHTML = (search ? '<div class="combo">' : '') +
        '<input class="u" id="' + id + '" aria-labelledby="' + lab + '" type="text" enterkeyhint="next" ' + (n.inputmode ? 'inputmode="' + n.inputmode + '" ' : '') +
        'autocomplete="' + (n.autocomplete || 'off') + '" placeholder="' + esc(n.placeholder || '') + '" value="' + esc(A[key] || '') + '" ' + (n.upper ? 'autocapitalize="characters" spellcheck="false"' : '') + '>' +
        (search ? '</div>' : '') +
        (n.panToggle ? '<button type="button" class="textbtn linkish" id="nopan">I don’t have a PAN</button>' : '') +
        (n.panBack ? '<button type="button" class="textbtn linkish" id="usepan">Use my PAN instead</button>' : '');
      var inp = w.querySelector('input');
      if (search) attachSearch(inp, n, w.querySelector('.combo'));
      inp.addEventListener('input', function () { if (n.upper) inp.value = inp.value.toUpperCase(); setAnswer(key, inp.value); });
      onEnter(inp);
      var np = w.querySelector('#nopan');
      if (np) np.addEventListener('click', function () { A.noPan = true; S.answeredHere = true; save(true); sync(false); var f = $('in-' + n.panToggle); if (f) f.focus(); });
      var up = w.querySelector('#usepan');
      if (up) up.addEventListener('click', function () { A.noPan = false; S.answeredHere = true; save(true); sync(false); var f = $('in-' + n.panBack); if (f) f.focus(); });
    }
    else if (n.type === 'phone') {
      var m = A.mobile && A.mobile.number ? A.mobile : { code: (A.mobile && A.mobile.code) || codeFor(), number: '' };
      w.innerHTML = '<div class="phone">' +
        '<select class="u" id="in-code" aria-label="Country code">' + TREE.lists.codes.map(function (x) { return '<option value="' + x[0] + '" ' + (m.code === x[0] ? 'selected' : '') + '>' + x[0] + ' ' + esc(x[1]) + '</option>'; }).join('') + '</select>' +
        '<input class="u" id="' + id + '" aria-labelledby="' + lab + '" type="tel" inputmode="tel" enterkeyhint="next" autocomplete="tel-national" placeholder="Number" value="' + esc(m.number || '') + '"></div>';
      var code = w.querySelector('select'), num = w.querySelector('input');
      var upd = function () { setAnswer('mobile', { code: code.value, number: num.value }); };
      code.addEventListener('change', upd); num.addEventListener('input', upd); onEnter(num);
    }
    else if (n.type === 'select') {
      w.innerHTML = '<select class="u" id="' + id + '" aria-labelledby="' + lab + '"><option value="">Choose</option>' +
        optionsOf(n).map(function (x) { return '<option ' + (A[key] === x.value ? 'selected' : '') + '>' + esc(x.value) + '</option>'; }).join('') + '</select>';
      var sel = w.querySelector('select');
      sel.addEventListener('change', function () { changed(n, sel.value); setAnswer(key, sel.value); });
    }
    else if (n.type === 'date') {
      w.innerHTML = '<input class="u" id="' + id + '" aria-labelledby="' + lab + '" type="date" max="' + new Date().toISOString().slice(0, 10) + '" min="1920-01-01" value="' + esc(A[key] || '') + '">';
      var di = w.querySelector('input');
      di.addEventListener('change', function () { setAnswer(key, di.value); }); onEnter(di);
    }
    else if (n.type === 'single' || n.type === 'singleOrText') {
      var cur = A[key] || '';
      w.innerHTML = '<div class="chips" role="group" aria-labelledby="' + lab + '">' + optionsOf(n).map(function (x) {
        return '<button type="button" class="chip" data-v="' + esc(x.value) + '" aria-pressed="' + (cur === x.value) + '">' + esc(x.value) + '</button>';
      }).join('') + '</div>' +
        (n.type === 'singleOrText' ? '<div class="other" ' + (cur === 'Other' ? '' : 'hidden') + '><input class="u" id="in-' + key + 'Other" type="text" enterkeyhint="next" aria-label="' + esc(n.otherLabel || 'Other') + '" placeholder="' + esc(n.otherPlaceholder || '') + '" value="' + esc(A[key + 'Other'] || '') + '"></div>' : '');
      var oi = w.querySelector('.other input');
      if (oi) { oi.addEventListener('input', function () { setAnswer(key + 'Other', oi.value); }); onEnter(oi); }
      w.querySelectorAll('.chip').forEach(function (b) {
        b.addEventListener('click', function () {
          var v = b.dataset.v;
          w.querySelectorAll('.chip').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
          b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
          if (A[key] !== v) { changed(n, v); setAnswer(key, v); }
          if (n.type === 'singleOrText' && v === 'Other') { w.querySelector('.other').hidden = false; oi.focus(); return; }
          if (oi) oi.parentElement.hidden = true;
        });
      });
    }
    else if (n.type === 'multi') {
      var have = A[key] || [];
      w.innerHTML = '<div role="group" aria-labelledby="' + lab + '">' + groupsOf(n).map(function (g) {
        return (g.title ? '<p class="grp">' + esc(g.title) + '</p>' : (g.gap ? '<div class="gap"></div>' : '')) +
          '<div class="chips">' + g.options.map(function (v) { return '<button type="button" class="chip" data-v="' + esc(v) + '" aria-pressed="' + (have.indexOf(v) >= 0) + '">' + esc(v) + '</button>'; }).join('') + '</div>';
      }).join('') + '</div>';
      w.querySelectorAll('.chip').forEach(function (b) {
        b.addEventListener('click', function () {
          var v = b.dataset.v, set = (A[key] || []).slice(), at = set.indexOf(v);
          if (at >= 0) set.splice(at, 1);
          else if (n.none && v === n.none) set = [v];
          else { set.push(v); if (n.none && set.indexOf(n.none) >= 0) set.splice(set.indexOf(n.none), 1); }
          w.querySelectorAll('.chip').forEach(function (x) { x.setAttribute('aria-pressed', String(set.indexOf(x.dataset.v) >= 0)); });
          if (at < 0) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
          changed(n, set);
          setAnswer(key, set);
        });
      });
    }
    else if (n.type === 'consent') {
      w.innerHTML = '<label class="consent"><input type="checkbox" id="in-consent" ' + (A.consent ? 'checked' : '') + '><span>' + esc(TREE.consentText) + '</span></label>';
      var cb = w.querySelector('input');
      cb.addEventListener('change', function () { setAnswer('consent', cb.checked); });
    }
    return w;
  }

  /* ================= Company search (only with a server) ================= */

  // After 3 letters and 250 ms without typing: up to 6 matches under the input.
  // Picking one stores the name, plus { name, registry, registryId } under <key>Record. Typing on clears the record.
  function attachSearch(inp, n, host) {
    var list = document.createElement('ul');
    list.className = 'matches'; list.id = 'matches-' + n.key; list.setAttribute('role', 'listbox'); list.hidden = true;
    host.appendChild(list);
    inp.setAttribute('role', 'combobox'); inp.setAttribute('aria-autocomplete', 'list'); inp.setAttribute('aria-controls', list.id); inp.setAttribute('aria-expanded', 'false');
    var items = [], act = -1, timer = null, seq = 0;

    function close() { list.hidden = true; act = -1; inp.setAttribute('aria-expanded', 'false'); inp.removeAttribute('aria-activedescendant'); }
    function draw() {
      list.innerHTML = items.map(function (m, i) {
        return '<li class="match" role="option" id="' + list.id + '-' + i + '" data-i="' + i + '" aria-selected="' + (i === act) + '">' + esc(m.name) +
          '<small>' + esc([m.country, m.status].filter(Boolean).join(' · ')) + '</small></li>';
      }).join('');
      list.hidden = !items.length;
      inp.setAttribute('aria-expanded', String(!!items.length));
      if (act >= 0) inp.setAttribute('aria-activedescendant', list.id + '-' + act); else inp.removeAttribute('aria-activedescendant');
    }
    async function look(q) {
      var mine = ++seq;
      try {
        var r = await api('GET', '/api/companies/search?q=' + encodeURIComponent(q) + '&country=' + encodeURIComponent(countryName()));
        if (!r.ok) throw new Error('search ' + r.status);
        var j = await r.json();
        if (mine !== seq) return;                       // a newer search or more typing replaced this one
        items = (Array.isArray(j) ? j : (j.results || j.companies || [])).slice(0, 6); act = -1; draw();
      } catch (e) { if (mine === seq) { items = []; close(); } }
    }
    function pick(i) {
      var m = items[i]; if (!m) return;
      inp.value = m.name;
      setAnswer(n.key, m.name);
      A[n.key + 'Record'] = { name: m.name, registry: m.registry, registryId: m.registryId };
      items = []; close();
    }
    inp.addEventListener('input', function () {
      delete A[n.key + 'Record'];                       // typing on keeps the text and drops the record
      clearTimeout(timer); seq++;
      var q = inp.value.trim();
      if (q.length < 3) { items = []; close(); return; }
      timer = setTimeout(function () { look(q); }, 250);
    });
    inp.addEventListener('keydown', function (e) {
      if (list.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); act = (act + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; draw(); }
      else if (e.key === 'Enter' && act >= 0) { e.preventDefault(); e.stopImmediatePropagation(); pick(act); }
      else if (e.key === 'Escape') { e.stopPropagation(); close(); }
    }, true);
    list.addEventListener('mousedown', function (e) { var li = e.target.closest('.match'); if (li) { e.preventDefault(); pick(+li.dataset.i); } });
    inp.addEventListener('blur', function () { setTimeout(close, 120); });
  }

  /* ================= The overlay ================= */

  var inerted = [];
  function lock() {
    Array.prototype.forEach.call(document.body.children, function (el) {
      if (el === root || el.inert || el.tagName === 'SCRIPT') return;
      el.inert = true; inerted.push(el);
    });
  }
  function unlock() { inerted.forEach(function (el) { el.inert = false; }); inerted = []; }

  async function openInvite(from, view) {
    if (S.open) return;
    try { await loadTree(); } catch (e) { return; }     // not loaded: stay on the film, the next click tries again
    S.open = true; S.opener = from || null;
    root.hidden = false;
    document.body.classList.add('invite-open');
    lock();
    // Where to land: no answers → the first question; answers → Welcome back; completed → Thank you.
    if (S.status !== 'completed' && !hasProgress()) {
      preload();
      S.view = 'sheet';
      S.cardKey = TREE.cards[0].id;
    } else if (S.status !== 'completed') S.view = view === 'sheet' ? 'sheet' : 'cover';
    render();
    root.scrollTop = 0;
    root.focus({ preventScroll: true });
  }
  function closeInvite() {
    if (!S.open) return;
    clearTimeout(S.timer);
    S.open = false;
    root.hidden = true;
    document.body.classList.remove('invite-open');
    unlock();
    flush();
    var o = S.opener; S.opener = null;
    if (o && document.contains(o)) o.focus();
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-open-invite]');
    if (!t) return;
    e.preventDefault();
    openInvite(t);
  });
  document.addEventListener('keydown', function (e) {
    if (!S.open || e.key !== 'Escape' || e.defaultPrevented) return;
    if (S.view === 'sheet' && S.status !== 'completed') closeCard();   // same as the × on a card
    else closeInvite();                                              // cover, welcome back, thank you
  });

  /* ================= Start ================= */

  function start(snap) {
    var local = lsGet();
    if (local) apply(local);
    loadTree().catch(function () {});
    if (API_BASE) readServer(); else S.serverReady = true;
    if (snap && snap.open) openInvite(null, snap.view);
  }

  window.__invite = {
    state: function () {
      return JSON.parse(JSON.stringify({ answers: S.answers, cardKey: S.cardKey, view: S.view, status: S.status, open: S.open }));
    }
  };

  var hot = window.claude && window.claude.hot;
  if (hot && typeof hot.ready === 'function') {
    if (typeof hot.snapshot === 'function') hot.snapshot(function () { return { open: S.open, view: S.view }; });
    hot.ready(start);
  } else start();
})();
