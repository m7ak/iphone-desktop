# iPhone Desktop

Your real iPhone 14 Pro, live on the Windows 11 desktop: a frameless, transparent,
draggable window drawn as an iPhone 14 Pro (Dynamic Island, side buttons, rounded
display), showing the phone's screen over **AirPlay Screen Mirroring** with sound,
and forwarding your **mouse and keyboard** to the phone.

## Quick install (no build tools needed)

1. Open the repository's **Releases** page and download **`iPhone Desktop Setup x.y.z.exe`** (or the portable `iPhone Desktop x.y.z.exe`).
2. Run it. If Windows SmartScreen warns about an unknown publisher (the app isn't code-signed), click **More info → Run anyway**.
3. On first start Windows asks to allow **uxplay** through the firewall: tick **Private networks** → **Allow**.
4. On the iPhone: Control Center → Screen Mirroring → **iPhone Desktop**.

The AirPlay receiver (UxPlay + GStreamer) is already inside. Everything below is only needed to build it yourself or to set up mouse/keyboard control (section 5).

```
iPhone ──AirPlay (Wi-Fi)──▶ UxPlay.exe ──RTP/H.264 on 127.0.0.1──▶ Electron ──WebCodecs (GPU)──▶ <canvas> in the frame
   ▲                         └─ audio ─▶ WASAPI speakers
   └──Bluetooth LE HID (mouse+keyboard)── ESP32 board ◀──USB serial── Electron (your clicks & keys)
```

## How each part works (and why)

| Part | How | Notes |
|---|---|---|
| Discovery and AirPlay protocol | [UxPlay](https://github.com/FDH2/UxPlay), open-source AirPlay mirroring server, built for Windows by the setup script | UxPlay ≥ 1.74 has its own mDNS, so Apple Bonjour is **not** needed |
| Video into the frame | UxPlay's official `-vrtp` option sends the decrypted H.264 as RTP to `127.0.0.1`; `src/main/rtp-h264.js` reassembles frames (RFC 6184); the renderer decodes them with the hardware `VideoDecoder` (WebCodecs) | No extra UxPlay window, no re-encoding, and very little latency added on top of AirPlay itself |
| Audio | Played by UxPlay through WASAPI (`audioSink` setting) | |
| Rotation | Frame size from the decoder tells portrait from landscape; the window and frame rotate automatically | Can also be set by hand from the menu |
| Mouse and keyboard | AirPlay is display-only, and iOS only accepts input from a Bluetooth or USB **HID device**. Windows does not let apps act as a Bluetooth HID peripheral (it reserves the HID service), so a **$5–10 ESP32 board** does it: it pairs with the iPhone as a BLE keyboard + mouse and takes commands from the app over USB | Firmware in `firmware/esp32-ble-hid` |
| Pointer placement | iOS treats a mouse as a *relative* pointer (AssistiveTouch). Each click homes the pointer to the top-left corner (iOS stops it there), then moves it a calibrated number of steps at a constant speed | Calibrate once with **right-click → iPhone Control → Calibrate Pointer…** |
| Fallback video | Any capture card or virtual camera (for example, an HDMI capture of the iPhone over a Lightning/USB-C → HDMI adapter) can be picked under **right-click → Video Source** | |

## Project layout

```
iphone-desktop/
├─ package.json            scripts + electron-builder config
├─ main.js                 window, context menu, IPC, wiring
├─ preload.js              safe renderer API (contextIsolation)
├─ src/main/
│  ├─ uxplay-manager.js    find / spawn / supervise / restart UxPlay
│  ├─ rtp-h264.js          UDP RTP receiver + H.264 depacketizer
│  ├─ hid-bridge.js        ESP32 serial protocol, pointer model, calibration
│  └─ config.js            settings.json in %APPDATA%\iPhone Desktop
├─ src/renderer/
│  ├─ index.html           device frame, iOS-style connect screen
│  ├─ styles.css           iPhone 14 Pro hardware rendering
│  ├─ renderer.js          view state, input capture, screenshots
│  ├─ h264-player.js       WebCodecs low-latency player
│  └─ input.js             KeyboardEvent.code → HID usage table
├─ scripts/
│  ├─ setup-windows.ps1    installs MSYS2 + GStreamer, builds and bundles UxPlay, firewall
│  └─ bundle-uxplay.sh     copies uxplay.exe + DLLs + GStreamer plugins into vendor/uxplay
├─ firmware/esp32-ble-hid/ PlatformIO project (ESP32, ESP32-S3, ESP32-C3)
├─ vendor/uxplay/          filled by the setup script; shipped inside the installer
└─ test/                   depacketizer unit tests (npm test)
```

## 1. Install on Windows 11

Prerequisites: [Node.js 20+ LTS](https://nodejs.org) and Git. `winget` is built into Windows 11.

```powershell
winget install OpenJS.NodeJS.LTS Git.Git
```

Open a new PowerShell in the project folder:

```powershell
npm install
npm run setup:uxplay
```

`setup:uxplay` (about 10–20 minutes the first time):
1. installs MSYS2 if needed
2. installs GCC, CMake and GStreamer (`base`, `good`, `bad`, `libav`)
3. builds UxPlay at a pinned commit
4. bundles `uxplay.exe` with its DLLs and plugins into `vendor\uxplay`
5. asks for admin once to add an inbound firewall rule (Private networks)

Options:
- `-UxPlayRef v1.73.7 -UseBonjour`: build the last tagged release instead. That needs the *Bonjour SDK for Windows* installed first.
- `-FullPlugins`: bundle every GStreamer plugin.

To pass these, run the script directly:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1 -FullPlugins
```

Make sure your network profile is **Private**: Settings → Network & internet → Wi-Fi (or Ethernet) → your network → *Private network*. On a *Public* network Windows blocks discovery.

## 2. Run

```powershell
npm start
```

The phone appears at the right edge of the screen, showing the connect screen.

## 3. Build the installer (.exe)

```powershell
npm run dist
```

This produces two files in `dist\`:
- `iPhone Desktop Setup 1.0.0.exe` (installer)
- `iPhone Desktop 1.0.0.exe` (portable)

UxPlay and GStreamer from `vendor\uxplay` are bundled, so the target PC does not need MSYS2. Run `setup:uxplay` before `dist`.

## 4. Connect your iPhone 14 Pro: mirroring

1. iPhone and PC on the **same Wi-Fi**, with no guest network or "AP/client isolation".
2. On the iPhone, swipe down from the top-right corner to open **Control Center**.
3. Tap **Screen Mirroring** (two overlapping rectangles).
4. Choose **iPhone Desktop**.

The connect screen is replaced by your live screen, with audio from the PC speakers. Rotate the phone and the window rotates with it.

To stop, tap **Stop Mirroring** in Control Center. If the receiver doesn't show up, use **right-click → Restart Mirroring**, and check **right-click → Open UxPlay Log**.

## 5. Mouse and keyboard control over the USB cable (default, no extra hardware)

The app controls the iPhone through **WebDriverAgent** (Apple's XCTest automation, open source from Appium),
started over the cable by the bundled **go-ios**. Click = tap, drag = swipe, wheel = scroll, typing = keyboard.

One-time setup:
1. Install **iTunes** from apple.com (not the Microsoft Store version) – it provides Apple's USB driver.
2. Install **Sideloadly** (sideloadly.io).
3. Connect the iPhone with the cable, unlock it and tap **Trust**.
4. Right-click the phone → *iPhone Control* → **Show WebDriverAgent.ipa**. Drag that file into Sideloadly,
   enter a free Apple ID, press *Start*.
5. On the iPhone: *Settings → General → VPN & Device Management* → trust your Apple ID.
6. *Settings → Privacy & Security → Developer Mode* → On (the app makes this option appear) → restart the phone.
7. Start iPhone Desktop: the status line shows *Control: ready*.

With a free Apple ID the app signature expires after **7 days** – re-sign the IPA in Sideloadly (status shows *expired*).
Video: AirPlay (with sound) or *Video Source → USB cable* (no sound, ~30 fps MJPEG from WebDriverAgent).

## 5b. Alternative: ESP32 Bluetooth bridge (optional)

Choose *iPhone Control → ESP32 Bluetooth bridge* only if you prefer a Bluetooth HID dongle.


### a) Flash the ESP32

Any ESP32, ESP32-S3 or ESP32-C3 dev board works. The plain ESP32 or the ESP32-C3 "SuperMini" are the cheapest.

```powershell
pip install platformio
cd firmware\esp32-ble-hid
pio run -e esp32dev -t upload
```

Use `-e esp32-s3` or `-e esp32-c3` for those boards; on S3/C3 boards, plug into the native USB port. If Windows doesn't show a COM port, install the CP210x or CH340 driver for your board. Leave the board plugged into the PC. The app finds it by itself: the connect screen shows **Touch control: pair "iPhone Desktop Input"**.

### b) iPhone settings

1. **Settings → Accessibility → Touch → AssistiveTouch → On.**
2. **Settings → Bluetooth** → tap **iPhone Desktop Input** to pair it. Accept the pairing request; no code is needed.
3. **Settings → Accessibility → Touch → AssistiveTouch → Devices → iPhone Desktop Input → Customize Additional Buttons**:
   - Button 4 → **Home**
   - Button 5 → **App Switcher**

   The app's menu items *Home* and *App Switcher* press these buttons.
4. **Settings → Accessibility → Pointer Control → Automatically Hide Pointer → Off.** This keeps the pointer visible for calibration.
5. Optional: AssistiveTouch → **Always Show Menu → Off**, to hide the floating button while a mouse is connected.
6. **Settings → General → Keyboard → Hardware Keyboard → English → U.S.** The app sends US-layout key codes.

### c) Calibrate (once, and again after changing AssistiveTouch *Tracking Speed*)

1. Start mirroring and hold the iPhone in **portrait**.
2. **Right-click → iPhone Control → Calibrate Pointer…**. The pointer jumps to a known spot.
3. Click exactly on the **centre of the round grey pointer** in the mirrored image.

Then:
- A **left click** in the frame is a tap on the phone.
- **Click-drag** is a swipe or drag.
- The **mouse wheel** scrolls.
- **Typing** goes to the phone.
- **Ctrl acts as ⌘** by default, so Ctrl+C / Ctrl+V / Ctrl+Z work the iOS way (toggle in the menu).
- *Paste Clipboard as Typing* types the PC clipboard into the phone.

## Right-click menu

Always on Top · Size 50 / 75 / 100 % (Ctrl + mouse wheel on the frame also steps sizes) · Rotate (Portrait / Landscape / Auto) · Take Screenshot (screen only, or with frame; saved to `Pictures\iPhone Desktop`) · Video Source (AirPlay or any capture device / virtual camera) · iPhone Control (toggle, Home, App Switcher, volume, play/pause, calibrate, re-home, reconnect bridge) · Restart Mirroring · Open UxPlay Log · Open Settings File · Quit.

Drag the phone by its metal and black bezel. The screen area takes input.

## Settings (`%APPDATA%\iPhone Desktop\settings.json`)

| Setting | Values / effect |
|---|---|
| `receiverName` | Name shown on the iPhone (default "iPhone Desktop") |
| `uxplayPath` | Use a specific `uxplay.exe` |
| `audioSink` | `wasapisink` (default), `directsoundsink`, `autoaudiosink`, or `"0"` for no PC audio |
| `resolution` | e.g. `"1920x1080"`, sent to UxPlay as `-s` |
| `maxFps` | Frame-rate cap (default 60) |
| `extraUxplayArgs` | Extra UxPlay options, as an array of strings |
| `rehomeEachClick` | `true` (default) homes the pointer before every click: most accurate. `false` is faster but can drift |
| `stepCounts`, `stepIntervalMs` | Pointer step speed. Recalibrate after changing them |
| `ctrlAsCommand` | Map Windows Ctrl to iOS ⌘ |

## Limits to know

- **Taps go through a mouse pointer, not touch.** iOS does not accept absolute positions from a Bluetooth mouse. Each tap is a short pointer move and click, which takes a fraction of a second. Taps are accurate after calibration, and re-homing on every click keeps them accurate. Multi-touch gestures such as pinch aren't possible. The AssistiveTouch menu covers Home, App Switcher, Control Center and similar actions.
- **Resizing:** Windows can't resize transparent frameless windows by their edges. Use the Size presets or Ctrl + wheel; the aspect ratio stays locked.
- **The bundled UxPlay is a development commit.** It's pinned to 1.74-dev for its built-in mDNS. The stable release (v1.73.7) works too, but needs Bonjour.
- **Lip sync:** audio is played by UxPlay and video by the app. Sync is close but not frame-exact; adjust with `extraUxplayArgs: ["-al", "0.1"]` if needed.
- **Protected video doesn't mirror.** iOS sends a black screen for DRM content (Netflix and similar) over AirPlay mirroring, on every receiver.

## Troubleshooting

- **"iPhone Desktop" doesn't appear in Screen Mirroring.** Check:
  - The network profile is Private.
  - The firewall rule exists (re-run `setup:uxplay`).
  - Both devices are on the same subnet, and no VPN is on.
  - Then **Restart Mirroring**.
- **Connects but no picture:** open the UxPlay log. A `no such element` line means a GStreamer plugin is missing: re-run the setup with `-FullPlugins`.
- **Touch control: ESP32 bridge not found.** Check the COM port driver. To force a port, set `"hidPort": "COM5"` in the settings file.
- **Clicks land slightly off.** Recalibrate. Make sure AssistiveTouch *Tracking Speed* hasn't changed since you calibrated.

## Development

- `npm test` runs the RTP/H.264 depacketizer tests.
- `npm start` runs from source.
