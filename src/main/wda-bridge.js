'use strict';
// Control the iPhone over the USB cable, without extra hardware:
//   go-ios (open-source, bundled as ios.exe) talks to the phone through Apple's
//   USB service (installed with iTunes), opens the iOS 17+ developer tunnel in
//   user space (no admin rights), mounts the developer disk image, and launches
//   WebDriverAgent (Appium's open-source UI-automation runner, sideloaded once
//   with a free Apple ID). WebDriverAgent then performs real touches at exact
//   coordinates: taps, swipes, long presses, typing, Home and volume buttons.
//
// Everything is supervised here: the module walks a small state machine, shows
// what is missing (cable, "Trust", Developer Mode, the app, the 7-day expiry)
// and restarts the pieces when they fail.

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const WDA_PORT = 8100;
const MJPEG_PORT = 9100;
const TUNNEL_INFO = 'http://127.0.0.1:28100';

// state -> short status text (the renderer shows it under "Touch control")
const STATES = {
  'missing-tool': 'go-ios missing',
  'no-device': 'connect the iPhone with a cable',
  'not-trusted': 'unlock iPhone and tap Trust',
  'devmode-off': 'turn on Developer Mode',
  'preparing': 'preparing developer tools…',
  'no-wda': 'install WebDriverAgent (Sideloadly)',
  'untrusted-app': 'trust your Apple ID in Settings',
  'expired': 'WebDriverAgent expired – reinstall',
  'starting': 'starting…',
  'ready': 'ready',
  'error': 'error – retrying'
};

function run(exe, args, timeoutMs = 30000) {
  return new Promise((resolve) => {
    execFile(exe, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: stdout || '', stderr: stderr || '', killed: !!(err && err.killed) });
    });
  });
}

function lastJson(text, key) {
  const lines = text.split(/\r?\n/).reverse();
  for (const l of lines) {
    const s = l.trim();
    if (!s.startsWith('{')) continue;
    try { const o = JSON.parse(s); if (!key || key in o) return o; } catch (_) { /* next */ }
  }
  return null;
}

// Pull human-readable messages out of go-ios' JSON log lines.
function errorText(r) {
  const out = [];
  for (const l of (r.stderr + '\n' + r.stdout).split(/\r?\n/)) {
    try {
      const o = JSON.parse(l);
      if (o.level && /error|warn|fatal/i.test(o.level)) out.push([o.msg, o.err, o.error].filter(Boolean).join(': '));
    } catch (_) { if (l.trim()) out.push(l.trim()); }
  }
  return out.join(' | ').slice(0, 600);
}

class WdaBridge extends EventEmitter {
  constructor({ config, appRoot, resourcesPath, userData, isPackaged }) {
    super();
    this.config = config;
    this.appRoot = appRoot;
    this.resourcesPath = resourcesPath;
    this.userData = userData;
    this.isPackaged = isPackaged;
    this.state = 'no-device';
    this.detail = '';
    this.udid = '';
    this.bundleId = '';
    this.sessionId = '';
    this.size = { width: 393, height: 852 };     // in the current interface orientation
    this.portrait = { width: 393, height: 852 }; // screen size in points, portrait
    this.videoLandscape = false;                 // what the picture currently shows
    this.orientation = 1;                        // UIInterfaceOrientation for touches
    this.fast = null;                            // patched WebDriverAgent with /fast/touch? (null = unknown)
    this.tunnel = null;
    this.runner = null;
    this.forwarder = null;
    this.timer = null;
    this.busy = false;
    this.stopped = true;
    this.imageMounted = false;
    this.revealed = false;
    this.queue = Promise.resolve();
    this.pending = 0;
    this.typeBuf = '';
    this.typeTimer = null;
    this.runnerLog = [];
    this.logFile = path.join(userData, 'wda.log');
  }

  // ---------------- tool locations ----------------

