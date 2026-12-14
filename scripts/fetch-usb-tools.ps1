<#
  Downloads the tools for controlling the iPhone over the USB cable:
    vendor\go-ios\ios.exe          go-ios (open-source iOS device tool for Windows)
    vendor\wda\WebDriverAgent.ipa  Appium WebDriverAgent, packed as an .ipa for Sideloadly
  Used by the CI build and by setup-windows.ps1.
#>
param(
  [string]$GoIosVersion = 'v1.3.2',
  [string]$WdaVersion = 'v16.15.3',
  # A WebDriverAgentRunner-Runner.zip built with scripts/wda-patch (fast touches).
  # Without it, Appium's stock build is downloaded (works, but each touch is slow).
  [string]$WdaZip = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Root = Split-Path -Parent $PSScriptRoot
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("iphone-desktop-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force $tmp | Out-Null

Write-Host "Downloading go-ios $GoIosVersion"
$goZip = Join-Path $tmp 'go-ios-win.zip'
Invoke-WebRequest "https://github.com/danielpaulus/go-ios/releases/download/$GoIosVersion/go-ios-win.zip" -OutFile $goZip
$goDir = Join-Path $Root 'vendor\go-ios'
New-Item -ItemType Directory -Force $goDir | Out-Null
Expand-Archive $goZip -DestinationPath $goDir -Force
if (-not (Test-Path (Join-Path $goDir 'ios.exe'))) { throw 'ios.exe missing from go-ios download' }

$wdaTmpZip = Join-Path $tmp 'wda.zip'
if ($WdaZip) {
  Write-Host "Using WebDriverAgent build $WdaZip"
  Copy-Item $WdaZip $wdaTmpZip
} else {
  Write-Host "Downloading WebDriverAgent $WdaVersion"
  Invoke-WebRequest "https://github.com/appium/WebDriverAgent/releases/download/$WdaVersion/WebDriverAgentRunner-Runner.zip" -OutFile $wdaTmpZip
}
$payload = Join-Path $tmp 'Payload'
Expand-Archive $wdaTmpZip -DestinationPath $payload -Force
Get-ChildItem -Recurse -Directory $payload -Filter '*.dSYM' | Remove-Item -Recurse -Force   # debug symbols: not needed on the phone
$wdaDir = Join-Path $Root 'vendor\wda'
New-Item -ItemType Directory -Force $wdaDir | Out-Null
$ipa = Join-Path $wdaDir 'WebDriverAgent.ipa'
if (Test-Path $ipa) { Remove-Item $ipa }
# An .ipa is a zip with the .app inside a "Payload" folder. tar.exe ships with Windows 10/11.
Push-Location $tmp
tar.exe -c --format zip -f $ipa Payload
Pop-Location
$head = [IO.File]::ReadAllBytes($ipa)[0..1]
if (-not (Test-Path $ipa) -or $head[0] -ne 0x50 -or $head[1] -ne 0x4B) { throw 'could not create WebDriverAgent.ipa (not a zip)' }
Remove-Item -Recurse -Force $tmp
Invoke-WebRequest "https://raw.githubusercontent.com/appium/WebDriverAgent/$WdaVersion/LICENSE" -OutFile (Join-Path (Split-Path $ipa) 'LICENSE-WebDriverAgent.txt')
Write-Host "OK: $goDir\ios.exe and $ipa"
