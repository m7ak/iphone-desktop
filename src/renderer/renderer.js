'use strict';
/* global H264Player, KeyboardState */

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const content = $('content');
const canvas = $('video');
const camera = $('camera');
const usbvideo = $('usbvideo');
const lock = $('lock');

const state = {
  orientation: 'portrait',
  settings: {},
  ux: { state: 'starting' },
  control: { backend: 'wda', state: 'no-device', text: 'checking…', ready: false },
  usbLive: false,
  active: false,
  calibrating: false,
  cameraStream: null
};

// ---------------- layout ----------------

state.design = { w: 464, h: 918 };
state.skin = 'iphone';

function applyScale() {
  const landscape = state.orientation === 'landscape';
  const k = landscape ? window.innerWidth / state.design.h : window.innerWidth / state.design.w;
  const root = document.documentElement.style;
  root.setProperty('--k', String(k));
  root.setProperty('--design-w', state.design.w + 'px');
  root.setProperty('--design-h', state.design.h + 'px');
  stage.classList.toggle('landscape', landscape);
  stage.classList.toggle('portrait', !landscape);
}
window.addEventListener('resize', applyScale);

// ---------------- phone styles ----------------
// Keys are real buttons: digits and letters type into the iPhone, the round keys
// do Home / App Switcher / Lock.
const KEYPAD_ROWS = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['*', '0', '#']];
const QWERTY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
function keyBtn(label, attrs, cls = '') {
  return `<button class="pk ${cls}" ${attrs} tabindex="-1"><span>${label}</span></button>`;
}
function navCluster() {
  return `<div class="nav">
    ${keyBtn('', 'data-action="appSwitcher" title="App Switcher"', 'soft soft-l')}
    <div class="dpad">${keyBtn('', 'data-action="home" title="Home"', 'ok')}</div>
    ${keyBtn('', 'data-action="controlCenter" title="Control Center"', 'soft soft-r')}
    ${keyBtn('&#9990;', 'data-action="appSwitcher" title="App Switcher"', 'call')}
    ${keyBtn('&#9990;', 'data-action="lock" title="Lock"', 'end')}
  </div>`;
}
function keypadGrid() {
  return '<div class="keypad">' + KEYPAD_ROWS.map(r => r.map(k => keyBtn(k, `data-type="${k}"`)).join('')).join('') + '</div>';
}
function qwertyBoard() {
  const rows = QWERTY_ROWS.map(r => '<div class="qrow">' + [...r].map(c => keyBtn(c, `data-type="${c}"`)).join('') + '</div>');
  rows[2] = rows[2].replace('<div class="qrow">', '<div class="qrow">' + keyBtn('&#8679;', 'data-shift="1" title="Shift"', 'wide')) .replace(/<\/div>$/, keyBtn('&#9003;', 'data-special="bs" title="Backspace"', 'wide') + '</div>');
  rows.push('<div class="qrow">' + keyBtn('123', 'data-type="1"', 'wide') + keyBtn('space', 'data-type=" "', 'space') + keyBtn('&#8629;', 'data-special="enter" title="Enter"', 'wide') + '</div>');
  return `<div class="qnav">${keyBtn('', 'data-action="appSwitcher"', 'call')}${keyBtn('', 'data-action="home"', 'track')}${keyBtn('', 'data-action="lock"', 'end')}</div><div class="qwerty">${rows.join('')}</div>`;
}
const SKIN_EXTRA = {
  iphone: '',
  slab: '<div class="side-key k1"></div><div class="side-key k2"></div>',
  keypad: `<div class="earpiece"></div><div class="lower">${navCluster()}${keypadGrid()}</div>`,
  flip: `<div class="earpiece"></div><div class="hinge"></div><div class="lower">${navCluster()}${keypadGrid()}</div>`,
  qwerty: `<div class="earpiece"></div><div class="lower">${qwertyBoard()}</div>`
};
let shiftOn = false;
function applySkin(skin) {
  if (skin === state.skin && $('skinExtra').dataset.ready) return;
  state.skin = skin;
  stage.dataset.skin = skin;
  $('skinExtra').innerHTML = SKIN_EXTRA[skin] || '';
  $('skinExtra').dataset.ready = '1';
}
$('skinExtra').addEventListener('mousedown', (e) => e.stopPropagation());
$('skinExtra').addEventListener('click', (e) => {
  const b = e.target.closest('.pk');
  if (!b) return;
  e.preventDefault();
  if (b.dataset.shift) { shiftOn = !shiftOn; b.classList.toggle('on', shiftOn); return; }
  if (b.dataset.action) { window.iphone.phoneKey(b.dataset.action); return; }
  if (b.dataset.special) { window.iphone.type(b.dataset.special === 'bs' ? '\b' : '\n'); return; }
  if (b.dataset.type !== undefined) {
    let t = b.dataset.type;
    if (shiftOn && t.length === 1) { t = t.toUpperCase(); shiftOn = false; $('skinExtra').querySelectorAll('[data-shift]').forEach(x => x.classList.remove('on')); }
    window.iphone.type(t);
  }
});

