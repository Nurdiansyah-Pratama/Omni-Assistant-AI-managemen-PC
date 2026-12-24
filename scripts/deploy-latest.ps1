param(
    [ValidateSet('all', 'omni', 'ghelper')]
    [string]$Target = 'all',
    [switch]$Build,
    [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$Workspace = Split-Path -Parent $PSScriptRoot

function Remove-PreviousArtifacts {
    param([string]$Folder, [string[]]$Patterns = @('*.exe', '*.bak', '*.zip', '*.old', '*.tmp'))
    if (-not (Test-Path $Folder)) {
        New-Item -ItemType Directory -Path $Folder -Force | Out-Null
        return
    }
    foreach ($pat in $Patterns) {
        Get-ChildItem -Path $Folder -Filter $pat -File -ErrorAction SilentlyContinue | ForEach-Object {
            Remove-Item -Path $_.FullName -Force -ErrorAction SilentlyContinue
        }
    }
}

function Start-DetachedGui {
    param([string]$ExePath)
    $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "`"$ExePath`"" }
    if ($res.ReturnValue -ne 0) {
        throw "Gagal menjalankan $ExePath (Win32_Process ReturnValue=$($res.ReturnValue))"
    }
    return $res.ProcessId
}

if ($Target -in @('all', 'omni')) {
    Write-Host '=== Deploying Omni Assistant (Clean Replace) ===' -ForegroundColor Cyan
    if ($Build) {
        npm --prefix $Workspace run build
        if ($LASTEXITCODE -ne 0) { throw "Omni frontend build gagal." }
        cargo build --release --manifest-path (Join-Path $Workspace 'src-tauri\Cargo.toml')
        if ($LASTEXITCODE -ne 0) { throw "Omni Rust release build gagal." }
    }

    $omniSrc = Join-Path $Workspace 'src-tauri\target\release\omni-assistant-rust.exe'
    if (-not (Test-Path $omniSrc)) { throw "Biner Omni tidak ditemukan: $omniSrc" }
    $omniVer = (Get-Item $omniSrc).VersionInfo.ProductVersion
    if ([string]::IsNullOrWhiteSpace($omniVer)) { $omniVer = '1.0.3' }
    $omniVerClean = ($omniVer -split '[^0-9.]')[0]

    $omniInstallDir = Join-Path $env:LOCALAPPDATA 'Programs\Omni Assistant'
    $omniReleaseDir = Join-Path $Workspace 'release'

    Get-Process -Name 'Omni Assistant', 'omni-assistant-rust' -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Milliseconds 800

    Remove-PreviousArtifacts -Folder $omniInstallDir
    Remove-PreviousArtifacts -Folder $omniReleaseDir

    $omniDst = Join-Path $omniInstallDir 'Omni Assistant.exe'
    $omniPortable = Join-Path $omniReleaseDir "Omni-Assistant-v$omniVerClean-Rust-Portable.exe"
    Copy-Item -Path $omniSrc -Destination $omniDst -Force
    Copy-Item -Path $omniSrc -Destination $omniPortable -Force

    Write-Host "  Terpasang : $omniDst (v$omniVerClean)" -ForegroundColor Green
    Write-Host "  Portable  : $omniPortable" -ForegroundColor Green

    if (-not $NoLaunch) {
        $pid1 = Start-DetachedGui -ExePath $omniDst
        Write-Host "  Berjalan  : PID $pid1" -ForegroundColor DarkGray
    }
}

if ($Target -in @('all', 'ghelper')) {
    Write-Host '=== Deploying G-Helper Omni Edition (Rust Hybrid · Clean Replace) ===' -ForegroundColor Cyan
    $ghRustManifest = Join-Path $Workspace 'g-helper-omni\rust-core\Cargo.toml'
    $ghRustDll = Join-Path $Workspace 'g-helper-omni\rust-core\target\release\ghelper_native.dll'
    $ghProj = Join-Path $Workspace 'g-helper-omni\app\GHelper.csproj'
    $ghPublishDir = Join-Path $Workspace 'g-helper-omni\app\bin\x64\Release\net10.0-windows\win-x64\publish'
    if ($Build) {
        if (Test-Path $ghRustManifest) {
            Write-Host '  Building Native Rust Core (ghelper_native.dll)...' -ForegroundColor DarkCyan
            cargo build --release --manifest-path $ghRustManifest
            if ($LASTEXITCODE -ne 0) { throw "G-Helper Rust core build gagal." }
        }
        Remove-PreviousArtifacts -Folder $ghPublishDir -Patterns @('*.exe', '*.dll', '*.zip', '*.bak', '*.old', '*.config')
        dotnet publish $ghProj -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -p:Platform=x64
        if ($LASTEXITCODE -ne 0) { throw "G-Helper dotnet publish gagal." }
    } else {
        Remove-PreviousArtifacts -Folder $ghPublishDir -Patterns @('*.zip', '*.bak', '*.old', '*.config')
    }

    $ghSrc = Join-Path $ghPublishDir 'GHelper.exe'
    if (-not (Test-Path $ghSrc)) { throw "Biner G-Helper tidak ditemukan: $ghSrc" }
    $ghVer = (Get-Item $ghSrc).VersionInfo.FileVersion
    if ([string]::IsNullOrWhiteSpace($ghVer)) { $ghVer = '0.303' }

    $ghInstallDir = Join-Path $env:LOCALAPPDATA 'Programs\GHelper'

    Get-Process -Name 'GHelper' -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Milliseconds 800

    Remove-PreviousArtifacts -Folder $ghInstallDir -Patterns @('*.exe', '*.dll', '*.bak', '*.zip', '*.old', '*.tmp')

    $ghDst = Join-Path $ghInstallDir 'GHelper.exe'
    Copy-Item -Path $ghSrc -Destination $ghDst -Force
    $dllSrc = if (Test-Path (Join-Path $ghPublishDir 'ghelper_native.dll')) { Join-Path $ghPublishDir 'ghelper_native.dll' } else { $ghRustDll }
    if (Test-Path $dllSrc) {
        Copy-Item -Path $dllSrc -Destination (Join-Path $ghInstallDir 'ghelper_native.dll') -Force
        $dllKb = [math]::Round((Get-Item $dllSrc).Length / 1KB, 1)
        Write-Host "  Rust Core : ghelper_native.dll ($dllKb KB)" -ForegroundColor Magenta
    }

    $regPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\GHelperOmniEdition'
    if (Test-Path $regPath) {
        Set-ItemProperty -Path $regPath -Name DisplayVersion -Value "$ghVer-omni"
    }

    Write-Host "  Terpasang : $ghDst (v$ghVer-omni)" -ForegroundColor Green

    if (-not $NoLaunch) {
        $pid2 = Start-DetachedGui -ExePath $ghDst
        Write-Host "  Berjalan  : PID $pid2" -ForegroundColor DarkGray
    }
}

if (-not $NoLaunch) {
    Start-Sleep -Milliseconds 2500
    if ($Target -in @('all', 'omni')) {
        try {
            $h = Invoke-RestMethod -Uri 'http://127.0.0.1:38421/health' -TimeoutSec 3
            Write-Host ("  Omni Live : " + ($h | ConvertTo-Json -Compress)) -ForegroundColor Green
        } catch {
            Write-Warning "Omni bridge belum merespons di 127.0.0.1:38421"
        }
    }
    if ($Target -in @('all', 'ghelper')) {
        try {
            $h = Invoke-RestMethod -Uri 'http://127.0.0.1:38422/health' -TimeoutSec 3
            Write-Host ("  G-Helper  : " + ($h | ConvertTo-Json -Compress)) -ForegroundColor Green
        } catch {
            Write-Warning "G-Helper bridge belum merespons di 127.0.0.1:38422"
        }
    }
}
