'use strict';
// Locates, spawns, supervises and restarts the UxPlay AirPlay receiver.
//
// UxPlay advertises "<receiverName>" over mDNS (built-in mDNS on UxPlay >= 1.74,
// Apple Bonjour on older builds), accepts the iPhone's screen-mirroring session,
// decrypts it, and - because of `-vrtp` - forwards the H.264 video as RTP to
// 127.0.0.1:<port> instead of opening its own window. Audio is played by UxPlay
// itself through the configured GStreamer audio sink (WASAPI by default).

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const MAX_LOG_LINES = 500;

class UxPlayManager extends EventEmitter {
  constructor({ config, appRoot, resourcesPath, userData, isPackaged }) {
    super();
    this.config = config;
    this.appRoot = appRoot;
    this.resourcesPath = resourcesPath;
    this.userData = userData;
    this.isPackaged = isPackaged;
    this.proc = null;
    this.port = null;
    this.state = 'stopped'; // stopped | starting | advertising | connected | error | missing
    this.lastError = '';
    this.logLines = [];
    this.restartTimes = [];
    this.stopping = false;
    this.logFile = path.join(userData, 'uxplay.log');
  }

  // Candidate executables, most specific first.
  candidates() {
    const list = [];
    const configured = this.config.get('uxplayPath');
    if (configured) list.push(configured);
    if (this.isPackaged) list.push(path.join(this.resourcesPath, 'uxplay', 'uxplay.exe'));
    list.push(path.join(this.appRoot, 'vendor', 'uxplay', 'uxplay.exe'));
    list.push('C:\\msys64\\ucrt64\\bin\\uxplay.exe');
    list.push('C:\\msys64\\mingw64\\bin\\uxplay.exe');
    list.push('C:\\msys64\\clangarm64\\bin\\uxplay.exe');
    if (process.platform !== 'win32') list.push('/usr/local/bin/uxplay', '/usr/bin/uxplay');
    return list;
  }

  findExecutable() {
    for (const c of this.candidates()) {
      try { if (fs.statSync(c).isFile()) return c; } catch (_) { /* next */ }
    }
    // Last resort: on PATH
    try {
      const cmd = process.platform === 'win32' ? 'where' : 'which';
      const out = execFileSync(cmd, ['uxplay'], { encoding: 'utf8', windowsHide: true });
      const first = out.split(/\r?\n/).find(Boolean);
      if (first) return first.trim();
    } catch (_) { /* not found */ }
    return null;
  }

  // Environment for the child: a bundled UxPlay (vendor/uxplay, produced by
  // scripts/bundle-uxplay.sh) carries its own GStreamer plugins; an MSYS2
  // install needs its bin directory on PATH so the DLLs resolve.
  buildEnv(exe) {
    const dir = path.dirname(exe);
    const env = { ...process.env };
    const sep = process.platform === 'win32' ? ';' : ':';
    env.PATH = dir + sep + (env.PATH || env.Path || '');
    if (process.platform === 'win32') env.Path = env.PATH;
    const bundledPlugins = path.join(dir, 'lib', 'gstreamer-1.0');
    if (fs.existsSync(bundledPlugins)) {
      env.GST_PLUGIN_PATH = bundledPlugins;
      env.GST_PLUGIN_SYSTEM_PATH = bundledPlugins;
      const scanner = path.join(dir, 'libexec', 'gstreamer-1.0', 'gst-plugin-scanner.exe');
      if (fs.existsSync(scanner)) env.GST_PLUGIN_SCANNER = scanner;
      env.GST_REGISTRY = path.join(this.userData, 'gst-registry.bin');
    }
    return env;
  }

  buildArgs(port) {
    const c = this.config;
    // Empty startup file so a stray ~/.uxplayrc cannot change our pipeline.
    const rc = path.join(this.userData, 'uxplayrc');
    try { fs.writeFileSync(rc, '# managed by iPhone Desktop\n'); } catch (_) { /* ignore */ }

    const args = [
      '-rc', rc,
      '-n', c.get('receiverName') || 'iPhone Desktop',
      '-nh',                                   // don't append "@hostname"
      // Forward decrypted H.264 as RTP to our local receiver instead of rendering it.
      // config-interval=-1: repeat SPS/PPS before every IDR so the decoder can (re)start anytime.
      '-vrtp', `config-interval=-1 pt=96 mtu=1400 ! udpsink host=127.0.0.1 port=${port} sync=false async=false`,
      '-fps', String(c.get('maxFps') || 60),
      '-nohold',                               // a new connection replaces the old one
      '-d', '1'                                // debug log without packet dumps: needed to see TEARDOWN
    ];
    const sink = c.get('audioSink');
    if (sink) args.push('-as', sink);
    const res = c.get('resolution');
    if (res && /^\d+x\d+$/.test(res)) args.push('-s', res);
    const extra = c.get('extraUxplayArgs');
    if (Array.isArray(extra)) args.push(...extra.map(String));
    return args;
  }

