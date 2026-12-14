<#
  iPhone Desktop - one-time Windows 11 setup for the AirPlay receiver (UxPlay).

  What it does:
    1. Installs MSYS2 (via winget) if C:\msys64 is missing.
    2. Installs the UCRT64 toolchain + GStreamer packages with pacman.
    3. Clones UxPlay at a pinned commit and builds uxplay.exe.
    4. Copies uxplay.exe, its DLLs and the GStreamer plugins it needs into
       .\vendor\uxplay (this folder is packed into the .exe installer).
    5. Adds an inbound Windows Firewall rule (Private networks) for it.

  Usage (from the project folder, normal PowerShell; it asks for admin only for the firewall rule):
      powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1
  Options:
      -UxPlayRef <commit|tag>   UxPlay version to build (default: pinned commit below)
      -UseBonjour               build with Apple Bonjour instead of UxPlay's built-in mDNS
                                (required for -UxPlayRef v1.73.x; install "Bonjour SDK for Windows" first)
      -FullPlugins              copy every installed GStreamer plugin (bigger, maximally compatible)
      -SkipFirewall             do not create the firewall rule
#>
param(
  [string]$UxPlayRef = '5f22d59de902a3ce41c24ad76780ae5b97a53ce1',
  [switch]$UseBonjour,
  [switch]$FullPlugins,
  [switch]$SkipFirewall,
  [string]$Msys = 'C:\msys64'
)
$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$Vendor = Join-Path $ProjectRoot 'vendor\uxplay'

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }

# ---------------------------------------------------------------- MSYS2
if (-not (Test-Path "$Msys\usr\bin\bash.exe")) {
  Step 'Installing MSYS2 with winget'
  winget install --id MSYS2.MSYS2 -e --accept-source-agreements --accept-package-agreements
  if (-not (Test-Path "$Msys\usr\bin\bash.exe")) { throw "MSYS2 not found at $Msys after install. Install it from https://www.msys2.org and re-run." }
}

$Bash = "$Msys\usr\bin\bash.exe"
function MsysRun([string]$cmd, [int]$Attempts = 1) {
  # -l: login shell; MSYSTEM=UCRT64 selects the ucrt64 toolchain
  $env:MSYSTEM = 'UCRT64'
  $env:CHERE_INVOKING = '1'
  for ($i = 1; $i -le $Attempts; $i++) {
    & $Bash -lc $cmd
    if ($LASTEXITCODE -eq 0) { return }
    if ($i -lt $Attempts) {
      Write-Host "  (attempt $i of $Attempts failed with code $LASTEXITCODE - retrying in 5 s)" -ForegroundColor Yellow
      Start-Sleep -Seconds 5
    }
  }
  throw "MSYS2 command failed ($LASTEXITCODE): $cmd"
}

# pacman commands: a killed earlier run can leave a stale lock; mirrors are sometimes slow.
$Pacman = 'rm -f /var/lib/pacman/db.lck; pacman --disable-download-timeout '

Step 'Updating MSYS2 (on a fresh install the first pass updates MSYS2 itself and closes its shell - that is expected)'
# The core-system update terminates every MSYS2 process, so that pass "fails" by design.
# Keep updating until a pass completes cleanly with nothing left to do.
MsysRun ($Pacman + '-Syu --noconfirm') -Attempts 5

Step 'Installing compiler, CMake and GStreamer'
MsysRun -Attempts 3 -cmd ($Pacman + '-S --needed --noconfirm git ' +
  'mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-cmake mingw-w64-ucrt-x86_64-ninja ' +
  'mingw-w64-ucrt-x86_64-libplist mingw-w64-ucrt-x86_64-openssl ' +
  'mingw-w64-ucrt-x86_64-gstreamer mingw-w64-ucrt-x86_64-gst-plugins-base ' +
  'mingw-w64-ucrt-x86_64-gst-plugins-good mingw-w64-ucrt-x86_64-gst-plugins-bad ' +
  'mingw-w64-ucrt-x86_64-gst-libav')

# ---------------------------------------------------------------- build UxPlay
Step "Building UxPlay ($UxPlayRef)"
$cmakeFlags = if ($UseBonjour) { '-DUSE_DNS_SD=1' } else { '' }
$build = @"
set -e
mkdir -p ~/src && cd ~/src
if [ ! -d UxPlay ]; then git clone https://github.com/FDH2/UxPlay.git; fi
cd UxPlay
git fetch --tags origin
git checkout --force $UxPlayRef
rm -rf build && mkdir build && cd build
cmake -G Ninja $cmakeFlags ..
ninja
cp -f uxplay.exe /ucrt64/bin/uxplay.exe
"@
MsysRun $build

# ---------------------------------------------------------------- bundle
Step "Bundling uxplay.exe + DLLs + GStreamer plugins into $Vendor"
$vendorPosix = (& "$Msys\usr\bin\cygpath.exe" -u $Vendor).Trim()
$scriptPosix = (& "$Msys\usr\bin\cygpath.exe" -u (Join-Path $PSScriptRoot 'bundle-uxplay.sh')).Trim()
$full = if ($FullPlugins) { '1' } else { '0' }
MsysRun "FULL=$full bash '$scriptPosix' '$vendorPosix'"

# ---------------------------------------------------------------- firewall
if (-not $SkipFirewall) {
  Step 'Adding Windows Firewall rules (Private network profile)'
  $exes = @("$Vendor\uxplay.exe", "$Msys\ucrt64\bin\uxplay.exe")
  $ps = ($exes | ForEach-Object {
    "Get-NetFirewallRule -DisplayName 'UxPlay ($_)' -ErrorAction SilentlyContinue | Remove-NetFirewallRule; " +
    "New-NetFirewallRule -DisplayName 'UxPlay ($_)' -Direction Inbound -Program '$_' -Action Allow -Profile Private -Protocol Any | Out-Null"
  }) -join '; '
  Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', $ps
  $netProfile = Get-NetConnectionProfile | Select-Object -First 1
  if ($netProfile -and $netProfile.NetworkCategory -ne 'Private') {
    Write-Warning "Your network '$($netProfile.Name)' is '$($netProfile.NetworkCategory)'. Set it to Private (Settings > Network & internet > Wi-Fi/Ethernet > Network profile type) or the iPhone will not discover the receiver."
  }
}

Step 'Done'
Write-Host "UxPlay is ready in $Vendor"
Write-Host "Test it alone with:  `"$Vendor\uxplay.exe`" -n `"iPhone Desktop`" -nh"
Write-Host 'Then start the app:   npm start'
