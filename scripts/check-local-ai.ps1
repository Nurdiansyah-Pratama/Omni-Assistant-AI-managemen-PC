<#
.SYNOPSIS
  Hardware-Aware Local AI (Ollama) Health Check & Safe Updater for Omni Assistant.
  - Detects actual laptop CPU, RAM, and dedicated GPU vs integrated GPU (e.g., Intel Iris Xe).
  - Never installs heavy models that would overload CPU thermals or RAM.
  - Checks Ollama runtime updates via winget, checks local model digest freshness against
    registry.ollama.ai, enforces low-RAM idle tuning (KEEP_ALIVE=2m, MAX_LOADED=1, KV=q8_0),
    and keeps Omni Assistant's vision-settings.json synchronized.
.PARAMETER AutoUpdate
  Actually apply Ollama winget upgrade and pull newer model digests if available.
  Without -AutoUpdate, runs as a safe read-only audit report.
#>
param(
    [switch]$AutoUpdate
)

$ErrorActionPreference = 'Continue'

Write-Host "=== Hardware-Aware Local AI Check (Omni Assistant) ===" -ForegroundColor Cyan

# 1. Detect laptop hardware profile
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name, NumberOfCores, NumberOfLogicalProcessors
$cs  = Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory, Model
$gpus = @(Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM)
$ramGb = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
$hasDedicatedGpu = @($gpus | Where-Object { $_.Name -match 'NVIDIA|GeForce|RTX|GTX|Radeon RX' }).Count -gt 0

# Hardware-safe model ceiling (prevents thermal throttling & RAM bloat)
if ($hasDedicatedGpu -and $ramGb -ge 16) {
    $tier = 'Dedicated GPU (>=16 GB RAM)'
    $recommendedModel = 'qwen3.5:9b'
    $maxModelSizeGb = 7.5
} elseif ($ramGb -ge 16) {
    $tier = 'CPU / Integrated GPU (16-24+ GB RAM)'
    $recommendedModel = 'qwen3.5:4b'
    $maxModelSizeGb = 4.5
} else {
    $tier = 'CPU / Integrated GPU (<16 GB RAM)'
    $recommendedModel = 'qwen3.5:2b'
    $maxModelSizeGb = 2.8
}

Write-Host ("Laptop      : {0}" -f $cs.Model)
Write-Host ("CPU         : {0} ({1}C/{2}T)" -f $cpu.Name, $cpu.NumberOfCores, $cpu.NumberOfLogicalProcessors)
Write-Host ("RAM / GPU   : {0} GB RAM | Dedicated GPU: {1}" -f $ramGb, $hasDedicatedGpu)
Write-Host ("Safe Tier   : {0} -> Target: {1} (max {2} GB)" -f $tier, $recommendedModel, $maxModelSizeGb) -ForegroundColor Green

# 2. Check Ollama engine version & winget availability
$ollamaCmd = Get-Command ollama -ErrorAction SilentlyContinue
if (-not $ollamaCmd) {
    Write-Warning "Ollama belum terpasang. Pasang via: winget install Ollama.Ollama"
    exit 1
}

$curVerRaw = (ollama --version 2>&1) -join ' '
$verMatch = [regex]::Match($curVerRaw, '\d+\.\d+\.\d+')
$curVerDisplay = if ($verMatch.Success) { "v$($verMatch.Value)" } else { $curVerRaw.Trim() }
Write-Host ("Ollama CLI  : {0}" -f $curVerDisplay)

$wingetOut = (winget upgrade --id Ollama.Ollama --accept-source-agreements 2>&1) -join "`n"
$needsEngineUpdate = $wingetOut -match 'Ollama\.Ollama\s+[\d\.]+\s+[\d\.]+'
if ($needsEngineUpdate) {
    Write-Host "Update Ollama tersedia via winget!" -ForegroundColor Yellow
    if ($AutoUpdate) {
        Write-Host "Memperbarui Ollama via winget..." -ForegroundColor Cyan
        winget upgrade --id Ollama.Ollama --silent --accept-package-agreements --accept-source-agreements
    }
} else {
    Write-Host "Ollama Engine: Sudah versi terbaru." -ForegroundColor Green
}

