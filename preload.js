'use strict';
// Narrow, explicit bridge between the sandboxed renderer and the main process.
const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_EVENTS = [
  'layout', 'settings', 'uxplay-state', 'control-status', 'video-frame', 'video-reset',
  'video-activity', 'video-stats', 'request-screenshot', 'request-paste', 'calibration', 'toast'
];

contextBridge.exposeInMainWorld('iphone', {
  on(channel, fn) {
    if (!ALLOWED_EVENTS.includes(channel)) throw new Error('blocked channel ' + channel);
    const listener = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  contextMenu: () => ipcRenderer.send('context-menu'),
  reportVideoDevices: (list) => ipcRenderer.send('video-devices', list),
  reportOrientation: (o) => ipcRenderer.send('video-orientation', o),
  decoderError: () => ipcRenderer.send('decoder-error'),
  saveScreenshot: (pngBytes) => ipcRenderer.invoke('save-screenshot', pngBytes),
  openPath: (p) => ipcRenderer.send('open-path', p),
  scaleStep: (dir) => ipcRenderer.send('set-scale-step', dir),
  restartMirroring: () => ipcRenderer.send('restart-mirroring'),
  quit: () => ipcRenderer.send('quit'),
  pointer: (ev) => ipcRenderer.send('hid-pointer', ev),
  key: (ev) => ipcRenderer.send('hid-key', ev),
  type: (text) => ipcRenderer.send('hid-type', text),
  phoneKey: (action) => ipcRenderer.send('phone-key', String(action)),
  calibrationClick: (p) => ipcRenderer.send('calibration-click', p)
});
