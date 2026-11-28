#Requires -Version 5.1
<#
.SYNOPSIS
    Install the keypool DSH dashboard plugin into a DSH profile.

.DESCRIPTION
    Copies plugin-package/keypool-dashboard into <ProfilePath>\plugins, links it
    into the profile's node_modules, adds the profile dependency and bundle
    entry, and (optionally) installs the keypool gateway lifecycle host plugin.

    Safety:
      - package.json and cordis.patch.yml are backed up before any change;
      - only dependencies."keypool-dashboard" and dsh.profile.bundles are edited;
      - re-running is idempotent;
      - -DryRun prints the plan and writes nothing;
      - a failure restores the two backups and removes files this run created.

.PARAMETER ProfilePath
    DSH profile directory. Defaults to %USERPROFILE%\.dsh\profiles\desktop.

.PARAMETER PluginSource
    Directory of the generated keypool-dashboard package. Defaults to the
    repository's plugin-package\keypool-dashboard next to this script.

.PARAMETER GatewayDir
    Optional keypool repository root. When supplied, the gateway lifecycle host
    plugin is copied to the profile and one idempotent insert row is appended to
    cordis.patch.yml so DSH starts the local gateway itself.

.PARAMETER DryRun
    Print the planned changes without touching the filesystem.

.PARAMETER Force
    Replace an existing plugins\keypool-dashboard directory when its files
    differ from the distribution package.

.EXAMPLE
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -DryRun

