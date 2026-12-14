'use strict';
// KeyboardEvent.code -> USB HID keyboard usage IDs (Usage Page 0x07).
(function () {
  const map = {
    Enter: 0x28, Escape: 0x29, Backspace: 0x2A, Tab: 0x2B, Space: 0x2C,
    Minus: 0x2D, Equal: 0x2E, BracketLeft: 0x2F, BracketRight: 0x30, Backslash: 0x31,
    Semicolon: 0x33, Quote: 0x34, Backquote: 0x35, Comma: 0x36, Period: 0x37, Slash: 0x38,
    CapsLock: 0x39, PrintScreen: 0x46, ScrollLock: 0x47, Pause: 0x48, Insert: 0x49,
    Home: 0x4A, PageUp: 0x4B, Delete: 0x4C, End: 0x4D, PageDown: 0x4E,
    ArrowRight: 0x4F, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
    NumLock: 0x53, NumpadDivide: 0x54, NumpadMultiply: 0x55, NumpadSubtract: 0x56,
    NumpadAdd: 0x57, NumpadEnter: 0x58, NumpadDecimal: 0x63, IntlBackslash: 0x64,
    ContextMenu: 0x65, NumpadEqual: 0x67
  };
  for (let i = 0; i < 26; i++) map['Key' + String.fromCharCode(65 + i)] = 0x04 + i;
  for (let i = 1; i <= 9; i++) map['Digit' + i] = 0x1E + (i - 1);
  map.Digit0 = 0x27;
  for (let i = 1; i <= 9; i++) map['Numpad' + i] = 0x59 + (i - 1);
  map.Numpad0 = 0x62;
  for (let i = 1; i <= 12; i++) map['F' + i] = 0x3A + (i - 1);

  // modifier bits: LCtrl 0x01, LShift 0x02, LAlt 0x04, LGUI 0x08, RCtrl 0x10, RShift 0x20, RAlt 0x40, RGUI 0x80
  const MODS = {
    ControlLeft: 0x01, ShiftLeft: 0x02, AltLeft: 0x04, MetaLeft: 0x08,
    ControlRight: 0x10, ShiftRight: 0x20, AltRight: 0x40, MetaRight: 0x80
  };
  // With "Ctrl acts as ⌘": Windows Ctrl <-> iOS Command (GUI), so Ctrl+C/V/Z/A work as expected.
  const SWAPPED = {
    ControlLeft: 0x08, ControlRight: 0x80, MetaLeft: 0x01, MetaRight: 0x10,
    ShiftLeft: 0x02, ShiftRight: 0x20, AltLeft: 0x04, AltRight: 0x40
  };

  class KeyboardState {
    constructor() { this.mods = 0; this.keys = []; }
    // returns true if the state changed
    down(code, ctrlAsCmd) {
      const m = (ctrlAsCmd ? SWAPPED : MODS)[code];
      if (m) { const old = this.mods; this.mods |= m; return old !== this.mods; }
      const u = map[code];
      if (!u || this.keys.includes(u)) return false;
      this.keys.push(u);
      if (this.keys.length > 6) this.keys.shift();
      return true;
    }
    up(code, ctrlAsCmd) {
      const m = (ctrlAsCmd ? SWAPPED : MODS)[code];
      if (m) { const old = this.mods; this.mods &= ~m; return old !== this.mods; }
      const u = map[code];
      const i = this.keys.indexOf(u);
      if (i < 0) return false;
      this.keys.splice(i, 1);
      return true;
    }
    clear() { const had = this.mods || this.keys.length; this.mods = 0; this.keys = []; return !!had; }
    report() { return { modifiers: this.mods, keys: this.keys.slice() }; }
  }

  window.HID_KEYMAP = map;
  window.KeyboardState = KeyboardState;
})();
