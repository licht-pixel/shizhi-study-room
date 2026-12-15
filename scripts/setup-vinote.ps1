[CmdletBinding()]
param([string]$Python = 'python', [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$Project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$Service = Join-Path $Project 'services\vinote'
$Upstream = Join-Path $Service 'upstream'
$Revision = 'e8e46a144caa718eb85bf053619892fc261fc1f9'
$VenvPython = Join-Path $Service '.venv\Scripts\python.exe'
function Invoke-Checked {
  param([string]$Executable, [string[]]$Arguments)
  & $Executable @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Executable failed (exit $LASTEXITCODE)" }
}
if (-not $CheckOnly) {
  New-Item -ItemType Directory -Force -Path $Service | Out-Null
  if (-not (Test-Path -LiteralPath $Upstream)) {
    Invoke-Checked 'git' @('clone','https://github.com/zrt-ai-lab/ViNote.git',$Upstream)
  }
  $Safe = 'safe.directory=' + $Upstream.Replace('\','/')
  $dirty = & git -c $Safe -C $Upstream status --porcelain
  if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect ViNote checkout.' }
  if ($dirty) { throw 'ViNote checkout contains changes; refusing to overwrite. Preserve them before installation.' }
  $head = & git -c $Safe -C $Upstream rev-parse HEAD
  if ($head -ne $Revision) {
    Invoke-Checked 'git' @('-c',$Safe,'-C',$Upstream,'fetch','origin',$Revision)
    Invoke-Checked 'git' @('-c',$Safe,'-C',$Upstream,'checkout','--detach',$Revision)
  }
  if (-not (Test-Path -LiteralPath $VenvPython)) { Invoke-Checked $Python @('-m','venv',(Join-Path $Service '.venv')) }
  $version = & $VenvPython -c 'import sys;print(str(sys.version_info.major)+"."+str(sys.version_info.minor))'
  $Requirements = Join-Path $Service 'requirements.txt'
  if ($version -eq '3.11') { $Requirements = Join-Path $Service 'requirements-windows-py311.lock.txt' }
  Invoke-Checked $VenvPython @('-m','pip','install','-r',$Requirements)
}
if (-not (Test-Path -LiteralPath $VenvPython)) { throw 'ViNote virtual environment is not installed.' }
foreach ($tool in @('ffmpeg','ffprobe')) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is required on PATH; install a trusted FFmpeg build first." }
}
$probe = & $VenvPython (Join-Path $Service 'bridge.py') --probe
if ($LASTEXITCODE -ne 0) { throw 'ViNote runtime probe failed.' }
$status = $probe | ConvertFrom-Json
if (-not $status.ready) { throw ('ViNote missing: ' + ($status.missing -join ', ')) }
Write-Output $probe
Write-Output "ViNote runtime ready. For frozen releases set VINOTE_SERVICE_ROOT=$Service"
Write-Output 'First subtitle-free ASR downloads the Whisper model. Probe does not exercise ASR or platform access.'