  setState(state, detail = {}) {
    this.state = state;
    this.emit('state', { state, port: this.port, error: this.lastError, ...detail });
  }

  log(line) {
    this.logLines.push(line);
    if (this.logLines.length > MAX_LOG_LINES) this.logLines.shift();
    try { fs.appendFileSync(this.logFile, line + '\n'); } catch (_) { /* ignore */ }
    this.emit('log', line);
    this.parseLine(line);
  }

  parseLine(line) {
    // Lines below are printed by UxPlay (uxplay.cpp) at default verbosity.
    let m;
    if ((m = line.match(/connection request from (.+?) \((.+?)\)/))) {
      this.setState('connected', { client: m[1], model: m[2] });
    } else if (/lost connection with client/.test(line)) {
      this.setState('advertising', { lost: true });
    } else if (/TEARDOWN request,\s*96=\d+,\s*110=1/.test(line) || /TEARDOWN request,\s*96=0,\s*110=0/.test(line)) {
      // iPhone stopped Screen Mirroring (110=1), or the whole session ended.
      if (this.state === 'connected') this.setState('advertising', { stopped: true });
    } else if (/no such element|could not link|erroneous pipeline|failed to create/i.test(line)) {
      this.lastError = line.trim();
      this.emit('pipeline-error', line.trim());
    }
  }

  start(port) {
    if (this.proc) return;
    this.port = port;
    const exe = this.findExecutable();
    if (!exe) {
      this.lastError = 'UxPlay not found. Run "npm run setup:uxplay" (see README).';
      this.setState('missing');
      return;
    }
    const args = this.buildArgs(port);
    this.stopping = false;
    this.lastError = '';
    this.log(`> ${exe} ${args.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
    this.setState('starting', { exe });

    let child;
    try {
      child = spawn(exe, args, { env: this.buildEnv(exe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      this.lastError = e.message;
      this.setState('error');
      return;
    }
    this.proc = child;
    const onData = (buf) => buf.toString('utf8').split(/\r?\n/).filter(Boolean).forEach(l => this.log(l));
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    // UxPlay prints nothing reliable once mDNS registration succeeds on every
    // version, so consider it advertising once it has stayed up for 2 s.
    const upTimer = setTimeout(() => { if (this.proc === child && this.state === 'starting') this.setState('advertising'); }, 2000);

    child.on('error', (e) => {
      clearTimeout(upTimer);
      this.lastError = e.message;
      this.log(`! spawn error: ${e.message}`);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(upTimer);
      this.log(`! uxplay exited code=${code} signal=${signal}`);
      if (this.proc === child) this.proc = null;
      if (this.stopping) { this.setState('stopped'); return; }
      this.lastError = this.lastError || `UxPlay exited (code ${code}). See log.`;
      this.setState('error');
      this.scheduleRestart();
    });
  }

  scheduleRestart() {
    const now = Date.now();
    this.restartTimes = this.restartTimes.filter(t => now - t < 60000);
    if (this.restartTimes.length >= 5) {
      this.lastError = 'UxPlay keeps crashing; auto-restart paused. Check the log, then use "Restart Mirroring".';
      this.setState('error');
      return;
    }
    this.restartTimes.push(now);
    const delay = 1000 * this.restartTimes.length;
    setTimeout(() => { if (!this.proc && !this.stopping) this.start(this.port); }, delay);
  }

  stop() {
    return new Promise((resolve) => {
      this.stopping = true;
      const child = this.proc;
      if (!child) { this.setState('stopped'); resolve(); return; }
      const done = () => { clearTimeout(killTimer); resolve(); };
      child.once('exit', done);
      // UxPlay has no IPC; on Windows taskkill /T also ends its GStreamer threads cleanly enough.
      if (process.platform === 'win32') {
        try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch (_) { /* already gone */ }
      } else {
        child.kill('SIGTERM');
      }
      const killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) { /* gone */ } resolve(); }, 3000);
    });
  }

  async restart() {
    await this.stop();
    this.restartTimes = [];
    this.start(this.port);
  }
}

module.exports = { UxPlayManager };
