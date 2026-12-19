/* Scenes: one scene at a time, video playback, words replay, sound, keys. */
(function () {
  'use strict';

  var main = document.getElementById('scenes');
  var scenes = Array.prototype.slice.call(main.querySelectorAll('.scene'));
  var dots = Array.prototype.slice.call(document.querySelectorAll('.dot'));
  var soundBtn = document.getElementById('sound-toggle');
  var audio = document.getElementById('soundtrack');
  var motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  var current = -1;   // scene that is at least 60% in view
  var pending = null; // scene we are scrolling to
  var lastActive = 0; // last scene that was active, for handing keyboard focus over

  var videos = scenes.map(function (scene) {
    var v = scene.querySelector('video');
    v.muted = true;
    v.defaultMuted = true;
    return v;
  });

  function reduced() { return motionQuery.matches; }

  /* ---------- video ---------- */
  function playVideo(v) {
    if (reduced() || document.hidden) return;
    var p = v.play();
    if (p && p.catch) p.catch(function () { /* autoplay refused: poster stays */ });
  }

  function syncVideos() {
    videos.forEach(function (v, i) {
      if (i === current && !reduced() && !document.hidden) playVideo(v);
      else v.pause();
    });
  }

  /* ---------- keyboard: only the active scene's controls are tabbable ---------- */
  var sceneControls = scenes.map(function (scene) {
    return Array.prototype.slice.call(scene.querySelectorAll('button, a[href], input, select, textarea, [tabindex]'));
  });
  function syncInert(previous) {
    var focused = document.activeElement;
    scenes.forEach(function (scene, n) {
      var off = current !== -1 && n !== current;
      sceneControls[n].forEach(function (el) {
        if (off) el.setAttribute('tabindex', '-1');
        else el.removeAttribute('tabindex');
      });
    });
    // focus was inside a scene that just left: hand it to the new scene's dot so keyboard users keep their place
    if (focused && focused !== document.body && current !== -1 && previous !== -1 && previous !== current && scenes[previous].contains(focused)) {
      if (dots[current]) dots[current].focus({ preventScroll: true });
    }
  }
  scenes.forEach(function (scene, n) {
    if (n !== 0) sceneControls[n].forEach(function (el) { el.setAttribute('tabindex', '-1'); });
  });

  /* ---------- active scene ---------- */
  function setActive(i) {
    if (i === current) return;
    var previous = current;
    var from = lastActive;
    lastActive = i;
    current = i;
    scenes.forEach(function (scene, n) {
      scene.classList.toggle('is-active', n === i);
    });
    dots.forEach(function (dot, n) {
      if (n === i) dot.setAttribute('aria-current', 'true');
      else dot.removeAttribute('aria-current');
    });
    if (pending === i) pending = null;
    syncInert(from);
    if (previous !== -1) {
      try { videos[i].currentTime = 0; } catch (e) { /* not ready yet */ }
    }
    syncVideos();
  }

  function clearActive(i) {
    scenes[i].classList.remove('is-active');
    if (current === i) current = -1;
    videos[i].pause();
  }

  var observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      var i = scenes.indexOf(entry.target);
      if (entry.intersectionRatio >= 0.6) setActive(i);
      else if (scenes[i].classList.contains('is-active')) clearActive(i);
    });
  }, { root: main, threshold: [0, 0.6, 1] });

  scenes.forEach(function (scene) { observer.observe(scene); });

  /* ---------- navigation ---------- */
  function goTo(i) {
    i = Math.max(0, Math.min(scenes.length - 1, i));
    pending = i;
    main.scrollTo({ top: scenes[i].offsetTop, behavior: reduced() ? 'auto' : 'smooth' });
    window.setTimeout(function () { if (pending === i) pending = null; }, 1200);
  }

  function base() {
    if (pending !== null) return pending;
    if (current !== -1) return current;
    return Math.round(main.scrollTop / main.clientHeight);
  }

  dots.forEach(function (dot) {
    dot.addEventListener('click', function () { goTo(Number(dot.dataset.scene)); });
  });

  Array.prototype.forEach.call(document.querySelectorAll('.next'), function (btn) {
    btn.addEventListener('click', function () { goTo(Number(btn.dataset.next)); });
  });

  document.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (document.body.classList.contains('invite-open')) return;
    var t = e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return;

    var target = null;
    switch (e.key) {
      case 'ArrowDown':
      case 'PageDown':
        target = base() + 1; break;
      case ' ':
      case 'Spacebar':
        // Space on a focused button must still press that button.
        if (tag === 'button' || tag === 'a') return;
        target = e.shiftKey ? base() - 1 : base() + 1; break;
      case 'ArrowUp':
      case 'PageUp':
        target = base() - 1; break;
      case 'Home':
        target = 0; break;
      case 'End':
        target = scenes.length - 1; break;
      default:
        return;
    }
    e.preventDefault();
    goTo(target);
  });

  /* ---------- always settle on a scene ---------- */
  var touching = false;
  var settleTimer = null;
  function settle() {
    if (touching || document.body.classList.contains('invite-open')) return;
    var h = main.clientHeight;
    if (!h) return;
    var i = Math.max(0, Math.min(scenes.length - 1, Math.round(main.scrollTop / h)));
    if (Math.abs(main.scrollTop - scenes[i].offsetTop) > 1) {
      pending = i;
      main.scrollTo({ top: scenes[i].offsetTop, behavior: reduced() ? 'auto' : 'smooth' });
      window.setTimeout(function () { if (pending === i) pending = null; }, 1200);
    }
  }
  function armSettle() {
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(settle, 180);
  }
  main.addEventListener('scroll', armSettle, { passive: true });
  main.addEventListener('touchstart', function () { touching = true; window.clearTimeout(settleTimer); }, { passive: true });
  main.addEventListener('touchend', function () { touching = false; armSettle(); }, { passive: true });
  main.addEventListener('touchcancel', function () { touching = false; armSettle(); }, { passive: true });

  window.addEventListener('resize', function () {
    if (current !== -1) main.scrollTo({ top: scenes[current].offsetTop, behavior: 'auto' });
  });

  /* ---------- reduced motion + visibility ---------- */
  function onMotionChange() { syncVideos(); }
  if (motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionChange);
  else if (motionQuery.addListener) motionQuery.addListener(onMotionChange);

  document.addEventListener('visibilitychange', syncVideos);

  /* ---------- sound ---------- */
  function showSound(on) {
    soundBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    soundBtn.setAttribute('aria-label', on ? 'Turn sound off' : 'Turn sound on');
  }

  soundBtn.addEventListener('click', function () {
    if (audio.paused) {
      var p = audio.play();
      if (p && p.then) {
        p.then(function () { showSound(true); })
         .catch(function () { showSound(false); });
      } else {
        showSound(!audio.paused);
      }
    } else {
      audio.pause();
      showSound(false);
    }
  });
})();