window.iphone.on('layout', ({ orientation, skin, design }) => {
  state.orientation = orientation;
  if (design && design.w && design.h) state.design = design;
  applySkin(skin || 'iphone');
  applyScale();
});

// ---------------- clock on the lock screen ----------------

function tick() {
  const now = new Date();
  const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
  $('lockTime').textContent = time;
  $('sbTime').textContent = time;
  $('lockDate').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}
tick();
setInterval(tick, 5000);

// ---------------- video: AirPlay ----------------

const player = new H264Player(canvas, {
  onFirstFrame: () => updateView(),
  onSize: (w, h) => window.iphone.reportOrientation(w > h ? 'landscape' : 'portrait'),
  onError: () => window.iphone.decoderError()
});

if (typeof VideoDecoder === 'undefined') {
  toast('This Electron build has no WebCodecs H.264 decoder.');
}

// Configured source: 'auto' | 'airplay' | 'usb' | capture-device id
function cfgSrc() { return state.settings.videoSource || 'auto'; }
function airplayLive() { return player.hasFrame && state.ux.state === 'connected'; }
// What is on screen right now. 'auto' prefers AirPlay (60 fps, sound) while the iPhone
// mirrors, and falls back to the USB picture when mirroring is off. While AirPlay is
// live the USB stream is stopped, so the phone spends no CPU on screenshots and
// touches are handled faster.
function effSrc() {
  const c = cfgSrc();
  if (c !== 'auto') return c;
  if (airplayLive()) return 'airplay';
  return (state.control.backend === 'wda' && state.control.ready) ? 'usb' : 'airplay';
}

window.iphone.on('video-frame', (f) => {
  const c = cfgSrc();
  if (c !== 'airplay' && c !== 'auto') return;
  const had = player.hasFrame;
  player.feed(f);
  if (!had && player.hasFrame) { applyUsbVideo(); updateView(); }
});
window.iphone.on('video-reset', () => { player.reset(); applyUsbVideo(); updateView(); });
window.iphone.on('video-activity', ({ active }) => { state.active = active; updateView(); });

// ---------------- video: capture card / virtual camera ----------------

async function listVideoDevices() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const vids = devs.filter(d => d.kind === 'videoinput').map(d => ({ deviceId: d.deviceId, label: d.label }));
    window.iphone.reportVideoDevices(vids);
  } catch (_) { /* no devices */ }
}
navigator.mediaDevices.addEventListener('devicechange', listVideoDevices);
listVideoDevices();

