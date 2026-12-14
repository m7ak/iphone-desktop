# iPhone Desktop

![iPhone Desktop: your iPhone in a floating frame on the Windows desktop](docs/images/hero.jpg)

**iPhone Desktop** puts your real iPhone on the Windows desktop, inside a floating iPhone frame. You see the phone's screen live and control it with your own mouse and keyboard.

- **Picture:** AirPlay Screen Mirroring at up to **60 fps with sound**, decoded on your graphics card. The window turns to landscape when the phone does.
- **Control:** over the **USB cable**. A click is a tap, dragging is a swipe, the mouse wheel scrolls, and you can type with your keyboard. No extra hardware, and no paid Apple developer account.
- **Frame:** frameless, always on top, draggable by the bezel. Sizes 50 / 75 / 100 %, screenshots, and a right-click menu for everything.

![Demo: connect screen, live picture, automatic rotation](docs/images/demo.gif)

<sub>The demo shows a test picture sent through the app's real video path. On your PC you see your own iPhone's screen.</sub>

---

## What you need

| | |
|---|---|
| PC | Windows 10 or 11, 64-bit |
| iPhone | iOS 17 or newer (tested on iPhone 14 Pro) |
| Cable | A cable that carries **data**, not only charging. The original Apple cable works (USB-C → Lightning or USB-A → Lightning) |
| Network | iPhone and PC on the **same Wi-Fi**, for the AirPlay picture |
| Apple ID | Any Apple ID, including a free one. A separate one only for this app is a good idea |

## Install, step by step

### On the PC (once)

1. **Install iTunes** from Apple's website: <https://www.apple.com/itunes/download/win64>. Use this download, not the Microsoft Store version. It installs the USB driver that lets Windows talk to the iPhone. You don't need to open iTunes.
2. **Install Sideloadly** from <https://sideloadly.io>. It's free, and it puts the small helper app on your iPhone.
3. **Install iPhone Desktop.** Download `iPhone.Desktop.Setup.x.y.z.exe` from [Releases](../../releases/latest) and run it.
   - If Windows SmartScreen shows a blue warning, click **More info → Run anyway**. The app isn't code-signed.
   - On first start, Windows asks about the firewall. Tick **Private networks** and click **Allow**. AirPlay needs this.

### On the iPhone (once)

4. Connect the iPhone to the PC with the cable. Unlock it and tap **Trust**, then enter your passcode.
5. Put the helper app (WebDriverAgent) on the phone:
   1. In iPhone Desktop, **right-click the frame → iPhone Control → Show WebDriverAgent.ipa**. A folder opens with the file selected.
   2. Drag **WebDriverAgent.ipa** onto the IPA icon in **Sideloadly**.
   3. Type your Apple ID, click **Start**, and enter the password, plus the code sent to your phone if asked.
   4. Wait until Sideloadly says **Done**.
6. On the iPhone, open **Settings → General → VPN & Device Management**. Tap your Apple ID, then tap **Trust**.
7. Open **Settings → Privacy & Security → Developer Mode**, turn it **On**, and restart the phone. After the restart, tap **Turn On**.
   - If you don't see *Developer Mode*, keep iPhone Desktop open with the phone connected for a few seconds, then look again. The app makes the option appear.

> A new app called **WebDriverAgentRunner** appears on the phone. **Don't open it yourself.** If you tap it, it closes at once, which is normal. iPhone Desktop starts it in the background.

### Every time

8. Connect the cable, unlock the phone and start iPhone Desktop. Under **Touch control** the status goes *preparing → starting → **ready***. The first time this can take 1–2 minutes.

<img src="docs/images/connect.jpg" width="300" alt="Connect screen showing AirPlay receiver: ready and Touch control: ready">

9. For the picture with sound, open **Control Center** on the iPhone (swipe down from the top-right corner). Tap **Screen Mirroring**, then **iPhone Desktop**.
   - If you don't use AirPlay, the picture comes over the cable instead: no sound, up to about 30 fps.

While the app controls the phone, the iPhone shows **"Automation Running — hold both volume buttons to stop"**. iOS always shows this and it can't be hidden. Holding both volume buttons stops the control; the app restarts it by itself.

### Every 7 days

With a free Apple ID, Apple lets sideloaded apps run for 7 days. When **Touch control** says **expired**, open Sideloadly, drag `WebDriverAgent.ipa` in again and click **Start**. It takes about a minute.

## Using it

| On the PC | On the iPhone |
|---|---|
| Click | Tap |
| Click and drag | Swipe or drag |
| Hold the click | Long press |
| Mouse wheel | Scroll |
| Typing, Enter, Backspace | Typing |
| Ctrl + V | Types the PC clipboard into the phone |
| Ctrl + mouse wheel on the frame | Resize the window |
| Drag the bezel | Move the window |

