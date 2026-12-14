# Third-party components

The iPhone Desktop releases bundle the programs and libraries below. They are made by
others and are **not** covered by this project's [LICENSE](LICENSE). Each one keeps its own
license, and the full license texts ship with the app, in `resources\uxplay\licenses`,
`resources\go-ios` and `resources\wda` inside the install folder.

| Component | What it does here | License | Source |
|---|---|---|---|
| [UxPlay](https://github.com/FDH2/UxPlay) | AirPlay receiver (runs as a separate program, `uxplay.exe`) | GPL-3.0 | https://github.com/FDH2/UxPlay, commit `5f22d59de902a3ce41c24ad76780ae5b97a53ce1` |
| [GStreamer](https://gstreamer.freedesktop.org/) and its plugins | Audio/video pipelines used by UxPlay | LGPL-2.1-or-later (some plugins have other licenses, listed in `licenses\PACKAGES.txt`) | https://gitlab.freedesktop.org/gstreamer/gstreamer |
| Other DLLs from [MSYS2](https://www.msys2.org/) UCRT64 (libplist, OpenSSL, FFmpeg/libav, GLib, …) | Libraries needed by UxPlay and GStreamer | Various; each package with its version and license is listed in `licenses\PACKAGES.txt` | https://packages.msys2.org/ |
| [go-ios](https://github.com/danielpaulus/go-ios) | Talks to the iPhone over USB (`ios.exe`) | MIT | https://github.com/danielpaulus/go-ios, tag `v1.3.2`, built with the small patch in `scripts/go-ios-patch/` |
| [WebDriverAgent](https://github.com/appium/WebDriverAgent) | Performs touches and typing on the iPhone (`WebDriverAgent.ipa`) | BSD-3-Clause | https://github.com/appium/WebDriverAgent, tag `v16.15.3` |
| [Electron](https://www.electronjs.org/) (Chromium, Node.js) | App runtime | MIT, plus Chromium's licenses (`LICENSES.chromium.html` in the install folder) | https://github.com/electron/electron |
| [serialport](https://serialport.io/) | Serial port access for the optional ESP32 bridge | MIT | https://github.com/serialport/node-serialport |
| [NimBLE-Arduino](https://github.com/h2zero/NimBLE-Arduino) | Optional ESP32 firmware (only if you build it) | Apache-2.0 | https://github.com/h2zero/NimBLE-Arduino |

## GPL source offer for UxPlay

`uxplay.exe` is built, unmodified, from the UxPlay commit listed above. The workflow that
builds it is [.github/workflows/build-windows.yml](.github/workflows/build-windows.yml). The
complete corresponding source is at that commit. If you cannot get it there, open an issue
in this repository and a copy will be provided.

iPhone, iOS, AirPlay and Apple are trademarks of Apple Inc. This project is not affiliated
with Apple Inc.
