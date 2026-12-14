'use strict';
// iPhone Desktop - Electron main process.
// Frameless, transparent, always-on-top window that draws an iPhone 14 Pro and
// shows the live AirPlay mirror (UxPlay -> RTP/H.264 -> WebCodecs) inside it,
// forwarding mouse/keyboard to the phone through an ESP32 BLE HID bridge.

const { app, BrowserWindow, ipcMain, Menu, screen, shell, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { Config } = require('./src/main/config');
const { UxPlayManager } = require('./src/main/uxplay-manager');
const { createRtpReceiver } = require('./src/main/rtp-h264');
const { HidBridge } = require('./src/main/hid-bridge');
const { WdaBridge } = require('./src/main/wda-bridge');

// Design size of the window at 100% (see styles.css: --design-w / --design-h).
// Phone styles: design size of the whole drawing (the screen inside is always 392×850).
const SKINS = {
  iphone: { name: 'iPhone 14 Pro', w: 464, h: 918 },
  slab:   { name: 'Modern Android (flat)', w: 452, h: 900 },
  keypad: { name: 'Classic keypad phone', w: 500, h: 1400 },
  flip:   { name: 'Flip phone (open)', w: 500, h: 1490 },
  qwerty: { name: 'QWERTY messenger', w: 500, h: 1270 }
};
function design() { return SKINS[config.get('skin')] || SKINS.iphone; }
const SCALES = [0.5, 0.75, 1.0];

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
let config = null;
let uxplay = null;
let rtp = null;
let hid = null;
let wda = null;
let gesturePath = null; // touch path being recorded for WebDriverAgent
let videoDevices = [];   // reported by the renderer (navigator.mediaDevices)
let lastFrameAt = 0;
let decoderNeedsKey = true;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function windowSize() {
  const D = design();
  const land = config.get('orientation') === 'landscape';
  // never taller (or, turned sideways, wider) than the screen
  let wa = screen.getPrimaryDisplay().workArea;
  if (win && !win.isDestroyed()) wa = screen.getDisplayMatching(win.getBounds()).workArea;
  const fit = land ? (wa.width * 0.95) / D.h : (wa.height * 0.95) / D.h;
  const s = Math.min(config.get('scale'), fit);
  const portrait = { w: Math.round(D.w * s), h: Math.round(D.h * s) };
  return config.get('orientation') === 'landscape' ? { w: portrait.h, h: portrait.w } : portrait;
}

function sendLayout() {
  const D = design();
  send('layout', { orientation: config.get('orientation'), scale: config.get('scale'), skin: SKINS[config.get('skin')] ? config.get('skin') : 'iphone', design: { w: D.w, h: D.h } });
}

function setSkin(id) {
  if (!SKINS[id] || config.get('skin') === id) return;
  config.set('skin', id);
  applyWindowGeometry();
}

function applyWindowGeometry(keepCenter = true) {
  if (!win) return;
  const { w, h } = windowSize();
  const b = win.getBounds();
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  win.setAspectRatio(w / h);
  let x = keepCenter ? Math.round(cx - w / 2) : b.x;
  let y = keepCenter ? Math.round(cy - h / 2) : b.y;
  // keep it on a visible display
  const wa = screen.getDisplayMatching({ x, y, width: w, height: h }).workArea;
  x = Math.min(Math.max(x, wa.x - w + 80), wa.x + wa.width - 80);
  y = Math.min(Math.max(y, wa.y), wa.y + wa.height - 80);
  win.setBounds({ x, y, width: w, height: h });
  sendLayout();
}

function createWindow() {
  const { w, h } = windowSize();
  const saved = config.get('bounds');
  const wa = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: w,
    height: h,
    x: saved ? saved.x : wa.x + wa.width - w - 40,
    y: saved ? saved.y : wa.y + Math.max(20, Math.round((wa.height - h) / 2)),
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    backgroundColor: '#00000000',
    alwaysOnTop: config.get('alwaysOnTop'),
    title: 'iPhone Desktop',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  win.setAspectRatio(w / h);
  if (config.get('alwaysOnTop')) win.setAlwaysOnTop(true, 'floating');
  win.loadFile(path.join(__dirname, 'src', 'renderer', 'index.html'));

  // Right-click on a drag region produces the Windows system menu; replace it with ours.
  win.on('system-context-menu', (e) => { e.preventDefault(); showContextMenu(); });

  const saveBounds = () => { if (win) { const b = win.getBounds(); config.set('bounds', { x: b.x, y: b.y }); } };
  win.on('moved', saveBounds);
  win.on('closed', () => { win = null; });
  win.webContents.on('did-finish-load', () => {
    sendLayout();
    send('settings', config.all());
    send('uxplay-state', { state: uxplay.state, error: uxplay.lastError, name: config.get('receiverName'), port: uxplay.port });
    sendControlStatus();
    decoderNeedsKey = true;
  });
}

// ---------------- control backend ----------------
// 'wda'  : USB cable + WebDriverAgent (default, no extra hardware)
// 'esp32': ESP32 Bluetooth HID bridge
function useWda() { return config.get('controlBackend') !== 'esp32'; }

function controlStatus() {
  if (useWda()) return wda.status();
  const h = hid.status();
  let state, text;
  if (h.available === false) { state = 'error'; text = 'serial driver missing'; }
  else if (!h.serial) { state = 'no-device'; text = 'ESP32 bridge not found'; }
  else if (!h.ble) { state = 'no-device'; text = 'pair “iPhone Desktop Input”'; }
  else if (!h.calibrated) { state = 'ready'; text = 'connected · calibrate'; }
  else { state = 'ready'; text = 'ready'; }
  return { backend: 'esp32', state, text, ready: !!h.ble, calibrated: h.calibrated };
}
function sendControlStatus() { send('control-status', controlStatus()); }

async function setBackend(b) {
  if (config.get('controlBackend') === b) return;
  config.set('controlBackend', b);
  if (b === 'esp32') { await wda.stop(); hid.start(); } else { await hid.stop(); wda.start(); }
  sendControlStatus();
  send('settings', config.all());
}

function controlMenu() {
  const backendItems = [
    { label: 'USB cable (WebDriverAgent)', type: 'radio', checked: useWda(), click: () => setBackend('wda') },
    { label: 'ESP32 Bluetooth bridge', type: 'radio', checked: !useWda(), click: () => setBackend('esp32') },
    { type: 'separator' },
    { label: 'Send mouse && keyboard to iPhone', type: 'checkbox', checked: config.get('controlEnabled'), click: (i) => { config.set('controlEnabled', i.checked); send('settings', config.all()); } }
  ];
  if (useWda()) {
    const ok = wda.status().ready;
    return [
      ...backendItems,
      { type: 'separator' },
      { label: 'Home', enabled: ok, click: () => wda.button('home') },
      { label: 'App Switcher', enabled: ok, click: () => wda.appSwitcher() },
      { label: 'Control Center', enabled: ok, click: () => wda.controlCenter() },
      { label: 'Notifications', enabled: ok, click: () => wda.notifications() },
      { label: 'Volume Up', enabled: ok, click: () => wda.button('volumeUp') },
      { label: 'Volume Down', enabled: ok, click: () => wda.button('volumeDown') },
      { label: 'Wake Screen', enabled: ok, click: () => wda.unlock() },
      { label: 'Lock Screen', enabled: ok, click: () => wda.lock() },
      { label: 'Paste Clipboard as Typing', enabled: ok, click: () => send('request-paste', {}) },
      { type: 'separator' },
      { label: 'Show WebDriverAgent.ipa (for Sideloadly)', enabled: !!wda.ipaPath(), click: () => shell.showItemInFolder(wda.ipaPath()) },
      { label: 'Restart USB Control', click: () => wda.restart() },
      { label: 'Open Control Log', click: () => shell.openPath(wda.logFile) }
    ];
  }
  const hs = hid.status();
  return [
    ...backendItems,
    { label: 'Ctrl acts as ⌘ Command', type: 'checkbox', checked: config.get('ctrlAsCommand'), click: (i) => { config.set('ctrlAsCommand', i.checked); send('settings', config.all()); } },
    { label: 'Re-home pointer before each click', type: 'checkbox', checked: config.get('rehomeEachClick'), click: (i) => config.set('rehomeEachClick', i.checked) },
    { type: 'separator' },
    { label: 'Home (mouse button 4)', enabled: hs.ble, click: () => hid.clickExtraButton(3) },
    { label: 'App Switcher (mouse button 5)', enabled: hs.ble, click: () => hid.clickExtraButton(4) },
    { label: 'Volume Up', enabled: hs.ble, click: () => hid.consumer(0xE9) },
    { label: 'Volume Down', enabled: hs.ble, click: () => hid.consumer(0xEA) },
    { label: 'Play / Pause', enabled: hs.ble, click: () => hid.consumer(0xCD) },
    { label: 'Paste Clipboard as Typing', enabled: hs.ble, click: () => send('request-paste', {}) },
    { type: 'separator' },
    { label: hs.calibrated ? 'Recalibrate Pointer…' : 'Calibrate Pointer…', enabled: hs.ble, click: () => startCalibration() },
    { label: 'Re-home Pointer', enabled: hs.ble, click: () => hid.home() },
    { label: 'Reconnect ESP32 Bridge', click: () => hid.reconnect() }
  ];
}

// ---------------- context menu ----------------

function showContextMenu() {
  if (!win) return;
  const scale = config.get('scale');
  const orient = config.get('orientation');
  const src = config.get('videoSource');
  const template = [
    { label: `Mirroring: ${describeUxState()}`, enabled: false },
    { label: `Touch control: ${controlStatus().text}`, enabled: false },
    { type: 'separator' },
    { label: 'Always on Top', type: 'checkbox', checked: config.get('alwaysOnTop'), click: (i) => { config.set('alwaysOnTop', i.checked); win.setAlwaysOnTop(i.checked, 'floating'); } },
    {
      label: 'Size',
      submenu: SCALES.map(s => ({
        label: `${Math.round(s * 100)}%`, type: 'radio', checked: Math.abs(s - scale) < 0.01,
        click: () => { config.set('scale', s); applyWindowGeometry(); }
      }))
    },
    {
      label: 'Rotate',
      submenu: [
        { label: 'Portrait', type: 'radio', checked: orient === 'portrait', click: () => setOrientation('portrait', true) },
        { label: 'Landscape', type: 'radio', checked: orient === 'landscape', click: () => setOrientation('landscape', true) },
        { type: 'separator' },
        { label: 'Auto-rotate with iPhone', type: 'checkbox', checked: config.get('autoRotate'), click: (i) => config.set('autoRotate', i.checked) }
      ]
    },
    {
      label: 'Take Screenshot',
      submenu: [
        { label: 'Screen only', click: () => send('request-screenshot', {}) },
        { label: 'With iPhone frame', click: () => screenshotFramed() }
      ]
    },
    {
      label: 'Phone Style',
      submenu: Object.entries(SKINS).map(([id, sk]) => ({
        label: sk.name, type: 'radio', checked: (SKINS[config.get('skin')] ? config.get('skin') : 'iphone') === id, click: () => setSkin(id)
      }))
    },
    {
      label: 'Video Source',
      submenu: [
        { label: 'Auto (AirPlay 60 fps when mirroring, else USB)', type: 'radio', checked: !src || src === 'auto', click: () => setVideoSource('auto') },
        { label: 'AirPlay only (Screen Mirroring, Wi-Fi, sound)', type: 'radio', checked: src === 'airplay', click: () => setVideoSource('airplay') },
        { label: 'USB cable only (no sound, up to ~30 fps)', type: 'radio', checked: src === 'usb', enabled: useWda(), click: () => setVideoSource('usb') },
        ...(videoDevices.length ? [{ type: 'separator' }] : []),
        ...videoDevices.map(d => ({
          label: d.label || `Camera ${d.deviceId.slice(0, 6)}`, type: 'radio', checked: src === d.deviceId,
          click: () => setVideoSource(d.deviceId)
        })),
        ...(videoDevices.length ? [] : [{ label: 'No capture devices / virtual cameras found', enabled: false }])
      ]
    },
    { label: 'iPhone Control', submenu: controlMenu() },
    { type: 'separator' },
    { label: 'Restart Mirroring', click: () => restartMirroring() },
    { label: 'Open UxPlay Log', click: () => shell.openPath(uxplay.logFile) },
    { label: 'Open Settings File', click: () => shell.openPath(config.file) },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ];
  Menu.buildFromTemplate(template).popup({ window: win });
}

function describeUxState() {
  switch (uxplay.state) {
    case 'advertising': return `ready as "${config.get('receiverName')}"`;
    case 'connected': return 'iPhone connected';
    case 'starting': return 'starting…';
    case 'missing': return 'UxPlay not installed';
    case 'error': return 'error (see log)';
    default: return uxplay.state;
  }
}

function setOrientation(o, manual = false) {
  if (manual) config.set('autoRotate', false);
  if (config.get('orientation') === o) return;
  config.set('orientation', o);
  applyWindowGeometry();
}

function setVideoSource(id) {
  config.set('videoSource', id);
  send('settings', config.all());
}

function startCalibration() {
  if (hid.calibrateBegin()) send('calibration', { step: 'click-pointer' });
}

async function screenshotFramed() {
  const img = await win.webContents.capturePage();
  saveScreenshot(img.toPNG());
}

function screenshotDir() {
  const dir = path.join(app.getPath('pictures'), 'iPhone Desktop');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function saveScreenshot(pngBuffer) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(screenshotDir(), `iPhone ${stamp}.png`);
  fs.writeFileSync(file, pngBuffer);
  send('toast', { text: 'Screenshot saved', action: file });
  return file;
}

async function restartMirroring() {
  decoderNeedsKey = true;
  send('video-reset', {});
  await uxplay.restart();
}

// ---------------- AirPlay video plumbing ----------------

async function startMirroring() {
  rtp = await createRtpReceiver(config.get('rtpPort'));
  let lossReported = 0;
  rtp.depacketizer.on('loss', (n) => {
    lossReported += n;
  });
  rtp.depacketizer.on('frame', (f) => {
    lastFrameAt = Date.now();
    // After a reset, decoding must start at a keyframe. Frames damaged by (rare,
    // localhost) packet loss are still decoded: iOS sends few keyframes, so waiting
    // for the next one could freeze the picture for a long time.
    if (decoderNeedsKey && !f.key) return;
    decoderNeedsKey = false;
    send('video-frame', { data: f.data, timestamp: f.timestamp, key: f.key });
  });
  setInterval(() => {
    if (lossReported) { send('video-stats', { lost: lossReported }); lossReported = 0; }
    const idle = lastFrameAt && Date.now() - lastFrameAt > 4000;
    send('video-activity', { active: !!lastFrameAt && !idle, lastFrameAt });
  }, 1000);

  uxplay.on('state', (s) => send('uxplay-state', { ...s, name: config.get('receiverName') }));
  uxplay.on('state', (s) => {
    if (s.state === 'connected') { decoderNeedsKey = true; send('video-reset', {}); }
  });
  uxplay.start(rtp.port);
}

// ---------------- IPC ----------------

function registerIpc() {
  ipcMain.on('context-menu', () => showContextMenu());
  ipcMain.on('video-devices', (_e, list) => { videoDevices = Array.isArray(list) ? list.slice(0, 20) : []; });
  ipcMain.on('video-orientation', (_e, o) => {
    if (wda && (o === 'portrait' || o === 'landscape')) wda.setVideoOrientation(o);
    if (config.get('autoRotate') && (o === 'portrait' || o === 'landscape')) setOrientation(o);
  });
  ipcMain.on('decoder-error', () => { decoderNeedsKey = true; });
  ipcMain.handle('save-screenshot', (_e, png) => saveScreenshot(Buffer.from(png)));
  ipcMain.on('open-path', (_e, p) => { if (typeof p === 'string' && p.startsWith(screenshotDir())) shell.showItemInFolder(p); });
  ipcMain.on('set-scale-step', (_e, dir) => {
    const i = SCALES.findIndex(s => Math.abs(s - config.get('scale')) < 0.01);
    const n = Math.min(Math.max((i < 0 ? 1 : i) + (dir > 0 ? 1 : -1), 0), SCALES.length - 1);
    config.set('scale', SCALES[n]);
    applyWindowGeometry();
  });
  ipcMain.on('restart-mirroring', () => restartMirroring());
  // keys drawn on the keypad / QWERTY / flip phone styles
  ipcMain.on('phone-key', (_e, a) => {
    if (!wda || !useWda() || !config.get('controlEnabled')) return;
    const map = {
      home: () => wda.button('home'), lock: () => wda.lock(), appSwitcher: () => wda.appSwitcher(),
      controlCenter: () => wda.controlCenter(), notifications: () => wda.notifications(),
      volumeUp: () => wda.button('volumeUp'), volumeDown: () => wda.button('volumeDown')
    };
    if (map[a]) map[a]();
  });
  ipcMain.on('quit', () => app.quit());

  // input from the renderer (normalized coordinates in the current orientation)
  ipcMain.on('hid-pointer', (_e, ev) => {
    if (!ev || typeof ev !== 'object') return;
    if (useWda()) {
      const now = Date.now();
      if (ev.type === 'down') gesturePath = { t0: now, pts: [{ x: +ev.x, y: +ev.y, t: 0 }] };
      else if (ev.type === 'move' && gesturePath && Number.isFinite(+ev.x)) gesturePath.pts.push({ x: +ev.x, y: +ev.y, t: now - gesturePath.t0 });
      else if (ev.type === 'up' && gesturePath) {
        if (Number.isFinite(+ev.x)) gesturePath.pts.push({ x: +ev.x, y: +ev.y, t: now - gesturePath.t0 });
        wda.gesture(gesturePath.pts);
        gesturePath = null;
      } else if (ev.type === 'wheel' && Number.isFinite(+ev.x)) wda.scroll(+ev.x, +ev.y, +ev.dy);
      return;
    }
    const o = config.get('orientation');
    if (ev.type === 'down') hid.pointerDown(+ev.x, +ev.y, ev.button | 0, o);
    else if (ev.type === 'move') hid.pointerDrag(+ev.dx, +ev.dy, o);
    else if (ev.type === 'up') hid.pointerUp(ev.button | 0);
    else if (ev.type === 'wheel') hid.wheel(+ev.dy, +ev.dx);
  });
  ipcMain.on('hid-key', (_e, ev) => { if (ev) hid.key(ev.modifiers | 0, Array.isArray(ev.keys) ? ev.keys : []); });
  ipcMain.on('hid-type', (_e, text) => {
    if (typeof text !== 'string') return;
    if (useWda()) { wda.type(text.replace(/\r\n?/g, '\n')); return; }
    // printable ASCII only (firmware uses a US layout table); send in chunks
    if (!hid.status().ble) return;
    const lines = text.replace(/\r\n?/g, '\n').replace(/[^\x20-\x7e\n\t]/g, '').split('\n');
    lines.forEach((ln, idx) => {
      for (let i = 0; i < ln.length; i += 200) hid.send('T ' + ln.slice(i, i + 200));
      if (idx < lines.length - 1) { hid.key(0, [0x28]); hid.key(0, []); } // Enter between lines
    });
  });
  ipcMain.on('calibration-click', (_e, p) => {
    const r = hid.calibrateFinish(+p.x, +p.y);
    send('calibration', r ? { step: 'done', ...r } : { step: 'failed' });
  });
}

// ---------------- app lifecycle ----------------

app.whenReady().then(async () => {
  config = new Config(app.getPath('userData'));
  uxplay = new UxPlayManager({
    config,
    appRoot: __dirname,
    resourcesPath: process.resourcesPath,
    userData: app.getPath('userData'),
    isPackaged: app.isPackaged
  });
  hid = new HidBridge(config);
  hid.on('status', () => sendControlStatus());
  wda = new WdaBridge({ config, appRoot: __dirname, resourcesPath: process.resourcesPath, userData: app.getPath('userData'), isPackaged: app.isPackaged });
  wda.on('status', () => sendControlStatus());

  // Camera (alternative capture source) and clipboard (paste-as-typing) only.
  const ALLOWED_PERMISSIONS = ['media', 'clipboard-read', 'clipboard-sanitized-write'];
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.includes(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.includes(permission));

  registerIpc();
  createWindow();
  try {
    await startMirroring();
  } catch (e) {
    dialog.showErrorBox('iPhone Desktop', `Could not open the local video port: ${e.message}`);
  }
  if (useWda()) wda.start(); else hid.start();
});

app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
app.on('window-all-closed', () => app.quit());

let quitting = false;
app.on('before-quit', async (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  try { await Promise.all([uxplay && uxplay.stop(), hid && hid.stop(), wda && wda.stop()]); } catch (_) { /* ignore */ }
  if (rtp) try { rtp.socket.close(); } catch (_) { /* ignore */ }
  app.exit(0);
});
