'use strict';
// Host side of the input bridge.
//
// Why a bridge: iOS accepts mouse/keyboard input only from a Bluetooth (or USB)
// HID device. Windows does not let applications act as a Bluetooth HID
// *peripheral* (the HID-over-GATT service is reserved by the OS), so a PC cannot
// pretend to be a mouse for the iPhone on its own. An ESP32 (≈ $5) running
// firmware/esp32-ble-hid does it: it pairs with the iPhone as a BLE keyboard +
// mouse and receives commands from this module over USB serial.
//
// iOS (AssistiveTouch) treats a mouse as a *relative* pointer and has no absolute
// positioning, so clicks are placed by dead reckoning: the pointer is "homed" by
// slamming it into the top-left corner (iOS clamps it there), then moved by a
// calibrated number of counts. Moves are sent as fixed-size steps at a fixed rate
// so iOS pointer acceleration applies a constant gain that calibration captures.

const { EventEmitter } = require('events');

// Loaded on first use: the native serialport module is only needed for the ESP32 backend.
let serialLoaded = false;
let SerialPortLib = null;
function loadSerial() {
  if (!serialLoaded) {
    serialLoaded = true;
    try { SerialPortLib = require('serialport'); } catch (_) { /* reported in status */ }
  }
  return SerialPortLib;
}

const BAUD = 115200;
const KNOWN_USB_VENDORS = ['10c4', '1a86', '0403', '303a', '2341', '239a']; // CP210x, CH34x, FTDI, Espressif, Arduino, Adafruit

// iPhone 14 Pro logical screen size in points (portrait).
const SCREEN_PT = { w: 393, h: 852 };

