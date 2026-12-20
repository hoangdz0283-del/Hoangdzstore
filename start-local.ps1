param(
    [switch]$AutoStart
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$fraudGuard = 'D:\Lockeyhdz\fraudguard-ai'
$workerVars = Join-Path $root '.dev.vars'
$workerExample = Join-Path $root '.dev.vars.example'
$backendEnv = Join-Path $fraudGuard 'backend\.env'
$logDirectory = Join-Path $fraudGuard '.tools\logs'
$processDirectory = Join-Path $fraudGuard '.tools\processes'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Get-EnvValue([string]$Path, [string]$Name) {
    if (-not (Test-Path -LiteralPath $Path)) { return '' }
    foreach ($line in [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)) {
        if ($line -match ('^\s*' + [regex]::Escape($Name) + '\s*=(.*)$')) {
            $value = $Matches[1].Trim()
            if ($value.Length -ge 2 -and
                (($value.StartsWith('"') -and $value.EndsWith('"')) -or
                 ($value.StartsWith("'") -and $value.EndsWith("'")))) {
                $value = $value.Substring(1, $value.Length - 2)
            }
            return $value
        }
    }
    return ''
}

function Set-EnvValue([string]$Path, [string]$Name, [string]$Value) {
    $lines = @()
    if (Test-Path -LiteralPath $Path) {
        $lines = [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)
    }
    $pattern = '^\s*' + [regex]::Escape($Name) + '\s*='
    $updated = @()
    $replaced = $false
    foreach ($line in $lines) {
        if (-not $replaced -and $line -match $pattern) {
            $updated += "$Name=$Value"
            $replaced = $true
        } else {
            $updated += $line
        }
    }
    if (-not $replaced) { $updated += "$Name=$Value" }
    $content = [string]::Join([Environment]::NewLine, $updated) + [Environment]::NewLine
    [System.IO.File]::WriteAllText($Path, $content, $utf8NoBom)
}

function New-LocalKey {
    $bytes = New-Object 'Byte[]' 48
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($bytes) } finally { $generator.Dispose() }
    return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Test-LocalPort([int]$Port) {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $attempt = $client.ConnectAsync('127.0.0.1', $Port)
        return $attempt.Wait(500) -and $client.Connected
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Get-LocalListenerPids([int]$Port) {
    $connections = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
    return @($connections | Select-Object -ExpandProperty OwningProcess -Unique)
}

function Test-HttpReady([string]$Url) {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 3
        return $response.StatusCode -eq 200
    } catch {
        return $false
    }
}

function Stop-ProcessTree([int]$RootProcessId) {
    $snapshot = @(Get-CimInstance Win32_Process)
    $tree = @($RootProcessId)
    for ($index = 0; $index -lt $tree.Count; $index++) {
        $parentId = $tree[$index]
        foreach ($child in @($snapshot | Where-Object { $_.ParentProcessId -eq $parentId })) {
            if ($tree -notcontains [int]$child.ProcessId) {
                $tree += [int]$child.ProcessId
            }
        }
    }
    for ($index = $tree.Count - 1; $index -ge 0; $index--) {
        Stop-Process -Id $tree[$index] -Force -ErrorAction SilentlyContinue
    }
}

function Start-BoundedProcess(
    [string]$Name,
    [string]$Executable,
    [string[]]$Arguments,
    [string]$WorkingDirectory
) {
    $outputPath = Join-Path $logDirectory "$Name.log"
    $errorPath = Join-Path $logDirectory "$Name.error.log"
    $specPath = Join-Path $processDirectory "$Name.command.json"
    $exitCodePath = Join-Path $processDirectory "$Name.exit-code"
    [System.IO.File]::WriteAllText($outputPath, '', $utf8NoBom)
    [System.IO.File]::WriteAllText($errorPath, '', $utf8NoBom)
    Remove-Item -LiteralPath $specPath, $exitCodePath -Force -ErrorAction SilentlyContinue
    $spec = @{
        executable = $Executable
        arguments = @($Arguments)
        workingDirectory = $WorkingDirectory
        exitCodePath = $exitCodePath
    }
    [System.IO.File]::WriteAllText(
        $specPath,
        ($spec | ConvertTo-Json -Compress),
        $utf8NoBom
    )
    $specLiteral = "'" + $specPath.Replace("'", "''") + "'"
    $runner = @"
`$ErrorActionPreference = 'Stop'
`$spec = Get-Content -Raw -LiteralPath $specLiteral -Encoding UTF8 | ConvertFrom-Json
Set-Location -LiteralPath `$spec.workingDirectory
`$arguments = @(`$spec.arguments)
& `$spec.executable @arguments
`$exitCode = `$LASTEXITCODE
if (`$null -eq `$exitCode) { `$exitCode = 1 }
[System.IO.File]::WriteAllText(`$spec.exitCodePath, [string]`$exitCode, [System.Text.Encoding]::ASCII)
exit `$exitCode
"@
    $encodedRunner = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($runner))
    $powershell = Join-Path $PSHOME 'powershell.exe'
    $process = Start-Process -FilePath $powershell `
        -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encodedRunner) `
        -WorkingDirectory $WorkingDirectory -WindowStyle Hidden `
        -RedirectStandardOutput $outputPath -RedirectStandardError $errorPath -PassThru
    return [PSCustomObject]@{
        Process = $process
        OutputPath = $outputPath
        ErrorPath = $errorPath
        SpecPath = $specPath
        ExitCodePath = $exitCodePath
    }
}

function Wait-BoundedProcess(
    [string]$Name,
    [PSCustomObject]$Execution,
    [int]$TimeoutSeconds
) {
    $process = $Execution.Process
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
        Stop-ProcessTree $process.Id
        $process.WaitForExit()
        Remove-Item -LiteralPath $Execution.SpecPath, $Execution.ExitCodePath -Force -ErrorAction SilentlyContinue
        throw "$Name exceeded its $TimeoutSeconds-second timeout. See $($Execution.ErrorPath) and $($Execution.OutputPath)."
    }
    $process.Refresh()
    if (-not (Test-Path -LiteralPath $Execution.ExitCodePath)) {
        Remove-Item -LiteralPath $Execution.SpecPath -Force -ErrorAction SilentlyContinue
        throw "$Name exited without a verified exit code. See $($Execution.ErrorPath) and $($Execution.OutputPath)."
    }
    $exitCodeText = (Get-Content -Raw -LiteralPath $Execution.ExitCodePath -Encoding ASCII).Trim()
    $exitCode = 0
    if (-not [int]::TryParse($exitCodeText, [ref]$exitCode)) {
        Remove-Item -LiteralPath $Execution.SpecPath, $Execution.ExitCodePath -Force -ErrorAction SilentlyContinue
        throw "$Name wrote an invalid exit code. See $($Execution.ErrorPath) and $($Execution.OutputPath)."
    }
    Remove-Item -LiteralPath $Execution.SpecPath, $Execution.ExitCodePath -Force -ErrorAction SilentlyContinue
    if ($exitCode -ne 0) {
        throw "$Name failed with exit code $exitCode. See $($Execution.ErrorPath) and $($Execution.OutputPath)."
    }
    if (Test-Path -LiteralPath $Execution.OutputPath) {
        Get-Content -LiteralPath $Execution.OutputPath -Encoding UTF8
    }
    if (Test-Path -LiteralPath $Execution.ErrorPath) {
        $errors = @(Get-Content -LiteralPath $Execution.ErrorPath -Encoding UTF8)
        if ($errors.Count -gt 0) { Write-Output "$Name stderr: $($errors -join [Environment]::NewLine)" }
    }
}

function Invoke-BoundedProcess(
    [string]$Name,
    [string]$Executable,
    [string[]]$Arguments,
    [string]$WorkingDirectory,
    [int]$TimeoutSeconds
) {
    $process = Start-BoundedProcess $Name $Executable $Arguments $WorkingDirectory
    Wait-BoundedProcess $Name $process $TimeoutSeconds
}

function Start-LocalProcess(
    [string]$Name,
    [string]$Executable,
    [string[]]$Arguments,
    [string]$WorkingDirectory,
    [string]$ReadyUrl
) {
    if (Test-HttpReady $ReadyUrl) { return }
    $readyUri = [Uri]$ReadyUrl
    $listenerPids = @(Get-LocalListenerPids $readyUri.Port)
    if ($listenerPids.Count -gt 0) {
        throw "$Name port $($readyUri.Port) is already owned by PID(s) $($listenerPids -join ', ') but its health check failed; refusing to start a duplicate."
    }
    $outputPath = Join-Path $logDirectory "$Name.log"
    $errorPath = Join-Path $logDirectory "$Name.error.log"
    $process = Start-Process -FilePath $Executable -ArgumentList $Arguments `
        -WorkingDirectory $WorkingDirectory -WindowStyle Hidden `
        -RedirectStandardOutput $outputPath -RedirectStandardError $errorPath -PassThru
    for ($attempt = 1; $attempt -le 120; $attempt++) {
        if (Test-HttpReady $ReadyUrl) {
            $observed = Get-CimInstance Win32_Process -Filter "ProcessId=$($process.Id)"
            if ($observed) {
                $record = @{
                    id = $process.Id
                    path = $observed.ExecutablePath
                    command = $observed.CommandLine
                    created = $observed.CreationDate.Ticks
                }
                $recordPath = Join-Path $processDirectory "$Name.json"
                [System.IO.File]::WriteAllText(
                    $recordPath,
                    ($record | ConvertTo-Json -Compress),
                    $utf8NoBom
                )
            }
            return
        }
        if ($process.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    throw "$Name failed its readiness check. Inspect $errorPath and $outputPath."
}

function Assert-LocalService([int]$Port, [string]$Name) {
    if (-not (Test-LocalPort $Port)) { throw "$Name is not listening on 127.0.0.1:$Port." }
}

$autoStartLogPath = Join-Path $logDirectory 'windows-autostart.log'

function Write-AutoStartLog([string]$Message) {
    $line = "$(Get-Date -Format o) $Message"
    [System.IO.File]::AppendAllText($autoStartLogPath, $line + [Environment]::NewLine, $utf8NoBom)
    Write-Output $Message
}

function Test-FraudGuardApiReady {
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/health' -TimeoutSec 5
        return $health.status -eq 'ok' -and $health.database -eq 'postgresql' -and
            $health.graph -eq 'connected' -and $health.model.model -eq 'GraphSAGE' -and
            $health.model.status -eq 'ready' -and [bool]$health.model.version
    } catch {
        return $false
    }
}

function Test-FraudGuardIntegrationReady([string]$IntegrationKey) {
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/integration/health' `
            -Headers @{ 'X-Integration-Key' = $IntegrationKey } -TimeoutSec 5
        return $health.status -eq 'ready' -and $health.database -eq 'postgresql' -and
            $health.graph -eq 'connected' -and $health.model.model -eq 'GraphSAGE'
    } catch {
        return $false
    }
}

function Test-FraudGuardProxyReady {
    try {
        $null = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8790/api/integration/evaluate' -TimeoutSec 3
        return $false
    } catch {
        $response = $_.Exception.Response
        if (-not $response -or [int]$response.StatusCode -ne 404 -or
            $response.ContentType -notmatch 'application/json') {
            return $false
        }
        $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
        try {
            return $reader.ReadToEnd() -match '"detail"\s*:\s*"Not found"'
        } finally {
            $reader.Dispose()
        }
    }
}

function Test-FraudGuardTunnel([string]$BaseUrl) {
    try {
        $null = Invoke-WebRequest -UseBasicParsing -Method Post `
            -Uri "$BaseUrl/api/integration/evaluate" `
            -ContentType 'application/json' `
            -Headers @{ 'X-Integration-Key' = 'autostart-readiness-probe' } `
            -Body '{}' -TimeoutSec 15
        return $false
    } catch {
        return $_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 422
    }
}

function Start-FraudGuardProxy([string]$Node) {
    if (Test-FraudGuardProxyReady) {
        Write-AutoStartLog 'FraudGuard proxy is already ready on port 8790.'
        return
    }
    if (Test-LocalPort 8790) {
        $owners = @(Get-LocalListenerPids 8790)
        throw "Port 8790 is occupied by PID(s) $($owners -join ', ') but does not match the FraudGuard proxy; leaving it untouched."
    }

    $proxyLog = Join-Path $logDirectory ("autostart-fraudguard-proxy-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    $proxyError = $proxyLog + '.error.log'
    $proxyScript = Join-Path $root 'scripts\fraudguard_tunnel_proxy.mjs'
    if (-not (Test-Path -LiteralPath $proxyScript)) { throw 'FraudGuard tunnel proxy script is missing.' }
    $proxy = Start-Process -FilePath $Node -ArgumentList @($proxyScript) `
        -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $proxyLog `
        -RedirectStandardError $proxyError -PassThru

    for ($attempt = 1; $attempt -le 30; $attempt++) {
        if (Test-FraudGuardProxyReady) {
            $observed = Get-CimInstance Win32_Process -Filter "ProcessId=$($proxy.Id)"
            if ($observed) {
                $record = @{
                    id = $proxy.Id
                    path = $observed.ExecutablePath
                    created = $observed.CreationDate.Ticks
                }
                $recordPath = Join-Path $processDirectory 'fraudguard-proxy.json'
                [System.IO.File]::WriteAllText($recordPath, ($record | ConvertTo-Json -Compress), $utf8NoBom)
            }
            Write-AutoStartLog 'FraudGuard proxy is ready on port 8790.'
            return
        }
        if ($proxy.HasExited) { break }
        Start-Sleep -Seconds 1
    }
    throw "FraudGuard proxy did not become ready on port 8790. Inspect $proxyError and $proxyLog."
}

function Wait-ForNetwork {
    for ($attempt = 1; $attempt -le 12; $attempt++) {
        try {
            if ([System.Net.Dns]::GetHostAddresses('api.cloudflare.com').Count -gt 0) { return }
        } catch {
        }
        Start-Sleep -Seconds 5
    }
    throw 'Network/DNS is not ready after bounded retries.'
}

function Get-CloudflaredPath {
    $path = Join-Path $env:LOCALAPPDATA 'Programs\Cloudflare\cloudflared\cloudflared.exe'
    if (Test-Path -LiteralPath $path) { return $path }
    $command = Get-Command cloudflared.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    throw 'cloudflared.exe is not installed.'
}

function Start-FraudGuardQuickTunnel([string]$Cloudflared) {
    $recordPath = Join-Path $processDirectory 'fraudguard-tunnel.json'
    $processes = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq 'cloudflared.exe' -and
        $_.CommandLine -match 'tunnel\s+--url\s+http://127\.0\.0\.1:8790(?:\s|$)'
    })
    if ($processes.Count -gt 1) { throw 'Multiple Cloudflare tunnels target port 8790; leaving them untouched.' }

    if ($processes.Count -eq 1) {
        if (-not (Test-Path -LiteralPath $recordPath)) {
            throw 'A Cloudflare tunnel already targets port 8790 but has no verified URL record; leaving it untouched.'
        }
        $record = Get-Content -Raw -LiteralPath $recordPath -Encoding UTF8 | ConvertFrom-Json
        if ([int]$record.id -ne [int]$processes[0].ProcessId -or
            $record.command -notmatch '127\.0\.0\.1:8790') {
            throw 'The recorded Cloudflare tunnel does not match the active process; leaving it untouched.'
        }
        if ($record.url -notmatch '^https://[a-z0-9-]+\.trycloudflare\.com$') {
            $tunnelText = ''
            foreach ($path in @($record.outputPath, $record.errorPath)) {
                if ($path -and (Test-Path -LiteralPath $path)) {
                    $tunnelText += Get-Content -Raw -LiteralPath $path -Encoding UTF8 -ErrorAction SilentlyContinue
                }
            }
            $match = [regex]::Match($tunnelText, 'https://[a-z0-9-]+\.trycloudflare\.com')
            if (-not $match.Success) {
                throw 'The active Cloudflare tunnel has no verified URL in its recorded logs; leaving it untouched.'
            }
            $record.url = $match.Value
            [System.IO.File]::WriteAllText($recordPath, ($record | ConvertTo-Json -Compress), $utf8NoBom)
        }
        return [string]$record.url
    }

    $outputPath = Join-Path $logDirectory ("fraudguard-tunnel-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    $errorPath = $outputPath + '.error.log'
    $tunnel = Start-Process -FilePath $Cloudflared `
        -ArgumentList @('tunnel', '--url', 'http://127.0.0.1:8790', '--no-autoupdate') `
        -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $outputPath `
        -RedirectStandardError $errorPath -PassThru

    $observed = Get-CimInstance Win32_Process -Filter "ProcessId=$($tunnel.Id)"
    $record = @{
        id = $tunnel.Id
        path = if ($observed) { $observed.ExecutablePath } else { $Cloudflared }
        command = if ($observed) { $observed.CommandLine } else { '' }
        created = if ($observed) { $observed.CreationDate.Ticks } else { 0 }
        outputPath = $outputPath
        errorPath = $errorPath
        url = ''
    }
    [System.IO.File]::WriteAllText($recordPath, ($record | ConvertTo-Json -Compress), $utf8NoBom)

    $publicUrl = ''
    for ($attempt = 1; $attempt -le 90; $attempt++) {
        $tunnelText = ''
        if (Test-Path -LiteralPath $outputPath) {
            $tunnelText += Get-Content -Raw -LiteralPath $outputPath -Encoding UTF8 -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $errorPath) {
            $tunnelText += Get-Content -Raw -LiteralPath $errorPath -Encoding UTF8 -ErrorAction SilentlyContinue
        }
        $match = [regex]::Match($tunnelText, 'https://[a-z0-9-]+\.trycloudflare\.com')
        if ($match.Success) {
            $publicUrl = $match.Value
            break
        }
        if ($tunnel.HasExited) { break }
        Start-Sleep -Seconds 1
    }
    if (-not $publicUrl) { throw "FraudGuard Quick Tunnel did not publish a hostname. Inspect $errorPath and $outputPath." }

    $observed = Get-CimInstance Win32_Process -Filter "ProcessId=$($tunnel.Id)"
    $record.command = if ($observed) { $observed.CommandLine } else { $record.command }
    $record.url = $publicUrl
    [System.IO.File]::WriteAllText($recordPath, ($record | ConvertTo-Json -Compress), $utf8NoBom)
    return $publicUrl
}

function Set-ProductionFraudGuardUrl([string]$BaseUrl, [string]$Node, [string]$WranglerCli) {
    $statePath = Join-Path $processDirectory 'fraudguard-worker-url.json'
    if (Test-Path -LiteralPath $statePath) {
        try {
            $state = Get-Content -Raw -LiteralPath $statePath -Encoding UTF8 | ConvertFrom-Json
            if ($state.apiUrl -ceq $BaseUrl) {
                Write-AutoStartLog 'Production Worker FraudGuard URL already matches the verified tunnel.'
                return
            }
        } catch {
        }
    }

    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $process = $null
        try {
            $info = New-Object System.Diagnostics.ProcessStartInfo
            $info.FileName = $Node
            $info.Arguments = '"' + $WranglerCli + '" secret put FRAUDGUARD_API_URL --config wrangler.jsonc'
            $info.WorkingDirectory = $root
            $info.UseShellExecute = $false
            $info.CreateNoWindow = $true
            $info.RedirectStandardInput = $true
            $info.RedirectStandardOutput = $true
            $info.RedirectStandardError = $true
            $process = New-Object System.Diagnostics.Process
            $process.StartInfo = $info
            if (-not $process.Start()) { throw 'Wrangler did not start.' }
            $stdoutTask = $process.StandardOutput.ReadToEndAsync()
            $stderrTask = $process.StandardError.ReadToEndAsync()
            $process.StandardInput.WriteLine($BaseUrl)
            $process.StandardInput.Close()
            if (-not $process.WaitForExit(60000)) {
                Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
                throw 'Wrangler timed out.'
            }
            $null = $stdoutTask.GetAwaiter().GetResult()
            $null = $stderrTask.GetAwaiter().GetResult()
            if ($process.ExitCode -ne 0) { throw 'Wrangler returned a non-zero exit code.' }

            $state = @{
                worker = 'hoangdz-store-api'
                secret = 'FRAUDGUARD_API_URL'
                apiUrl = $BaseUrl
                updatedAt = (Get-Date).ToString('o')
            }
            [System.IO.File]::WriteAllText($statePath, ($state | ConvertTo-Json -Compress), $utf8NoBom)
            Write-AutoStartLog 'Updated only the Production Worker FRAUDGUARD_API_URL secret.'
            return
        } catch {
            if ($attempt -eq 3) { throw 'Unable to update the Production Worker FraudGuard URL after bounded retries.' }
            Write-AutoStartLog "Production Worker URL update attempt $attempt failed ($($_.Exception.GetType().Name)); retrying."
            Start-Sleep -Seconds 5
        } finally {
            if ($process) { $process.Dispose() }
        }
    }
}

function Invoke-AutoStart {
    New-Item -ItemType Directory -Force -Path $logDirectory, $processDirectory | Out-Null
    Write-AutoStartLog 'Starting the Windows logon startup path.'

    if (-not (Test-Path -LiteralPath $fraudGuard) -or
        -not (Test-Path -LiteralPath (Join-Path $fraudGuard 'start-local.ps1'))) {
        throw 'FraudGuard AI local startup files are missing.'
    }
    if (-not (Test-Path -LiteralPath $backendEnv) -or -not (Test-Path -LiteralPath $workerVars)) {
        throw 'Existing local environment files are missing; unattended startup will not create or alter credentials.'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $root 'wrangler.jsonc'))) {
        throw 'Production Worker configuration is missing.'
    }
    $portableData = Join-Path $fraudGuard '.tools'
    $requiredPersistentFiles = @(
        (Join-Path $portableData 'postgres\password.txt')
        (Join-Path $portableData 'postgres\cluster\PG_VERSION')
        (Join-Path $portableData 'neo4j\password.txt')
    )
    if (@($requiredPersistentFiles | Where-Object { -not (Test-Path -LiteralPath $_) }).Count -gt 0) {
        throw 'Portable database credentials or existing PostgreSQL data are missing; refusing initialization or credential regeneration.'
    }
    $neo4jDistributions = @(Get-ChildItem -Directory -LiteralPath (Join-Path $portableData 'neo4j') -ErrorAction SilentlyContinue)
    $neo4jDataDirectories = @($neo4jDistributions | Where-Object {
        Test-Path -LiteralPath (Join-Path $_.FullName 'data\databases')
    })
    if ($neo4jDataDirectories.Count -eq 0) {
        throw 'Existing Neo4j database files were not found; refusing to create a new database.'
    }

    $secretKey = Get-EnvValue $workerVars 'SECRET_KEY'
    $workerKey = Get-EnvValue $workerVars 'FRAUDGUARD_API_KEY'
    $backendKey = Get-EnvValue $backendEnv 'FRAUDGUARD_INTEGRATION_KEY'
    $apiUrl = Get-EnvValue $workerVars 'FRAUDGUARD_API_URL'
    if ($secretKey.Length -lt 32 -or $workerKey.Length -lt 32 -or
        $backendKey.Length -lt 32 -or $workerKey -cne $backendKey) {
        throw 'Existing local credentials are missing or inconsistent; no credentials were changed.'
    }
    if ($apiUrl -notmatch '^https?://(127\.0\.0\.1|localhost):8000/?$') {
        throw 'The local Worker FraudGuard URL must target port 8000.'
    }

    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $wranglerCli = Join-Path $root 'node_modules\wrangler\wrangler-dist\cli.js'
    if (-not (Test-Path -LiteralPath $wranglerCli)) { throw 'Wrangler CLI is missing.' }
    $workerConfig = [System.IO.File]::ReadAllText((Join-Path $root 'wrangler.jsonc'), [System.Text.Encoding]::UTF8)
    if ($workerConfig -notmatch '"name"\s*:\s*"hoangdz-store-api"') {
        throw 'The configured Production Worker name is not hoangdz-store-api; refusing to update a different Worker.'
    }

    if (Test-HttpReady 'http://127.0.0.1:5501/') {
        Write-AutoStartLog 'Local Pages is already ready; skipping a rebuild while it is serving files.'
    } else {
        if (Test-LocalPort 5501) {
            throw 'Port 5501 is occupied but Pages is not ready; leaving the existing process and files untouched.'
        }
        Invoke-BoundedProcess 'pages-build' $node @('scripts/build_pages.mjs') $root 120
    }

    $fraudGuardLauncherStarted = $false
    if (-not (Test-FraudGuardApiReady)) {
        if (Test-LocalPort 8000) {
            throw 'Port 8000 is occupied but the FraudGuard API is not ready; leaving the existing process untouched.'
        }
        $powershell = Join-Path $PSHOME 'powershell.exe'
        $fraudGuardLauncher = Join-Path $fraudGuard 'start-local.ps1'
        $startLog = Join-Path $logDirectory ("autostart-fraudguard-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
        Start-Process -FilePath $powershell `
            -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $fraudGuardLauncher, '-PortableDatabases') `
            -WorkingDirectory $fraudGuard -WindowStyle Hidden `
            -RedirectStandardOutput $startLog -RedirectStandardError ($startLog + '.error.log') | Out-Null
        $fraudGuardLauncherStarted = $true
        Write-AutoStartLog 'Started the existing FraudGuard launcher; waiting for PostgreSQL, Neo4j, API, and GraphSAGE.'
    }

    $apiReady = $false
    for ($attempt = 1; $attempt -le 180; $attempt++) {
        if (Test-FraudGuardApiReady) { $apiReady = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $apiReady) { throw 'FraudGuard API, PostgreSQL, Neo4j, or GraphSAGE did not become ready within 180 seconds.' }
    if (-not (Test-FraudGuardIntegrationReady $workerKey)) {
        throw 'FraudGuard authenticated integration readiness check failed.'
    }

    if (-not (Test-HttpReady 'http://127.0.0.1:5173/')) {
        if (-not $fraudGuardLauncherStarted) {
            if (Test-LocalPort 5173) {
                throw 'Port 5173 is occupied but the FraudGuard frontend is not ready; leaving the existing process untouched.'
            }
            $powershell = Join-Path $PSHOME 'powershell.exe'
            $fraudGuardLauncher = Join-Path $fraudGuard 'start-local.ps1'
            $startLog = Join-Path $logDirectory ("autostart-fraudguard-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
            Start-Process -FilePath $powershell `
                -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $fraudGuardLauncher, '-PortableDatabases') `
                -WorkingDirectory $fraudGuard -WindowStyle Hidden `
                -RedirectStandardOutput $startLog -RedirectStandardError ($startLog + '.error.log') | Out-Null
        }
        $viteReady = $false
        for ($attempt = 1; $attempt -le 60; $attempt++) {
            if (Test-HttpReady 'http://127.0.0.1:5173/') { $viteReady = $true; break }
            Start-Sleep -Seconds 1
        }
        if (-not $viteReady) { throw 'FraudGuard frontend did not become ready on port 5173 within 60 seconds.' }
    }

    if (-not (Test-HttpReady 'http://127.0.0.1:8025/readyz')) {
        throw 'Mailpit is not ready; the existing FraudGuard launcher did not complete successfully.'
    }

    Start-LocalProcess 'hoangdz-worker' $node `
        @($wranglerCli, 'dev', '--local', '--config', 'wrangler.dev.jsonc', '--port', '8787', '--ip', '127.0.0.1') `
        $root 'http://127.0.0.1:8787/api/products'
    Start-LocalProcess 'hoangdz-pages' $node `
        @($wranglerCli, 'pages', 'dev', 'dist', '--port', '5501', '--ip', '127.0.0.1') `
        $root 'http://127.0.0.1:5501/'

    foreach ($url in @('http://127.0.0.1:5501/', 'http://127.0.0.1:5501/admin')) {
        if (-not (Test-HttpReady $url)) { throw "Storefront/Admin readiness check failed at $url." }
    }

    foreach ($port in @(5501, 8787, 8000, 8025, 55432, 17687)) {
        Assert-LocalService $port 'Local integration service'
    }
    $apiHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/health' -TimeoutSec 5

    Wait-ForNetwork
    Write-AutoStartLog 'Network DNS is ready; verifying the FraudGuard tunnel.'
    Start-FraudGuardProxy $node
    $cloudflared = Get-CloudflaredPath
    $publicUrl = Start-FraudGuardQuickTunnel $cloudflared

    $tunnelReady = $false
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        if (Test-FraudGuardTunnel $publicUrl) { $tunnelReady = $true; break }
        if ($attempt -lt 3) { Start-Sleep -Seconds 5 }
    }
    if (-not $tunnelReady) {
        throw 'FraudGuard tunnel did not reach the FastAPI validation endpoint; Production Worker configuration was not changed.'
    }
    Write-AutoStartLog 'FraudGuard tunnel reached the API validation endpoint without submitting an evaluation.'
    Set-ProductionFraudGuardUrl $publicUrl $node $wranglerCli

    Write-AutoStartLog 'FraudGuard AI local stack is ready.'
    Write-AutoStartLog 'Storefront and Admin: http://127.0.0.1:5501'
    Write-AutoStartLog 'FraudGuard API/docs: http://127.0.0.1:8000/docs'
    Write-AutoStartLog 'Mailpit: http://127.0.0.1:8025'
    Write-AutoStartLog "GraphSAGE checkpoint: $($apiHealth.model.version)"
}

if ($AutoStart) {
    try {
        Invoke-AutoStart
        exit 0
    } catch {
        Write-AutoStartLog "Autostart failed: $($_.Exception.GetType().Name)"
        throw
    }
}

if (-not (Test-Path -LiteralPath $fraudGuard)) {
    throw 'FraudGuard AI was not found at D:\Lockeyhdz\fraudguard-ai.'
}
if (-not (Test-Path -LiteralPath $backendEnv)) {
    throw 'FraudGuard backend/.env is missing. Run its setup-local.ps1 once, then retry.'
}
if (-not (Test-Path -LiteralPath $workerVars)) {
    if (-not (Test-Path -LiteralPath $workerExample)) { throw '.dev.vars.example is missing.' }
    Copy-Item -LiteralPath $workerExample -Destination $workerVars
}

New-Item -ItemType Directory -Force -Path $logDirectory, $processDirectory | Out-Null

$secretKey = Get-EnvValue $workerVars 'SECRET_KEY'
if (-not $secretKey -or $secretKey -like 'replace-with-*') {
    $secretKey = New-LocalKey
    Set-EnvValue $workerVars 'SECRET_KEY' $secretKey
}
if ($secretKey.Length -lt 32) { throw 'Local Worker SECRET_KEY must be at least 32 characters.' }

$workerKey = Get-EnvValue $workerVars 'FRAUDGUARD_API_KEY'
$backendKey = Get-EnvValue $backendEnv 'FRAUDGUARD_INTEGRATION_KEY'
if (-not $workerKey -and -not $backendKey) {
    $workerKey = New-LocalKey
    $backendKey = $workerKey
} elseif (-not $workerKey) {
    $workerKey = $backendKey
} elseif (-not $backendKey) {
    $backendKey = $workerKey
} elseif ($workerKey -cne $backendKey) {
    throw 'Local Worker and FraudGuard integration keys do not match. Reconcile them without sharing either value.'
}
if ($workerKey.Length -lt 32) { throw 'Local integration key must be at least 32 characters.' }
Set-EnvValue $workerVars 'FRAUDGUARD_API_KEY' $workerKey
Set-EnvValue $backendEnv 'FRAUDGUARD_INTEGRATION_KEY' $backendKey

$apiUrl = Get-EnvValue $workerVars 'FRAUDGUARD_API_URL'
if (-not $apiUrl) {
    $apiUrl = 'http://127.0.0.1:8000'
    Set-EnvValue $workerVars 'FRAUDGUARD_API_URL' $apiUrl
}
if ($apiUrl -notmatch '^https?://(127\.0\.0\.1|localhost):8000/?$') {
    throw 'FRAUDGUARD_API_URL must target the local FraudGuard API on port 8000.'
}

$node = (Get-Command node.exe -ErrorAction Stop).Source
$wranglerCli = Join-Path $root 'node_modules\wrangler\wrangler-dist\cli.js'
if (-not (Test-Path -LiteralPath $wranglerCli)) { throw 'Wrangler CLI is missing; restore the root npm dependencies.' }
$d1SafetyProcess = $null
try {
    $d1SafetyOutput = Join-Path $logDirectory 'd1-local-safety.log'
    $d1SafetyError = Join-Path $logDirectory 'd1-local-safety.error.log'
    [System.IO.File]::WriteAllText($d1SafetyOutput, '', $utf8NoBom)
    [System.IO.File]::WriteAllText($d1SafetyError, '', $utf8NoBom)
    $d1SafetyProcess = Start-BoundedProcess 'd1-local-safety' $node `
        @('scripts/test_d1_local_safety.mjs') $root
    Write-Output "D1 local safety regression is running with an 8-minute deadline; log: $d1SafetyOutput"

Invoke-BoundedProcess 'd1-local-migrations' $node `
    @($wranglerCli, 'd1', 'migrations', 'apply', 'hoangdzstore-local', '--local', '--config', 'wrangler.dev.jsonc') `
    $root 120
Invoke-BoundedProcess 'pages-build' $node `
    @('scripts/build_pages.mjs') $root 120

$powershell = Join-Path $PSHOME 'powershell.exe'
$fraudGuardLauncher = Join-Path $fraudGuard 'start-local.ps1'
if (-not (Test-Path -LiteralPath $fraudGuardLauncher)) {
    throw 'FraudGuard start-local.ps1 is missing.'
}
if (-not (Test-HttpReady 'http://127.0.0.1:8000/api/health')) {
    Start-Process -FilePath $powershell `
        -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $fraudGuardLauncher, '-PortableDatabases') `
        -WorkingDirectory $fraudGuard -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logDirectory 'fraudguard-start.log') `
        -RedirectStandardError (Join-Path $logDirectory 'fraudguard-start.error.log') | Out-Null
}

for ($attempt = 1; $attempt -le 120; $attempt++) {
    if (Test-HttpReady 'http://127.0.0.1:8000/api/health') { break }
    Start-Sleep -Milliseconds 500
}
if (-not (Test-HttpReady 'http://127.0.0.1:8000/api/health')) {
    throw 'FraudGuard API failed readiness. Inspect its local logs.'
}

$tunnelPublicUrl = ''
$proxyPort = 8788
$proxyListener = @(Get-LocalListenerPids $proxyPort)
if ($proxyListener.Count -gt 0) {
    $proxyProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($proxyListener[0])"
    if (-not $proxyProcess.CommandLine.Contains('vnpay_ipn_proxy.mjs')) {
        throw "VNPAY IPN proxy port $proxyPort is occupied by PID $($proxyListener[0]); refusing to replace it."
    }
} else {
    $proxyOutput = Join-Path $logDirectory 'vnpay-ipn-proxy.log'
    $proxyError = Join-Path $logDirectory 'vnpay-ipn-proxy.error.log'
    $proxy = Start-Process -FilePath $node -ArgumentList @('scripts/vnpay_ipn_proxy.mjs') `
        -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $proxyOutput `
        -RedirectStandardError $proxyError -PassThru
    for ($attempt = 1; $attempt -le 20; $attempt++) {
        if (Test-LocalPort $proxyPort) { break }
        if ($proxy.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    if (-not (Test-LocalPort $proxyPort)) {
        throw "VNPAY IPN proxy failed to bind 127.0.0.1:$proxyPort. Inspect $proxyError."
    }
}

$cloudflared = Join-Path $env:LOCALAPPDATA 'Programs\Cloudflare\cloudflared\cloudflared.exe'
if (-not (Test-Path -LiteralPath $cloudflared)) {
    $cloudflaredCommand = Get-Command cloudflared.exe -ErrorAction SilentlyContinue
    if ($cloudflaredCommand) { $cloudflared = $cloudflaredCommand.Source }
}
$tunnelRecordPath = Join-Path $processDirectory 'vnpay-tunnel.json'
$tunnelProcesses = @(Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'cloudflared.exe' -and
    $_.CommandLine -match 'tunnel\s+--url\s+http://127\.0\.0\.1:8788'
})
if ($tunnelProcesses.Count -gt 0) {
    if (Test-Path -LiteralPath $tunnelRecordPath) {
        $tunnelRecord = Get-Content -Raw -LiteralPath $tunnelRecordPath -Encoding UTF8 | ConvertFrom-Json
        if ($tunnelRecord.id -eq $tunnelProcesses[0].ProcessId) { $tunnelPublicUrl = $tunnelRecord.url }
    }
    if (-not $tunnelPublicUrl) {
        Write-Warning 'An IPN Quick Tunnel is already running but has no verified local URL record; leaving it untouched.'
    }
} elseif (Test-Path -LiteralPath $cloudflared) {
    $tunnelOutput = Join-Path $logDirectory ("vnpay-tunnel-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    $tunnelError = $tunnelOutput + '.error.log'
    $tunnel = Start-Process -FilePath $cloudflared `
        -ArgumentList @('tunnel', '--url', 'http://127.0.0.1:8788', '--no-autoupdate') `
        -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $tunnelOutput `
        -RedirectStandardError $tunnelError -PassThru
    for ($attempt = 1; $attempt -le 90; $attempt++) {
        $tunnelText = ''
        if (Test-Path -LiteralPath $tunnelOutput) { $tunnelText += (Get-Content -Raw -LiteralPath $tunnelOutput -Encoding UTF8 -ErrorAction SilentlyContinue) }
        if (Test-Path -LiteralPath $tunnelError) { $tunnelText += (Get-Content -Raw -LiteralPath $tunnelError -Encoding UTF8 -ErrorAction SilentlyContinue) }
        $match = [regex]::Match($tunnelText, 'https://[a-z0-9-]+\.trycloudflare\.com')
        if ($match.Success) {
            $tunnelPublicUrl = $match.Value
            break
        }
        if ($tunnel.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    if ($tunnelPublicUrl) {
        $observedTunnel = Get-CimInstance Win32_Process -Filter "ProcessId=$($tunnel.Id)"
        $record = @{
            id = $tunnel.Id
            path = $observedTunnel.ExecutablePath
            command = $observedTunnel.CommandLine
            created = $observedTunnel.CreationDate.Ticks
            url = $tunnelPublicUrl
        }
        [System.IO.File]::WriteAllText($tunnelRecordPath, ($record | ConvertTo-Json -Compress), $utf8NoBom)
    } else {
        if (-not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue }
        Write-Warning "Cloudflare Quick Tunnel did not provide a hostname. Local services will still start; inspect $tunnelError."
    }
} else {
    Write-Warning 'cloudflared is not installed; local services will start without the optional VNPAY IPN tunnel.'
}

Start-LocalProcess 'hoangdz-worker' $node `
    @($wranglerCli, 'dev', '--local', '--config', 'wrangler.dev.jsonc', '--port', '8787', '--ip', '127.0.0.1') `
    $root 'http://127.0.0.1:8787/api/products'
Start-LocalProcess 'hoangdz-pages' $node `
    @($wranglerCli, 'pages', 'dev', 'dist', '--port', '5501', '--ip', '127.0.0.1') `
    $root 'http://127.0.0.1:5501/'

foreach ($port in @(5501, 8787, 8000, 8025, 55432, 17687)) {
    Assert-LocalService $port 'Local integration service'
}

$mailpit = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8025/readyz' -TimeoutSec 5
if ($mailpit.StatusCode -ne 200) { throw 'Mailpit is not ready.' }

$apiHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/health' -TimeoutSec 5
if ($apiHealth.status -ne 'ok' -or $apiHealth.database -ne 'postgresql' -or
    $apiHealth.graph -ne 'connected' -or $apiHealth.model.model -ne 'GraphSAGE' -or
    $apiHealth.model.status -ne 'ready' -or -not $apiHealth.model.version) {
    throw 'FraudGuard PostgreSQL, Neo4j, or GraphSAGE checkpoint is not ready.'
}

$integrationHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/integration/health' `
    -Headers @{ 'X-Integration-Key' = $workerKey } -TimeoutSec 5
if ($integrationHealth.status -ne 'ready' -or $integrationHealth.database -ne 'postgresql' -or
    $integrationHealth.graph -ne 'connected' -or $integrationHealth.model.model -ne 'GraphSAGE') {
    throw 'FraudGuard integration readiness check failed.'
}

$productResponse = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/api/products' -TimeoutSec 10
if ($productResponse.Headers['Content-Type'] -notmatch 'application/json;\s*charset=utf-8') {
    throw 'Worker product API did not return UTF-8 JSON.'
}
$products = ConvertFrom-Json -InputObject $productResponse.Content
if ($products.Count -ne 34) { throw "Expected 34 active products from local D1; received $($products.Count)." }

$vnpayStatus = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/payments/vnpay/status' -TimeoutSec 5
if ($vnpayStatus.environment -ne 'sandbox' -or $vnpayStatus.enabled -isnot [bool]) {
    throw 'Worker VNPAY Sandbox readiness check returned an invalid response.'
}

if ($tunnelPublicUrl) {
    $ipnHostResolved = $false
    try {
        $tunnelHost = ([Uri]$tunnelPublicUrl).Host
        $ipnHostResolved = [System.Net.Dns]::GetHostAddresses($tunnelHost).Count -gt 0
    } catch {
        Write-Warning 'VNPAY Quick Tunnel hostname does not resolve. It may be expired; local startup will continue and the configured IPN URL is unchanged.'
    }
    if (-not $ipnHostResolved) {
        Write-Warning 'Public VNPAY IPN reachability was not verified; local startup will continue without changing its configured URL.'
    }

    $ipnReachable = $false
    if ($ipnHostResolved) {
        try {
            $ipnResponse = Invoke-WebRequest -UseBasicParsing `
                -Uri "$tunnelPublicUrl/api/payments/vnpay/ipn" -TimeoutSec 15
            if ($ipnResponse.StatusCode -eq 200) {
                $ipnReachable = $true
            } else {
                Write-Warning "Public VNPAY IPN returned HTTP $($ipnResponse.StatusCode); local startup will continue and the configured IPN URL is unchanged."
            }
        } catch {
            Write-Warning 'Public VNPAY IPN could not be reached. Local startup will continue and the configured IPN URL is unchanged.'
        }
    }

    if ($ipnReachable) {
        foreach ($blockedPath in @('/', '/api/payments/vnpay/status')) {
            try {
                $unexpected = Invoke-WebRequest -UseBasicParsing -Uri "$tunnelPublicUrl$blockedPath" -TimeoutSec 10
                throw "Unexpectedly exposed public tunnel route $blockedPath with HTTP $($unexpected.StatusCode)."
            } catch {
                if (-not $_.Exception.Response -or [int]$_.Exception.Response.StatusCode -ne 404) { throw }
            }
        }
    }
}

$mojibakePattern = '(?:\u00C3[\u0080-\u00BF]|\u00C2[\u0080-\u00BF]|\u00C4[\u0080-\u00BF]|\u00E1(?:\u00BA|\u00BB)|\u00EF\u00BF\u00BD|\uFFFD)'
foreach ($url in @('http://127.0.0.1:5501/', 'http://127.0.0.1:5501/admin')) {
    $page = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 10
    if ($page.StatusCode -ne 200 -or $page.Headers['Content-Type'] -notmatch 'text/html;\s*charset=utf-8') {
        throw "Storefront/Admin failed HTTP or UTF-8 verification at $url."
    }
    if ($page.Content -notmatch '<meta\s+charset=["'']UTF-8["'']' -or
        [regex]::IsMatch($page.Content, $mojibakePattern)) {
        throw "Storefront/Admin HTML contains an invalid charset declaration or mojibake at $url."
    }
    $requiredLabel = if ($url.EndsWith('/admin')) { 'Kiểm duyệt giao dịch' } else { 'Danh mục' }
    if (-not $page.Content.Contains($requiredLabel)) {
        throw "Storefront/Admin HTML did not contain its expected Vietnamese label at $url."
    }
}

Wait-BoundedProcess 'd1-local-safety' $d1SafetyProcess 480
$d1SafetyProcess = $null

Write-Output 'FraudGuard AI local stack is ready.'
Write-Output 'Storefront and Admin: http://127.0.0.1:5501'
Write-Output 'FraudGuard API/docs: http://127.0.0.1:8000/docs'
Write-Output 'Mailpit: http://127.0.0.1:8025'
Write-Output "GraphSAGE checkpoint: $($apiHealth.model.version)"
Write-Output "Worker products: $($products.Count)"
Write-Output "VNPAY Sandbox: $(if ($vnpayStatus.enabled) { 'configured' } else { 'disabled until merchant setup' })"
if ($tunnelPublicUrl) {
    Write-Output "VNPAY IPN endpoint: $tunnelPublicUrl/api/payments/vnpay/ipn"
    Write-Output 'Configured VNPAY IPN URL was preserved; verify its callback route before changing merchant settings.'
} else {
    Write-Output 'VNPAY IPN tunnel: unavailable; customer storefront, Admin, and API are running locally.'
}
} finally {
    if ($d1SafetyProcess -and -not $d1SafetyProcess.Process.HasExited) {
        Stop-ProcessTree $d1SafetyProcess.Process.Id
    }
}