Right-click the frame for the menu:
- **Always on Top** and **Size** (50 / 75 / 100 %).
- **Phone Style**: the body drawn around the screen. Choose iPhone 14 Pro, a flat modern Android, a classic keypad phone, an open flip phone or a QWERTY messenger. The keys on the keypad styles work: digits and letters type into the iPhone, and the round keys do Home, App Switcher, Control Center and Lock. The app remembers the style.
- **Rotate**: automatic, portrait or landscape.
- **Take Screenshot**, saved to `Pictures\iPhone Desktop`.
- **Video Source**:
  - **Auto** (recommended): AirPlay while the phone mirrors, otherwise the cable.
  - **AirPlay only**.
  - **USB cable only**.
  - A capture card.
- **iPhone Control**:
  - Home, App Switcher, Control Center, Notifications.
  - Volume, Lock, Wake.
  - Paste clipboard.
  - Restart USB control, and the control log.
- **Restart Mirroring**, the logs, and **Quit**.

## Speed

- **Picture:** use AirPlay (**Video Source → Auto**). It runs at up to 60 fps, decoded by your graphics card, with very little delay. The cable picture is a fallback: the phone has to take screenshots, so it's limited to about 30 fps and is slower.
- **Touches:** since 1.2.0 the WebDriverAgent shipped with the app has a fast touch path. It sends the tap or swipe straight to iOS, without first asking the phone what is on screen, which used to take 1–3 seconds per click. **After updating from an older version, sideload the new `WebDriverAgent.ipa` once** (step 5); the old one still works, just slowly, and the control log says so.
- What you still see as delay is the AirPlay picture (usually 100–200 ms) plus the length of the gesture itself. The control log shows how long each command took on the phone (**right-click → iPhone Control → Open Control Log**).

## Troubleshooting

| Problem | Fix |
|---|---|
| iTunes / Sideloadly don't see the phone | Try another cable, ideally an original Apple one: many cables only charge. Use a USB port on the back of the PC. Reinstall iTunes from the link above (not the Microsoft Store), then restart the PC |
| Touch control: *turn on Developer Mode* | Step 7 above |
| Touch control: *install WebDriverAgent* | Step 5 above |
| Touch control: *trust your Apple ID in Settings* | Step 6 above |
| Touch control: *expired* | Re-sign in Sideloadly (see *Every 7 days*) |
| Touch control: *error – retrying* | Right-click → iPhone Control → **Open Control Log**, and look at the last lines. The PC needs internet the first time, to download Apple's developer image |
| "iPhone Desktop" missing in Screen Mirroring | Same Wi-Fi on both, no VPN. Set the Wi-Fi network to *Private* in Windows settings. Allow the app in the firewall. Then right-click → **Restart Mirroring** |
| Netflix and similar show black | iOS blocks protected video over AirPlay on every receiver |

## Ghid rapid (română)

1. **PC:**
   - Instalează **iTunes** de pe <https://www.apple.com/itunes/download/win64> (nu din Microsoft Store).
   - Instalează **Sideloadly** de pe <https://sideloadly.io>.
   - Instalează **iPhone Desktop** din [Releases](../../releases/latest).
2. **Cablu:** conectează telefonul, deblochează-l și apasă **Trust**.
3. **WebDriverAgent:** click dreapta pe ramă → *iPhone Control* → **Show WebDriverAgent.ipa**. Trage fișierul în Sideloadly, scrie Apple ID-ul și apasă **Start**.
4. **iPhone:**
   - *Settings → General → VPN & Device Management* → Apple ID-ul tău → **Trust**.
   - *Settings → Privacy & Security* → **Developer Mode** → On → repornire.
5. **Pornire:** deschide iPhone Desktop și așteaptă **Touch control: ready**. Pentru imagine cu sunet, pe iPhone deschizi Control Center → **Screen Mirroring** → **iPhone Desktop**.
6. **La 7 zile:** cât timp folosești un Apple ID gratuit, refaci pasul 3 în Sideloadly.
7. **După actualizare la 1.2.0 sau mai nou:** refă o dată pasul 3 cu noul `WebDriverAgent.ipa`, ca atingerile să fie instant.
8. **Alt design de telefon:** click dreapta pe ramă → **Phone Style**.

## License

**Source-available, all rights reserved.** You may read the code, and you may download and use the app for your own personal, non-commercial use. You may not modify, redistribute or republish it elsewhere, or use it commercially, without written permission. See [LICENSE](LICENSE).

The app includes third-party programs (UxPlay, GStreamer, go-ios, WebDriverAgent, Electron). Each keeps its own license, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

iPhone, iOS, AirPlay and Apple are trademarks of Apple Inc. This project is not affiliated with or endorsed by Apple Inc.

How it works and how it is built: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
