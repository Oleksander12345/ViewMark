#Requires -Version 7.4
$ErrorActionPreference = 'Stop'

$oldSha = '1111111111111111111111111111111111111111'
$newSha = '2222222222222222222222222222222222222222'
$state = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ("viewmark-sync-test-" + [Guid]::NewGuid()))).FullName
$gateway = New-Item -ItemType Directory -Path (Join-Path $state 'gateway')
Set-Content -LiteralPath (Join-Path $gateway.FullName 'default.conf') -Value 'web-blue:3000'

function gh {
    $global:LASTEXITCODE = 0
    if ($args[0] -ceq 'api' -and $args[1] -clike '*/branches/main') { return $mainSha }
    if ($args[0] -ceq 'api' -and $args[1] -clike '*/prisma/migrations?ref=*') {
        return (@{ name = 'migration'; sha = $args[1].Split('=')[-1] } | ConvertTo-Json)
    }
    if ($args[0] -ceq 'run' -and $args[1] -ceq 'list') {
        return (@{
            databaseId = 42; headSha = $runSha; headBranch = 'main'
            event = 'push'; status = 'completed'; conclusion = 'success'
        } | ConvertTo-Json)
    }
    if ($args[0] -ceq 'run' -and $args[1] -ceq 'view') {
        return (@{
            headSha = $runSha; headBranch = 'main'; event = 'push'
            jobs = @(@{ name = 'quality'; conclusion = 'success' }, @{ name = 'docker'; conclusion = $dockerCheck })
        } | ConvertTo-Json)
    }
    throw 'Unexpected GitHub invocation.'
}

function docker { throw 'Docker must not be called before the rollout gates pass.' }

function Invoke-WebRequest([string]$Uri, [int]$TimeoutSec) {
    if ($Uri.EndsWith('/api/version')) {
        return @{
            Headers = @{ 'X-ViewMark-Slot' = 'blue' }
            Content = (@{ sha = $oldSha } | ConvertTo-Json)
        }
    }
    if ($Uri.EndsWith('/login')) { return @{ StatusCode = 200 } }
    throw "Unexpected HTTP request: $Uri."
}

function Invoke-RestMethod([string]$Uri, [int]$TimeoutSec) {
    if ($Uri.EndsWith('/api/readiness')) { return @{ ready = $true } }
    throw "Unexpected HTTP request: $Uri."
}

try {
    $cases = @(
        @{ Main = $newSha; Run = $oldSha; Docker = 'success'; Expected = 'WaitingForGreenCI' }
        @{ Main = $newSha; Run = $newSha; Docker = 'failure'; Expected = 'WaitingForGreenCI' }
        @{ Main = $oldSha; Run = $oldSha; Docker = 'success'; Expected = 'AlreadyServing' }
        @{ Main = $newSha; Run = $newSha; Docker = 'success'; Expected = 'MigrationReviewRequired' }
    )
    foreach ($case in $cases) {
        $mainSha = $case.Main
        $runSha = $case.Run
        $dockerCheck = $case.Docker
        & (Join-Path $PSScriptRoot 'sync.ps1') -StateDirectory $state
        $actual = (Get-Content -LiteralPath (Join-Path $state 'deployments.jsonl') -Tail 1 | ConvertFrom-Json).outcome
        if ($actual -cne $case.Expected) { throw "Expected $($case.Expected), got $actual." }
    }
    Write-Host 'Release controller: four CI, same-SHA, and migration gate checks passed.'
} finally {
    [IO.Directory]::Delete($state, $true)
}
