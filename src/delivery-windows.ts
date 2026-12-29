import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { deliveryGit } from './delivery-git'
import type { WindowsSource } from './windows-sync'

const run = promisify(execFile)
const options = {timeout: 110000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' as const}
const ssh = ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
  '-o','UseKeychain=yes','-o','ClearAllForwardings=yes','-o','ForwardAgent=no','-o','ConnectTimeout=5']
const rootPrefix = 'orca-feature-delivery-'

// Git args are decoded as data. ProcessStartInfo avoids PowerShell's legacy native argument reparsing.
const helper = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
if ($data.op -eq 'temp') {
  $folder = Join-Path $temp ('orca-feature-delivery-' + [guid]::NewGuid().ToString())
  New-Item -Path $folder -ItemType Directory | Out-Null
  Write-Output $folder
  return
}
if ($data.op -eq 'cleanup') {
  $folder = [IO.Path]::GetFullPath($data.path)
  if ((Split-Path -Parent $folder) -ine $temp -or (Split-Path -Leaf $folder) -notmatch '^orca-feature-delivery-[0-9a-f-]{36}$') { exit 1 }
  $item = Get-Item -LiteralPath $folder -Force -ErrorAction SilentlyContinue
  if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }
  if ($item) { Remove-Item -LiteralPath $folder -Force -Recurse }
  return
}
if ($data.op -ne 'git' -or !(Test-Path -LiteralPath $data.path -PathType Container)) { exit 1 }
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source
$start.WorkingDirectory = $data.path
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
$start.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
$start.EnvironmentVariables['GCM_INTERACTIVE'] = 'never'
# Quote each argument for Windows CommandLineToArgvW, including trailing backslashes.
$start.Arguments = (@($data.args) | ForEach-Object {
  '"' + (([string]$_ -replace '(\\*)"','$1$1\"') -replace '(\\+)$','$1$1') + '"'
}) -join ' '
$process = [System.Diagnostics.Process]::Start($start)
$output = $process.StandardOutput.ReadToEndAsync()
$quiet = $process.StandardError.ReadToEndAsync()
if (!$process.WaitForExit(95000)) { $process.Kill(); exit 1 }
$null = $quiet.GetAwaiter().GetResult()
if ($process.ExitCode -ne 0) { exit $process.ExitCode }
[Console]::Write($output.GetAwaiter().GetResult())
`

export function windowsDeliveryRequest(input: {op: 'temp'} | {op: 'cleanup'; path: string} | {op: 'git'; path: string; args: string[]}) {
  const data = Buffer.from(JSON.stringify(input), 'utf8').toString('base64')
  return Buffer.from(`$payload = '${data}'\n` + helper, 'utf16le').toString('base64')
}

export async function windowsDeliveryGit(source: WindowsSource, endpoints: string[]) {
  // The configured alias must resolve to the same Windows host advertised by the pinned Orca installation.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(source.sshAlias)) throw Error('Windows SSH 别名不安全')
  const config = await run('/usr/bin/ssh', [...ssh, '-G', source.sshAlias], {...options, timeout: 5000})
  const host = /^hostname (.+)$/m.exec(config.stdout)?.[1]?.trim().toLowerCase()
  if (!host || !endpoints.some(endpoint => {
    try { return new URL(endpoint).hostname.toLowerCase() === host } catch { return false }
  })) throw Error('Windows SSH 与已绑定安装不匹配')
  async function invoke(input: Parameters<typeof windowsDeliveryRequest>[0]) {
    const encoded = windowsDeliveryRequest(input)
    const result = await run('/usr/bin/ssh', [...ssh, source.sshAlias, 'powershell -NoProfile -NonInteractive -EncodedCommand ' + encoded], options)
    return result.stdout.trim()
  }
  return deliveryGit((path, args) => invoke({op: 'git', path, args: ['--no-replace-objects', ...args]}), async () => {
    const parent = await invoke({op: 'temp'})
    if (!win32.isAbsolute(parent) || !win32.basename(parent).startsWith(rootPrefix)) throw Error('远端临时目录不可核实')
    return {parent, worktree: win32.join(parent, 'merge'), clean: async () => { await invoke({op: 'cleanup', path: parent}) }}
  })
}
