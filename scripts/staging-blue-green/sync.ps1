#Requires -Version 7.4
[CmdletBinding()]
param(
    [ValidatePattern('^[a-f0-9]{40}$')][string]$BootstrapSha,
    [ValidatePattern('^[a-f0-9]{40}$')][string]$ApprovedSchemaSha,
    [Parameter(Mandatory)][string]$StateDirectory,
    [string]$FunnelDirectory,
    [ValidatePattern('^/viewer/[A-Za-z0-9_-]+$')][string]$GuestPath,
    [switch]$InjectReadinessFailure,
    [switch]$Watch,
    [ValidateRange(5, 3600)][int]$PollSeconds = 60
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

$Public = [bool]$FunnelDirectory
if ($Public -ne [bool]$GuestPath) {
    throw 'Set both FunnelDirectory and the public test model GuestPath for a Funnel rollout.'
}
if ($InjectReadinessFailure -and ($Watch -or $BootstrapSha -or $Public -or $ApprovedSchemaSha)) {
    throw 'Failure injection is available only for a single update of an existing environment.'
}
if (($Public -and $BootstrapSha) -or ($Watch -and $ApprovedSchemaSha)) {
    throw 'Public deploys use the existing baseline. Schema apply requires a one-shot rollout.'
}

$repo = 'Oleksander12345/ViewMark'
$remote = "https://github.com/$repo.git"
$env:COMPOSE_DISABLE_ENV_FILE = '1'
$funnel = if ($Public) { (Resolve-Path -LiteralPath $FunnelDirectory).Path }
$project = if ($Public) { 'viewmark-funnel-staging' } else { 'viewmark-blue-green' }
$state = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($StateDirectory)
$schemaState = if ($Public) { $funnel } else { $state }
$gateway = Join-Path $state 'gateway'
$route = if ($Public) { Join-Path $funnel 'public-gateway.conf' } else { Join-Path $gateway 'default.conf' }
$journal = Join-Path $state 'deployments.jsonl'
$compose = @('compose', '-p', $project)
if ($Public) {
    $env:VIEWMARK_STAGING_IMAGE = 'viewmark-funnel-staging:8e9985391131185330ddd17fc58c0b9bdf90bd9c'
    $env:VIEWMARK_FUNNEL_CONFIG = $route
    $env:VIEWMARK_WEB_PORT = '24300'
    $env:VIEWMARK_API_PORT = '24400'
    $repoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
    $compose += @('--project-directory', $funnel, '-f', (Join-Path $repoRoot 'docker-compose.staging.yml'),
        '-f', (Join-Path $PSScriptRoot 'funnel-gateway.yml'),
        '-f', (Join-Path $PSScriptRoot 'funnel-slots.yml'))
} else {
    $env:VIEWMARK_BG_GATEWAY_DIRECTORY = $gateway
    $compose += @('-f', (Join-Path $PSScriptRoot 'compose.yml'))
}
$compose += @('-f', (Join-Path $PSScriptRoot 'schema.yml'))
$origin = if ($Public) { 'https://viewmark-lab4-staging.tail788e0e.ts.net' } else { 'http://127.0.0.1:25300' }
$gatewayService = if ($Public) { 'public-gateway' } else { 'gateway' }
$webPorts = if ($Public) { @{ blue = 26301; green = 26302; legacy = 24300 } } else { @{ blue = 25301; green = 25302 } }
$apiPorts = if ($Public) { @{ blue = 26400; green = 26401 } } else { @{ blue = 25400; green = 25401 } }
New-Item -Type Directory -Path $state -Force | Out-Null
if (!$Public) { New-Item -Type Directory -Path $gateway -Force | Out-Null }

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command exited with code $LASTEXITCODE." }
}

