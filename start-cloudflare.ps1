# MediVERSE Cloudflare Quick-Tunnel Launcher
# Exposes your local frontend (port 3000) to a public HTTPS *.trycloudflare.com URL
# and automatically registers the regenerated URL with Render (https://rekov-6klc.onrender.com)
# so Render switches to User Management mode while localhost runs the live kiosk.

$Cloudflared = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
if (-not (Test-Path $Cloudflared)) {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) {
        $Cloudflared = $cmd.Source
    } else {
        Write-Host "ERROR: cloudflared.exe not found." -ForegroundColor Red
        exit 1
    }
}

$RenderEndpoint = "https://rekov-6klc.onrender.com/api/v1/local-node"
$LocalEndpoint = "http://localhost:8000/api/v1/local-node"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " MediVERSE Cloudflare Tunnel (localhost:3000 -> Public HTTPS)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "Starting tunnel and auto-syncing URL to Render..." -ForegroundColor Yellow

$script:ActiveTunnelUrl = ""

& $Cloudflared tunnel --url http://localhost:3000 2>&1 | ForEach-Object {
    $line = $_.ToString()
    Write-Host $line
    if ($line -match "https://[a-zA-Z0-9\-]+\.trycloudflare\.com") {
        $url = $Matches[0]
        if ($url -ne $script:ActiveTunnelUrl) {
            $script:ActiveTunnelUrl = $url
            Write-Host "`n[SYNC] Live Cloudflare URL: $url" -ForegroundColor Green
            $body = @{ url = $url; active = $true } | ConvertTo-Json
            try { Invoke-RestMethod -Uri $LocalEndpoint -Method Post -ContentType "application/json" -Body $body -TimeoutSec 5 | Out-Null } catch {}
            try { Invoke-RestMethod -Uri $RenderEndpoint -Method Post -ContentType "application/json" -Body $body -TimeoutSec 8 | Out-Null; Write-Host "[SYNC] Registered with Render ($RenderEndpoint)" -ForegroundColor Green } catch {}
        }
    }
}
