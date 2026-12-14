# Developer notes

How iPhone Desktop is built, and how to build it yourself. Building is only allowed for your
own personal use; see the [LICENSE](../LICENSE).

## Architecture

```
iPhone ──AirPlay (Wi-Fi)──▶ uxplay.exe ──RTP/H.264 on 127.0.0.1──▶ Electron ──WebCodecs (GPU)──▶ <canvas> in the frame
   │                          └─ audio ─▶ WASAPI speakers
   └──USB cable──▶ go-ios (ios.exe): developer tunnel + WebDriverAgent ◀──HTTP── Electron (your clicks & keys)
                   └─ optional MJPEG picture over the cable (no sound)
```

| Part | How |
|---|---|
| AirPlay receiver | [UxPlay](https://github.com/FDH2/UxPlay) (1.74-dev, built-in mDNS, no Bonjour), started with `-vrtp`, so the decrypted H.264 goes as RTP to 127.0.0.1 |
| Video | `src/main/rtp-h264.js` reassembles H.264 frames (RFC 6184); the renderer decodes them with the hardware `VideoDecoder` (WebCodecs, `optimizeForLatency`) onto a low-latency canvas |
| Audio | Played by UxPlay through WASAPI |
| Touch control (default) | `src/main/wda-bridge.js` drives [go-ios](https://github.com/danielpaulus/go-ios) to open the iOS 17+ developer tunnel (user space, no admin), mount the developer disk image and launch [WebDriverAgent](https://github.com/appium/WebDriverAgent). Clicks, drags and wheel go to `POST /fast/touch`, a route added by `scripts/wda-patch/FBTouchActionCommands.m` that builds an `XCSynthesizedEventRecord` directly and skips the accessibility queries the stock `/actions` handler makes for every point (those cost 1–3 s per gesture). If the installed WDA lacks the route, the bridge falls back to W3C `/actions`. Typing goes to `/wda/keys` |
| go-ios patch | `scripts/build-go-ios.ps1` builds `ios.exe` from go-ios v1.3.2 and adds Apple's root CA (fingerprint-checked) to the client that asks `gs.apple.com` to sign the developer image. Without it, many Windows PCs fail with `x509: certificate signed by unknown authority` |
| Video source "Auto" | AirPlay while the phone mirrors (60 fps, sound); otherwise WebDriverAgent's MJPEG stream over the cable. The MJPEG stream is stopped while AirPlay runs, so the phone's CPU goes to handling touches |
| Touch control (optional) | ESP32 board acting as a Bluetooth keyboard + mouse (`firmware/esp32-ble-hid`, `src/main/hid-bridge.js`) |

## Project layout

```
main.js                    window, context menu, IPC, wiring
preload.js                 safe renderer API (contextIsolation, sandbox)
src/main/uxplay-manager.js find / spawn / supervise UxPlay
src/main/rtp-h264.js       UDP RTP receiver + H.264 depacketizer
src/main/wda-bridge.js     USB control: go-ios + WebDriverAgent state machine
src/main/hid-bridge.js     optional ESP32 bridge
src/main/config.js         settings.json in %APPDATA%\iPhone Desktop
src/renderer/              frame, connect screen, WebCodecs player, input capture
scripts/setup-windows.ps1  MSYS2 + GStreamer, builds and bundles UxPlay
scripts/bundle-uxplay.sh   copies uxplay.exe + DLLs + plugins + license texts
scripts/fetch-usb-tools.ps1  downloads go-ios and WebDriverAgent, makes WebDriverAgent.ipa
scripts/build-go-ios.ps1   builds the patched ios.exe (needs Go)
firmware/esp32-ble-hid/    optional ESP32 firmware (PlatformIO)
test/                      unit tests (npm test)
```

The Windows build runs on GitHub Actions: `.github/workflows/build-windows.yml`.

## Build from source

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

### Run

```powershell
npm start
```

The phone appears at the right edge of the screen, showing the connect screen.

### Build the installer

```powershell
npm run dist
```

This produces two files in `dist\`:
- `iPhone Desktop Setup x.y.z.exe` (installer)
- `iPhone Desktop x.y.z.exe` (portable)

UxPlay and GStreamer from `vendor\uxplay` are bundled, so the target PC does not need MSYS2. Run `setup:uxplay` before `dist`.

For USB control, also run `npm run setup:usb`, then `scripts\build-go-ios.ps1` (needs [Go](https://go.dev)).

## Patched WebDriverAgent

CI builds WebDriverAgent (`WDA_REF` in `.github/workflows/build-windows.yml`) unsigned on a macOS runner with `scripts/wda-patch/FBTouchActionCommands.m` copied over the stock file, and the Windows job ships that IPA. The patch adds two session-less routes:

- `POST /fast/touch` with `{points:[{x,y,t}], orientation}`: one finger path, `t` in ms from the start, coordinates in portrait screen points.
- `GET /fast/orientation`: `{interfaceOrientation, width, height}` of the front app, read when the picture turns landscape.

## Phone styles

`SKINS` in `main.js` lists each style's design size; the renderer draws the body with `.stage[data-skin=…]` rules in `styles.css` and the keys from `SKIN_EXTRA` in `renderer.js`. Every style keeps the 392×850 screen, so the video and touch mapping don't change.

## Settings file (`%APPDATA%\iPhone Desktop\settings.json`)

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
| `skin` | Phone style: `iphone` (default), `slab`, `keypad`, `flip`, `qwerty` |
| `videoSource` | `auto` (default), `airplay`, `usb`, or a capture device id |
| `controlBackend` | `wda` (USB cable, default) or `esp32` |

## Optional: ESP32 Bluetooth bridge

A $5–10 ESP32 board pairs with the iPhone as a Bluetooth keyboard + mouse. It needs no Developer Mode and no weekly re-signing, but taps go through the AssistiveTouch pointer (calibrated, a fraction of a second each), and pinch is not possible.
Choose *right-click → iPhone Control → ESP32 Bluetooth bridge*.

### ESP32: a) Flash the ESP32

Any ESP32, ESP32-S3 or ESP32-C3 dev board works. The plain ESP32 or the ESP32-C3 "SuperMini" are the cheapest.

```powershell
pip install platformio
cd firmware\esp32-ble-hid
pio run -e esp32dev -t upload
```

Use `-e esp32-s3` or `-e esp32-c3` for those boards; on S3/C3 boards, plug into the native USB port. If Windows doesn't show a COM port, install the CP210x or CH340 driver for your board. Leave the board plugged into the PC. The app finds it by itself: the connect screen shows **Touch control: pair "iPhone Desktop Input"**.

### ESP32: b) iPhone settings

1. **Settings → Accessibility → Touch → AssistiveTouch → On.**
2. **Settings → Bluetooth** → tap **iPhone Desktop Input** to pair it. Accept the pairing request; no code is needed.
3. **Settings → Accessibility → Touch → AssistiveTouch → Devices → iPhone Desktop Input → Customize Additional Buttons**:
   - Button 4 → **Home**
   - Button 5 → **App Switcher**

   The app's menu items *Home* and *App Switcher* press these buttons.
4. **Settings → Accessibility → Pointer Control → Automatically Hide Pointer → Off.** This keeps the pointer visible for calibration.
5. Optional: AssistiveTouch → **Always Show Menu → Off**, to hide the floating button while a mouse is connected.
6. **Settings → General → Keyboard → Hardware Keyboard → English → U.S.** The app sends US-layout key codes.

### ESP32: c) Calibrate (once, and again after changing AssistiveTouch *Tracking Speed*)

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