function Confirm-DockerApi {
    $driver = Invoke-Checked docker @('context', 'inspect', 'desktop-linux', '--format',
        '{{.Endpoints.docker.Host}}')
    if ($env:DOCKER_HOST -or $driver -cne 'npipe:////./pipe/dockerDesktopLinuxEngine' -or
        (Invoke-Checked docker @('context', 'show')) -cne 'desktop-linux') {
        throw 'The staging controller requires the Docker Desktop Linux context.'
    }
    $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', 'dockerDesktopLinuxEngine',
        [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous)
    try {
        $pipe.Connect(2000)
        $request = [Text.Encoding]::ASCII.GetBytes("GET /_ping HTTP/1.1`r`nHost: localhost`r`nConnection: close`r`n`r`n")
        $pipe.Write($request, 0, $request.Length)
        $buffer = [byte[]]::new(512)
        $read = $pipe.ReadAsync($buffer, 0, $buffer.Length)
        if (!$read.Wait(5000) -or [Text.Encoding]::ASCII.GetString($buffer, 0, $read.Result) -notmatch '^HTTP/1\.[01] 200 ') {
            throw 'Docker Desktop API did not answer the health probe.'
        }
    } finally { $pipe.Dispose() }
}

function Write-Event([string]$Outcome, [hashtable]$Details) {
    $entry = @{ utc = [DateTimeOffset]::UtcNow.ToString('o'); outcome = $Outcome } + $Details
    $entry | ConvertTo-Json -Compress | Add-Content -LiteralPath $journal -Encoding utf8
    $entry | ConvertTo-Json -Compress | Write-Host
}

function Get-MainSha {
    $head = [string](Invoke-Checked gh @('api', "repos/$repo/branches/main", '--jq', '.commit.sha'))
    if ($head -cnotmatch '^[a-f0-9]{40}$') { throw 'Unexpected main SHA.' }
    $head
}

function Get-GreenRun([string]$Sha) {
    $args = @('run', 'list', '--repo', $repo, '--workflow', 'ci.yml', '--branch', 'main',
        '--commit', $Sha, '--event', 'push', '--limit', '1', '--json',
        'databaseId,headSha,headBranch,event,status,conclusion')
    $runs = @(Invoke-Checked gh $args | ConvertFrom-Json)
    if ($runs.Count -eq 0) { return }
    $run = $runs[0]
    if ($run.headSha -cne $Sha -or $run.headBranch -cne 'main' -or $run.event -cne 'push' -or
        $run.status -cne 'completed' -or $run.conclusion -cne 'success') { return }
    $details = Invoke-Checked gh @('run', 'view', [string]$run.databaseId, '--repo', $repo,
        '--json', 'jobs,headSha,headBranch,event') | ConvertFrom-Json
    if ($details.headSha -cne $Sha -or $details.headBranch -cne 'main' -or $details.event -cne 'push') {
        throw 'CI run identity changed.'
    }
    foreach ($name in @('quality', 'docker')) {
        $jobs = @($details.jobs | Where-Object name -CEQ $name)
        if ($jobs.Count -ne 1 -or $jobs[0].conclusion -cne 'success') { return }
    }
    $run.databaseId
}

function Get-MigrationIdentity([string]$Sha) {
    $path = "repos/$repo/contents/packages/db/prisma/migrations?ref=$Sha"
    $files = @(Invoke-Checked gh @('api', $path) | ConvertFrom-Json)
    if ($files.Count -eq 0) { throw 'Migration source is unavailable.' }
    ($files | Sort-Object name | ForEach-Object { "$($_.name):$($_.sha)" }) -join ';'
}

function Get-Image([string]$Sha) {
    $tag = "${project}:$Sha"
    if (-not (& docker image ls --quiet $tag)) {
        if ($LASTEXITCODE -ne 0) { throw 'Could not read local Docker image list.' }
        $gitDir = Join-Path $state 'repository'
        if (!(Test-Path -LiteralPath $gitDir)) { Invoke-Checked git @('init', '--bare', $gitDir) | Out-Host }
        Invoke-Checked git @('-C', $gitDir, 'fetch', '--no-tags', '--depth=1', $remote, $Sha) | Out-Host
        $fetched = Invoke-Checked git @('-C', $gitDir, 'rev-parse', 'FETCH_HEAD')
        if ($fetched -cne $Sha) { throw 'Fetched source does not match the CI revision.' }
        $build = Join-Path $state ("build-$Sha-" + [Guid]::NewGuid().ToString('N'))
        $source = Join-Path $build 'source'
        New-Item -Type Directory -Path $source -Force | Out-Null
        $archive = Join-Path $build 'source.tar'
        Invoke-Checked git @('-C', $gitDir, 'archive', '--format=tar', "--output=$archive", $Sha) | Out-Host
        Invoke-Checked tar @('-xf', $archive, '-C', $source) | Out-Host
        Invoke-Checked docker @('build', '--target', 'staging', '--build-arg',
            "VIEWMARK_RELEASE_SHA=$Sha", '--tag', $tag, $source) | Out-Host
    }
    $label = Invoke-Checked docker @('image', 'inspect', $tag, '--format',
        '{{index .Config.Labels "org.opencontainers.image.revision"}}')
    if ($label -cne $Sha) {
        throw 'Image revision does not match the CI revision.'
    }
    $tag
}

