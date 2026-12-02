<#
.SYNOPSIS
    Installs/starts Docker Desktop (if needed), launches WAHA (devlikeapro/waha) on port 3001,
    syncs the API key with Desktop\rekov\config.json, and opens http://localhost:3001/ for QR scan.
#>
[CmdletBinding()]
param(
    [string]$TestPhone = "7001687569",
    [switch]$NonInteractive
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigPath = Join-Path $RepoRoot "config.json"
$WpConfigPath = Join-Path $RepoRoot "wp.json"

function Get-OrCreateWahaConfig {
    $pyScript = @'
import json, os, secrets, sys
cfg_path, wp_path = sys.argv[1], sys.argv[2]
d = {}
if os.path.isfile(cfg_path):
    with open(cfg_path, "r", encoding="utf-8") as f:
        d = json.load(f)
wp = {}
if os.path.isfile(wp_path):
    with open(wp_path, "r", encoding="utf-8") as f:
        wp = json.load(f)
wp_w = wp.get("waha") if isinstance(wp.get("waha"), dict) else {}
w = d.get("waha") if isinstance(d.get("waha"), dict) else {}
w.setdefault("enabled", True)
w["base_url"] = str(wp_w.get("base_url") or w.get("base_url") or "http://localhost:3001")
w["session"] = str(wp_w.get("session") or w.get("session") or "default")
w["default_country_code"] = str(wp_w.get("default_country_code") or wp.get("default_country_code") or w.get("default_country_code") or "91")
created = False
api_key = str(wp_w.get("api_key") or w.get("api_key") or d.get("WAHA_API_KEY") or "").strip()
if not api_key or api_key in ("your-waha-api-key", "your-secret-api-key"):
    api_key = "rekov-waha-" + secrets.token_hex(12)
    created = True
w["api_key"] = api_key
d["waha"] = w
d["WAHA_API_KEY"] = api_key
if created or not os.path.isfile(cfg_path):
    with open(cfg_path, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=2)
print(json.dumps({"api_key": w["api_key"], "session": w["session"], "created": created}))
'@
    $jsonOut = $pyScript | python - $ConfigPath $WpConfigPath
    if ($LASTEXITCODE -ne 0 -or -not $jsonOut) {
        throw "Failed to read or initialize WAHA config in $ConfigPath"
    }
    $parsed = $jsonOut | ConvertFrom-Json
    if ($parsed.created) {
        Write-Host "[OK] Saved generated WAHA API key to config.json" -ForegroundColor Green
    } else {
        Write-Host "[OK] Using WAHA API key from config.json" -ForegroundColor Green
    }
    return $parsed
}

function Ensure-DockerCli {
    $dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
    if ($dockerCmd) {
        return $dockerCmd.Source
    }

    $defaultExe = "C:\Program Files\Docker\Docker\resources\bin\docker.exe"
    if (Test-Path $defaultExe) {
        $env:Path = "$(Split-Path $defaultExe);$env:Path"
        return $defaultExe
    }

    $localInstaller = Join-Path $env:USERPROFILE "Downloads\Docker Desktop Installer.exe"
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if (Test-Path $localInstaller) {
        Write-Host "[*] Running downloaded Docker Desktop Installer (approve UAC prompt if shown)..." -ForegroundColor Yellow
        $installArgs = @("install", "--quiet", "--accept-license", "--backend=wsl-2")
        if ($isAdmin) {
            $proc = Start-Process -FilePath $localInstaller -ArgumentList $installArgs -Wait -PassThru
        } else {
            $proc = Start-Process -FilePath $localInstaller -ArgumentList $installArgs -Verb RunAs -Wait -PassThru
        }
        if ($proc.ExitCode -eq 3010) {
            Write-Host "[!] Docker Desktop installed, Windows requested a sign-out/reboot for full group permissions." -ForegroundColor Yellow
        } elseif ($proc.ExitCode -ne 0) {
            throw "Docker Desktop Installer exited with code $($proc.ExitCode)."
        }
    } else {
        Write-Host "[*] Docker Desktop is not installed. Installing via winget (approve UAC prompt if shown)..." -ForegroundColor Yellow
        winget install -e --id Docker.DockerDesktop --accept-source-agreements --accept-package-agreements
        if ($LASTEXITCODE -ne 0) {
            throw "Docker Desktop installation failed or was cancelled (exit code $LASTEXITCODE)."
        }
    }

    if (Test-Path $defaultExe) {
        $env:Path = "$(Split-Path $defaultExe);$env:Path"
        return $defaultExe
    }

    throw "Docker Desktop installed, but docker.exe is not in PATH yet. Please sign out/reboot or open a new terminal and re-run setup-waha.ps1."
}

function Test-DockerDaemonReady {
    param([string]$DockerExe)

    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $null = cmd /c "`"$DockerExe`" info >nul 2>&1"
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

function Wait-ForDockerDaemon {
    param([string]$DockerExe)

    $desktopExe = "C:\Program Files\Docker\Docker\Docker Desktop.exe"
    if (-not (Test-DockerDaemonReady -DockerExe $DockerExe)) {
        if (Test-Path $desktopExe) {
            Write-Host "[*] Starting Docker Desktop..." -ForegroundColor Yellow
            Start-Process -FilePath $desktopExe
        }
        Write-Host "[*] Waiting for Docker engine to become ready (up to 180s)..." -ForegroundColor Yellow
        $deadline = (Get-Date).AddSeconds(180)
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Seconds 3
            if (Test-DockerDaemonReady -DockerExe $DockerExe) {
                Write-Host "[OK] Docker daemon is running." -ForegroundColor Green
                return
            }
        }
        throw "Docker Desktop did not become ready within 180 seconds. Finish Docker Desktop onboarding/terms (or reboot if Windows asked) and re-run setup-waha.ps1."
    }
    Write-Host "[OK] Docker daemon is running." -ForegroundColor Green
}

$wahaCfg = Get-OrCreateWahaConfig
$apiKey = [string]$wahaCfg.api_key
$sessionName = if ([string]::IsNullOrWhiteSpace($wahaCfg.session)) { "default" } else { [string]$wahaCfg.session }

$dockerExe = Ensure-DockerCli
Wait-ForDockerDaemon -DockerExe $dockerExe

Write-Host "[*] Launching devlikeapro/waha on host port 3001 (container port 3000)..." -ForegroundColor Cyan
$prevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $existing = & $dockerExe ps -a --filter "name=^/waha$" --format "{{.ID}}" 2>$null
    if ($existing) {
        $null = cmd /c "`"$dockerExe`" rm -f waha >nul 2>&1"
    }

    & $dockerExe run -d `
        --name waha `
        --restart unless-stopped `
        -p 3001:3000 `
        -v rekov-waha-sessions:/app/.sessions `
        -e "WHATSAPP_API_KEY=$apiKey" `
        -e "WHATSAPP_DEFAULT_ENGINE=WEBJS" `
        devlikeapro/waha 2>&1 | ForEach-Object { Write-Host $_ }
    $runCode = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $prevEap
}

if ($runCode -ne 0) {
    throw "Failed to start WAHA container (exit code $runCode)."
}

# Push config to running Rekov backend if port 3000 is online
try {
    $syncBody = @{
        enabled = $true
        base_url = "http://localhost:3001"
        api_key = $apiKey
        session = $sessionName
    } | ConvertTo-Json
    Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/v1/settings/waha" -Method Put -ContentType "application/json" -Body $syncBody -TimeoutSec 5 | Out-Null
    Write-Host "[OK] Synced WAHA config with live Rekov server on port 3000." -ForegroundColor Green
} catch {
    Write-Host "[!] Rekov server on port 3000 not reachable right now; config.json is saved for next launch." -ForegroundColor Yellow
}

# Wait briefly for WAHA HTTP server to accept connections on port 3001
$wahaDeadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $wahaDeadline) {
    try {
        Invoke-WebRequest -Uri "http://127.0.0.1:3001/" -UseBasicParsing -TimeoutSec 2 | Out-Null
        break
    } catch {
        Start-Sleep -Seconds 2
    }
}

Write-Host ""
Write-Host "=========================================================" -ForegroundColor Green
Write-Host " WAHA is running on http://localhost:3001/" -ForegroundColor Green
Write-Host " 1) Scan the WhatsApp QR code at http://localhost:3000/api/v1/bot/whatsapp/connect" -ForegroundColor White
Write-Host " 2) Return here and press Enter to send a test DM to $TestPhone." -ForegroundColor White
Write-Host "=========================================================" -ForegroundColor Green
try {
    Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/v1/bot/whatsapp/session/start" -Method Post -TimeoutSec 10 | Out-Null
} catch {}
try {
    Start-Process "http://localhost:3000/api/v1/bot/whatsapp/connect"
} catch {
    Start-Process "http://localhost:3001/"
}

if ($NonInteractive) {
    Write-Host "[*] NonInteractive mode: scan QR at http://localhost:3001/, then send a test DM via POST /api/v1/bot/whatsapp/send." -ForegroundColor Yellow
    return
}

Read-Host "Press Enter after scanning the WhatsApp QR code (or Ctrl+C to skip test)"
$testPayload = @{
    phone_number = $TestPhone
    message = "Hello from Rekov MediVERSE! WAHA WhatsApp integration is live."
} | ConvertTo-Json
$resp = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/v1/bot/whatsapp/send" -Method Post -ContentType "application/json" -Body $testPayload -TimeoutSec 15
Write-Host "[OK] Test send result: $($resp | ConvertTo-Json -Compress)" -ForegroundColor Green
