$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$port = 3001
$tools = Join-Path $root 'tools'
$log = Join-Path $tools 'tunnelmole.log'
$errLog = Join-Path $tools 'tunnelmole-err.log'
New-Item -ItemType Directory -Force -Path $tools | Out-Null

function Test-Api {
  try {
    Invoke-WebRequest "http://127.0.0.1:$port/api/me" -UseBasicParsing -TimeoutSec 3 | Out-Null
    return $true
  } catch {
    return $false
  }
}

Write-Host 'JewelCast: туннель через Tunnelmole' -ForegroundColor Cyan

if (!(Test-Path (Join-Path $root 'dist\index.html'))) {
  Write-Host 'Собираю фронтенд...'
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { throw 'Сборка не удалась' }
}

if (!(Test-Api)) {
  Write-Host 'Запускаю сервер на 0.0.0.0...'
  $env:HOST = '0.0.0.0'
  Start-Process -FilePath 'node' -ArgumentList 'server/index.js' -WorkingDirectory $root -WindowStyle Hidden
  Start-Sleep -Seconds 2
  if (!(Test-Api)) { throw 'Сервер не запустился' }
}

Remove-Item $log, $errLog -ErrorAction SilentlyContinue
Start-Process -FilePath 'npx.cmd' -ArgumentList @('--yes', 'tunnelmole', "$port") -RedirectStandardOutput $log -RedirectStandardError $errLog -WindowStyle Hidden | Out-Null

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
Write-Host 'Ссылку клиенту создавайте уже внутри публичного адреса.'
Write-Host 'Остановить туннель: закройте процесс npx/node из этого запуска.'
