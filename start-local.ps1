# QueryPulse 智数工作台 —— 本地一键启动（右键「使用 PowerShell 运行」或双击）
$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot
Write-Host "== QueryPulse 智数工作台 · 本地启动 ==" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "未检测到 Node.js，请先安装 Node.js 20+：https://nodejs.org/" -ForegroundColor Red
  Read-Host "按回车退出"
  exit 1
}

if (-not (Test-Path 'node_modules')) {
  Write-Host "首次运行：安装依赖，约 1-2 分钟..." -ForegroundColor Yellow
  npm install --no-audit --no-fund
}

if (-not (Test-Path '.env')) {
  Copy-Item '.env.example' '.env'
  Write-Host "已生成 .env 模板，请填入 DeepSeek（或其它兼容服务）的 Key 后再次运行本脚本。" -ForegroundColor Yellow
  Write-Host "DeepSeek Key 申请：https://platform.deepseek.com/api_keys" -ForegroundColor Yellow
  Read-Host "按回车退出"
  exit 0
}

$envText = Get-Content '.env' -Raw
if ($envText -match 'LLM_API_KEY\s*=\s*"填写你的_API_KEY"') {
  Write-Host "提示：.env 里的 LLM_API_KEY 还没填。页面可以正常浏览，但「智能问数」会提示缺少 Key。" -ForegroundColor Yellow
} elseif ($envText -match 'LLM_API_KEY\s*=\s*""' -and $envText -match 'GEMINI_API_KEY\s*=\s*""') {
  Write-Host "提示：.env 里两种模型的 Key 都为空。页面可以正常浏览，但「智能问数」不可用。" -ForegroundColor Yellow
}

Write-Host "服务地址： http://localhost:3000   （按 Ctrl+C 停止）" -ForegroundColor Green
npm run dev
