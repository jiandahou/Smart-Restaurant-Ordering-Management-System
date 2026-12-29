# Run on the DineFlow Windows test runner. Do not print rendered Compose
# configuration, request headers or service logs into a public Actions run.
param(
    [Parameter(Mandatory)]
    [ValidateSet('Build', 'Start', 'Verify')]
    [string] $Phase
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$envFile = 'D:\Smart Restaurant Ordering System\.env'
$composeArgs = @(
    '--project-name', 'dineflow-jianda-test',
    '--env-file', $envFile,
    '-f', 'docker-compose.yml',
    '-f', 'docker-compose.jianda-test.yml'
)

function Write-JiandaTunnelStatus {
    $connectors = @(Get-Process -Name cloudflared -ErrorAction SilentlyContinue)
    $service = Get-Service -Name cloudflared -ErrorAction SilentlyContinue
    Write-Host ("Windows tunnel processes running: " + $connectors.Count)
    if ($service) { Write-Host ("Cloudflared service status: " + $service.Status) }

    # Report only routing facts for the three jianda hostnames. Never log
    # config contents, tunnel identifiers, credentials or process arguments.
    $hosts = @('api-test-dineflow', 'control-test-dineflow', 'test-dineflow')
    $folders = @(
        "$env:USERPROFILE\.cloudflared",
        'C:\Users\mr\.cloudflared',
        'C:\Windows\System32\config\systemprofile\.cloudflared',
        'D:\Smart Restaurant Ordering System\deploy\cloudflared'
    ) | Select-Object -Unique
    $matched = 0
    foreach ($folder in $folders) {
        $files = Get-ChildItem -LiteralPath $folder -ErrorAction SilentlyContinue |
            Where-Object { $_.Extension -in '.yml', '.yaml' }
        foreach ($file in $files) {
            $routes = @(Get-Content -LiteralPath $file.FullName -ErrorAction SilentlyContinue |
                Where-Object { $_ -match '^\s*-\s*hostname:' })
            $testRoutes = @($routes | Where-Object {
                $_ -match '^\s*-\s*hostname:\s*["'']?((?:api-|control-)?test-dineflow)\.theunknownfish\.com["'']?\s*$' -and $Matches[1] -in $hosts
            })
            if ($testRoutes.Count -gt 0) {
                $matched++
                Write-Host ("Jianda tunnel routes: " + $testRoutes.Count + ". Shared config: " + ($routes.Count -gt $testRoutes.Count))
            }
        }
    }
    Write-Host ("Local configurations with jianda routes: " + $matched)
}

function Test-JiandaDockerEngine {
    $ErrorActionPreference = 'Continue'
    $os = docker info --format '{{.OSType}}' 2>$null
    return ($LASTEXITCODE -eq 0 -and $os -eq 'linux')
}

function Initialize-JiandaDocker {
    $ErrorActionPreference = 'Continue'
    if (Test-JiandaDockerEngine) { return }

    # The runner service and the signed-in Windows account may have different
    # Docker contexts. Use only an existing local Docker Desktop Linux pipe.
    $endpoint = docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}' 2>$null
    if ($endpoint -eq 'npipe:////./pipe/dockerDesktopLinuxEngine') {
        $env:DOCKER_CONTEXT = 'desktop-linux'
        if ($env:GITHUB_ENV) {
            'DOCKER_CONTEXT=desktop-linux' | Add-Content -Encoding UTF8 -LiteralPath $env:GITHUB_ENV
        }
        if (Test-JiandaDockerEngine) { return }
    }

    $desktop = @(Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue)
    $interactive = [System.Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0
    Write-Host ("Docker Desktop running: " + ($desktop.Count -gt 0))
    Write-Host ("Runner in an interactive Windows session: " + $interactive)
    Write-JiandaTunnelStatus
    if ($interactive -and $desktop.Count -eq 0) {
        Write-Host 'Starting Docker Desktop for the signed-in test runner.'
        docker desktop start --timeout 90
    }
    # Never launch an interactive app as a service account in session zero.
    for ($attempt = 1; $attempt -le 12; $attempt++) {
        if (Test-JiandaDockerEngine) { return }
        Start-Sleep -Seconds 5
    }
    throw 'Docker is unavailable. Start Docker Desktop in the Windows desktop session and wait for the Linux engine.'
}

if ($Phase -eq 'Build') {
    if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) {
        throw 'The Windows test runner needs the existing base .env file.'
    }
    Initialize-JiandaDocker
    docker compose @composeArgs build backend frontend
    if ($LASTEXITCODE -ne 0) { throw 'Unable to build the jianda test images.' }
    exit 0
}

