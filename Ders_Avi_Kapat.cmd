@echo off
powershell -NoProfile -Command "try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:4173/api/shutdown' -TimeoutSec 2 | Out-Null; Write-Host 'Ders Avi yerel sunucusu kapatildi.' } catch { Write-Host 'Sunucu zaten kapali.' }"
timeout /t 2 >nul