function Get-GatewayVersion {
    $response = Invoke-WebRequest "$origin/api/version" -TimeoutSec 4
    $observedSlot = [string]($response.Headers['X-ViewMark-Slot'] | Select-Object -First 1)
    if ($Public -and !$observedSlot) { $observedSlot = 'legacy' }
    [pscustomobject]@{
        slot = $observedSlot
        sha = ($response.Content | ConvertFrom-Json).sha
    }
}

function Confirm-Serving([string]$Slot, [string]$Sha) {
    $healthOrigin = if ($Public) { "http://127.0.0.1:$($webPorts[$Slot])" } else { $origin }
    if ($Public) {
        $guest = "$origin$GuestPath"
    }
    for ($attempt = 0; $attempt -lt 15; $attempt++) {
        try {
            $observed = Get-GatewayVersion
            if ($observed.slot -ceq $Slot -and $observed.sha -ceq $Sha -and
                (Invoke-RestMethod "$healthOrigin/api/readiness" -TimeoutSec 4).ready -eq $true -and
                (Invoke-WebRequest "$healthOrigin/login" -TimeoutSec 4).StatusCode -eq 200) {
                if (!$Public -or (Invoke-WebRequest $guest -TimeoutSec 4).StatusCode -eq 200) { return }
            }
        } catch { }
        Start-Sleep -Seconds 1
    }
    throw 'Gateway did not serve the expected healthy release.'
}

function Write-Route([string]$Slot) {
    if ($Public) {
        $publicTemplate = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'funnel-site.conf'))
        [IO.File]::WriteAllText($route, $publicTemplate.Replace('__SLOT__', $Slot))
        return
    }
    $template = @'
server {
    listen 8080;
    resolver 127.0.0.11 valid=5s ipv6=off;
    set $viewmark_upstream web-__SLOT__:3000;
    add_header X-ViewMark-Slot __SLOT__ always;
    client_max_body_size 2g;
    location / {
        proxy_set_header Host $http_host;
        proxy_pass http://$viewmark_upstream;
    }
}
'@
    [IO.File]::WriteAllText($route, $template.Replace('__SLOT__', $Slot))
}

function Start-SelectedWorker([string]$Slot) {
    Invoke-Checked docker ($compose + @('up', '-d', '--no-deps', '--wait', '--wait-timeout', '25', "worker-$Slot")) | Out-Host
}

function Stop-InactiveWorker([string]$Slot) {
    $worker = if ($Slot -ceq 'legacy') { 'worker' } else { "worker-$Slot" }
    $running = Invoke-Checked docker ($compose + @('ps', '-q', '--status', 'running', $worker))
    if ($running) { Invoke-Checked docker ($compose + @('stop', $worker)) | Out-Host }
}

