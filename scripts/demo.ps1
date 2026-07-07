# One-command proof-of-concept demo launcher (Windows / PowerShell).
#
#   1. Installs/links workspaces (idempotent).
#   2. Runs the cross-sectional evaluation harness (writes apps/demo/public/report.json).
#   3. Runs the Python longitudinal evaluation if Python is available (non-fatal if not).
#   4. Boots the API + all three client surfaces + the demo hub on PGlite, auto-seeded.
#
# Then open http://localhost:3000/  (redirects to the demo hub).
#
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\demo.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# Load a root .env (if present) into this session, so secrets like ANTHROPIC_API_KEY live in one file
# instead of being re-exported every time. KEY=VALUE per line; # comments and blanks ignored.
$envFile = Join-Path $root ".env"
if (Test-Path $envFile) {
  Write-Host "Loading environment from .env" -ForegroundColor Cyan
  foreach ($line in Get-Content $envFile) {
    $t = $line.Trim()
    if ($t -and -not $t.StartsWith("#") -and $t.Contains("=")) {
      $i = $t.IndexOf("=")
      $name = $t.Substring(0, $i).Trim()
      $val = $t.Substring($i + 1).Trim().Trim('"').Trim("'")
      if ($name) { Set-Item -Path "Env:$name" -Value $val }
    }
  }
}

Write-Host "`n[1/4] Linking workspaces (npm install)..." -ForegroundColor Cyan
npm install | Out-Null

Write-Host "[2/4] Running cross-sectional evaluation harness..." -ForegroundColor Cyan
npm run eval -w @dp/eval

Write-Host "[3/4] Running longitudinal decline evaluation (Python)..." -ForegroundColor Cyan
$venvPy = Join-Path $root "services\analytics\.venv\Scripts\python.exe"
$py = if (Test-Path $venvPy) { $venvPy } elseif (Get-Command python -ErrorAction SilentlyContinue) { "python" } else { $null }
if ($py) {
  try { & $py (Join-Path $root "services\analytics\eval_longitudinal.py") }
  catch { Write-Host "  Longitudinal eval failed (skipping): $($_.Exception.Message)" -ForegroundColor Yellow }
  # OASIS fusion eval — only if the (gitignored, DUA-restricted) dataset is present locally.
  if (Test-Path (Join-Path $root "data\oasis_cross-sectional-5708aa0a98d82080.xlsx")) {
    try { & $py (Join-Path $root "sandbox\oasis\oasis_fusion_sandbox.py") }
    catch { Write-Host "  OASIS eval failed (skipping): $($_.Exception.Message)" -ForegroundColor Yellow }
  } else {
    Write-Host "  OASIS dataset not present - skipping (local dev only; the report page handles its absence)." -ForegroundColor Yellow
  }
} else {
  Write-Host "  Python not found - skipping longitudinal + OASIS arms (the report page handles their absence)." -ForegroundColor Yellow
}

Write-Host "[4/4] Booting the platform (PGlite + demo seed)..." -ForegroundColor Cyan
# PGlite data dir MUST live outside OneDrive (sync corrupts the WASM data dir).
$env:DP_PGLITE_DIR = Join-Path $env:LOCALAPPDATA "dp-pglite"
$env:DP_DEMO_SEED = "1"
if ($env:NODE_ENV -eq "production") { Remove-Item Env:\NODE_ENV }

# The conversational chat (the centerpiece) needs an Anthropic API key. Warn loudly if missing.
if ([string]::IsNullOrWhiteSpace($env:ANTHROPIC_API_KEY)) {
  Write-Host "`n  WARNING: ANTHROPIC_API_KEY is not set - the live chat will be DISABLED." -ForegroundColor Yellow
  Write-Host "  Before the demo, run:  `$env:ANTHROPIC_API_KEY = 'sk-ant-...'  then re-run this script.`n" -ForegroundColor Yellow
} else {
  Write-Host "  Anthropic key detected - live conversational chat enabled." -ForegroundColor Green
}

Write-Host "`n  Open:  http://localhost:3000/" -ForegroundColor Green
Write-Host "    employee   /app" -ForegroundColor Green
Write-Host "    employer   /employer" -ForegroundColor Green
Write-Host "    clinician  /clinician-app" -ForegroundColor Green
Write-Host "    report     /demo/report.html`n" -ForegroundColor Green

npm run start -w @dp/api