# 3. Verify & enforce low-RAM / low-thermal environment tuning
$desiredEnv = [ordered]@{
    'OLLAMA_KEEP_ALIVE'        = '2m'
    'OLLAMA_MAX_LOADED_MODELS' = '1'
    'OLLAMA_NUM_PARALLEL'      = '1'
    'OLLAMA_FLASH_ATTENTION'   = '1'
    'OLLAMA_KV_CACHE_TYPE'     = 'q8_0'
}
$envChanged = $false
$envMissingOrDifferent = $false
foreach ($k in $desiredEnv.Keys) {
    $cur = [Environment]::GetEnvironmentVariable($k, 'User')
    if ($cur -ne $desiredEnv[$k]) {
        $envMissingOrDifferent = $true
        if ($AutoUpdate) {
            [Environment]::SetEnvironmentVariable($k, $desiredEnv[$k], 'User')
            Write-Host ("Applied tuning: {0}={1}" -f $k, $desiredEnv[$k]) -ForegroundColor Cyan
            $envChanged = $true
        } else {
            Write-Host ("Tuning rekomendasi: {0}={1} (saat ini: {2})" -f $k, $desiredEnv[$k], $(if ($cur) { $cur } else { 'unset' })) -ForegroundColor Yellow
        }
    }
}
if (-not $envMissingOrDifferent) {
    Write-Host "RAM Tuning  : KEEP_ALIVE=2m | MAX_LOADED=1 | NUM_PARALLEL=1 | KV_CACHE=q8_0 (Optimal)" -ForegroundColor Green
} elseif ($envChanged) {
    Write-Host "Merestart Ollama agar tuning hemat RAM langsung aktif..." -ForegroundColor Cyan
    Get-Process -Name 'ollama', 'ollama app' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
    $ollamaAppExe = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama app.exe'
    if (Test-Path $ollamaAppExe) {
        Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "`"$ollamaAppExe`"" } | Out-Null
        Start-Sleep -Seconds 3
    }
}

# 4. Check installed local models & remote manifest size/digest
$liveTags = $null
$ollamaOnline = $false
try {
    $liveTags = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 3
    $ollamaOnline = $true
} catch {
    Write-Warning "Service Ollama sedang tidur/offline di 127.0.0.1:11434 (membaca manifest lokal dari disk)."
}

$installedModels = @()
if ($liveTags -and $liveTags.models) {
    $installedModels = @($liveTags.models)
    Write-Host "Model Terpasang:" -ForegroundColor Cyan
    foreach ($m in $installedModels) {
        $szGb = if ($m.size -ge 1MB) { "{0} GB" -f ([math]::Round($m.size / 1GB, 2)) } else { "cloud" }
        Write-Host ("  - {0} ({1})" -f $m.name, $szGb)
    }
}

# Also inspect currently loaded models in RAM (should be 0 MB when idle)
if ($ollamaOnline) {
    try {
        $ps = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/ps' -TimeoutSec 3
        if ($ps.models -and $ps.models.Count -gt 0) {
            $loadedNames = ($ps.models | ForEach-Object { "{0} ({1} GB RAM)" -f $_.name, ([math]::Round($_.size / 1GB, 2)) }) -join ', '
            Write-Host ("RAM Aktif    : {0}" -f $loadedNames) -ForegroundColor Yellow
        } else {
            Write-Host "RAM Aktif    : 0 MB (idle - model otomatis unload setelah 2 menit)" -ForegroundColor Green
        }
    } catch {}
}

# Check target model manifest on registry.ollama.ai vs local disk manifest
$parts = $recommendedModel.Split(':')
$modelsRoot = if ($env:OLLAMA_MODELS) { $env:OLLAMA_MODELS } else { Join-Path $env:USERPROFILE '.ollama\models' }
$localManifestPath = Join-Path $modelsRoot ("manifests\registry.ollama.ai\library\{0}\{1}" -f $parts[0], $parts[1])
$localConfigDigest = $null
if (Test-Path $localManifestPath) {
    try {
        $lm = Get-Content $localManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $localConfigDigest = ($lm.config.digest -replace '^sha256:', '').Substring(0, 12)
    } catch {}
}

$manifestUrl = "https://registry.ollama.ai/v2/library/$($parts[0])/manifests/$($parts[1])"
try {
    $m = Invoke-RestMethod -Uri $manifestUrl -Headers @{ Accept = 'application/vnd.docker.distribution.manifest.v2+json' } -TimeoutSec 10
    $remoteGb = [math]::Round((($m.layers | Measure-Object -Property size -Sum).Sum) / 1GB, 2)
    $remoteConfigDigest = ($m.config.digest -replace '^sha256:', '').Substring(0, 12)
    $installedTarget = $installedModels | Where-Object { $_.name -eq $recommendedModel } | Select-Object -First 1
    $isInstalled = ($null -ne $installedTarget) -or ($null -ne $localConfigDigest)

    if ($remoteGb -gt $maxModelSizeGb) {
        Write-Warning ("Model {0} ({1} GB) melebihi batas aman laptop ({2} GB); update dilewati." -f $recommendedModel, $remoteGb, $maxModelSizeGb)
    } elseif (-not $isInstalled) {
        Write-Host ("Model rekomendasi {0} ({1} GB) belum terpasang." -f $recommendedModel, $remoteGb) -ForegroundColor Yellow
        if ($AutoUpdate) {
            ollama pull $recommendedModel
        }
    } elseif ($localConfigDigest -eq $remoteConfigDigest) {
        Write-Host ("Target Model : {0} ({1} GB) -> Sudah versi terbaru (digest={2})" -f $recommendedModel, $remoteGb, $localConfigDigest) -ForegroundColor Green
    } else {
        Write-Host ("Update model tersedia untuk {0}: local={1} -> remote={2} ({3} GB)" -f $recommendedModel, $localConfigDigest, $remoteConfigDigest, $remoteGb) -ForegroundColor Yellow
        if ($AutoUpdate) {
            ollama pull $recommendedModel
        }
    }
} catch {
    Write-Warning ("Gagal memeriksa manifest online Ollama: {0}" -f $_.Exception.Message)
}

# 5. Verify Omni Assistant active ollamaModel matches recommended local model
$cfgPath = Join-Path $env:APPDATA 'omni-assistant\vision-settings.json'
if (Test-Path $cfgPath) {
    $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    Write-Host ("Omni Config  : ollamaModel={0} (provider={1})" -f $cfg.ollamaModel, $cfg.provider)
    if ($AutoUpdate -and $cfg.ollamaModel -ne $recommendedModel) {
        $cfg.ollamaModel = $recommendedModel
        [System.IO.File]::WriteAllText($cfgPath, ($cfg | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
        Write-Host ("Sinkronisasi Omni ollamaModel -> {0}" -f $recommendedModel) -ForegroundColor Green
    }
}

Write-Host "=== Selesai ===" -ForegroundColor Cyan
