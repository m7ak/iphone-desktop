#!/usr/bin/env bash
# Runs inside an MSYS2 UCRT64 shell (called by setup-windows.ps1).
# Copies uxplay.exe + every DLL it (and the selected GStreamer plugins) depend on
# into a self-contained folder, so the app runs on PCs without MSYS2.
#
#   FULL=1 bash bundle-uxplay.sh /c/path/to/vendor/uxplay   # copy all installed plugins
set -euo pipefail

DEST="${1:?destination folder}"
PREFIX="${MINGW_PREFIX:-/ucrt64}"
PLUGDIR="$PREFIX/lib/gstreamer-1.0"

rm -rf "$DEST"
mkdir -p "$DEST/lib/gstreamer-1.0" "$DEST/libexec/gstreamer-1.0"

cp -f "$PREFIX/bin/uxplay.exe" "$DEST/"
if [ -f "$PREFIX/libexec/gstreamer-1.0/gst-plugin-scanner.exe" ]; then
  cp -f "$PREFIX/libexec/gstreamer-1.0/gst-plugin-scanner.exe" "$DEST/libexec/gstreamer-1.0/"
fi

# Elements UxPlay builds pipelines from (mirror video -> rtph264pay -> udpsink,
# AAC-ELD/ALAC audio -> wasapi, cover-art/jpeg pipeline, HLS playbin).
PLUGINS=(
  coreelements app typefindfunctions playback autodetect
  videoparsersbad rtp rtpmanager udp
  libav audioconvert audioresample audioparsers volume level
  wasapi wasapi2 directsound
  videoconvertscale videoconvert videoscale videofilter
  jpeg imagefreeze pango d3d11 d3d12 opengl
  isomp4 matroska hls adaptivedemux2 soup
)

if [ "${FULL:-0}" = "1" ]; then
  cp -f "$PLUGDIR"/*.dll "$DEST/lib/gstreamer-1.0/"
else
  for p in "${PLUGINS[@]}"; do
    f="$PLUGDIR/libgst$p.dll"
    if [ -f "$f" ]; then cp -f "$f" "$DEST/lib/gstreamer-1.0/"; else echo "  (plugin $p not installed - skipped)"; fi
  done
fi

# Resolve DLL dependencies (only those from the MSYS2 prefix; Windows system DLLs stay).
collect() {
  ldd "$1" 2>/dev/null | awk '{print $3}' | grep -i "^$PREFIX/bin/.*\.dll$" || true
}
declare -A SEEN=()
queue=("$DEST/uxplay.exe" "$DEST"/lib/gstreamer-1.0/*.dll)
[ -f "$DEST/libexec/gstreamer-1.0/gst-plugin-scanner.exe" ] && queue+=("$DEST/libexec/gstreamer-1.0/gst-plugin-scanner.exe")
while [ ${#queue[@]} -gt 0 ]; do
  cur="${queue[0]}"; queue=("${queue[@]:1}")
  while IFS= read -r dll; do
    [ -z "$dll" ] && continue
    base="$(basename "$dll")"
    if [ -z "${SEEN[$base]:-}" ]; then
      SEEN[$base]=1
      cp -f "$dll" "$DEST/"
      queue+=("$DEST/$base")
    fi
  done < <(collect "$cur")
done

# License texts of everything bundled (UxPlay is GPL-3.0, GStreamer LGPL, ...).
LIC="$DEST/licenses"
mkdir -p "$LIC"
if [ -n "${UXPLAY_SRC:-}" ] && [ -f "$UXPLAY_SRC/LICENSE" ]; then cp -f "$UXPLAY_SRC/LICENSE" "$LIC/UxPlay-LICENSE.txt"; fi
declare -A PKGS=()
for f in "$PREFIX/bin/uxplay.exe" "$DEST"/*.dll "$DEST"/lib/gstreamer-1.0/*.dll "$DEST"/libexec/gstreamer-1.0/*.exe; do
  [ -f "$f" ] || continue
  src="$f"
  case "$f" in
    "$DEST"/lib/*) src="$PLUGDIR/$(basename "$f")" ;;
    "$DEST"/libexec/*) src="$PREFIX/libexec/gstreamer-1.0/$(basename "$f")" ;;
    "$DEST"/*) [ "$(basename "$f")" = uxplay.exe ] || src="$PREFIX/bin/$(basename "$f")" ;;
  esac
  pkg="$(pacman -Qqo "$src" 2>/dev/null || true)"
  [ -n "$pkg" ] && PKGS[$pkg]=1
done
: > "$LIC/PACKAGES.txt"
for pkg in "${!PKGS[@]}"; do
  pacman -Qi "$pkg" | awk -v p="$pkg" '/^Version/{v=$3} /^Licenses/{sub(/^Licenses *: */,""); l=$0} /^URL/{u=$3} END{print p" "v"  ["l"]  "u}' >> "$LIC/PACKAGES.txt"
  short="${pkg#${MINGW_PACKAGE_PREFIX:-mingw-w64-ucrt-x86_64}-}"
  for d in "$PREFIX/share/licenses/$short" "$PREFIX/share/licenses/$pkg"; do
    [ -d "$d" ] && { mkdir -p "$LIC/$short"; cp -rf "$d"/. "$LIC/$short/"; }
  done
done
sort -o "$LIC/PACKAGES.txt" "$LIC/PACKAGES.txt"
echo "License texts for ${#PKGS[@]} packages copied to $LIC"

echo "Bundled $(ls "$DEST"/*.dll | wc -l) DLLs and $(ls "$DEST"/lib/gstreamer-1.0/*.dll | wc -l) plugins into $DEST"
"$DEST/uxplay.exe" -h >/dev/null 2>&1 && echo "uxplay.exe starts OK" || echo "warning: uxplay.exe -h returned non-zero (check missing DLLs)"
