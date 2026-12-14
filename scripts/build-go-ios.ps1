# Builds go-ios (ios.exe) from source with one fix: trust Apple's root CA for
# gs.apple.com (developer disk image signing), so iOS 17+ devices can mount the
# developer image on PCs whose trust store lacks "Apple Root CA".
# Needs Go and Git. Output: vendor\go-ios\ios.exe
param([string]$Ref = 'v1.3.2', [switch]$LiveTest)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path $root 'tmp\go-ios-src'
$out = Join-Path $root 'vendor\go-ios'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
git clone --quiet --depth 1 --branch $Ref https://github.com/danielpaulus/go-ios $work
if ($LASTEXITCODE) { throw 'git clone go-ios failed' }

$im = Join-Path $work 'ios\imagemounter'
$cer = Join-Path $im 'apple_root_ca.cer'
Invoke-WebRequest -UseBasicParsing -Uri 'https://www.apple.com/appleca/AppleIncRootCertificate.cer' -OutFile $cer
$sha = (Get-FileHash -Algorithm SHA256 $cer).Hash.ToLower()
$expected = 'b0b1730ecbc7ff4505142c49f1295e6eda6bcaed7e2c68c5be91b5a11001f024'
if ($sha -ne $expected) { throw "Apple Root CA fingerprint mismatch: $sha" }
Copy-Item (Join-Path $PSScriptRoot 'go-ios-patch\tss_roots.go') $im
Copy-Item (Join-Path $PSScriptRoot 'go-ios-patch\tss_roots_live_test.go') $im

$tss = Join-Path $im 'tss.go'
$src = Get-Content -Raw $tss
if ($src -notmatch 'Transport:\s+http\.DefaultTransport,') { throw 'tss.go layout changed; update the patch' }
$src = $src -replace 'Transport:\s+http\.DefaultTransport,', 'Transport: tssTransport(),'
[IO.File]::WriteAllText($tss, $src)
$main = Join-Path $work 'main.go'
[IO.File]::WriteAllText($main, ((Get-Content -Raw $main) -replace '"local-build"', ('"' + $Ref.TrimStart('v') + '-iphone-desktop"')))

Push-Location $work
try {
  if ($LiveTest) {
    $env:GS_APPLE_LIVE = '1'
    go test -count=1 -v -run TestGsAppleTLSLive ./ios/imagemounter/
    if ($LASTEXITCODE) { throw 'gs.apple.com TLS test failed' }
  }
  New-Item -ItemType Directory -Force $out | Out-Null
  go build -trimpath -ldflags='-s -w' -o (Join-Path $out 'ios.exe') .
  if ($LASTEXITCODE) { throw 'go build failed' }
} finally { Pop-Location }
Copy-Item (Join-Path $work 'LICENSE') (Join-Path $out 'LICENSE-go-ios.txt') -Force
Write-Host "OK: $(Join-Path $out 'ios.exe')"