// USB video: WebDriverAgent's MJPEG stream, forwarded over the cable to 127.0.0.1:9100
function applyUsbVideo() {
  const want = effSrc() === 'usb' && state.control.ready;
  if (want && !usbvideo.getAttribute('src')) usbvideo.src = 'http://127.0.0.1:9100/?t=' + Date.now();
  if (!want && usbvideo.getAttribute('src')) { usbvideo.removeAttribute('src'); state.usbLive = false; }
}
usbvideo.addEventListener('error', () => {
  state.usbLive = false;
  usbvideo.removeAttribute('src');
  setTimeout(() => { applyUsbVideo(); updateView(); }, 2000);
});
let lastUsbOrient = '';
setInterval(() => {
  const live = !!(usbvideo.getAttribute('src') && usbvideo.naturalWidth);
  if (live) {
    const o = usbvideo.naturalWidth > usbvideo.naturalHeight ? 'landscape' : 'portrait';
    if (o !== lastUsbOrient) { lastUsbOrient = o; window.iphone.reportOrientation(o); }
  }
  if (live !== state.usbLive) { state.usbLive = live; updateView(); }
}, 500);

async function applyVideoSource() {
  const src = cfgSrc();
  if (state.cameraStream) { state.cameraStream.getTracks().forEach(t => t.stop()); state.cameraStream = null; }
  camera.srcObject = null;
  applyUsbVideo();
  if (src !== 'airplay' && src !== 'usb' && src !== 'auto') {
    try {
      state.cameraStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { deviceId: { exact: src }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } }
      });
      camera.srcObject = state.cameraStream;
      listVideoDevices(); // labels become available after permission
    } catch (e) {
      toast('Could not open capture device: ' + e.message);
    }
  }
  updateView();
}
camera.addEventListener('resize', () => {
  if (camera.videoWidth) window.iphone.reportOrientation(camera.videoWidth > camera.videoHeight ? 'landscape' : 'portrait');
});

// ---------------- status / view ----------------

function setDot(id, cls) { const d = $(id); d.className = 'dot ' + (cls || ''); }

function mirroringVisible() {
  const src = effSrc();
  if (src === 'usb') return state.usbLive;
  if (src !== 'airplay') return !!state.cameraStream;
  return airplayLive();
}

function updateView() {
  const src = effSrc();
  const showMirror = mirroringVisible();
  canvas.classList.toggle('hidden', !(showMirror && src === 'airplay'));
  usbvideo.classList.toggle('hidden', !(showMirror && src === 'usb'));
  camera.classList.toggle('hidden', !(showMirror && src !== 'airplay' && src !== 'usb'));
  lock.classList.toggle('hidden', showMirror);
  stage.classList.toggle('mirroring', showMirror);
  $('signal').classList.toggle('hidden', !(showMirror && src === 'airplay' && !state.active));
  content.classList.toggle('controllable', controllable());

  // AirPlay row
  const ux = state.ux;
  const name = state.settings.receiverName || ux.name || 'iPhone Desktop';
  $('receiverName').textContent = `“${name}”`;
  $('setup').classList.toggle('hidden', ux.state !== 'missing');
  $('steps').classList.toggle('hidden', ux.state === 'missing');
  const air = {
    starting: ['warn', 'starting…', 'Starting AirPlay receiver…'],
    advertising: ['ok', 'ready', 'Waiting for your iPhone…'],
    connected: ['ok', ux.client ? `connected (${ux.client})` : 'connected', 'iPhone connected — starting video…'],
    missing: ['err', 'not installed', 'AirPlay receiver missing'],
    error: ['err', 'error', ux.error || 'AirPlay receiver error'],
    stopped: ['err', 'stopped', 'AirPlay receiver stopped']
  }[ux.state] || ['warn', ux.state, ''];
  setDot('dotAir', air[0]);
  $('valAir').textContent = air[1];
  $('cardSub').textContent = air[2];
  $('valAir').title = ux.error || '';

  // control row
  const c = state.control;
  const cls = c.ready ? 'ok' : (['error', 'expired', 'missing-tool'].includes(c.state) ? 'err' : 'warn');
  setDot('dotHid', cls);
  $('valHid').textContent = c.text || c.state;
  $('valHid').title = c.detail || '';
}

