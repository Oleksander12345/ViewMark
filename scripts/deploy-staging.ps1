[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[0-9]+$')]
    [string] $RunId,

    [switch] $Preview,
    [switch] $Migrate
)

$ErrorActionPreference = 'Stop'
$repository = 'Oleksander12345/ViewMark'
$repoRoot = Split-Path -Parent $PSScriptRoot
$composeFile = Join-Path $repoRoot 'docker-compose.staging.yml'
$observabilityFile = Join-Path $repoRoot 'docker-compose.observability.yml'
$preservedImage = $env:VIEWMARK_STAGING_IMAGE
$preservedEnvFileSetting = $env:COMPOSE_DISABLE_ENV_FILE

function Invoke-Checked {
    param([string] $Program, [string[]] $Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Program failed (exit $LASTEXITCODE)."
    }
}

function Invoke-StagingDocker {
    Invoke-Checked 'docker' (@('--context', 'desktop-linux') + $args)
}

function Invoke-StagingCompose {
    Invoke-StagingDocker compose --project-name viewmark-staging --file $composeFile --file $observabilityFile @args
}

Push-Location -LiteralPath $repoRoot
try {
    $revision = Invoke-Checked 'git' @('rev-parse', '--verify', 'HEAD')
    if ($revision -notmatch '^[a-f0-9]{40}$') { throw 'Invalid source revision.' }

    $run = (Invoke-Checked 'gh' @('api', "repos/$repository/actions/runs/$RunId")) |
        ConvertFrom-Json
    if ($run.name -ne 'CI' -or $run.path -ne '.github/workflows/ci.yml' -or
        $run.status -ne 'completed' -or $run.conclusion -ne 'success' -or
        $run.head_sha -ne $revision -or $run.head_repository.full_name -ne $repository) {
        throw 'The selected run must be a successful ViewMark CI run for this checkout.'
    }

    $changes = @(Invoke-Checked 'git' @('--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all'))
    if ($Preview) {
        if ($run.event -ne 'pull_request') { throw 'Preview requires a pull request CI run.' }
        $stagingFiles = @('Dockerfile', 'docker-compose.staging.yml', 'scripts/deploy-staging.ps1', 'docs/local-staging.md')
        foreach ($change in $changes) {
            if ($change.Substring(3) -cnotin $stagingFiles) {
                throw 'Preview has changes outside the staging configuration.'
            }
        }
    } else {
        if ($changes.Count -ne 0) { throw 'Deployment requires a clean checkout.' }
        if ($run.event -ne 'push' -or $run.head_branch -ne 'main') {
            throw 'Deployment requires a successful CI push run from main.'
        }
        $main = (Invoke-Checked 'gh' @('api', "repos/$repository/branches/main", '--jq', '.commit.sha'))
        if ($main -ne $revision) { throw 'The checkout is no longer the tip of main.' }
    }

    $endpoint = Invoke-Checked 'docker' @('context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}')
    if ($endpoint -ne 'npipe:////./pipe/dockerDesktopLinuxEngine') { throw 'Docker Desktop Linux context is required.' }

    $env:COMPOSE_DISABLE_ENV_FILE = '1'
    $env:VIEWMARK_STAGING_IMAGE = "viewmark-staging:$revision"
    Invoke-StagingDocker build --target staging --build-arg "VIEWMARK_RELEASE_SHA=$revision" --tag $env:VIEWMARK_STAGING_IMAGE .
    Invoke-StagingCompose up --detach --wait --wait-timeout 90 postgres redis

    $preservedSchemaAction = $env:VIEWMARK_SCHEMA_ACTION
    $preservedSchemaApproval = $env:VIEWMARK_APPROVED_SCHEMA_SHA
    try {
        $env:VIEWMARK_SCHEMA_ACTION = if ($Migrate) { 'apply' } else { 'check' }
        $env:VIEWMARK_APPROVED_SCHEMA_SHA = if ($Migrate) { $revision } else { '' }
        Invoke-StagingCompose run --rm --no-deps migrate
    } finally {
        $env:VIEWMARK_SCHEMA_ACTION = $preservedSchemaAction
        $env:VIEWMARK_APPROVED_SCHEMA_SHA = $preservedSchemaApproval
    }

    Invoke-StagingCompose up --detach --wait --wait-timeout 120 observability
    Invoke-StagingCompose up --detach --wait --wait-timeout 120 api worker web

    $direct = Invoke-RestMethod -Uri 'http://127.0.0.1:21400/readiness' -TimeoutSec 5
    $proxied = Invoke-RestMethod -Uri 'http://127.0.0.1:21300/api/readiness' -TimeoutSec 5
    $version = Invoke-RestMethod -Uri 'http://127.0.0.1:21300/api/version' -TimeoutSec 5
    if ($direct.ready -ne $true -or $proxied.ready -ne $true -or $version.sha -ne $revision) {
        throw 'Staging readiness or release SHA verification failed.'
    }

    [pscustomobject]@{
        Ready = $true
        SourceRevision = $revision
        WorkflowRun = $RunId
        Preview = [bool]$Preview
        WebUrl = 'http://localhost:21300'
        ApiUrl = 'http://127.0.0.1:21400'
    }
} finally {
    $env:VIEWMARK_STAGING_IMAGE = $preservedImage
    $env:COMPOSE_DISABLE_ENV_FILE = $preservedEnvFileSetting
    Pop-Location
}