class HidBridge extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.port = null;
    this.portPath = '';
    this.serialOk = false;     // ESP32 answered the handshake
    this.bleConnected = false; // ESP32 reports an iPhone is connected over BLE
    this.firmware = '';
    this.rxBuf = '';
    this.pos = null;           // estimated pointer position in points; null = unknown
    this.buttons = 0;
    this.lastHome = 0;
    this.moveAcc = { x: 0, y: 0 };
    this.flushTimer = null;
    this.reconnectTimer = null;
    this.closed = false;
  }

  status() {
    return {
      available: serialLoaded ? !!SerialPortLib : true,
      serial: this.serialOk,
      ble: this.bleConnected,
      port: this.portPath,
      firmware: this.firmware,
      calibrated: !!this.config.get('calibrated')
    };
  }

  emitStatus() { this.emit('status', this.status()); }

  // ---------- connection management ----------

  async start() {
    this.closed = false;
    if (!loadSerial() || !this.config.get('hidEnabled')) { this.emitStatus(); return; }
    await this.connect();
  }

  async listPorts() {
    if (!loadSerial()) return [];
    try { return await SerialPortLib.SerialPort.list(); } catch (_) { return []; }
  }

  async connect() {
    if (this.closed) return;
    const wanted = this.config.get('hidPort');
    let candidates;
    if (wanted) {
      candidates = [wanted];
    } else {
      const ports = await this.listPorts();
      const score = (p) => (KNOWN_USB_VENDORS.includes(String(p.vendorId || '').toLowerCase()) ? 0 : 1);
      candidates = ports.sort((a, b) => score(a) - score(b)).map(p => p.path);
    }
    for (const p of candidates) {
      if (this.closed) return;
      const ok = await this.tryPort(p);
      if (ok) return;
    }
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, 5000);
  }

  tryPort(pathName) {
    return new Promise((resolve) => {
      const sp = new SerialPortLib.SerialPort({ path: pathName, baudRate: BAUD, autoOpen: false });
      let settled = false;
      let buf = '';
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearInterval(pinger);
        clearTimeout(timeout);
        sp.removeListener('data', onProbe);
        if (ok) {
          this.attach(sp, pathName);
        } else if (sp.isOpen) {
          sp.close(() => {});
        }
        resolve(ok);
      };
      const onProbe = (d) => {
        buf += d.toString('utf8');
        const m = buf.match(/IPHB (\S+) ble=(\d)/);
        if (m) { this.firmware = m[1]; this.bleConnected = m[2] === '1'; finish(true); }
      };
      // Boards with auto-reset reboot when the port opens: keep asking for ~3 s.
      let pinger = null;
      const timeout = setTimeout(() => finish(false), 3500);
      sp.on('data', onProbe);
      sp.open((err) => {
        if (err) { finish(false); return; }
        sp.write('?\n');
        pinger = setInterval(() => { if (sp.isOpen) sp.write('?\n'); }, 600);
      });
    });
  }

  attach(sp, pathName) {
    this.port = sp;
    this.portPath = pathName;
    this.serialOk = true;
    this.rxBuf = '';
    sp.on('data', (d) => this.onData(d));
    sp.on('close', () => {
      this.serialOk = false;
      this.bleConnected = false;
      this.port = null;
      this.pos = null;
      this.emitStatus();
      this.scheduleReconnect();
    });
    sp.on('error', () => { /* close follows */ });
    this.sendStepConfig();
    this.emitStatus();
  }

  onData(d) {
    this.rxBuf += d.toString('utf8');
    let idx;
    while ((idx = this.rxBuf.indexOf('\n')) >= 0) {
      const line = this.rxBuf.slice(0, idx).trim();
      this.rxBuf = this.rxBuf.slice(idx + 1);
      if (!line) continue;
      const m = line.match(/^(?:EVT BLE|IPHB \S+ ble=)(\d)/);
      if (m) {
        const was = this.bleConnected;
        this.bleConnected = m[1] === '1';
        if (was !== this.bleConnected) { this.pos = null; this.emitStatus(); }
      }
      this.emit('log', line);
    }
  }

  async stop() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.port && this.port.isOpen) await new Promise(r => this.port.close(() => r()));
    this.port = null;
    this.serialOk = false;
  }

  async reconnect() {
    await this.stop();
    this.pos = null;
    await this.start();
  }

  // ---------- low-level commands (see firmware protocol) ----------

  send(line) {
    if (this.port && this.port.isOpen) this.port.write(line + '\n');
  }

  ready() { return this.serialOk && this.bleConnected && this.config.get('controlEnabled'); }

  sendStepConfig() {
    this.send(`S ${this.config.get('stepCounts') | 0} ${this.config.get('stepIntervalMs') | 0}`);
  }

  // ---------- pointer model ----------

  screen(orientation) {
    return orientation === 'landscape' ? { w: SCREEN_PT.h, h: SCREEN_PT.w } : { ...SCREEN_PT };
  }

  home() {
    this.flushMoves();
    this.send('H');
    this.pos = { x: 0, y: 0 };
    this.lastHome = Date.now();
  }

  // Move the iOS pointer to normalized screen coordinates (0..1).
  moveTo(nx, ny, orientation, forceHome = false) {
    const s = this.screen(orientation);
    if (!this.pos || forceHome) this.home();
    const tx = Math.min(Math.max(nx, 0), 1) * s.w;
    const ty = Math.min(Math.max(ny, 0), 1) * s.h;
    const gx = this.config.get('gainX') || 1;
    const gy = this.config.get('gainY') || 1;
    const cx = Math.round((tx - this.pos.x) / gx);
    const cy = Math.round((ty - this.pos.y) / gy);
    if (cx || cy) this.send(`M ${cx} ${cy}`);
    this.pos = { x: Math.min(Math.max(this.pos.x + cx * gx, 0), s.w), y: Math.min(Math.max(this.pos.y + cy * gy, 0), s.h) };
  }

  // ---------- high-level API used by the renderer ----------

  pointerDown(nx, ny, button, orientation) {
    if (!this.ready()) return;
    this.flushMoves();
    this.moveTo(nx, ny, orientation, this.config.get('rehomeEachClick'));
    this.buttons |= (1 << button);
    this.send(`B ${this.buttons}`);
    this.dragOrientation = orientation;
  }

  // Relative motion while a button is held (drag / swipe).
  pointerDrag(dnx, dny, orientation) {
    if (!this.ready() || !this.buttons || !this.pos) return;
    const s = this.screen(orientation);
    this.moveAcc.x += (dnx * s.w) / (this.config.get('gainX') || 1);
    this.moveAcc.y += (dny * s.h) / (this.config.get('gainY') || 1);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flushMoves(), 12);
  }

  flushMoves() {
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const cx = Math.trunc(this.moveAcc.x);
    const cy = Math.trunc(this.moveAcc.y);
    if (!cx && !cy) return;
    this.moveAcc.x -= cx;
    this.moveAcc.y -= cy;
    this.send(`M ${cx} ${cy}`);
    if (this.pos) {
      this.pos.x += cx * (this.config.get('gainX') || 1);
      this.pos.y += cy * (this.config.get('gainY') || 1);
    }
  }

  pointerUp(button) {
    if (!this.serialOk) return;
    this.flushMoves();
    this.buttons &= ~(1 << button);
    this.send(`B ${this.buttons}`);
  }

  wheel(dy, dx) {
    if (!this.ready()) return;
    const clamp = (v) => Math.max(-127, Math.min(127, v));
    // One HID detent per ~40 px of Windows wheel delta; iOS scrolls content "naturally".
    const v = clamp(Math.round(-dy / 40));
    const h = clamp(Math.round(dx / 40));
    if (v || h) this.send(`W ${v} ${h}`);
  }

  key(modifiers, keys) {
    if (!this.serialOk || !this.bleConnected) return;
    const k = keys.slice(0, 6).map(n => n | 0);
    while (k.length < 6) k.push(0);
    this.send(`K ${modifiers | 0} ${k.join(' ')}`);
  }

  consumer(usage) {
    if (!this.serialOk || !this.bleConnected) return;
    this.send(`C ${usage | 0}`);
  }

  // Extra mouse buttons 4/5: map them in iOS (AssistiveTouch > Devices) to Home / App Switcher.
  clickExtraButton(button) {
    if (!this.serialOk || !this.bleConnected) return;
    this.send(`B ${this.buttons | (1 << button)}`);
    this.send(`B ${this.buttons}`);
  }

  // ---------- calibration ----------
  // Step 1: home, then move a known number of counts.
  CAL_COUNTS = { x: 100, y: 200 };

  calibrateBegin() {
    if (!this.serialOk || !this.bleConnected) return false;
    this.home();
    this.send(`M ${this.CAL_COUNTS.x} ${this.CAL_COUNTS.y}`);
    this.pos = null; // unknown until the user tells us where it landed
    return true;
  }

  // Step 2: the user clicked where the pointer appears (normalized, portrait).
  calibrateFinish(nx, ny) {
    const s = this.screen('portrait');
    const gx = (nx * s.w) / this.CAL_COUNTS.x;
    const gy = (ny * s.h) / this.CAL_COUNTS.y;
    if (!(gx > 0.05 && gx < 20 && gy > 0.05 && gy < 20)) return null;
    this.config.patch({ gainX: +gx.toFixed(4), gainY: +gy.toFixed(4), calibrated: true });
    this.pos = { x: nx * s.w, y: ny * s.h };
    this.emitStatus();
    return { gainX: gx, gainY: gy };
  }
}

module.exports = { HidBridge, SCREEN_PT };
