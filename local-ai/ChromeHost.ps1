param(
    [Parameter(Mandatory, ParameterSetName = 'Install')][switch]$Register,
    [Parameter(Mandatory, ParameterSetName = 'Run')][string]$Origin
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$homeDir = Join-Path $HOME '.vietdub'
$name = 'com.vietdub.launcher'
$manifest = Join-Path $homeDir "$name.json"

# Chromium derives unpacked extension IDs from the Windows path with an uppercase drive letter.
$path = $project.Substring(0, 1).ToUpperInvariant() + $project.Substring(1)
$hash = [Security.Cryptography.SHA256]::Create()
try { $bytes = $hash.ComputeHash([Text.Encoding]::Unicode.GetBytes($path)) }
finally { $hash.Dispose() }
$id = -join $(foreach ($byte in $bytes[0..15]) {
    [char](97 + ($byte -shr 4))
    [char](97 + ($byte -band 15))
})
$allowed = "chrome-extension://$id/"

if ($Register) {
    $launcher = Join-Path $project 'VietDub-AI.cmd'
    if (!(Test-Path -LiteralPath $launcher -PathType Leaf)) { throw 'VietDub launcher missing.' }
    $null = [IO.Directory]::CreateDirectory($homeDir)
    $config = [ordered]@{
        name = $name
        description = 'Start the local VietDub AI companion'
        path = $launcher
        type = 'stdio'
        allowed_origins = @($allowed)
    } | ConvertTo-Json
    [IO.File]::WriteAllText($manifest, $config, [Text.UTF8Encoding]::new($false))
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Google\Chrome\NativeMessagingHosts\$name")
    try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) }
    finally { $key.Dispose() }
    Write-Host "Registered VietDub AI for $allowed"
    return
}

function Send-VietDubReply([string]$Status) {
    $payload = [Text.Encoding]::UTF8.GetBytes((@{ status = $Status } | ConvertTo-Json -Compress))
    $writer = [IO.BinaryWriter]::new([Console]::OpenStandardOutput())
    $writer.Write([int]$payload.Length)
    $writer.Write($payload)
    $writer.Flush()
}

if ($Origin -cne $allowed) { exit 1 }
try {
    $reader = [IO.BinaryReader]::new([Console]::OpenStandardInput())
    $size = $reader.ReadUInt32()
    if ($size -eq 0 -or $size -gt 64) {
        Send-VietDubReply 'invalid'
        return
    }
    # Accept only the single start action, with optional JSON whitespace.
    $payload = $reader.ReadBytes($size)
    if ($payload.Length -ne $size -or
        [Text.Encoding]::UTF8.GetString($payload) -cnotmatch '\A\s*\{\s*"action"\s*:\s*"start"\s*\}\s*\z') {
        Send-VietDubReply 'invalid'
        return
    }
    $marker = Join-Path $homeDir 'prepared.txt'
    $requirements = Join-Path $PSScriptRoot 'requirements.txt'
    $ollama = Join-Path $homeDir 'ollama\ollama.exe'
    if (!(Test-Path -LiteralPath (Join-Path $homeDir 'venv\Scripts\python.exe')) -or
        !(Test-Path -LiteralPath $marker) -or
        (Get-Content -LiteralPath $marker -Raw).Trim() -ne (Get-FileHash -LiteralPath $requirements).Hash -or
        (!(Test-Path -LiteralPath $ollama) -and !(Get-Command ollama.exe -CommandType Application -ErrorAction SilentlyContinue))) {
        Send-VietDubReply 'setup'
        return
    }
    foreach ($file in 'model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt') {
        $model = Get-Item -LiteralPath (Join-Path $homeDir "base.en\$file") -ErrorAction SilentlyContinue
        if (!$model.Length) {
            Send-VietDubReply 'setup'
            return
        }
    }
    # Never accept paths, command lines, or arguments from the browser.
    $script = Join-Path $PSScriptRoot 'Start-VietDub.ps1'
    $argsList = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
                  '-File', ('"' + $script + '"'), '-Automatic')
    $process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $argsList -WindowStyle Hidden -PassThru
    if ($process.WaitForExit(1000) -and $process.ExitCode -ne 0) {
        Send-VietDubReply 'failed'
        return
    }
    Send-VietDubReply 'started'
} catch {
    Send-VietDubReply 'failed'
}
