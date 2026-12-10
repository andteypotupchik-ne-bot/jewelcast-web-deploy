$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$port = 3001
$tools = Join-Path $root 'tools'
$exe = Join-Path $tools 'cloudflared.exe'
$log = Join-Path $tools 'cloudflared.log'
New-Item -ItemType Directory -Force -Path $tools | Out-Null

function Test-Api {
  try {
    Invoke-WebRequest "http://127.0.0.1:$port/api/me" -UseBasicParsing -TimeoutSec 3 | Out-Null
    return $true
  } catch {
    return $false
  }
}

Write-Host 'JewelCast: подготовка публичной ссылки' -ForegroundColor Cyan

if (!(Test-Path (Join-Path $root 'dist\index.html'))) {
  Write-Host 'Собираю фронтенд (npm run build)...'
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { throw 'Сборка не удалась' }
}

if (!(Test-Api)) {
  Write-Host 'Запускаю сервер на 0.0.0.0...'
  $env:HOST = '0.0.0.0'
  Start-Process -FilePath 'node' -ArgumentList 'server/index.js' -WorkingDirectory $root -WindowStyle Hidden
  Start-Sleep -Seconds 2
  if (!(Test-Api)) { throw 'Сервер не запустился. Проверьте, установлен ли Node.js и свободен ли порт 3001.' }
} else {
  Write-Host 'Сервер уже запущен.'
}

if (!(Test-Path $exe)) {
  Write-Host 'Скачиваю cloudflared (один раз, ~55 МБ)...'
  Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile $exe
}

$existing = Get-Process cloudflared -ErrorAction SilentlyContinue
if ($existing) {
  $url = $null
  if (Test-Path $log) {
    $url = (Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -AllMatches |
      ForEach-Object { $_.Matches.Value } | Select-Object -Last 1)
  }
  if ($url) {
    Write-Host ''
    Write-Host "Туннель уже запущен: $url" -ForegroundColor Green
    Write-Host 'Если ссылка не открывается, остановите cloudflared и запустите скрипт заново.'
    exit 0
  }
  Write-Host 'Найден старый cloudflared без лога — перезапускаю туннель...'
  $existing | Stop-Process -Force
  Start-Sleep -Seconds 1
}

Remove-Item $log -ErrorAction SilentlyContinue
Start-Process -FilePath $exe -ArgumentList @('tunnel', '--url', "http://127.0.0.1:$port", '--no-autoupdate', '--logfile', $log) -WindowStyle Hidden

$url = $null
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-Path $log) {
    $url = (Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -AllMatches |
      ForEach-Object { $_.Matches.Value } | Select-Object -Last 1)
    if ($url) { break }
  }
}

if (!$url) {
  throw 'Не удалось получить публичный URL. Посмотрите tools\cloudflared.log.'
}

$ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' -and $_.PrefixOrigin -ne 'WellKnown' } |
  Select-Object -First 1 -ExpandProperty IPAddress)

Write-Host ''
Write-Host 'Готово!' -ForegroundColor Green
Write-Host "Публичный адрес: $url" -ForegroundColor Yellow
if ($ip) { Write-Host "В локальной сети: http://$ip`:$port" }
Write-Host ''
Write-Host 'Демо-доступ: demo@jewelcast.local / jewelcast'
Write-Host 'Ссылку клиенту создавайте уже внутри публичного адреса — тогда она будет рабочей у друга.'
Write-Host 'Остановить туннель: Get-Process cloudflared | Stop-Process'
