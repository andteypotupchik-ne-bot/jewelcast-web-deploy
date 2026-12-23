param(
  # Закреплённая версия npm-пакета tunnelmole (проверена в registry.npmjs.org: 2.4.4).
  [string]$TunnelmoleVersion = '2.4.4'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$port = 3001
$tools = Join-Path $root 'tools'
$log = Join-Path $tools 'tunnelmole.log'
$errLog = Join-Path $tools 'tunnelmole-err.log'
New-Item -ItemType Directory -Force -Path $tools | Out-Null

if ([string]::IsNullOrWhiteSpace($TunnelmoleVersion)) {
  throw 'Параметр TunnelmoleVersion не должен быть пустым.'
}
$tunnelmolePackage = "tunnelmole@$TunnelmoleVersion"

function Test-Api {
  try {
    Invoke-WebRequest "http://127.0.0.1:$port/api/me" -UseBasicParsing -TimeoutSec 3 | Out-Null
    return $true
  } catch {
    return $false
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

Write-Host 'JewelCast: туннель через Tunnelmole' -ForegroundColor Cyan
Show-PublicShareWarning

if (!(Test-Path (Join-Path $root 'dist\index.html'))) {
  Write-Host 'Собираю фронтенд...'
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { throw 'Сборка не удалась' }
}

if (!(Test-Api)) {
  Write-Host 'Запускаю сервер на 0.0.0.0 (DEMO_READONLY=1, NODE_ENV не меняется)...'
  $env:HOST = '0.0.0.0'
  $env:DEMO_READONLY = '1'
  Start-Process -FilePath 'node' -ArgumentList 'server/index.mjs' -WorkingDirectory $root -WindowStyle Hidden
  Start-Sleep -Seconds 2
  if (!(Test-Api)) { throw 'Сервер не запустился' }
} else {
  Write-Host 'Сервер уже запущен.' -ForegroundColor Yellow
  Write-Host 'Уже запущенный сервер не получит DEMO_READONLY=1 от скрипта — убедитесь, что он работает только с тестовыми данными.'
}

Write-Host "Запускаю Tunnelmole $TunnelmoleVersion..."
Remove-Item $log, $errLog -ErrorAction SilentlyContinue
Start-Process -FilePath 'npx.cmd' -ArgumentList @('--yes', $tunnelmolePackage, "$port") -RedirectStandardOutput $log -RedirectStandardError $errLog -WindowStyle Hidden | Out-Null

$url = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-Path $log) {
    $url = (Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.tunnelmole\.net' -AllMatches |
      ForEach-Object { $_.Matches.Value } | Select-Object -Last 1)
    if ($url) { break }
  }
}

if (!$url) {
  throw 'Не удалось получить URL Tunnelmole. Посмотрите tools\tunnelmole-err.log.'
}

Write-Host ''
Write-Host 'Готово!' -ForegroundColor Green
Write-Host "Публичный адрес: $url" -ForegroundColor Yellow
Write-Host ''
Write-Host 'Демо-доступ: demo@jewelcast.local / jewelcast'
Write-Host 'Внимание: опубликована локальная копия сервера — убедитесь, что в ней только тестовые данные.' -ForegroundColor Yellow
Write-Host "Tunnelmole: $tunnelmolePackage" -ForegroundColor DarkGray
Write-Host 'Ссылку клиенту создавайте уже внутри публичного адреса.'
Write-Host 'Остановить туннель: закройте процесс npx/node из этого запуска.'
