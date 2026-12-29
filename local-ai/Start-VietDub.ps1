param(
    [string]$PythonExe = "python",
    [string]$DataDir = (Join-Path $HOME ".vietdub"),
    [switch]$Full,
    [switch]$Automatic,
    [switch]$PrepareOnly,
    [switch]$Stop
)
$ErrorActionPreference = "Stop"
$root = [IO.Path]::GetFullPath($DataDir)
if ($Stop) {
    if (!(Test-Path -LiteralPath $root)) {
        Write-Host 'VietDub AI is not running.'
        return
    }
    Set-Content -LiteralPath (Join-Path $root "stop.request") -Value "stop"
    return
}

# Use pinned Windows builds and verify the complete download before extracting.
function Install-VietDubArchive {
    param([string]$Name, [string]$Url, [string]$Hash)
    $archive = Join-Path $root "$Name.zip"
    $destination = Join-Path $root $Name
    Write-Host "Downloading $Name ..."
    & curl.exe --fail --location --retry 3 --progress-bar --proto '=https' --output $archive $Url
    if ($LASTEXITCODE) { throw "Could not download $Name. Check your connection and retry." }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $Hash) {
        Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue
        throw "Invalid SHA-256 for $Name. The download was not installed. Please retry."
    }
    Write-Host "Extracting $Name ..."
    $ProgressPreference = 'SilentlyContinue'
    Expand-Archive -LiteralPath $archive -DestinationPath $destination -Force
    Remove-Item -LiteralPath $archive
}

function Get-VietDubOllamaStatus {
    try {
        return Invoke-RestMethod -Uri "http://$env:OLLAMA_HOST/api/tags" -TimeoutSec 3
    } catch { return $null }
}