function Invoke-SchemaGate([string]$Revision, [string]$Image) {
    $env:VIEWMARK_BG_SCHEMA_IMAGE = $Image
    $receipt = Join-Path $schemaState "schema-ready-$Revision"
    $action = if ($ApprovedSchemaSha -ceq $Revision -and !(Test-Path -LiteralPath $receipt)) { 'apply' } else { 'check' }
    $env:VIEWMARK_BG_SCHEMA_ACTION = $action
    $env:VIEWMARK_BG_APPROVED_SCHEMA_SHA = if ($action -ceq 'apply') { $Revision } else { '' }
    if ($action -ceq 'apply') {
        $attempt = Join-Path $schemaState "schema-attempt-$Revision"
        if (Test-Path -LiteralPath $attempt) {
            throw 'A schema apply was already attempted. Reconcile the database before continuing in check mode.'
        }
        $marker = [IO.File]::Open($attempt, [IO.FileMode]::CreateNew)
        $marker.Dispose()
    }
    $logName = "schema-$Revision-$action-$([Guid]::NewGuid().ToString('N')).log"
    $log = Join-Path $state $logName
    Write-Event 'SchemaStarting' @{ sha = $Revision; action = $action; log = $logName }
    try {
        $argsList = $compose + @('--profile', 'tools', 'run', '--rm', '--no-deps', 'migrate')
        & docker @argsList 2>&1 | Tee-Object -LiteralPath $log | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "Schema container exited with code $LASTEXITCODE." }
    } catch {
        Write-Event 'SchemaRejected' @{ sha = $Revision; action = $action; log = $logName; reason = $_.Exception.Message }
        throw
    }
    if ($action -ceq 'apply') {
        $marker = [IO.File]::Open($receipt, [IO.FileMode]::CreateNew)
        $marker.Dispose()
    }
    Write-Event 'SchemaReady' @{ sha = $Revision; action = $action; log = $logName }
}