  goIos() {
    const list = [];
    if (this.config.get('goIosPath')) list.push(this.config.get('goIosPath'));
    if (this.isPackaged) list.push(path.join(this.resourcesPath, 'go-ios', 'ios.exe'));
    list.push(path.join(this.appRoot, 'vendor', 'go-ios', process.platform === 'win32' ? 'ios.exe' : 'ios'));
    return list.find(p => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } }) || null;
  }

  ipaPath() {
    const list = [];
    if (this.isPackaged) list.push(path.join(this.resourcesPath, 'wda', 'WebDriverAgent.ipa'));
    list.push(path.join(this.appRoot, 'vendor', 'wda', 'WebDriverAgent.ipa'));
    return list.find(p => fs.existsSync(p)) || null;
  }

  log(line) {
    try { fs.appendFileSync(this.logFile, `[${new Date().toISOString()}] ${line}\n`); } catch (_) { /* ignore */ }
  }

  status() {
    return { backend: 'wda', state: this.state, text: STATES[this.state] || this.state, detail: this.detail, ready: this.state === 'ready', size: this.size, ipa: this.ipaPath() };
  }

  setState(state, detail = '') {
    if (state === this.state && detail === this.detail) return;
    this.state = state;
    this.detail = detail;
    this.log(`state ${state}${detail ? ' – ' + detail : ''}`);
    this.emit('status', this.status());
  }

  // ---------------- lifecycle ----------------

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.tick();
  }

  schedule(ms) {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => this.tick(), ms);
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const p of [this.runner, this.forwarder, this.tunnel]) this.killProc(p);
    this.runner = this.forwarder = this.tunnel = null;
    this.sessionId = '';
  }

  async restart() {
    await this.stop();
    this.imageMounted = false;
    this.setState('starting');
    this.start();
  }

  killProc(p) {
    if (!p || p.exitCode !== null) return;
    if (process.platform === 'win32') {
      try { require('child_process').execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }); } catch (_) { /* gone */ }
    } else {
      try { p.kill('SIGTERM'); } catch (_) { /* gone */ }
    }
  }

  // One step of the state machine; re-schedules itself.
  async tick() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      await this.step();
    } catch (e) {
      this.setState('error', e.message);
      this.schedule(5000);
    } finally {
      this.busy = false;
    }
  }

  async step() {
    const ios = this.goIos();
    if (!ios) { this.setState('missing-tool', 'ios.exe not found'); return this.schedule(10000); }

    // 1. device on USB?
    const list = await run(ios, ['list']);
    const devices = (lastJson(list.stdout, 'deviceList') || {}).deviceList || [];
    if (!devices.length) {
      if (this.udid) this.resetDevice();
      this.setState('no-device', list.code ? errorText(list) : '');
      return this.schedule(3000);
    }
    if (this.udid && !devices.includes(this.udid)) this.resetDevice();
    this.udid = devices[0];
    const U = ['--udid=' + this.udid];

    // Healthy and running: just check WebDriverAgent still answers.
    if (this.state === 'ready' && this.runner && this.runner.exitCode === null) {
      // /status is answered without touching the accessibility service, so it never
      // delays a tap (the old window-size check could hold the phone up for seconds).
      const ok = this.pending > 0 || await this.wda('GET', '/status', null, 4000).then(() => true, () => false);
      if (!ok) { this.log('health check failed; restarting runner'); this.killProc(this.runner); this.runner = null; this.sessionId = ''; }
      return this.schedule(ok ? 5000 : 1000);
    }

    // 2. paired + Developer Mode
    const dm = await run(ios, ['devmode', 'get', ...U]);
    const dmJson = lastJson(dm.stdout, 'DeveloperModeEnabled');
    if (!dmJson) {
      const t = errorText(dm);
      if (/pair|trust|lockdown|password|InvalidHostID|PasswordProtected|UserDeniedPairing/i.test(t)) this.setState('not-trusted', t);
      else this.setState('not-trusted', t || 'could not talk to the iPhone');
      return this.schedule(3000);
    }
    if (!dmJson.DeveloperModeEnabled) {
      if (!this.revealed) { await run(ios, ['devmode', 'reveal', ...U]); this.revealed = true; }
      this.setState('devmode-off');
      return this.schedule(4000);
    }

    // 3. tunnel (iOS 17+; harmless on older) - user space, no admin rights needed
    if (!this.tunnel || this.tunnel.exitCode !== null) {
      this.setState('preparing', 'opening USB developer tunnel');
      const recDir = path.join(this.userData, 'go-ios');
      fs.mkdirSync(recDir, { recursive: true });
      this.tunnel = this.spawnLogged(ios, ['tunnel', 'start', '--userspace', '--pair-record-path=' + recDir], 'tunnel');
      await this.waitHttp(TUNNEL_INFO + '/ready', 20000);
    }

    // 4. developer disk image (downloaded once, then cached)
    if (!this.imageMounted) {
      this.setState('preparing', 'mounting developer disk image (first time downloads ~20 MB)');
      const img = await run(ios, ['image', 'auto', '--basedir=' + path.join(this.userData, 'devimages'), ...U], 180000);
      if (img.code !== 0 && !/already mounted|AlreadyMounted/i.test(img.stdout + img.stderr)) {
        this.setState('error', 'developer image: ' + errorText(img));
        return this.schedule(8000);
      }
      this.imageMounted = true;
    }

    // 5. WebDriverAgent installed?
    if (!this.bundleId) {
      const apps = await run(ios, ['apps', '--list', ...U]);
      const configured = this.config.get('wdaBundleId');
      const ids = apps.stdout.split(/\r?\n/).map(l => l.trim().split(/\s+/)[0]).filter(Boolean);
      this.bundleId = (configured && ids.includes(configured)) ? configured
        : (ids.find(id => /xctrunner$/i.test(id)) || ids.find(id => /WebDriverAgent/i.test(id)) || '');
      if (!this.bundleId) { this.setState('no-wda'); return this.schedule(5000); }
      this.log('WebDriverAgent bundle id: ' + this.bundleId);
    }

    // 6. launch the runner and forward its port
    if (!this.runner || this.runner.exitCode !== null) {
      this.setState('starting', 'launching WebDriverAgent');
      this.runnerLog = [];
      this.runner = this.spawnLogged(ios, ['ui', 'run', 'wda', '--bundleid=' + this.bundleId, '--host-port=' + WDA_PORT, ...U], 'runner',
        (line) => { this.runnerLog.push(line); if (this.runnerLog.length > 60) this.runnerLog.shift(); });
      const up = await this.waitHttp(`http://127.0.0.1:${WDA_PORT}/status`, 60000, () => this.runner && this.runner.exitCode !== null);
      if (!up) {
        const t = this.runnerLog.join(' ');
        this.killProc(this.runner);
        this.runner = null;
        if (/expired|profile.*(invalid|expired)|0xe8008018|0xe8008015/i.test(t)) this.setState('expired', t.slice(-300));
        else if (/not.*trusted|untrusted|0xe800801c|Unable to launch.*(trust|verify)|invalid code signature|could not be verified/i.test(t)) this.setState('untrusted-app', t.slice(-300));
        else this.setState('error', 'WebDriverAgent did not start: ' + t.slice(-300));
        this.bundleId = ''; // re-detect (it may have been reinstalled under another id)
        return this.schedule(6000);
      }
    }

    // 7. session + snappy settings
    if (!(await this.ensureSession())) { this.setState('error', 'could not create a WebDriverAgent session'); return this.schedule(3000); }
    if (!this.forwarder || this.forwarder.exitCode !== null) {
      this.forwarder = this.spawnLogged(ios, ['forward', String(MJPEG_PORT), String(MJPEG_PORT), ...U], 'mjpeg');
    }
    this.setState('ready');
    this.schedule(5000);
  }

  resetDevice() {
    for (const p of [this.runner, this.forwarder]) this.killProc(p);
    this.runner = this.forwarder = null;
    this.udid = '';
    this.bundleId = '';
    this.sessionId = '';
    this.imageMounted = false;
    this.revealed = false;
    this.fast = null;
  }

  spawnLogged(exe, args, name, onLine) {
    this.log(`> ${name}: ${path.basename(exe)} ${args.join(' ')}`);
    const p = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const handle = (buf) => buf.toString('utf8').split(/\r?\n/).filter(Boolean).forEach(l => {
      this.log(`[${name}] ${l}`);
      if (onLine) onLine(l);
    });
    p.stdout.on('data', handle);
    p.stderr.on('data', handle);
    p.on('error', (e) => this.log(`[${name}] spawn error ${e.message}`));
    p.on('exit', (c) => this.log(`[${name}] exited ${c}`));
    return p;
  }

  async waitHttp(url, timeoutMs, abort) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (abort && abort()) return false;
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
        if (r.ok) return true;
      } catch (_) { /* not yet */ }
      await new Promise(r => setTimeout(r, 700));
    }
    return false;
  }

  // ---------------- WebDriverAgent HTTP API ----------------

  async wda(method, p, body, timeoutMs = 15000) {
    const r = await fetch(`http://127.0.0.1:${WDA_PORT}${p}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs)
    });
    let json = null;
    try { json = await r.json(); } catch (_) { /* empty body */ }
    if (!r.ok) {
      const msg = json && json.value && (json.value.message || json.value.error);
      const err = new Error(msg || `HTTP ${r.status}`);
      err.status = r.status;
      err.invalidSession = /invalid session|session.*(not|does not) exist/i.test(String(msg)) || r.status === 404;
      throw err;
    }
    return json ? json.value : null;
  }

  async ensureSession() {
    if (this.sessionId) {
      try { await this.wda('GET', `/session/${this.sessionId}/window/size`, null, 5000); return true; } catch (_) { this.sessionId = ''; }
    }
    try {
      // No quiescence/idle waits and compact replies: each touch returns as soon as it is performed.
      const caps = { shouldWaitForQuiescence: false, shouldUseTestManagerForVisibilityDetection: false, shouldUseCompactResponses: true };
      const v = await this.wda('POST', '/session', { capabilities: { alwaysMatch: caps, firstMatch: [{}] } }, 30000);
      this.sessionId = (v && v.sessionId) || '';
      if (!this.sessionId) return false;
      // Do not wait for the app to become idle before each action: much lower latency.
      await this.wda('POST', `/session/${this.sessionId}/appium/settings`, {
        settings: {
          waitForIdleTimeout: 0, animationCoolOffTimeout: 0, useFirstMatch: true,
          // USB picture: half-size JPEGs keep the phone's screenshot loop cheap, so touches stay fast.
          mjpegServerFramerate: 30, mjpegScalingFactor: 50, mjpegServerScreenshotQuality: 50
        }
      }).catch(() => {});
      await this.refreshSize();
      return true;
    } catch (e) {
      this.log('session error: ' + e.message);
      return false;
    }
  }

  async refreshSize() {
    try {
      const v = await this.wda('GET', `/session/${this.sessionId}/window/size`, null, 5000);
      if (v && v.width && v.height) {
        const changed = v.width !== this.size.width || v.height !== this.size.height;
        this.size = { width: v.width, height: v.height };
        this.portrait = { width: Math.min(v.width, v.height), height: Math.max(v.width, v.height) };
        if (changed) this.emit('status', this.status());
      }
      return true;
    } catch (e) {
      if (e.invalidSession) { this.sessionId = ''; return this.ensureSession(); }
      return false;
    }
  }

  // Serialize commands so gestures are replayed in order; drop backlog beyond a few.
  // Typed text still waiting in the batch buffer goes first, so order is preserved.
  enqueue(fn, isTyping = false, label = 'command') {
    if (this.state !== 'ready') return;
    if (!isTyping) this.flushTyping();
    if (this.pending > 4) { this.log(`dropped ${label}: ${this.pending} commands still pending`); return; }
    this.pending++;
    const queuedAt = Date.now();
    this.queue = this.queue.then(async () => {
      const t0 = Date.now();
      try {
        await fn();
        // Timing in the log shows where any delay comes from (queue wait vs. the phone).
        this.log(`${label}: waited ${t0 - queuedAt} ms, phone took ${Date.now() - t0} ms`);
      } catch (e) {
        this.log('command failed: ' + e.message);
        if (e.invalidSession) { this.sessionId = ''; await this.ensureSession(); }
      } finally { this.pending--; }
    });
  }

  // The picture switched between portrait and landscape: learn the exact interface
  // orientation once (a slow lookup), instead of on every touch.
  setVideoOrientation(o) {
    const land = o === 'landscape';
    if (land === this.videoLandscape) return;
    this.videoLandscape = land;
    this.orientation = land ? (this.orientation >= 3 ? this.orientation : 4) : 1;
    if (this.state === 'ready' && this.fast === false) this.refreshSize(); // stock build maps points with the window size
    if (land && this.state === 'ready' && this.fast !== false) {
      this.wda('GET', '/fast/orientation', null, 8000).then((v) => {
        if (v && v.interfaceOrientation >= 1 && v.interfaceOrientation <= 4 && this.videoLandscape) {
          this.orientation = v.interfaceOrientation;
          this.log(`interface orientation ${this.orientation}`);
        }
      }, (e) => this.log('orientation lookup failed: ' + e.message));
    }
  }

  // points: [{x, y, t}] normalized 0..1 in the current orientation, t in ms since press.
  gesture(points) {
    if (!points || !points.length) return;
    this.enqueue(async () => {
      // keep samples at least 16 ms apart, at most 60 of them, always the last one
      const pts = [points[0]];
      for (const p of points.slice(1)) if (p.t - pts[pts.length - 1].t >= 16) pts.push(p);
      const last = points[points.length - 1];
      if (pts[pts.length - 1] !== last) pts.push(last);
      while (pts.length > 60) pts.splice(1, 1);
      // A click that did not move is replayed as a crisp 40 ms tap (a long press stays long),
      // so the phone does not wait as long as the mouse button was held.
      const still = pts.every(p => Math.abs(p.x - pts[0].x) < 0.008 && Math.abs(p.y - pts[0].y) < 0.008);
      if (still && last.t < 350) pts.splice(0, pts.length, pts[0], { x: pts[0].x, y: pts[0].y, t: 40 });
      if (this.fast !== false && await this.fastTouch(pts)) return;
      await this.w3cTouch(pts, last);
    }, false, points.length > 2 ? 'swipe' : 'tap');
  }

  // Patched WebDriverAgent: one request, no accessibility lookups.
  async fastTouch(pts) {
    const land = this.videoLandscape;
    const W = land ? this.portrait.height : this.portrait.width;
    const H = land ? this.portrait.width : this.portrait.height;
    const P = (p) => ({ x: Math.round(Math.min(Math.max(p.x, 0), 0.999) * W * 10) / 10, y: Math.round(Math.min(Math.max(p.y, 0), 0.999) * H * 10) / 10 });
    const out = pts.map(p => ({ ...P(p), t: Math.max(0, Math.round(p.t)) }));
    if (out.length === 1) out.push({ ...out[0], t: 50 });               // a tap needs a short hold
    else if (out[out.length - 1].t < 30) out[out.length - 1].t = 30;
    try {
      await this.wda('POST', '/fast/touch', { points: out, orientation: land ? this.orientation : 1 }, 10000);
      if (this.fast !== true) { this.fast = true; this.log('fast touch available'); }
      return true;
    } catch (e) {
      if (e.status === 404 || /unhandled endpoint|unknown command/i.test(e.message)) {
        this.fast = false;
        this.log('this WebDriverAgent has no /fast/touch (stock build): using the slower W3C actions. Reinstall WebDriverAgent.ipa from this app version for instant touches.');
        return false;
      }
      throw e;
    }
  }

  // Stock WebDriverAgent: W3C actions (it looks up the front app and resolves every point).
  async w3cTouch(pts, last) {
    const W = this.size.width, H = this.size.height;
    const P = (p) => ({ x: Math.round(Math.min(Math.max(p.x, 0), 0.999) * W * 10) / 10, y: Math.round(Math.min(Math.max(p.y, 0), 0.999) * H * 10) / 10 });
    const actions = [{ type: 'pointerMove', duration: 0, ...P(pts[0]) }, { type: 'pointerDown', button: 0 }];
    for (let i = 1; i < pts.length; i++) {
      actions.push({ type: 'pointerMove', duration: Math.max(1, Math.round(pts[i].t - pts[i - 1].t)), ...P(pts[i]) });
    }
    if (pts.length === 1 || actions.length === 2) actions.push({ type: 'pause', duration: Math.max(40, Math.round(last.t)) });
    actions.push({ type: 'pointerUp', button: 0 });
    await this.wda('POST', `/session/${this.sessionId}/actions`, {
      actions: [{ type: 'pointer', id: 'finger1', parameters: { pointerType: 'touch' }, actions }]
    });
  }

  // Mouse wheel -> short swipe at the pointer position.
  scroll(x, y, dy) {
    const dist = Math.max(-0.45, Math.min(0.45, -dy / 1200));
    if (Math.abs(dist) < 0.01) return;
    const y2 = Math.min(Math.max(y + dist, 0.02), 0.98);
    this.gesture([{ x, y, t: 0 }, { x, y: (y + y2) / 2, t: 60 }, { x, y: y2, t: 120 }]);
  }

  // Text is batched so fast typing becomes a few requests. "\b" = backspace, "\n" = return.
  type(text) {
    if (this.state !== 'ready' || !text) return;
    this.typeBuf += text;
    if (!this.typeTimer) this.typeTimer = setTimeout(() => this.flushTyping(), 40);
  }

  flushTyping() {
    clearTimeout(this.typeTimer);
    this.typeTimer = null;
    const t = this.typeBuf;
    this.typeBuf = '';
    if (t) this.enqueue(() => this.wda('POST', `/session/${this.sessionId}/wda/keys`, { value: Array.from(t), frequency: 60 }), true, 'type');
  }

  button(name) { // home | volumeUp | volumeDown
    if (name === 'home') return this.enqueue(() => this.wda('POST', '/wda/homescreen'));
    this.enqueue(() => this.wda('POST', `/session/${this.sessionId}/wda/pressButton`, { name }));
  }

  lock() { this.enqueue(() => this.wda('POST', `/session/${this.sessionId}/wda/lock`)); }
  unlock() { this.enqueue(() => this.wda('POST', `/session/${this.sessionId}/wda/unlock`)); }

  // System gestures built from real touches.
  appSwitcher() { this.gesture([{ x: 0.5, y: 0.995, t: 0 }, { x: 0.5, y: 0.85, t: 120 }, { x: 0.5, y: 0.65, t: 300 }, { x: 0.5, y: 0.64, t: 900 }]); }
  controlCenter() { this.gesture([{ x: 0.92, y: 0.003, t: 0 }, { x: 0.92, y: 0.2, t: 120 }, { x: 0.92, y: 0.45, t: 250 }]); }
  notifications() { this.gesture([{ x: 0.3, y: 0.003, t: 0 }, { x: 0.3, y: 0.2, t: 120 }, { x: 0.3, y: 0.55, t: 260 }]); }

  mjpegUrl() { return `http://127.0.0.1:${MJPEG_PORT}`; }
}

module.exports = { WdaBridge, STATES };
