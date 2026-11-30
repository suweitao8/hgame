# 在仓库根目录以分离进程方式启动一个 node 脚本（长任务：flow-gen 批量出片、imagegen-batch 等），
# stdout/stderr 落到 <prefix>.log / <prefix>.err.log，随后用 job-wait.mjs <pid> <prefix> 轮询。
# 用法：powershell -NoProfile -File run-detached.ps1 -Script <repo-relative.mjs> -Prefix <logPathPrefix> [-Args "<extra args>"]
param(
  [Parameter(Mandatory = $true)][string]$Script,
  [Parameter(Mandatory = $true)][string]$Prefix,
  [string]$Args = ''
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')).Path
$scriptPath = if ([System.IO.Path]::IsPathRooted($Script)) { $Script } else { Join-Path $repo $Script }
$allArgs = if ($Args) { @($scriptPath) + ($Args -split ' ') } else { @($scriptPath) }
$p = Start-Process -FilePath 'node' -ArgumentList $allArgs -WorkingDirectory $repo -RedirectStandardOutput "$Prefix.log" -RedirectStandardError "$Prefix.err.log" -WindowStyle Hidden -PassThru
Write-Output ("pid=" + $p.Id + " prefix=" + $Prefix)