function Sync-Release {
    $lockPath = if ($Public) { Join-Path $funnel 'public-cd.lock' } else { Join-Path $state 'deploy.lock' }
    try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { Write-Host 'Another rollout holds the local lock.'; return }
    try {
        $previous = $null
        if (Test-Path -LiteralPath $route) {
            if ($BootstrapSha) { throw 'Refusing to bootstrap an environment with a routing file.' }
            $previous = Get-GatewayVersion
            $previousRoute = [IO.File]::ReadAllText($route)
            $knownRoute = if ($Public -and $previous.slot -ceq 'legacy') { 'proxy_pass http://web:3000;' }
                          elseif ($previous.slot -cin @('blue', 'green')) { "web-$($previous.slot):3000" }
                          else { $null }
            if (!$knownRoute -or $previous.sha -cnotmatch '^[a-f0-9]{40}$' -or
                !$previousRoute.Contains($knownRoute)) { throw 'Routing requires reconciliation.' }
            Confirm-Serving $previous.slot $previous.sha
        } elseif ($Public -or !$BootstrapSha) { throw 'Expected a public route or an isolated bootstrap revision.' }

        $revision = if ($BootstrapSha) { $BootstrapSha } else { Get-MainSha }
        if ($ApprovedSchemaSha -and $ApprovedSchemaSha -cne $revision) { throw 'Schema approval is for a different revision.' }
        $ci = Get-GreenRun $revision
        if (!$ci) { Write-Event 'WaitingForGreenCI' @{ sha = $revision }; return }
        if ($previous -and $previous.sha -ceq $revision) {
            Write-Event 'AlreadyServing' @{ sha = $revision; slot = $previous.slot; ciRun = $ci }
            return
        }
        $schemaConfirmed = Test-Path -LiteralPath (Join-Path $schemaState "schema-ready-$revision")
        if (!$ApprovedSchemaSha -and !$schemaConfirmed -and $previous -and
            (Get-MigrationIdentity $previous.sha) -cne (Get-MigrationIdentity $revision)) {
            Write-Event 'MigrationReviewRequired' @{ sha = $revision; activeSha = $previous.sha; ciRun = $ci }
            return
        }
        Confirm-DockerApi
        $slot = if ($previous -and $previous.slot -ceq 'blue') { 'green' } else { 'blue' }
        $env:VIEWMARK_BG_BLUE_REDIS_PORT = '6379'
        $env:VIEWMARK_BG_GREEN_REDIS_PORT = '6379'
        if ($InjectReadinessFailure) { Set-Item "Env:VIEWMARK_BG_$($slot.ToUpperInvariant())_REDIS_PORT" '1' }
        $appImage = Get-Image $revision
        Set-Item "Env:VIEWMARK_BG_$($slot.ToUpperInvariant())_IMAGE" $appImage
        $db = Invoke-Checked docker @('inspect', "$project-postgres-1", '--format',
            '{{index .Config.Labels "com.docker.compose.project"}}/{{range .Mounts}}{{.Name}}{{end}}')
        if ($db -cne "$project/${project}_database") { throw 'Unexpected database mount.' }
        if ($ApprovedSchemaSha -and !$BootstrapSha -and ((Get-MainSha) -cne $revision -or (Get-GreenRun $revision) -ne $ci)) {
            throw 'The main branch or its green CI run changed before the approved schema action.'
        }
        Invoke-SchemaGate $revision $appImage

        $changedRoute = $false
        $startedWorker = $false
        try {
            Write-Event 'CheckingCandidate' @{ sha = $revision; slot = $slot; ciRun = $ci }
            Invoke-Checked docker ($compose + @('up', '-d', '--no-deps', '--wait', '--wait-timeout', '45',
                "api-$slot", "web-$slot")) | Out-Host
            $api = "http://127.0.0.1:$($apiPorts[$slot])"
            $web = "http://127.0.0.1:$($webPorts[$slot])"
            if ((Invoke-RestMethod "$api/version" -TimeoutSec 5).sha -cne $revision -or
                (Invoke-RestMethod "$web/api/version" -TimeoutSec 5).sha -cne $revision -or
                !(Invoke-RestMethod "$api/readiness" -TimeoutSec 5).ready -or
                !(Invoke-RestMethod "$web/api/readiness" -TimeoutSec 5).ready -or
                (Invoke-WebRequest "$web/login" -TimeoutSec 5).StatusCode -ne 200) {
                throw 'Candidate did not pass readiness and version checks.'
            }
            if (!$BootstrapSha -and ((Get-MainSha) -cne $revision -or (Get-GreenRun $revision) -ne $ci)) {
                throw 'The main branch or its green CI run changed during rollout.'
            }
            $changedRoute = $true
            Write-Route $slot
            if ($previous) {
                Invoke-Checked docker ($compose + @('exec', '-T', $gatewayService, 'nginx', '-t')) | Out-Host
                Invoke-Checked docker ($compose + @('exec', '-T', $gatewayService, 'nginx', '-s', 'reload')) | Out-Host
            } else {
                Invoke-Checked docker ($compose + @('up', '-d', '--no-deps', 'gateway')) | Out-Host
            }
            Confirm-Serving $slot $revision
            $startedWorker = $true
            Start-SelectedWorker $slot
        } catch {
            $failure = $_
            if ($previous) {
                if ($changedRoute) {
                    [IO.File]::WriteAllText($route, $previousRoute)
                    Invoke-Checked docker ($compose + @('exec', '-T', $gatewayService, 'nginx', '-t')) | Out-Host
                    Invoke-Checked docker ($compose + @('exec', '-T', $gatewayService, 'nginx', '-s', 'reload')) | Out-Host
                }
                Confirm-Serving $previous.slot $previous.sha
                if ($startedWorker) {
                    Stop-InactiveWorker $slot
                }
                $failedApi = "http://127.0.0.1:$($apiPorts[$slot])"
                $failedStatus = $null
                try {
                    $failedStatus = (Invoke-WebRequest "$failedApi/readiness" -SkipHttpErrorCheck -TimeoutSec 4).StatusCode
                } catch { }
                Write-Event 'CandidateRejected' @{
                    sha = $revision; slot = $slot; ciRun = $ci; activeSlot = $previous.slot
                    activeSha = $previous.sha; candidateReadinessHttp = $failedStatus
                    reason = $failure.Exception.Message
                }
            } else {
                Write-Event 'BootstrapRejected' @{
                    sha = $revision; slot = $slot; ciRun = $ci; reason = $failure.Exception.Message
                }
            }
            throw $failure
        }
        Write-Event 'Promoted' @{ sha = $revision; slot = $slot; ciRun = $ci; readiness = $true; versionUrl = "$origin/api/version" }
        if ($previous) {
            Stop-InactiveWorker $previous.slot
        }
    } finally { $lock.Dispose() }
}

do {
    try { Sync-Release }
    catch {
        if (!$Watch) { throw }
        Write-Event 'PollFailed' @{ reason = $_.Exception.Message }
    }
    if ($Watch) { Start-Sleep -Seconds $PollSeconds }
} while ($Watch)