if ($Phase -eq 'Start') {
    if ($env:SQUARE_APPLICATION_ID -notlike 'sandbox-*' -or
        [string]::IsNullOrWhiteSpace($env:SQUARE_APPLICATION_SECRET) -or
        [string]::IsNullOrWhiteSpace($env:SQUARE_WEBHOOK_SIGNATURE_KEY) -or
        [string]::IsNullOrWhiteSpace($env:SQUARE_TOKEN_ENCRYPTION_KEY)) {
        throw 'Required Square sandbox environment secrets are missing.'
    }
    if ([Convert]::FromBase64String($env:SQUARE_TOKEN_ENCRYPTION_KEY).Length -ne 32) {
        throw 'The Square token protection key must decode to 32 bytes.'
    }
    $config = docker compose @composeArgs config --format json
    if ($LASTEXITCODE -ne 0) { throw 'Invalid jianda test configuration.' }
    try {
        $backend = ($config | ConvertFrom-Json).services.backend.environment
    } catch {
        throw 'The rendered backend configuration could not be read.'
    }
    if ($backend.Square__Environment -ne 'Sandbox' -or
        $backend.Square__ApplicationId -cne $env:SQUARE_APPLICATION_ID -or
        $backend.Square__ApplicationSecret -cne $env:SQUARE_APPLICATION_SECRET -or
        $backend.Square__WebhookSignatureKey -cne $env:SQUARE_WEBHOOK_SIGNATURE_KEY -or
        $backend.Square__TokenEncryptionKey -cne $env:SQUARE_TOKEN_ENCRYPTION_KEY) {
        throw 'Square parameters did not resolve to the jianda environment.'
    }
    if ($backend.Stripe__SecretKey -match '^(sk|rk)_live_' -or $backend.Stripe__PublishableKey -like 'pk_live_*') {
        throw 'The jianda environment accepts Stripe test keys only.'
    }
    docker compose @composeArgs up -d --no-build
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the jianda stack.' }
    exit 0
}

function Test-JiandaReady([string] $Url, [int] $Attempts) {
    for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
        try {
            $reply = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 8 -MaximumRedirection 0
            if ($reply.StatusCode -eq 200) { return $true }
        } catch {
            if ($attempt -eq $Attempts -and $_.Exception.Response) {
                Write-Host ("Health check HTTP " + [int]$_.Exception.Response.StatusCode)
            }
        }
        if ($attempt -lt $Attempts) { Start-Sleep -Seconds 5 }
    }
    return $false
}

if (-not (Test-JiandaReady 'http://127.0.0.1:5273/health/ready' 36)) {
    docker compose @composeArgs ps --all --format '{{.Service}} {{.Status}}'
    throw 'The local jianda frontend cannot reach its backend.'
}
Write-Host 'The local jianda frontend and backend are ready.'

# A missing signature must return 401. A missing Square configuration returns
# 503 instead. This probe never writes a transaction or creates a webhook event.
$webhook = 'http://127.0.0.1:5100/api/payments/square/webhook'
try {
    $result = Invoke-WebRequest -UseBasicParsing -Method Post -Uri $webhook -Body '{}' -ContentType 'application/json' -TimeoutSec 8
    $code = [int]$result.StatusCode
} catch {
    $code = [int]$_.Exception.Response.StatusCode
}
if ($code -ne 401) { throw "Unexpected Square webhook response ($code)." }
Write-Host 'Square Sandbox configured. Unsigned requests were rejected.'

if (-not (Test-JiandaReady 'https://api-test-dineflow.theunknownfish.com/health/ready' 12)) {
    Write-JiandaTunnelStatus
    throw 'The local stack is ready but the public jianda API tunnel is unavailable.'
}
foreach ($url in @('https://control-test-dineflow.theunknownfish.com/admin/restaurants', 'https://test-dineflow.theunknownfish.com/')) {
    if (-not (Test-JiandaReady $url 3)) { throw "The test site is unavailable at $url" }
}
Write-Host 'The jianda API, control panel and ordering site are reachable.'
