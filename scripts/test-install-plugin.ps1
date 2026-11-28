#Requires -Version 5.1
<#
.SYNOPSIS
    Windows PowerShell 5.1 regression tests for scripts/install-plugin.ps1.

.DESCRIPTION
    Every case runs the real installer through a nested
    `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` call against a
    throw-away profile under %TEMP%. It never touches the real DSH profile and
    never starts DSH or the gateway.

    Covered: first install, idempotent second run, backup files, DryRun zero
    writes, rollback after a post-write failure, preservation of other bundle
    and dependency entries, -Force replacement and the optional GatewayDir
    lifecycle row (idempotent append).

.EXAMPLE
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-install-plugin.ps1
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$installer = Join-Path $PSScriptRoot 'install-plugin.ps1'
$distribution = Join-Path $PSScriptRoot '..\plugin-package\keypool-dashboard'
$lifecycleSource = Join-Path $PSScriptRoot 'dsh-gateway-lifecycle.mjs'
foreach ($required in @($installer, $distribution, $lifecycleSource)) {
    if (-not (Test-Path -LiteralPath $required)) { throw "test prerequisite missing: $required" }
}

$script:assertions = 0
$testRoot = Join-Path $env:TEMP ('keypool-install-test-' + [guid]::NewGuid().ToString('N'))

function Write-Utf8NoBom {
    param([string]$Path, [string]$Text)
    [System.IO.File]::WriteAllText($Path, $Text, [System.Text.UTF8Encoding]::new($false))
}

function Read-Text {
    param([string]$Path)
    return [System.IO.File]::ReadAllText($Path, [System.Text.UTF8Encoding]::new($false))
}

function Assert-True {
    param([bool]$Condition, [string]$Label)
    if (-not $Condition) { throw "FAIL: $Label" }
    $script:assertions += 1
    Write-Host "[test-install-plugin] PASS $Label"
}

function Assert-Equal {
    param([object]$Actual, [object]$Expected, [string]$Label)
    if ($Actual -ne $Expected) { throw "FAIL: $Label expected '$Expected', got '$Actual'" }
    $script:assertions += 1
    Write-Host "[test-install-plugin] PASS $Label = $Actual"
}

function New-FakeProfile {
    param([string]$Path)
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
    $manifest = [ordered]@{
        name         = 'dsh-profile-fake'
        private      = $true
        dependencies = [ordered]@{ 'legacy-plugin' = '1.0.0' }
        dsh          = [ordered]@{ profile = [ordered]@{ bundles = @('@deepseek-ai/dsh-base', 'legacy-bundle') } }
    }
    Write-Utf8NoBom -Path (Join-Path $Path 'package.json') -Text (($manifest | ConvertTo-Json -Depth 10) + "`n")
    $patch = "- id: ui-theme`n  name: `"@deepseek-ai/dsh-client-ui-theme`"`n  config:`n    fontSize: 16`n"
    Write-Utf8NoBom -Path (Join-Path $Path 'cordis.patch.yml') -Text $patch
    return $Path
}

function Invoke-Installer {
    param([string[]]$InstallerArguments)
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer @InstallerArguments 2>&1
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousPreference
    }
    return [pscustomobject]@{
        ExitCode = $exitCode
        Output   = (@($output) | ForEach-Object { [string]$_ }) -join "`n"
    }
}

function Get-BundleList {
    param([string]$Profile)
    $manifest = Read-Text -Path (Join-Path $Profile 'package.json') | ConvertFrom-Json
    return @($manifest.dsh.profile.bundles)
}

