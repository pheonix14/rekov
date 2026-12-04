# MediVERSE Cloudflare Quick-Tunnel Launcher
# Exposes your local frontend (port 3000) to a public HTTPS *.trycloudflare.com URL
# so random phones can scan QR codes and use the app in real time.

$Cloudflared = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
if (-not (Test-Path $Cloudflared)) {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) {
        $Cloudflared = $cmd.Source
    } else {
        Write-Host "ERROR: cloudflared.exe not found. Install it from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/" -ForegroundColor Red
        exit 1
    }
}

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " MediVERSE Cloudflare Tunnel (localhost:3000 -> Public HTTPS)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "1. Make sure your backend (port 8000) and frontend (port 3000) are running."
Write-Host "2. Copy the https://*.trycloudflare.com URL printed below."
Write-Host "3. Open that URL on your kiosk browser — all QR codes will"
Write-Host "   automatically encode the public link for any phone!"
Write-Host ""

& $Cloudflared tunnel --url http://localhost:3000
