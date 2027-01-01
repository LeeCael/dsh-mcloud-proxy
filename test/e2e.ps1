# End-to-end capture test. Runs entirely against local fake servers (no internet, no real account).
# PowerShell 5.1 compatible. Usage: powershell -NoProfile -ExecutionPolicy Bypass -File test\e2e.ps1
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$electron = 'D:\DeepSeek Harness\DeepSeek Harness.exe'
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
if (-not (Test-Path $chrome)) { $chrome = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' }
$work = Join-Path $env:TEMP ('mcloud-e2e-' + [guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $work | Out-Null
$runtime = Join-Path $work 'runtime'; New-Item -ItemType Directory -Path $runtime | Out-Null
$oldAuth = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('mobile:13800138000:old-expired-token-value'))
'{"authorization":"' + $oldAuth + '"}' | Set-Content -Encoding ASCII (Join-Path $runtime 'config.json')

# 1) fixture servers
$fixtureOut = Join-Path $work 'fixture.json'
$fixture = Start-Process -FilePath 'node' -ArgumentList @((Join-Path $here 'servers.mjs'), 'header,token') -WorkingDirectory $here -RedirectStandardOutput $fixtureOut -RedirectStandardError (Join-Path $work 'fixture.err') -WindowStyle Hidden -PassThru
Start-Sleep -Milliseconds 1200
$fxText = ''
for ($i = 0; $i -lt 30 -and -not $fxText; $i++) { Start-Sleep -Milliseconds 200; if (Test-Path $fixtureOut) { $fxText = (Get-Content -Raw $fixtureOut) } ; if (-not $fxText -and $fixture.HasExited) { break } }
if (-not $fxText) { Write-Host 'fixture failed'; Get-Content (Join-Path $work 'fixture.err') -ErrorAction SilentlyContinue; Stop-Process -Id $fixture.Id -Force -ErrorAction SilentlyContinue; exit 1 }
$fx = $fxText | ConvertFrom-Json
Write-Host ("mock proxy port={0}; sites: {1}" -f $fx.proxyPort, (($fx.sites | ForEach-Object { $_.mode + '=' + $_.port }) -join ', '))

$headless = @('--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-sync','--disable-extensions')
$browserProc = $null
$failures = 0

function Invoke-Case {
  param([string]$Mode, [int]$ExpectOk, [string]$ExpectSource, [string]$ExpectMask, [bool]$AllowLocal = $true, [int]$Timeout = 30, [int]$Port = 0)
  $site = $fx.sites | Where-Object { $_.mode -eq $Mode } | Select-Object -First 1
  if (-not $Port) {
    $Port = 9300 + (Get-Random -Minimum 0 -Maximum 400)
  }
  $profileDir = Join-Path $work ('chrome-' + $Mode + '-' + (Get-Random))
  $tag = $Mode + '-' + $Port
  $b = Start-Process -FilePath $chrome -ArgumentList ($headless + @("--remote-debugging-port=$Port", "--user-data-dir=$profileDir", 'about:blank')) -PassThru -WindowStyle Hidden
  Start-Sleep -Milliseconds 1500
  $outFile = Join-Path $work ('result-' + $tag + '.json')
  $argsFile = Join-Path $work ('args-' + $tag + '.json')
  $payload = @{ runtimeDir = $runtime; base = ('http://127.0.0.1:' + $fx.proxyPort); captureUrl = ($site.base + '/w/#/'); attachedPort = $Port; timeoutSec = $Timeout; out = $outFile; allowLocalTest = $AllowLocal } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText($argsFile, $payload, (New-Object Text.UTF8Encoding($false)))
  $env:MCLOUD_CAPTURE_ARGS = ''
  $env:MCLOUD_CAPTURE_ARGS_FILE = $argsFile
  $env:ELECTRON_RUN_AS_NODE = '1'
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $electron
  $psi.Arguments = '"' + (Join-Path $root 'lib\capture-runner.mjs') + '"'
  $psi.WorkingDirectory = $root
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $errTask = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit(($Timeout + 25) * 1000)) { try { $p.Kill() } catch {}; Write-Host "[$tag] RUNNER TIMEOUT" }
  $err = $errTask.Result
  try { Stop-Process -Id $b.Id -Force -ErrorAction SilentlyContinue } catch {}
  $result = $null
  if (Test-Path $outFile) { try { $result = Get-Content -Raw -Encoding UTF8 $outFile | ConvertFrom-Json } catch {} }
  if (-not $result) {
    Write-Host ("[{0}] FAIL no result. runner stderr tail: {1}" -f $tag, ($err -replace "`r?`n", ' | '))
    $script:failures++
    return
  }
  $ok = 0; if ($result.ok) { $ok = 1 }
  $problems = @()
  if ($ok -ne $ExpectOk) { $problems += "ok=$ok expected $ExpectOk" }
  if ($ExpectSource -and $result.source -ne $ExpectSource) { $problems += "source=$($result.source) expected $ExpectSource" }
  if ($ExpectMask -and $result.accountMasked -ne $ExpectMask) { $problems += "mask=$($result.accountMasked)" }
  $raw = Get-Content -Raw -Encoding UTF8 $outFile
  if ($raw -match 'eyJ-test-login|Basic ') { $problems += 'LEAK: credential material in result file' }
  if ($problems.Count) { $script:failures++; Write-Host ("[{0}] FAIL {1} | result={2}" -f $tag, ($problems -join '; '), $raw) }
  else { Write-Host ("[{0}] PASS ok={1} source={2} mask={3} expires={4} elapsedMs={5} error={6}" -f $tag, $result.ok, $result.source, $result.accountMasked, $result.expiresAt, $result.elapsedMs, $result.error) }
}

try {
  Invoke-Case -Mode 'header' -ExpectOk 1 -ExpectSource 'authorization:fetch' -ExpectMask '138****8000'
  Invoke-Case -Mode 'token' -ExpectOk 1 -ExpectSource 'token:json' -ExpectMask '138****8000'
  # Production hook (no local-test allowance) must ignore the non-yun page entirely.
  Invoke-Case -Mode 'header' -ExpectOk 0 -AllowLocal $false -Timeout 5
} finally {
  Stop-Process -Id $fixture.Id -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 400
  try { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue } catch {}
}
if ($failures -gt 0) { Write-Host "E2E FAILED ($failures)"; exit 1 }
Write-Host 'E2E OK'