try {
    # --- Case 1: first install, then an idempotent second run -----------------
    $profile = New-FakeProfile -Path (Join-Path $testRoot 'profile-main')
    $gatewayRoot = Join-Path $testRoot 'gateway'
    New-Item -ItemType Directory -Path (Join-Path $gatewayRoot 'scripts') -Force | Out-Null
    Copy-Item -LiteralPath $lifecycleSource -Destination (Join-Path $gatewayRoot 'scripts\dsh-gateway-lifecycle.mjs') -Force
    $originalManifest = Read-Text -Path (Join-Path $profile 'package.json')
    $originalPatch = Read-Text -Path (Join-Path $profile 'cordis.patch.yml')
    $sourceClientHash = (Get-FileHash -LiteralPath (Join-Path $distribution 'client.js') -Algorithm SHA256).Hash

    $first = Invoke-Installer -InstallerArguments @(
        '-ProfilePath', $profile,
        '-PluginSource', $distribution,
        '-GatewayDir', $gatewayRoot
    )
    Assert-Equal $first.ExitCode 0 'first install exits 0'
    Assert-True ($first.Output -match 'install completed successfully') 'first install reports success'

    $installedManifest = Read-Text -Path (Join-Path $profile 'package.json') | ConvertFrom-Json
    Assert-Equal $installedManifest.dependencies.'keypool-dashboard' 'file:./plugins/keypool-dashboard' 'dependency uses file: spec'
    Assert-Equal $installedManifest.dependencies.'legacy-plugin' '1.0.0' 'unrelated dependency preserved'
    $bundles = Get-BundleList -Profile $profile
    Assert-Equal ($bundles -contains 'keypool-dashboard') $true 'bundle entry added'
    Assert-Equal ($bundles -contains '@deepseek-ai/dsh-base') $true 'existing base bundle preserved'
    Assert-Equal ($bundles -contains 'legacy-bundle') $true 'existing legacy bundle preserved'
    Assert-Equal (@($bundles | Where-Object { $_ -eq 'keypool-dashboard' }).Count) 1 'bundle entry added once'

    $pluginDir = Join-Path $profile 'plugins\keypool-dashboard'
    Assert-True (Test-Path -LiteralPath (Join-Path $pluginDir 'client.js') -PathType Leaf) 'plugin client.js copied'
    Assert-Equal (Get-FileHash -LiteralPath (Join-Path $pluginDir 'client.js') -Algorithm SHA256).Hash $sourceClientHash 'copied client.js matches distribution'
    Assert-True (Test-Path -LiteralPath (Join-Path $profile 'node_modules\keypool-dashboard')) 'node_modules junction created'
    $linkItem = Get-Item -LiteralPath (Join-Path $profile 'node_modules\keypool-dashboard') -Force
    Assert-Equal $linkItem.LinkType 'Junction' 'node_modules entry is a directory junction'
    Assert-True (Test-Path -LiteralPath (Join-Path $profile 'node_modules\keypool-dashboard\client.js') -PathType Leaf) 'junction resolves the installed client.js'

    $manifestBackups = @(Get-ChildItem -LiteralPath $profile -Filter 'package.json.*.bak' -File)
    $patchBackups = @(Get-ChildItem -LiteralPath $profile -Filter 'cordis.patch.yml.*.bak' -File)
    Assert-True ($manifestBackups.Count -ge 1) 'package.json backup created'
    Assert-True ($patchBackups.Count -ge 1) 'cordis.patch.yml backup created'
    Assert-Equal (Read-Text -Path $manifestBackups[0].FullName) $originalManifest 'package.json backup holds the original bytes'
    Assert-Equal (Read-Text -Path $patchBackups[0].FullName) $originalPatch 'cordis.patch.yml backup holds the original bytes'

    $patchText = Read-Text -Path (Join-Path $profile 'cordis.patch.yml')
    Assert-Equal ([regex]::Matches($patchText, 'id:\s*keypool-gateway-lifecycle').Count) 1 'lifecycle row appended once'
    Assert-True ($patchText -match 'id:\s*ui-theme') 'unrelated patch row preserved'
    $gatewayCopy = Join-Path $profile 'plugins\keypool-gateway-lifecycle.mjs'
    Assert-True (Test-Path -LiteralPath $gatewayCopy -PathType Leaf) 'gateway lifecycle script copied'
    $gatewayText = Read-Text -Path $gatewayCopy
    Assert-True ($gatewayText -notmatch 'dirname\(dirname\(fileURLToPath\(import\.meta\.url\)\)\)') 'copied lifecycle script pins the project root'
    $escapedGatewayRoot = $gatewayRoot.Replace('\', '\\')
    Assert-True ($gatewayText.Contains($escapedGatewayRoot)) 'copied lifecycle script references the gateway directory'
    & node --check $gatewayCopy | Out-Null
    Assert-Equal $LASTEXITCODE 0 'copied lifecycle script parses'

    # Idempotent second run: same files, no duplicate bundle/row, no -Force needed.
    $second = Invoke-Installer -InstallerArguments @(
        '-ProfilePath', $profile,
        '-PluginSource', $distribution,
        '-GatewayDir', $gatewayRoot
    )
    Assert-Equal $second.ExitCode 0 'second install exits 0'
    Assert-True ($second.Output -match 'already installed') 'second install reports no changes'
    Assert-Equal (@(Get-BundleList -Profile $profile).Count) $bundles.Count 'second run keeps the bundle list length'
    Assert-Equal ([regex]::Matches((Read-Text -Path (Join-Path $profile 'cordis.patch.yml')), 'id:\s*keypool-gateway-lifecycle').Count) 1 'second run keeps one lifecycle row'
    Assert-Equal (Get-FileHash -LiteralPath (Join-Path $pluginDir 'client.js') -Algorithm SHA256).Hash $sourceClientHash 'second run keeps the same client.js'

    # -Force: a drifted installed file requires -Force and is replaced by the package.
    Write-Utf8NoBom -Path (Join-Path $pluginDir 'README.md') -Text ((Read-Text -Path (Join-Path $pluginDir 'README.md')) + "`nDRIFT`n")
    $drifted = Invoke-Installer -InstallerArguments @('-ProfilePath', $profile, '-PluginSource', $distribution)
    Assert-True ($drifted.ExitCode -ne 0) 'drifted plugin directory fails without -Force'
    Assert-True ($drifted.Output -match '-Force') 'failure explains -Force'
    $forced = Invoke-Installer -InstallerArguments @('-ProfilePath', $profile, '-PluginSource', $distribution, '-Force')
    Assert-Equal $forced.ExitCode 0 'drifted plugin directory is replaced with -Force'
    Assert-Equal (Get-FileHash -LiteralPath (Join-Path $pluginDir 'README.md') -Algorithm SHA256).Hash `
        (Get-FileHash -LiteralPath (Join-Path $distribution 'README.md') -Algorithm SHA256).Hash 'forced replacement restores the package file'

    # --- Case 2: DryRun writes nothing ---------------------------------------
    $dryProfile = New-FakeProfile -Path (Join-Path $testRoot 'profile-dry')
    $dryManifestBefore = Read-Text -Path (Join-Path $dryProfile 'package.json')
    $dryPatchBefore = Read-Text -Path (Join-Path $dryProfile 'cordis.patch.yml')
    $dry = Invoke-Installer -InstallerArguments @(
        '-ProfilePath', $dryProfile,
        '-PluginSource', $distribution,
        '-GatewayDir', $gatewayRoot,
        '-DryRun'
    )
    Assert-Equal $dry.ExitCode 0 'DryRun exits 0'
    Assert-True ($dry.Output -match 'dry run: no files were written') 'DryRun says it wrote nothing'
    Assert-True ($dry.Output -match 'plan:') 'DryRun prints the plan'
    Assert-Equal (Read-Text -Path (Join-Path $dryProfile 'package.json')) $dryManifestBefore 'DryRun leaves package.json unchanged'
    Assert-Equal (Read-Text -Path (Join-Path $dryProfile 'cordis.patch.yml')) $dryPatchBefore 'DryRun leaves cordis.patch.yml unchanged'
    Assert-Equal (Test-Path -LiteralPath (Join-Path $dryProfile 'plugins')) $false 'DryRun creates no plugins directory'
    Assert-Equal (Test-Path -LiteralPath (Join-Path $dryProfile 'node_modules')) $false 'DryRun creates no node_modules directory'
    Assert-Equal (@(Get-ChildItem -LiteralPath $dryProfile -Filter '*.bak' -File).Count) 0 'DryRun creates no backups'

    # The default -PluginSource must resolve from the repository, not the caller cwd.
    $defaultSource = Invoke-Installer -InstallerArguments @('-ProfilePath', $dryProfile, '-DryRun')
    Assert-Equal $defaultSource.ExitCode 0 'DryRun resolves the default -PluginSource'
    Assert-True ($defaultSource.Output -match 'plugin-package') 'default source points at the repository package'

    # --- Case 3: rollback after a post-write failure -------------------------
    $rollbackProfile = New-FakeProfile -Path (Join-Path $testRoot 'profile-rollback')
    $rollbackManifestBefore = Read-Text -Path (Join-Path $rollbackProfile 'package.json')
    $rollbackPatchBefore = Read-Text -Path (Join-Path $rollbackProfile 'cordis.patch.yml')
    # A file at node_modules forces the junction step to fail after package.json
    # was already written; the installer must restore the backup.
    Write-Utf8NoBom -Path (Join-Path $rollbackProfile 'node_modules') -Text 'not a directory'
    $rollback = Invoke-Installer -InstallerArguments @('-ProfilePath', $rollbackProfile, '-PluginSource', $distribution)
    Assert-True ($rollback.ExitCode -ne 0) 'post-write failure exits non-zero'
    Assert-True ($rollback.Output -match 'rolling back') 'failure reports rollback'
    Assert-Equal (Read-Text -Path (Join-Path $rollbackProfile 'package.json')) $rollbackManifestBefore 'rollback restores package.json'
    Assert-Equal (Read-Text -Path (Join-Path $rollbackProfile 'cordis.patch.yml')) $rollbackPatchBefore 'rollback leaves cordis.patch.yml untouched'
    Assert-Equal (Test-Path -LiteralPath (Join-Path $rollbackProfile 'plugins\keypool-dashboard')) $false 'rollback removes the copied plugin directory'

    Write-Host "[test-install-plugin] $($script:assertions) assertions passed"
    exit 0
} catch {
    Write-Host "[test-install-plugin] FAILED: $($_.Exception.Message)"
    exit 1
} finally {
    if (Test-Path -LiteralPath $testRoot) {
        Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}