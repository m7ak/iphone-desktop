'use strict';
// Persistent settings stored as JSON in Electron's userData folder.
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  // Window
  alwaysOnTop: true,
  scale: 0.75,              // 0.5 | 0.75 | 1.0 (fraction of the 100% design size)
  orientation: 'portrait',  // 'portrait' | 'landscape'
  autoRotate: true,         // follow the orientation of the mirrored video
  skin: 'iphone',           // phone style: iphone | slab | keypad | flip | qwerty
  bounds: null,             // { x, y } last window position

  // AirPlay / UxPlay
  receiverName: 'iPhone Desktop',
  uxplayPath: '',           // empty = auto-detect
  rtpPort: 5600,            // first UDP port tried for the local H.264 RTP feed
  audioSink: 'wasapisink',  // 'wasapisink' | 'directsoundsink' | 'autoaudiosink' | '0' (mute)
  maxFps: 60,
  resolution: '',           // e.g. '1920x1080'; empty = UxPlay default
  extraUxplayArgs: [],      // advanced: appended verbatim

  // Video source: 'auto' (AirPlay when mirroring, otherwise the USB picture), 'airplay',
  // 'usb' (WebDriverAgent MJPEG over the cable) or a capture device id
  videoSource: 'auto',

  // iPhone control: 'wda' = USB cable + WebDriverAgent (no extra hardware), 'esp32' = Bluetooth HID board
  controlBackend: 'wda',
  goIosPath: '',            // empty = bundled go-ios (ios.exe)
  wdaBundleId: '',          // empty = auto-detect the installed WebDriverAgent (…xctrunner)

  // Input bridge (ESP32 BLE HID)
  hidEnabled: true,
  hidPort: '',              // empty = auto-detect by probing
  controlEnabled: true,     // forward mouse/keyboard to iPhone when bridge connected
  ctrlAsCommand: true,      // Windows Ctrl -> iOS Command
  rehomeEachClick: true,    // slam pointer to top-left before each click (most reliable)
  stepCounts: 10,           // HID counts per report while moving (keep constant: calibration depends on it)
  stepIntervalMs: 15,       // ms between reports while moving
  // pointer gain: iOS points moved per HID count at the configured step size (set by calibration)
  gainX: 1.0,
  gainY: 1.0,
  calibrated: false
};

class Config {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    this.data = { ...DEFAULTS };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = { ...DEFAULTS, ...raw };
    } catch (_) { /* first run or corrupt file: defaults */ }
  }
  get(key) { return this.data[key]; }
  set(key, value) { this.data[key] = value; this.save(); }
  patch(obj) { Object.assign(this.data, obj); this.save(); }
  all() { return { ...this.data }; }
  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } catch (e) { console.error('settings save failed', e); }
  }
}

module.exports = { Config, DEFAULTS };