window.iphone.on('settings', (s) => {
  const prevSrc = state.settings.videoSource;
  state.settings = s;
  if (s.videoSource !== prevSrc) applyVideoSource();
  updateView();
});
window.iphone.on('uxplay-state', (s) => {
  state.ux = s;
  if (s.state !== 'connected') player.reset();
  applyUsbVideo();
  updateView();
});
window.iphone.on('control-status', (s) => { state.control = s; applyUsbVideo(); updateView(); });

// ---------------- context menu, sizing ----------------

window.addEventListener('contextmenu', (e) => { e.preventDefault(); window.iphone.contextMenu(); });

window.addEventListener('wheel', (e) => {
  if (e.ctrlKey) { e.preventDefault(); window.iphone.scaleStep(e.deltaY < 0 ? 1 : -1); }
}, { passive: false });

// ---------------- mouse -> iPhone (through the BLE HID bridge) ----------------

function controllable() {
  return !!(state.control.ready && state.settings.controlEnabled && mirroringVisible());
}
function useWda() { return state.control.backend === 'wda'; }
function currentVideoEl() {
  const src = effSrc();
  return src === 'airplay' ? canvas : src === 'usb' ? usbvideo : camera;
}

// Map a client point to normalized coordinates inside the displayed video
// (object-fit: contain may letterbox it).
function normalizedPoint(clientX, clientY) {
  const r = content.getBoundingClientRect();
  const el = currentVideoEl();
  const vw = el.naturalWidth || el.videoWidth || el.width || r.width;
  const vh = el.naturalHeight || el.videoHeight || el.height || r.height;
  const s = Math.min(r.width / vw, r.height / vh);
  const dw = vw * s, dh = vh * s;
  const ox = r.left + (r.width - dw) / 2;
  const oy = r.top + (r.height - dh) / 2;
  return { x: (clientX - ox) / dw, y: (clientY - oy) / dh, w: dw, h: dh };
}

let dragging = null;

content.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (state.calibrating) {
    // calibration needs the plain content box, portrait
    const r = content.getBoundingClientRect();
    const p = normalizedPoint(e.clientX, e.clientY);
    window.iphone.calibrationClick({ x: p.x, y: p.y, rw: r.width, rh: r.height });
    return;
  }
  if (!controllable()) return;
  const p = normalizedPoint(e.clientX, e.clientY);
  if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return;
  content.setPointerCapture(e.pointerId);
  dragging = { x: e.clientX, y: e.clientY, w: p.w, h: p.h };
  window.iphone.pointer({ type: 'down', x: p.x, y: p.y, button: 0 });
  e.preventDefault();
});

content.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = (e.clientX - dragging.x) / dragging.w;
  const dy = (e.clientY - dragging.y) / dragging.h;
  dragging.x = e.clientX;
  dragging.y = e.clientY;
  if (dx || dy) {
    const p = normalizedPoint(e.clientX, e.clientY);
    window.iphone.pointer({ type: 'move', dx, dy, x: p.x, y: p.y });
  }
});

function endDrag(e) {
  if (!dragging) return;
  dragging = null;
  try { content.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  const p = normalizedPoint(e.clientX, e.clientY);
  window.iphone.pointer({ type: 'up', button: 0, x: p.x, y: p.y });
}
content.addEventListener('pointerup', endDrag);
content.addEventListener('pointercancel', endDrag);

let wheelAcc = { x: 0, y: 0, t: null };
content.addEventListener('wheel', (e) => {
  if (!controllable() || e.ctrlKey) return;
  e.preventDefault();
  wheelAcc.x += e.deltaX;
  wheelAcc.y += e.deltaY;
  const wp = normalizedPoint(e.clientX, e.clientY);
  if (!wheelAcc.t) {
    wheelAcc.t = setTimeout(() => {
      window.iphone.pointer({ type: 'wheel', dx: wheelAcc.x, dy: wheelAcc.y, x: wp.x, y: wp.y });
      wheelAcc = { x: 0, y: 0, t: null };
    }, 30);
  }
}, { passive: false });

// ---------------- keyboard -> iPhone ----------------

const kb = new KeyboardState();
function sendKeys() { window.iphone.key(kb.report()); }

function keyboardActive() { return !!(state.control.ready && state.settings.controlEnabled); }

async function pasteClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) { window.iphone.type(text); toast(`Typing ${text.length} characters…`); }
  } catch (e) { toast('Clipboard not available: ' + e.message); }
}

