/* tli audio recorder – JSON-driven spoken practice (same idea as the scene player).
   Mount:
     <div class="tli-audio-recorder" data-recorder="recorders/foo.json"></div>
     <div class="tli-audio-recorder"><script type="application/json">{…}</script></div>
     TLIAudioRecorder.mount(el, config)
   Schema: viewer/assets/recorders/README.md
   UI: icon-only Play · Replay slot (person-play) · 0.5-button gap · Record/Stop · Info. */
(function (global) {
  'use strict';

  var LABELS = {
    en: {
      playOriginal: 'Listen',
      record: 'Record',
      stopRec: 'Stop',
      playRec: 'Play recording',
      help: 'How this works',
      helpTitle: 'Record yourself',
      helpClose: 'Close',
      helpBody: "You can record yourself and compare with the given pronunciation in the lesson. Try again until you are satisfied."
    },
    km: {
      playOriginal: 'ស្តាប់',
      record: 'ថត',
      stopRec: 'ឈប់',
      playRec: 'ចាក់ថត',
      help: 'របៀបប្រើ',
      helpTitle: 'ថតសំឡេងខ្លួនឯង',
      helpClose: 'បិទ',
      helpBody: 'អ្នកអាចថតសំឡេងខ្លួនឯង រួចប្រៀបធៀបជាមួយការបញ្ចេញសំឡេងក្នុងមេរៀន។ សាកថតម្តងទៀតរហូតដល់ពេញចិត្ត។'
    }
  };

  var bags = typeof WeakMap === 'function' ? new WeakMap() : null;
  var replayMaskSeq = 0;
  var helpReturnBtn = null;
  var helpDlg = null;

  var ASSET_BASE = (function () {
    var scripts = document.getElementsByTagName('script');
    for (var i = scripts.length - 1; i >= 0; i--) {
      var src = scripts[i].src || '';
      var m = /^(.*\/assets\/)audio-recorder\.js(?:\?|$)/i.exec(src);
      if (m) return m[1];
    }
    return 'assets/';
  })();

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function uiLang() {
    return document.documentElement.lang === 'km' ? 'km' : 'en';
  }

  function label(key) {
    var pack = LABELS[uiLang()] || LABELS.en;
    return pack[key] != null ? pack[key] : (LABELS.en[key] || key);
  }

  function resolveUrl(rel) {
    if (!rel) return '';
    if (/^https?:\/\//i.test(rel) || rel.charAt(0) === '/' || /^blob:/i.test(rel)) return rel;
    if (/^assets\//i.test(rel)) return rel;
    return ASSET_BASE + String(rel).replace(/^\.\//, '');
  }

  function normalizeConfig(raw) {
    var cfg = raw && typeof raw === 'object' ? raw : {};
    var model = cfg.model && typeof cfg.model === 'object' ? cfg.model : {};
    var en = typeof model.en === 'string' ? model.en : (typeof cfg.modelEn === 'string' ? cfg.modelEn : '');
    var file = cfg.audioFile != null ? cfg.audioFile : (cfg.audio != null ? cfg.audio : null);
    if (file === '') file = null;
    var helpRaw = cfg.help && typeof cfg.help === 'object' ? cfg.help : null;
    var helpTitle = helpRaw && helpRaw.title && typeof helpRaw.title === 'object' ? helpRaw.title : null;
    return {
      version: cfg.version || 1,
      id: cfg.id || '',
      model: { en: en, km: typeof model.km === 'string' ? model.km : '' },
      audioFile: file,
      help: {
        en: helpRaw && typeof helpRaw.en === 'string' && helpRaw.en ? helpRaw.en : '',
        km: helpRaw && typeof helpRaw.km === 'string' && helpRaw.km ? helpRaw.km : '',
        titleEn: helpTitle && typeof helpTitle.en === 'string' ? helpTitle.en : '',
        titleKm: helpTitle && typeof helpTitle.km === 'string' ? helpTitle.km : ''
      }
    };
  }

  function bagFor(root) {
    if (!bags || !root) return { url: '', stream: null, recorder: null, chunks: [], recording: false, config: null };
    var bag = bags.get(root);
    if (!bag) {
      bag = { url: '', stream: null, recorder: null, chunks: [], recording: false, config: null };
      bags.set(root, bag);
    }
    return bag;
  }

  function $(sel, root) { return (root || document).querySelector(sel); }

  function setStatus(root, text) {
    var n = root && $('.tli-ar-status', root);
    if (n) n.textContent = text || '';
  }

  function nameButton(btn, key) {
    if (!btn) return;
    var name = label(key);
    btn.setAttribute('aria-label', name);
    btn.title = name;
    btn.setAttribute('data-ar-label', key);
  }

  function setToggleIdle(root) {
    var btn = $('.tli-ar-toggle', root);
    if (!btn) return;
    btn.classList.remove('is-recording');
    btn.setAttribute('aria-pressed', 'false');
    nameButton(btn, 'record');
    var ic = $('.tli-ar-toggle-icon', btn);
    if (ic) ic.className = 'fa-solid fa-microphone tli-ar-toggle-icon';
  }

  function setToggleRecording(root) {
    var btn = $('.tli-ar-toggle', root);
    if (!btn) return;
    btn.classList.add('is-recording');
    btn.setAttribute('aria-pressed', 'true');
    nameButton(btn, 'stopRec');
    var ic = $('.tli-ar-toggle-icon', btn);
    if (ic) ic.className = 'fa-solid fa-stop tli-ar-toggle-icon';
  }

  function showPlayRecording(root, on) {
    var play = $('.tli-ar-play', root);
    if (!play) return;
    play.hidden = false;
    play.disabled = !on;
  }

  function speakOriginal(root) {
    var bag = bagFor(root);
    var cfg = bag.config || normalizeConfig({});
    var text = cfg.model.en || '';
    var file = cfg.audioFile ? resolveUrl(cfg.audioFile) : '';
    function tts() {
      if (!text || !global.speechSynthesis || !global.SpeechSynthesisUtterance) {
        setStatus(root, 'English listening is not available in this browser.');
        return;
      }
      /* Never send Khmer (or any non-English model field) to speechSynthesis. */
      global.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      global.speechSynthesis.speak(u);
    }
    if (!text && !file) {
      setStatus(root, 'No English model line is set for this recorder.');
      return;
    }
    if (file) {
      var audio = new Audio(file);
      audio.onerror = tts;
      var played = audio.play();
      if (played && played.catch) played.catch(tts);
      return;
    }
    tts();
  }

  function discardTake(root, silent) {
    var bag = bagFor(root);
    if (bag.recorder && bag.recorder.state === 'recording') {
      try { bag.recorder.stop(); } catch (e) { /* already stopped */ }
    }
    if (bag.stream) {
      bag.stream.getTracks().forEach(function (track) { track.stop(); });
      bag.stream = null;
    }
    if (bag.url) {
      URL.revokeObjectURL(bag.url);
      bag.url = '';
    }
    bag.chunks = [];
    bag.recording = false;
    setToggleIdle(root);
    showPlayRecording(root, false);
    if (!silent) setStatus(root, '');
  }

  function stopRecording(root) {
    var bag = bagFor(root);
    if (bag.recorder && bag.recorder.state === 'recording') bag.recorder.stop();
    if (bag.stream) {
      bag.stream.getTracks().forEach(function (track) { track.stop(); });
      bag.stream = null;
    }
    bag.recording = false;
  }

  function startRecording(root) {
    if (!root) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !global.MediaRecorder) {
      setStatus(root, 'Recording is not available in this browser. You can still say it aloud.');
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      discardTake(root, true);
      var bag = bagFor(root);
      bag.stream = stream;
      bag.chunks = [];
      var rec;
      try { rec = new MediaRecorder(stream); }
      catch (err) {
        stream.getTracks().forEach(function (track) { track.stop(); });
        setStatus(root, 'Recording is not available in this browser.');
        return;
      }
      bag.recorder = rec;
      bag.recording = true;
      rec.ondataavailable = function (ev) {
        if (ev.data && ev.data.size) bag.chunks.push(ev.data);
      };
      rec.onstop = function () {
        if (bag.url) URL.revokeObjectURL(bag.url);
        bag.url = URL.createObjectURL(new Blob(bag.chunks, { type: rec.mimeType || 'audio/webm' }));
        bag.recording = false;
        setToggleIdle(root);
        showPlayRecording(root, true);
        setStatus(root, 'Recording ready. It stays on this page only.');
      };
      rec.start();
      setToggleRecording(root);
      setStatus(root, 'Recording…');
    }).catch(function () {
      setStatus(root, 'The browser did not allow the microphone. Nothing was saved. You can still practise out loud.');
    });
  }

  function playRecording(root) {
    var bag = bagFor(root);
    if (bag.url) new Audio(bag.url).play();
  }

  function toggleRecord(root) {
    var bag = bagFor(root);
    if (bag.recording) stopRecording(root);
    else startRecording(root);
  }


  function helpCopy(root) {
    var bag = bagFor(root);
    var cfg = (bag && bag.config) || normalizeConfig({});
    var lang = uiLang();
    var body = (lang === 'km' ? (cfg.help.km || cfg.help.en) : (cfg.help.en || cfg.help.km)) || label('helpBody');
    var title = (lang === 'km' ? (cfg.help.titleKm || cfg.help.titleEn) : (cfg.help.titleEn || cfg.help.titleKm)) || label('helpTitle');
    return { title: title, body: body };
  }

  function ensureHelpDialog() {
    if (helpDlg && helpDlg.isConnected) return helpDlg;
    helpDlg = document.createElement('div');
    helpDlg.id = 'tli-ar-help';
    helpDlg.className = 'tli-ar-help';
    helpDlg.setAttribute('role', 'dialog');
    helpDlg.setAttribute('aria-modal', 'true');
    helpDlg.setAttribute('aria-labelledby', 'tli-ar-help-title');
    helpDlg.hidden = true;
    helpDlg.innerHTML =
      '<div class="tli-ar-help-backdrop" data-ar-help-dismiss="1"></div>' +
      '<div class="tli-ar-help-panel">' +
        '<div class="tli-ar-help-head">' +
          '<h2 class="tli-ar-help-title" id="tli-ar-help-title"></h2>' +
          '<button type="button" class="btn btn-sm btn-outline-secondary tli-ar-help-close" aria-label="' + esc(label('helpClose')) + '" title="' + esc(label('helpClose')) + '">' +
            '<i class="fa-solid fa-xmark" aria-hidden="true"></i>' +
          '</button>' +
        '</div>' +
        '<p class="tli-ar-help-body"></p>' +
      '</div>';
    document.body.appendChild(helpDlg);
    return helpDlg;
  }

  function fillHelpDialog(root) {
    var dlg = ensureHelpDialog();
    var copy = helpCopy(root);
    var titleEl = $('.tli-ar-help-title', dlg);
    var bodyEl = $('.tli-ar-help-body', dlg);
    var closeBtn = $('.tli-ar-help-close', dlg);
    if (titleEl) titleEl.textContent = copy.title;
    if (bodyEl) bodyEl.textContent = copy.body;
    if (closeBtn) {
      closeBtn.setAttribute('aria-label', label('helpClose'));
      closeBtn.title = label('helpClose');
    }
    dlg.setAttribute('data-ar-help-root', root && root.getAttribute('data-recorder-id') || '');
  }

  function openHelp(root, btn) {
    if (!root) return;
    var dlg = ensureHelpDialog();
    helpReturnBtn = btn || $('.tli-ar-help-btn', root);
    fillHelpDialog(root);
    dlg.hidden = false;
    document.body.classList.add('tli-ar-help-open');
    var closeBtn = $('.tli-ar-help-close', dlg);
    try { (closeBtn || dlg).focus(); } catch (e) { /* ignore */ }
  }

  function closeHelp() {
    var dlg = helpDlg;
    if (!dlg || dlg.hidden) return;
    dlg.hidden = true;
    document.body.classList.remove('tli-ar-help-open');
    var back = helpReturnBtn;
    helpReturnBtn = null;
    if (back && back.focus) {
      try { back.focus(); } catch (e) { /* ignore */ }
    }
  }

  function isHelpOpen() {
    return !!(helpDlg && !helpDlg.hidden);
  }

  function buildUi(root) {
    /* Icon-only row: [Play original] [Replay slot] [0.5-button gap] [Record/Stop] [Info].
       Replay uses assets/icons/person-play.svg (inlined; unique mask id per instance). */
    replayMaskSeq += 1;
    var maskId = 'tli-ar-rm-' + replayMaskSeq;
    var replayIcon = '<svg class="tli-ar-replay-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" aria-hidden="true"><defs><mask id="__MASK__"><rect width="400" height="400" fill="#fff"/><path fill="#000" d="M 186.00 136.00 A 32.00 32.00 0 0 1 233.10 107.79 L 375.10 183.79 A 32.00 32.00 0 0 1 375.10 240.21 L 233.10 316.21 A 32.00 32.00 0 0 1 186.00 288.00 Z"/></mask></defs><g mask="url(#__MASK__)" fill="currentColor"><circle cx="148" cy="137" r="67.5"/><path d="M 31.13 344 A 118 94 0 1 1 264.87 344 Q 264.87 357 251.87 357 L 44.13 357 Q 31.13 357 31.13 344 Z"/></g><path fill="currentColor" d="M 206.00 136.00 A 12.00 12.00 0 0 1 223.66 125.42 L 365.66 201.42 A 12.00 12.00 0 0 1 365.66 222.58 L 223.66 298.58 A 12.00 12.00 0 0 1 206.00 288.00 Z"/></svg>'.replace(/__MASK__/g, maskId);
    root.innerHTML =
      '<div class="tli-ar-row" role="group" aria-label="Speaking practice">' +
        '<button type="button" class="btn btn-sm btn-outline-secondary tli-ar-original" data-ar-label="playOriginal" aria-label="' + esc(label('playOriginal')) + '" title="' + esc(label('playOriginal')) + '">' +
          '<i class="fa-solid fa-play tli-ar-play-icon" aria-hidden="true"></i>' +
        '</button>' +
        '<div class="tli-ar-replay-slot">' +
          '<button type="button" class="btn btn-sm btn-outline-primary tli-ar-play" data-ar-label="playRec" disabled aria-label="' + esc(label('playRec')) + '" title="' + esc(label('playRec')) + '">' +
            replayIcon +
          '</button>' +
        '</div>' +
        '<span class="tli-ar-gap" aria-hidden="true"></span>' +
        '<button type="button" class="btn btn-sm btn-primary tli-ar-toggle" data-ar-label="record" aria-pressed="false" aria-label="' + esc(label('record')) + '" title="' + esc(label('record')) + '">' +
          '<i class="fa-solid fa-microphone tli-ar-toggle-icon" aria-hidden="true"></i>' +
        '</button>' +
        '<button type="button" class="btn btn-sm btn-outline-secondary tli-ar-help-btn" data-ar-label="help" aria-label="' + esc(label('help')) + '" title="' + esc(label('help')) + '">' +
          '<i class="fa-solid fa-circle-info tli-ar-help-icon" aria-hidden="true"></i>' +
        '</button>' +
      '</div>' +
      '<p class="tli-ar-status" role="status"></p>';
  }

  function readInlineJson(el) {
    var scripts = el.querySelectorAll ? el.querySelectorAll('script[type="application/json"]') : [];
    for (var i = 0; i < scripts.length; i++) {
      var raw = (scripts[i].textContent || '').trim();
      if (!raw) continue;
      try { return JSON.parse(raw); } catch (e) { /* try next */ }
    }
    return null;
  }

  function applyConfig(el, config) {
    var bag = bagFor(el);
    bag.config = normalizeConfig(config);
    el.setAttribute('data-tli-ar', '1');
    if (bag.config.id) el.setAttribute('data-recorder-id', bag.config.id);
    buildUi(el);
  }

  function fetchConfig(rel) {
    var url = resolveUrl(rel);
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error('recorder ' + rel + ' HTTP ' + res.status);
      return res.json();
    });
  }

  function mount(el, config) {
    if (!el || !el.getAttribute) return;
    if (config && typeof config === 'object') {
      applyConfig(el, config);
      return;
    }
    if (el.getAttribute('data-tli-ar') === '1' && bagFor(el).config) return;
    var inline = readInlineJson(el);
    if (inline) {
      applyConfig(el, inline);
      return;
    }
    var rel = el.getAttribute('data-recorder');
    if (rel) {
      fetchConfig(rel).then(function (data) {
        applyConfig(el, data);
      }).catch(function () {
        el.setAttribute('data-tli-ar', '1');
        buildUi(el);
        setStatus(el, 'Recorder config could not be loaded.');
      });
      return;
    }
    applyConfig(el, {});
  }

  function mountAll(root) {
    var scope = root || document;
    var nodes = scope.querySelectorAll ? scope.querySelectorAll('.tli-audio-recorder') : [];
    Array.prototype.forEach.call(nodes, function (el) { mount(el); });
  }

  function resetAll(root) {
    var scope = root || document;
    var nodes = scope.querySelectorAll ? scope.querySelectorAll('.tli-audio-recorder[data-tli-ar="1"]') : [];
    Array.prototype.forEach.call(nodes, function (el) { discardTake(el, true); setStatus(el, ''); });
  }

  function refreshLabels(root) {
    var scope = root || document;
    var nodes = scope.querySelectorAll ? scope.querySelectorAll('.tli-audio-recorder[data-tli-ar="1"]') : [];
    Array.prototype.forEach.call(nodes, function (el) {
      var bag = bagFor(el);
      if (bag.recording) setToggleRecording(el);
      else setToggleIdle(el);
      nameButton($('.tli-ar-original', el), 'playOriginal');
      nameButton($('.tli-ar-play', el), 'playRec');
      nameButton($('.tli-ar-help-btn', el), 'help');
    });
    if (isHelpOpen() && helpReturnBtn) {
      var openRoot = helpReturnBtn.closest ? helpReturnBtn.closest('.tli-audio-recorder') : null;
      if (openRoot) fillHelpDialog(openRoot);
    }
  }

  function onClick(ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    if (isHelpOpen()) {
      if (t.closest('.tli-ar-help-close') || t.closest('[data-ar-help-dismiss]')) {
        closeHelp();
        return;
      }
      if (t.closest('.tli-ar-help-panel')) return;
    }
    var root = t.closest('.tli-audio-recorder');
    if (!root || root.getAttribute('data-tli-ar') !== '1') return;
    if (t.closest('.tli-ar-original')) { speakOriginal(root); return; }
    if (t.closest('.tli-ar-toggle')) { toggleRecord(root); return; }
    if (t.closest('.tli-ar-play')) { playRecording(root); return; }
    if (t.closest('.tli-ar-help-btn')) {
      openHelp(root, t.closest('.tli-ar-help-btn'));
      return;
    }
  }

  function onKeydown(ev) {
    if (ev.key === 'Escape' && isHelpOpen()) {
      ev.preventDefault();
      closeHelp();
    }
  }

  global.TLIAudioRecorder = {
    mount: mount,
    mountAll: mountAll,
    resetAll: resetAll,
    refreshLabels: refreshLabels,
    normalizeConfig: normalizeConfig
  };

  document.addEventListener('click', onClick, false);
  document.addEventListener('keydown', onKeydown, false);

  /* Mount now: app.js may already have rendered quiz HTML (script order).
     Also listen for DOMContentLoaded for slow/partial parses (jsdom keeps readyState=loading). */
  mountAll(document);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { mountAll(document); });
  }
})(typeof window !== 'undefined' ? window : this);