function Get-VietDubStatus {
    try {
        return Invoke-RestMethod -Uri 'http://127.0.0.1:8765/health' -Method Post -TimeoutSec 5 `
            -Headers @{ 'X-VietDub' = '1' } -ContentType 'application/json' -Body '{}'
    } catch { return $null }
}

if ($Automatic) { $Full = $true }
if ($Full -and $env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64') {
    throw "The automatic setup requires Windows x64."
}
$models = Join-Path (Split-Path -Parent $PSScriptRoot) 'models'
$null = New-Item -ItemType Directory -Path $root -Force
# Hold the lock across setup, startup and serving, including across Chrome worker restarts.
try {
    $lock = [IO.File]::Open((Join-Path $root 'service.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch [IO.IOException] {
    # Windows ERROR_SHARING_VIOLATION
    if (($_.Exception.HResult -band 0xffff) -ne 32) { throw }
    if ($PrepareOnly) {
        $running = Get-VietDubStatus
        if (!$running.ollamaOnline -or !$running.whisper -or $running.modelDirectory -ne $models) {
            throw 'Stop VietDub AI before running setup again.'
        }
    }
    Write-Host 'VietDub AI is starting or already running.'
    return
}
try {
    if (!$PrepareOnly) {
        $running = Get-VietDubStatus
        if ($running) {
            if ($running.modelDirectory -ne $models -or ($Full -and !$running.ollamaOnline)) {
                throw 'Close the other VietDub AI window before starting this extension.'
            }
            Write-Host 'VietDub AI is already running. Open the extension to manage local models.'
            return
        }
    }
    $python = Join-Path $root "venv\Scripts\python.exe"
    $server = Join-Path $PSScriptRoot "server.py"
    $requirements = Join-Path $PSScriptRoot "requirements.txt"
    $env:VIETDUB_HOME = $root
    $env:HF_HUB_DISABLE_XET = "1"
    $marker = Join-Path $root "prepared.txt"
    $version = (Get-FileHash -LiteralPath $requirements).Hash
    $needsSetup = !(Test-Path -LiteralPath $marker) -or (([string](Get-Content -LiteralPath $marker -Raw)).Trim() -ne $version)
    if ($Automatic -and ($needsSetup -or !(Test-Path -LiteralPath $python))) {
        throw 'Run Setup-VietDub-AI.cmd first.'
    }

    if (!(Test-Path -LiteralPath $python)) {
        $needsSetup = $true
        if ($Full) {
            Write-Host '[1/3] Preparing private Python 3.12 ...'
            $uv = Join-Path $root 'uv\uv.exe'
            if (!(Test-Path -LiteralPath $uv)) {
                Install-VietDubArchive 'uv' `
                    'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip' `
                    '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f'
            }
            $env:UV_PYTHON_INSTALL_DIR = Join-Path $root 'python'
            & $uv venv --no-config --managed-python --python 3.12 --seed (Join-Path $root 'venv')
        } else {
            & $PythonExe -m venv (Join-Path $root "venv")
        }
        if ($LASTEXITCODE) { throw "Could not prepare Python. Retry with VietDub-AI.cmd." }
    }
    if ($needsSetup -or ($PrepareOnly -and !$Full)) {
        Write-Host '[2/3] Installing dependencies ...'
        & $python -m pip install --only-binary=:all: -r $requirements
        if ($LASTEXITCODE) { throw "Could not install the local AI dependencies." }
        Set-Content -LiteralPath $marker -Value $version
    }
    Write-Host '[2/3] Checking Whisper ...'
    $mode = if ($Automatic) { '--check' } elseif ($PrepareOnly -and !$Full) { '--prepare' } else { '--ensure' }
    & $python $server $mode
    if ($LASTEXITCODE) { throw "Could not prepare Whisper." }
    $portable = Join-Path $root "ollama\ollama.exe"
    $owned = $null
    $env:VIETDUB_OLLAMA_PORT = $null
    try {
        if ($Full -or (Test-Path -LiteralPath $portable)) {
            Write-Host '[3/3] Preparing a private Ollama instance ...'
            $ollama = $portable
            if (!(Test-Path -LiteralPath $portable)) {
                $installed = Get-Command ollama.exe -CommandType Application -ErrorAction SilentlyContinue
                if ($installed) {
                    $ollama = $installed.Source
                } elseif ($Automatic) {
                    throw 'Run Setup-VietDub-AI.cmd first.'
                } else {
                    Install-VietDubArchive 'ollama' `
                        'https://github.com/ollama/ollama/releases/download/v0.40.24/ollama-windows-amd64.zip' `
                        'facd06d85ff7375a14e8f32a0b32295357a8325500090b7768ab3d3b05dbda7d'
                }
            }
            $null = New-Item -ItemType Directory -Path $models -Force
            $env:OLLAMA_MODELS = $models
            $env:OLLAMA_NO_CLOUD = "1"
            $env:OLLAMA_NOPRUNE = "1"
            $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
            $listener.Start()
            try { $env:VIETDUB_OLLAMA_PORT = [string]$listener.LocalEndpoint.Port }
            finally { $listener.Stop() }
            $env:OLLAMA_HOST = "127.0.0.1:$env:VIETDUB_OLLAMA_PORT"
            $owned = Start-Process -FilePath $ollama -ArgumentList 'serve' -WindowStyle Hidden -PassThru
            $deadline = (Get-Date).AddSeconds(60)
            do {
                Start-Sleep -Seconds 1
                $status = Get-VietDubOllamaStatus
            } until ($status -or (Get-Date) -ge $deadline -or $owned.HasExited)
            if (!$status -or $owned.HasExited) { throw 'Private Ollama did not start.' }
            Write-Host "Translation models: $models"
        }
        if ($PrepareOnly) { Write-Host 'VietDub AI setup complete.'; return }
        Write-Host 'Choose translation models in the extension. Keep this window open during downloads.'
        & $python $server
        if ($LASTEXITCODE) { throw 'VietDub AI stopped unexpectedly.' }
    } finally {
        if ($owned -and !$owned.HasExited) { Stop-Process -InputObject $owned }
    }
} finally {
    $lock.Dispose()
}