window.addEventListener('keydown', (e) => {
  if (!keyboardActive()) return;
  if (useWda()) {
    // WebDriverAgent types text into the focused field on the iPhone.
    const ctrl = (e.ctrlKey || e.metaKey) && !(e.ctrlKey && e.altKey); // Ctrl+Alt = AltGr on Windows
    if (ctrl && e.code === 'KeyV') { e.preventDefault(); pasteClipboard(); return; }
    if (ctrl) return;
    let t = null;
    if (e.key === 'Backspace') t = '\b';
    else if (e.key === 'Enter') t = '\n';
    else if (e.key === 'Tab') t = '\t';
    else if (e.key.length === 1) t = e.key;      // letters, digits, symbols, diacritics (ă, ș, ț…)
    if (t !== null) { e.preventDefault(); window.iphone.type(t); }
    return;
  }
  e.preventDefault();
  if (e.repeat) return;   // the iPhone auto-repeats held keys itself
  if (kb.down(e.code, state.settings.ctrlAsCommand)) sendKeys();
});
window.addEventListener('keyup', (e) => {
  if (!keyboardActive() || useWda()) return;
  e.preventDefault();
  if (kb.up(e.code, state.settings.ctrlAsCommand)) sendKeys();
});
window.addEventListener('blur', () => {
  if (kb.clear()) sendKeys();
  if (dragging) { dragging = null; window.iphone.pointer({ type: 'up', button: 0 }); }
});

window.iphone.on('request-paste', () => pasteClipboard());

// ---------------- calibration ----------------

window.iphone.on('calibration', (c) => {
  if (c.step === 'click-pointer') {
    if (state.orientation !== 'portrait') {
      toast('Hold the iPhone in portrait for calibration.');
    }
    state.calibrating = true;
    $('calib').classList.remove('hidden');
  } else {
    state.calibrating = false;
    $('calib').classList.add('hidden');
    if (c.step === 'done') toast(`Pointer calibrated (gain ${c.gainX.toFixed(2)} × ${c.gainY.toFixed(2)})`);
    else toast('Calibration failed — click directly on the pointer and try again.');
  }
});

// ---------------- screenshot ----------------

window.iphone.on('request-screenshot', async () => {
  const src = effSrc();
  let source = null;
  if (src === 'usb') { toast('For the USB source use “Take Screenshot → With iPhone frame”'); return; }
  if (src === 'airplay' && player.hasFrame) source = canvas;
  else if (src !== 'airplay' && camera.videoWidth) {
    source = document.createElement('canvas');
    source.width = camera.videoWidth;
    source.height = camera.videoHeight;
    source.getContext('2d').drawImage(camera, 0, 0);
  }
  if (!source) { toast('Nothing to capture yet'); return; }
  const blob = await new Promise(r => source.toBlob(r, 'image/png'));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  await window.iphone.saveScreenshot(bytes);
});

// ---------------- toast ----------------

let toastTimer = null;
function toast(text, action) {
  const t = $('toast');
  t.textContent = text;
  t.classList.remove('hidden');
  t.onclick = action ? () => window.iphone.openPath(action) : null;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
}
window.iphone.on('toast', ({ text, action }) => toast(action ? `${text} — click to show` : text, action));

applyScale();
updateView();
