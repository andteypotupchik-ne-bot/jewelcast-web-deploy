$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$port = 3001
$tools = Join-Path $root 'tools'
$exe = Join-Path $tools 'cloudflared.exe'
$log = Join-Path $tools 'cloudflared.log'

# Закреплённая версия cloudflared для Windows amd64 (GitHub Releases, не latest).
# SHA-256 взят из digest ассета релиза 2026.12.2 и сверен с локально скачанным файлом.
$cloudflaredVersion = '2026.12.2'
$cloudflaredSha256 = '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'
$cloudflaredUrl = "https://github.com/cloudflare/cloudflared/releases/download/$cloudflaredVersion/cloudflared-windows-amd64.exe"
if ($cloudflaredSha256 -notmatch '^[0-9a-fA-F]{64}$') {
  throw 'Не задан корректный SHA-256 cloudflared в переменной $cloudflaredSha256.'
}

New-Item -ItemType Directory -Force -Path $tools | Out-Null

function Test-Api {
  try {
    Invoke-WebRequest "http://127.0.0.1:$port/api/me" -UseBasicParsing -TimeoutSec 3 | Out-Null
    return $true
  } catch {
    return $false
  }
}

function Get-Sha256 {
  param([Parameter(Mandatory = $true)][string]$Path)
  return (Get-FileHash -Path $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Install-Cloudflared {
  $download = "$exe.download"
  Remove-Item $download -Force -ErrorAction SilentlyContinue
  try {
    Write-Host "Скачиваю cloudflared $cloudflaredVersion (Windows amd64, ~56 МБ)..."
    Invoke-WebRequest -Uri $cloudflaredUrl -OutFile $download -UseBasicParsing
    $actual = Get-Sha256 -Path $download
    if ($actual -ne $cloudflaredSha256) {
      throw "SHA-256 cloudflared не совпал. Ожидалось: $cloudflaredSha256, получено: $actual. Файл не будет запущен."
    }
    Copy-Item -Path $download -Destination $exe -Force
    Write-Host "cloudflared $cloudflaredVersion установлен, SHA-256 проверен." -ForegroundColor Green
  } finally {
    Remove-Item $download -Force -ErrorAction SilentlyContinue
  }
}

function Show-PublicShareWarning {
  Write-Host ''
  Write-Host 'ВНИМАНИЕ: публикуется локальная копия JewelCast с тестовыми данными.' -ForegroundColor Red
  Write-Host 'Туннель открывает локальный сервер из интернета. Не используйте реальные клиентские файлы, пароли и рабочие базы.' -ForegroundColor Yellow

  $backups = Join-Path $root 'backups'
  if (Test-Path $backups) {
    $backupItems = @(Get-ChildItem -Path $backups -Force -ErrorAction SilentlyContinue)
    if ($backupItems.Count -gt 0) {
      Write-Warning "Найдена папка backups\ ($($backupItems.Count) элем.) — там могут быть копии реальных данных. Не публикуйте рабочую копию."
    }
  }

  $dataDir = Join-Path $root 'server\data'
  if (Test-Path $dataDir) {
    $dataItems = @(Get-ChildItem -Path $dataDir -Force -ErrorAction SilentlyContinue)
    if ($dataItems.Count -gt 0) {
      Write-Warning "Найдены данные в server\data\ ($($dataItems.Count) элем.) — именно они будут опубликованы. Убедитесь, что это только тестовые данные."
    }
  }

  if (Test-Path (Join-Path $root '.env')) {
    Write-Warning 'Найден .env — проверьте, что в нём нет доступа к рабочей БД/хранилищу и реальных секретов.'
  }
  if ($env:DATABASE_URL) {
    Write-Warning 'В окружении задан DATABASE_URL — сервер может подключиться к рабочей БД. Для демо-шаринга запускайте без него.'
  }
  if ($env:NODE_ENV -eq 'production') {
    Write-Warning 'В окружении NODE_ENV=production — http-туннель может сломаться из-за Secure-cookie. Скрипт не меняет NODE_ENV; для демо лучше запускать без production.'
  }
  Write-Host ''
}

Write-Host 'JewelCast: подготовка публичной ссылки' -ForegroundColor Cyan
Show-PublicShareWarning

if (!(Test-Path (Join-Path $root 'dist\index.html'))) {
  Write-Host 'Собираю фронтенд (npm run build)...'
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { throw 'Сборка не удалась' }
}

if (!(Test-Api)) {
  Write-Host 'Запускаю сервер на 0.0.0.0 (DEMO_READONLY=1, NODE_ENV не меняется)...'
  $env:HOST = '0.0.0.0'
  $env:DEMO_READONLY = '1'
  Start-Process -FilePath 'node' -ArgumentList 'server/index.mjs' -WorkingDirectory $root -WindowStyle Hidden
  Start-Sleep -Seconds 2
  if (!(Test-Api)) { throw 'Сервер не запустился. Проверьте, установлен ли Node.js и свободен ли порт 3001.' }
} else {
  Write-Host 'Сервер уже запущен.' -ForegroundColor Yellow
  Write-Host 'Уже запущенный сервер не получит DEMO_READONLY=1 от скрипта — убедитесь, что он работает только с тестовыми данными.'
}

$existing = Get-Process cloudflared -ErrorAction SilentlyContinue
if ($existing) {
  $url = $null
  if (Test-Path $log) {
    $url = (Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -AllMatches |
      ForEach-Object { $_.Matches.Value } | Select-Object -Last 1)
  }
  if ($url) {
    if ((Test-Path $exe) -and ((Get-Sha256 -Path $exe) -ne $cloudflaredSha256)) {
      Write-Warning "tools\cloudflared.exe не совпадает с закреплённой версией $cloudflaredVersion. Уже запущенный туннель не трогаю; чтобы обновить бинарник, остановите cloudflared и запустите скрипт снова."
    }
    Write-Host ''
    Write-Host "Туннель уже запущен: $url" -ForegroundColor Green
    Write-Host 'Если ссылка не открывается, остановите cloudflared и запустите скрипт заново.'
    exit 0
  }
  Write-Host 'Найден старый cloudflared без лога — перезапускаю туннель...'
  $existing | Stop-Process -Force
  Start-Sleep -Seconds 1
}

if (Test-Path $exe) {
  $actual = Get-Sha256 -Path $exe
  if ($actual -ne $cloudflaredSha256) {
    Write-Warning "tools\cloudflared.exe не совпадает с закреплённой версией $cloudflaredVersion (SHA-256 $actual). Перекачиваю проверенную версию..."
    Install-Cloudflared
  }
} else {
  Install-Cloudflared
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
Write-Host 'Внимание: опубликована локальная копия сервера — убедитесь, что в ней только тестовые данные.' -ForegroundColor Yellow
Write-Host 'Ссылку клиенту создавайте уже внутри публичного адреса — тогда она будет рабочей у друга.'
Write-Host 'Остановить туннель: Get-Process cloudflared | Stop-Process'