.EXAMPLE
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -GatewayDir .
#>
[CmdletBinding()]
param(
    [string]$ProfilePath = (Join-Path $env:USERPROFILE '.dsh\profiles\desktop'),
    [string]$PluginSource = '',
    [string]$GatewayDir,
    [switch]$DryRun,
    [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Windows PowerShell 5.1 does not expose $PSScriptRoot inside a param default,
# so resolve the repository-relative default here, in the script body.
if ([string]::IsNullOrWhiteSpace($PluginSource)) {
    if ([string]::IsNullOrWhiteSpace($PSScriptRoot)) { throw 'cannot resolve the repository scripts directory; pass -PluginSource explicitly' }
    $PluginSource = Join-Path $PSScriptRoot '..\plugin-package\keypool-dashboard'
}

$packageName = 'keypool-dashboard'
$dependencySpec = 'file:./plugins/keypool-dashboard'
$lifecycleRowId = 'keypool-gateway-lifecycle'
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

function Write-Step {
    param([string]$Message)
    Write-Host "[install-plugin] $Message"
}

function Resolve-Container {
    param([string]$Path, [string]$Label)
    if ([string]::IsNullOrWhiteSpace($Path)) { throw "$Label path is empty" }
    $resolved = (Resolve-Path -LiteralPath $Path -ErrorAction Stop).Path
    if (-not (Test-Path -LiteralPath $resolved -PathType Container)) { throw "$Label is not a directory: $resolved" }
    return $resolved
}

function Read-TextFile {
    param([string]$Path)
    return [System.IO.File]::ReadAllText($Path, $utf8NoBom)
}

function Write-TextFile {
    param([string]$Path, [string]$Text)
    [System.IO.File]::WriteAllText($Path, $Text, $utf8NoBom)
}

function Write-JsonFile {
    param([string]$Path, [object]$Value)
    $json = $Value | ConvertTo-Json -Depth 60
    Write-TextFile -Path $Path -Text ($json + "`n")
}

function Get-PropertyValue {
    param([object]$Object, [string]$Name)
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property) { return $null }
    return $property.Value
}

function Ensure-ObjectProperty {
    param([object]$Object, [string]$Name)
    $value = Get-PropertyValue -Object $Object -Name $Name
    if ($null -eq $value) {
        $value = [pscustomobject]@{}
        $Object | Add-Member -NotePropertyName $Name -NotePropertyValue $value -Force
    }
    return $value
}

function Get-BackupPath {
    param([string]$Path)
    $stamp = Get-Date -Format 'yyyyMMddHHmmss'
    $candidate = "$Path.$stamp.bak"
    $counter = 1
    while (Test-Path -LiteralPath $candidate) {
        $candidate = "$Path.$stamp-$counter.bak"
        $counter += 1
    }
    return $candidate
}

function Test-DirectoryMatches {
    param([string]$Source, [string]$Target)
    if (-not (Test-Path -LiteralPath $Target -PathType Container)) { return $false }
    $sourceFiles = @(Get-ChildItem -LiteralPath $Source -Recurse -File | Sort-Object FullName)
    $targetFiles = @(Get-ChildItem -LiteralPath $Target -Recurse -File | Sort-Object FullName)
    if ($sourceFiles.Count -ne $targetFiles.Count) { return $false }
    for ($index = 0; $index -lt $sourceFiles.Count; $index++) {
        $sourceRelative = $sourceFiles[$index].FullName.Substring($Source.Length).TrimStart('\', '/')
        $targetRelative = $targetFiles[$index].FullName.Substring($Target.Length).TrimStart('\', '/')
        if ($sourceRelative -ne $targetRelative) { return $false }
        $sourceHash = (Get-FileHash -LiteralPath $sourceFiles[$index].FullName -Algorithm SHA256).Hash
        $targetHash = (Get-FileHash -LiteralPath $targetFiles[$index].FullName -Algorithm SHA256).Hash
        if ($sourceHash -ne $targetHash) { return $false }
    }
    return $true
}

function Get-GatewayLifecycleText {
    param([string]$SourceScript, [string]$GatewayRoot)
    $text = Read-TextFile -Path $SourceScript
    $pattern = '(?s)export function defaultProjectRoot\(\)\s*\{\s*return dirname\(dirname\(fileURLToPath\(import\.meta\.url\)\)\)\s*\}'
    if (-not [regex]::IsMatch($text, $pattern)) {
        throw "gateway lifecycle script no longer has the expected defaultProjectRoot() shape: $SourceScript"
    }
    $rootLiteral = ConvertTo-Json -InputObject $GatewayRoot -Compress
    $replacement = "export function defaultProjectRoot() {`n  return $rootLiteral`n}"
    return [regex]::Replace($text, $pattern, $replacement)
}

function Test-PatchHasLifecycleRow {
    param([string]$Text)
    return [regex]::IsMatch($Text, '(?m)^\s*-\s*id:\s*keypool-gateway-lifecycle\s*$') -or
        [regex]::IsMatch($Text, '(?m)^\s*id:\s*keypool-gateway-lifecycle\s*$')
}

function Add-LifecycleRow {
    param([string]$PatchText, [string]$ScriptPath)
    $quoted = $ScriptPath.Replace("'", "''")
    $block = "- insert:`n    - id: $lifecycleRowId`n      name: '$quoted'"
    $trimmed = $PatchText.Trim()
    if ($trimmed -eq '' -or $trimmed -eq '[]') { return $block + "`n" }
    if ($trimmed.StartsWith('[')) { throw 'cordis.patch.yml looks like JSON; this installer expects the YAML profile patch layer' }
    $separator = if ($PatchText.EndsWith("`n") -or $PatchText.EndsWith("`r`n")) { '' } else { "`n" }
    return $PatchText + $separator + $block + "`n"
}

$profile = Resolve-Container -Path $ProfilePath -Label 'ProfilePath'
$source = Resolve-Container -Path $PluginSource -Label 'PluginSource'
$manifestPath = Join-Path $profile 'package.json'
$patchPath = Join-Path $profile 'cordis.patch.yml'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw "profile package.json not found: $manifestPath" }
if (-not (Test-Path -LiteralPath $patchPath -PathType Leaf)) { throw "profile cordis.patch.yml not found: $patchPath" }
$sourceManifestPath = Join-Path $source 'package.json'
$sourceClientPath = Join-Path $source 'client.js'
$sourcePatchPath = Join-Path $source 'cordis.patch.yml'
foreach ($required in @($sourceManifestPath, $sourceClientPath, $sourcePatchPath)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "distribution file missing: $required" }
}
$sourceManifest = Read-TextFile -Path $sourceManifestPath | ConvertFrom-Json
if ((Get-PropertyValue -Object $sourceManifest -Name 'name') -ne $packageName) {
    throw "PluginSource is not the $packageName package: $(Get-PropertyValue -Object $sourceManifest -Name 'name')"
}
if ((Get-PropertyValue -Object $sourceManifest -Name 'version') -ne '1.0.0') { throw 'unexpected distribution version' }

$manifest = Read-TextFile -Path $manifestPath | ConvertFrom-Json
$dependencies = Ensure-ObjectProperty -Object $manifest -Name 'dependencies'
$existingDependency = Get-PropertyValue -Object $dependencies -Name $packageName
if ($null -ne $existingDependency -and $existingDependency -ne $dependencySpec) {
    throw "profile already declares $packageName as '$existingDependency'; remove it first (expected '$dependencySpec')"
}
$dsh = Ensure-ObjectProperty -Object $manifest -Name 'dsh'
$profileSection = Ensure-ObjectProperty -Object $dsh -Name 'profile'
$bundles = Get-PropertyValue -Object $profileSection -Name 'bundles'
if ($null -eq $bundles) { $bundles = @() }
$bundleList = @($bundles)
$hasBundle = $bundleList -contains $packageName
$needsDependency = $null -eq $existingDependency
$needsBundle = -not $hasBundle

$pluginTarget = Join-Path $profile 'plugins\keypool-dashboard'
$pluginExists = Test-Path -LiteralPath $pluginTarget -PathType Container
$pluginMatches = if ($pluginExists) { Test-DirectoryMatches -Source $source -Target $pluginTarget } else { $false }
if ($pluginExists -and -not $pluginMatches -and -not $Force) {
    throw "plugins\$packageName already exists and differs from the distribution; re-run with -Force to replace it"
}
$needsCopy = -not $pluginExists -or -not $pluginMatches

$nodeModules = Join-Path $profile 'node_modules'
$linkPath = Join-Path $nodeModules $packageName
$linkExists = Test-Path -LiteralPath $linkPath
$needsLink = -not $linkExists

$gatewaySource = $null
$gatewayTarget = $null
$gatewayRoot = $null
$gatewayExisted = $false
$gatewayText = $null
$needsGatewayCopy = $false
$needsGatewayRow = $false
if (-not [string]::IsNullOrWhiteSpace($GatewayDir)) {
    $gatewayRoot = Resolve-Container -Path $GatewayDir -Label 'GatewayDir'
    $gatewaySource = Join-Path $gatewayRoot 'scripts\dsh-gateway-lifecycle.mjs'
    if (-not (Test-Path -LiteralPath $gatewaySource -PathType Leaf)) {
        throw "gateway lifecycle script not found: $gatewaySource"
    }
    $gatewayTarget = Join-Path $profile 'plugins\keypool-gateway-lifecycle.mjs'
    $gatewayText = Get-GatewayLifecycleText -SourceScript $gatewaySource -GatewayRoot $gatewayRoot
    $needsGatewayCopy = -not (Test-Path -LiteralPath $gatewayTarget -PathType Leaf) -or
        ((Read-TextFile -Path $gatewayTarget) -ne $gatewayText)
    $needsGatewayRow = -not (Test-PatchHasLifecycleRow -Text (Read-TextFile -Path $patchPath))
}

$changes = @()
if ($needsCopy) { $changes += "copy $source -> $pluginTarget" }
if ($needsDependency) { $changes += "package.json: dependencies.$packageName = '$dependencySpec'" }
if ($needsBundle) { $changes += "package.json: append '$packageName' to dsh.profile.bundles" }
if ($needsLink) { $changes += "node_modules: junction $linkPath -> $pluginTarget" }
if ($needsGatewayCopy) { $changes += "copy gateway lifecycle script -> $gatewayTarget (projectRoot pinned to $gatewayRoot)" }
if ($needsGatewayRow) { $changes += "cordis.patch.yml: append insert row '$lifecycleRowId'" }

Write-Step "profile: $profile"
Write-Step "package: $source"
if ($changes.Count -eq 0) {
    Write-Step 'already installed; no changes needed.'
} else {
    foreach ($change in $changes) { Write-Step "plan: $change" }
}
if ($DryRun) {
    Write-Step 'dry run: no files were written.'
    Write-Step 'after a real install, restart DSH and open the left sidebar entry 千问号池 / Keypool Dashboard.'
    exit 0
}
if ($changes.Count -eq 0) {
    Write-Step 'restart DSH if it was running before this check; then open 千问号池 / Keypool Dashboard in the left sidebar.'
    exit 0
}

$manifestBackup = Get-BackupPath -Path $manifestPath
$patchBackup = Get-BackupPath -Path $patchPath
$pluginStaging = $null
$pluginPrevious = $null
$createdPlugin = $false
$createdLink = $false
$createdGateway = $false
$patchWritten = $false
$manifestWritten = $false

function Restore-Backup {
    param([string]$Backup, [string]$Target, [bool]$Written)
    if ($Written -and (Test-Path -LiteralPath $Backup -PathType Leaf)) {
        Copy-Item -LiteralPath $Backup -Destination $Target -Force
    }
}

try {
    Copy-Item -LiteralPath $manifestPath -Destination $manifestBackup -Force
    Copy-Item -LiteralPath $patchPath -Destination $patchBackup -Force
    Write-Step "backup: $manifestBackup"
    Write-Step "backup: $patchBackup"

    if ($needsDependency) {
        $dependencies | Add-Member -NotePropertyName $packageName -NotePropertyValue $dependencySpec -Force
    }
    if ($needsBundle) {
        $profileSection.bundles = @($bundleList) + $packageName
    }
    if ($needsDependency -or $needsBundle) {
        Write-JsonFile -Path $manifestPath -Value $manifest
        $manifestWritten = $true
        Write-Step 'updated profile package.json'
    }

    if ($needsCopy) {
        $pluginsDir = Join-Path $profile 'plugins'
        if (-not (Test-Path -LiteralPath $pluginsDir -PathType Container)) {
            New-Item -ItemType Directory -Path $pluginsDir -Force | Out-Null
        }
        $pluginStaging = "$pluginTarget.staging-" + (Get-Date -Format 'yyyyMMddHHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 6)
        if (Test-Path -LiteralPath $pluginStaging) { Remove-Item -LiteralPath $pluginStaging -Recurse -Force }
        Copy-Item -LiteralPath $source -Destination $pluginStaging -Recurse -Force
        if ($pluginExists) {
            $pluginPrevious = "$pluginTarget.previous-" + (Get-Date -Format 'yyyyMMddHHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 6)
            Move-Item -LiteralPath $pluginTarget -Destination $pluginPrevious
        }
        Move-Item -LiteralPath $pluginStaging -Destination $pluginTarget
        $pluginStaging = $null
        $createdPlugin = -not $pluginExists
        Write-Step "installed plugin files -> $pluginTarget"
    }

    if ($needsLink) {
        if (-not (Test-Path -LiteralPath $nodeModules -PathType Container)) {
            New-Item -ItemType Directory -Path $nodeModules -Force | Out-Null
        }
        if (Test-Path -LiteralPath $linkPath) { throw "node_modules\$packageName already exists; remove it first" }
        New-Item -ItemType Junction -Path $linkPath -Target $pluginTarget | Out-Null
        $createdLink = $true
        Write-Step "linked node_modules\$packageName -> $pluginTarget"
    }

    if ($needsGatewayCopy) {
        $gatewayExisted = Test-Path -LiteralPath $gatewayTarget -PathType Leaf
        Write-TextFile -Path $gatewayTarget -Text $gatewayText
        $createdGateway = -not $gatewayExisted
        Write-Step "installed gateway lifecycle script -> $gatewayTarget"
    }
    if ($needsGatewayRow) {
        $patchText = Read-TextFile -Path $patchPath
        Write-TextFile -Path $patchPath -Text (Add-LifecycleRow -PatchText $patchText -ScriptPath $gatewayTarget)
        $patchWritten = $true
        Write-Step 'appended keypool-gateway-lifecycle row to cordis.patch.yml'
    }

    # Post-write validation: the profile must still parse and the expected rows
    # must be present before the operation is reported as successful.
    $verified = Read-TextFile -Path $manifestPath | ConvertFrom-Json
    $verifiedBundles = @(Get-PropertyValue -Object (Get-PropertyValue -Object (Get-PropertyValue -Object $verified -Name 'dsh') -Name 'profile') -Name 'bundles')
    if (-not ($verifiedBundles -contains $packageName)) { throw 'post-write check failed: bundle entry missing' }
    $verifiedDependency = Get-PropertyValue -Object (Get-PropertyValue -Object $verified -Name 'dependencies') -Name $packageName
    if ($verifiedDependency -ne $dependencySpec) { throw 'post-write check failed: dependency missing' }
    if (-not (Test-Path -LiteralPath (Join-Path $pluginTarget 'client.js') -PathType Leaf)) { throw 'post-write check failed: plugin client.js missing' }
    if (-not (Test-Path -LiteralPath $linkPath)) { throw 'post-write check failed: node_modules link missing' }
    if ($null -ne $gatewayTarget -and $needsGatewayRow -and -not (Test-PatchHasLifecycleRow -Text (Read-TextFile -Path $patchPath))) {
        throw 'post-write check failed: gateway lifecycle row missing'
    }
    if ($null -ne $gatewayTarget) {
        $verifyNode = Get-Command node -ErrorAction SilentlyContinue
        if ($null -ne $verifyNode) {
            & node --check $gatewayTarget | Out-Null
            if ($LASTEXITCODE -ne 0) { throw 'post-write check failed: copied gateway lifecycle script does not parse' }
        }
    }

    if ($null -ne $pluginPrevious -and (Test-Path -LiteralPath $pluginPrevious)) {
        Remove-Item -LiteralPath $pluginPrevious -Recurse -Force
    }
    if ($null -ne $pluginStaging -and (Test-Path -LiteralPath $pluginStaging)) {
        Remove-Item -LiteralPath $pluginStaging -Recurse -Force
    }
    Write-Step 'install completed successfully.'
} catch {
    $failure = $_
    Write-Step "ERROR: $($failure.Exception.Message)"
    Write-Step 'rolling back profile files...'
    Restore-Backup -Backup $manifestBackup -Target $manifestPath -Written $manifestWritten
    if ($patchWritten) { Copy-Item -LiteralPath $patchBackup -Destination $patchPath -Force }
    if ($createdLink -and (Test-Path -LiteralPath $linkPath)) {
        [System.IO.Directory]::Delete($linkPath, $false)
    }
    if ($createdGateway -and (Test-Path -LiteralPath $gatewayTarget)) {
        Remove-Item -LiteralPath $gatewayTarget -Force
    }
    if ($null -ne $pluginStaging -and (Test-Path -LiteralPath $pluginStaging)) {
        Remove-Item -LiteralPath $pluginStaging -Recurse -Force
    }
    if ($createdPlugin -and (Test-Path -LiteralPath $pluginTarget)) {
        Remove-Item -LiteralPath $pluginTarget -Recurse -Force
    }
    if ($null -ne $pluginPrevious -and (Test-Path -LiteralPath $pluginPrevious)) {
        if (Test-Path -LiteralPath $pluginTarget) { Remove-Item -LiteralPath $pluginTarget -Recurse -Force }
        Move-Item -LiteralPath $pluginPrevious -Destination $pluginTarget
    }
    Write-Step 'rollback finished; the profile is back to its previous files.'
    exit 1
}

Write-Step ''
Write-Step 'DSH must be restarted to load the new bundle: quit DSH completely and start it again.'
Write-Step 'Verify: 左侧导航出现「千问号池」/ "Keypool Dashboard"; open it and confirm the gateway is connected.'
Write-Step 'If the gateway is not running, start it with: node server.mjs  (or use -GatewayDir so DSH starts it).'
Write-Step 'Uninstall: remove the bundle/dependency entries, the plugins\keypool-dashboard folder, the node_modules junction and the lifecycle row; restart DSH.'