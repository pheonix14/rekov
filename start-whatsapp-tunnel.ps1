<#
.SYNOPSIS
    Starts a persistent Cloudflare Quick Tunnel (cloudflared) exposing local Rekov port 3000
    over HTTPS so WaSenderAPI webhooks can reach localhost.
    Run this in its own terminal window so the URL stays stable across server.py restarts.
#>
[CmdletBinding()]
param(
    [int]$LocalPort = 3000,
    [int]$MetricsPort = 20241,
    [switch]$Background
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$OutDir = Join-Path $RepoRoot "data\whatsapp_manager"
if (-not (Test-Path $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

$TunnelFile = Join-Path $OutDir "tunnel_url.txt"
$LogFile = Join-Path $OutDir "cloudflared.log"

function Resolve-Cloudflared {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($cand in @(
        (Join-Path $OutDir "cloudflared.exe"),
        "C:\Program Files (x86)\cloudflared\cloudflared.exe",
        "C:\Program Files\cloudflared\cloudflared.exe",
        "$env:LOCALAPPDATA\cloudflared\cloudflared.exe"
    )) {
        if (Test-Path $cand) { return $cand }
    }
    throw "cloudflared.exe not found. Install it via: winget install -e --id Cloudflare.cloudflared"
}

function Get-LiveQuickTunnelUrl([int]$MPort) {
    try {
        $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$MPort/quicktunnel" -TimeoutSec 2
        if ($resp -and $resp.hostname) {
            return ("https://" + [string]$resp.hostname).TrimEnd("/")
        }
    } catch {}
    return $null
}

$existingUrl = Get-LiveQuickTunnelUrl $MetricsPort
if ($existingUrl) {
    Set-Content -Path $TunnelFile -Value $existingUrl -Encoding UTF8 -NoNewline
    Write-Host "[OK] Cloudflared tunnel already running: $existingUrl" -ForegroundColor Green
    Write-Host "WaSenderAPI Webhook URL: $existingUrl/api/v1/bot/whatsapp/webhook" -ForegroundColor Cyan
    return
}

$cfExe = Resolve-Cloudflared
if (Test-Path $LogFile) {
    Clear-Content $LogFile -ErrorAction SilentlyContinue
}

Write-Host "[*] Starting Cloudflare Tunnel for http://127.0.0.1:$LocalPort ..." -ForegroundColor Cyan
$argList = @("tunnel", "--url", "http://127.0.0.1:$LocalPort", "--metrics", "127.0.0.1:$MetricsPort", "--logfile", $LogFile)

if ($Background) {
    $quotedLog = "`"$LogFile`""
    $procArgs = @("tunnel", "--url", "http://127.0.0.1:$LocalPort", "--metrics", "127.0.0.1:$MetricsPort", "--logfile", $quotedLog)
    $proc = Start-Process -FilePath $cfExe -ArgumentList $procArgs -WindowStyle Minimized -PassThru
    $tunnelUrl = $null
    $deadline = (Get-Date).AddSeconds(25)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 1
        $tunnelUrl = Get-LiveQuickTunnelUrl $MetricsPort
        if ($tunnelUrl) { break }
        if ($proc.HasExited) { break }
        if (Test-Path $LogFile) {
            $rawLog = Get-Content $LogFile -Raw -ErrorAction SilentlyContinue
            if ($rawLog -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
                $tunnelUrl = $Matches[0]
                break
            }
            if ($rawLog -match '429|Tunnelstore request failed') {
                throw "Cloudflare Quick Tunnel temporarily rate-limited (429). Wait 2-5 minutes and run again, or use: ngrok http $LocalPort"
            }
        }
    }
    if (-not $tunnelUrl) {
        throw "cloudflared did not yield a public URL within 25s. Check $LogFile"
    }
    Set-Content -Path $TunnelFile -Value $tunnelUrl -Encoding UTF8 -NoNewline
    Write-Host "[OK] Cloudflared HTTPS tunnel active (PID $($proc.Id))" -ForegroundColor Green
    Write-Host "WaSenderAPI Webhook URL: $tunnelUrl/api/v1/bot/whatsapp/webhook" -ForegroundColor Cyan
    return
}

Write-Host "[*] Leave this window open. Copy the trycloudflare.com URL + /api/v1/bot/whatsapp/webhook into WaSenderAPI." -ForegroundColor Yellow
& $cfExe @argList
