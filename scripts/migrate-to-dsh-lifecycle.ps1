#Requires -Version 5.1
<#
.SYNOPSIS
    Safely retire the legacy "Keypool Gateway" logon task after DSH owns the gateway.

.DESCRIPTION
    Run this only after DSH has been fully quit from the tray. It:

      1. refuses to run while any DeepSeek Harness process is alive;
      2. verifies the scheduled task still points at this project's
         scripts\start-gateway.vbs and belongs to the current user;
      3. verifies the 127.0.0.1:<Port> listener is this project's server.mjs,
         started by wscript.exe with the same launcher;
      4. disables (never deletes) the scheduled task so rollback is one command;
      5. stops only that verified gateway process, never node.exe by name;
      6. waits for the port and the launcher process to settle.

    It supports -WhatIf. In -WhatIf it performs all read-only validation and
    prints the intended actions, but never disables the task or stops a process.
    It never reads keys.json, usage.jsonl, or keypool.log.

    Rollback while the task is still disabled:
      Enable-ScheduledTask -TaskName 'Keypool Gateway'
      Start-ScheduledTask  -TaskName 'Keypool Gateway'

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\migrate-to-dsh-lifecycle.ps1 -WhatIf

.EXAMPLE
    # After fully quitting DSH from the tray:
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\migrate-to-dsh-lifecycle.ps1
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [string]$TaskName = 'Keypool Gateway',
    [int]$Port = 8788,
    [string]$ProfilePatch = (Join-Path $env:USERPROFILE '.dsh\profiles\desktop\cordis.patch.yml'),
    [switch]$AllowMissingLifecycleRow
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

trap {
    Write-Host "[keypool-migrate] ERROR: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

function Write-Step {
    param([string]$Message)
    Write-Host "[keypool-migrate] $Message"
}

function Stop-Safely {
    param([string]$Message)
    throw [System.InvalidOperationException]::new($Message)
}

function Get-SafeCount {
    param([object]$Value)
    if ($null -eq $Value) { return 0 }
    return @($Value).Count
}

function Get-ScheduledTaskStatus {
    param([string]$TaskName)
    $task = Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop
    if ($null -eq $task) {
        return [pscustomobject]@{ Found = $false; State = ''; Enabled = $null; XmlEnabled = $null }
    }
    if ($null -eq $task.Settings) {
        return [pscustomobject]@{ Found = $true; State = [string]$task.State; Enabled = $null; XmlEnabled = $null }
    }
    $taskXml = [xml](Export-ScheduledTask -TaskName $TaskName -TaskPath '\')
    $enabledNode = $taskXml.SelectSingleNode("//*[local-name()='Settings']/*[local-name()='Enabled']")
    $xmlEnabled = if ($null -eq $enabledNode) { $null } else { ([string]$enabledNode.InnerText).Trim() }
    return [pscustomobject]@{
        Found = $true
        State = [string]$task.State
        Enabled = $task.Settings.Enabled
        XmlEnabled = $xmlEnabled
    }
}

function Test-ScheduledTaskDisabled {
    param([object]$Status)
    if ($null -eq $Status -or -not $Status.Found) { return $false }
    if ($null -eq $Status.Enabled) { return $false }
    if ($Status.Enabled -ne $false) { return $false }
    if ([string]$Status.XmlEnabled -ne 'false') { return $false }
    return $true
}

function Format-ScheduledTaskStatus {
    param([object]$Status)
    if ($null -eq $Status -or -not $Status.Found) { return 'Found=false' }
    return "State=$($Status.State) Enabled=$($Status.Enabled) XmlEnabled=$($Status.XmlEnabled)"
}

function Import-MigrationModules {
    Import-Module -Name CimCmdlets -ErrorAction Stop
    Import-Module -Name ScheduledTasks -ErrorAction Stop
}

function Get-NormalizedPath {
    param([string]$Path)
    try {
        $full = [System.IO.Path]::GetFullPath($Path)
    } catch {
        Stop-Safely "cannot resolve path: $Path"
    }
    return $full.TrimEnd([char]'\')
}

function Test-ContainsPath {
    param([string]$Text, [string]$Path)
    if ([string]::IsNullOrEmpty($Text) -or [string]::IsNullOrEmpty($Path)) { return $false }
    $normalizedText = $Text.Replace('/', '\').ToLowerInvariant()
    $normalizedPath = $Path.Replace('/', '\').ToLowerInvariant()
    return $normalizedText.Contains($normalizedPath)
}

function Test-LifecycleRowPresent {
    param([string]$Path)
    $lines = Get-Content -LiteralPath $Path -ErrorAction Stop
    foreach ($line in $lines) {
        $trimmed = ([string]$line).Trim()
        if ($trimmed -eq '' -or $trimmed.StartsWith('#')) { continue }
        if ($trimmed -match '^-?\s*id:\s*[''"]?keypool-gateway-lifecycle') { return $true }
        if ($trimmed -match '^-?\s*name:\s*[''"]?.*dsh-gateway-lifecycle\.mjs') { return $true }
    }
    return $false
}

function Get-RunningDshProcesses {
    return @(Get-CimInstance -ClassName Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction Stop)
}

function Assert-NoDshRunning {
    $running = @(Get-RunningDshProcesses)
    if ((Get-SafeCount $running) -gt 0) {
        $ids = @($running | ForEach-Object { $_.ProcessId }) -join ', '
        Stop-Safely "DSH is still running (PID(s): $ids). Fully quit it from the system tray, then run this script again."
    }
}

function Get-GatewayListener {
    # Use the CIM class directly: Get-NetTCPConnection -ErrorAction Stop throws
    # CmdletizationQuery_NotFound when there is no listener (e.g. immediately
    # after stopping the gateway). Get-CimInstance returns an empty set for a
    # no-match query and still throws on a real CIM failure.
    $listeners = @(Get-CimInstance -Namespace 'root/StandardCimv2' -ClassName 'MSFT_NetTCPConnection' -Filter "LocalPort=$Port AND State=2" -ErrorAction Stop |
        Where-Object { $_.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::1', '::') })
    $listenerCount = Get-SafeCount $listeners
    if ($listenerCount -eq 0) { return $null }
    if ($listenerCount -gt 1) {
        Stop-Safely "$listenerCount listeners were found on port $Port; refusing to guess"
    }
    return @($listeners)[0]
}

function Get-ProcessRecord {
    param([int]$ProcessId)
    return Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
}

function Assert-ValidLegacyGateway {
    param([int]$GatewayPid)

    $gateway = Get-ProcessRecord -ProcessId $GatewayPid
    if ($null -eq $gateway) {
        Stop-Safely "the process listening on port $Port (PID $GatewayPid) disappeared while validating"
    }
    if ([string]$gateway.Name -ne 'node.exe') {
        Stop-Safely "port $Port is owned by '$($gateway.Name)', not node.exe"
    }
    if (-not (Test-ContainsPath ([string]$gateway.CommandLine) $script:ServerPath)) {
        Stop-Safely "the process on port $Port does not run this project's server.mjs"
    }

    $launcher = Get-ProcessRecord -ProcessId ([int]$gateway.ParentProcessId)
    if ($null -eq $launcher) {
        Stop-Safely "the launcher process for gateway PID $GatewayPid is missing"
    }
    if ([string]$launcher.Name -ne 'wscript.exe') {
        Stop-Safely "gateway PID $GatewayPid is not a child of wscript.exe (parent: $($launcher.Name))"
    }
    if (-not (Test-ContainsPath ([string]$launcher.CommandLine) $script:LauncherPath)) {
        Stop-Safely "the parent wscript.exe is not this project's start-gateway.vbs"
    }
    return $launcher.ProcessId
}

function Wait-PortFree {
    param([int]$TimeoutSeconds = 15)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $listener = Get-GatewayListener
        if ($null -eq $listener) { return $true }
        Start-Sleep -Milliseconds 200
    }
    return $false
}

# ---------------------------------------------------------------------------
# Preconditions (read-only)
# ---------------------------------------------------------------------------

# Pre-import the modules that would otherwise auto-load under -WhatIf and emit
# Set/New Alias "What if" noise. The preference is disabled only around module
# loading and restored immediately; the script's own ShouldProcess protection
# remains active for the later mutations.
$savedWhatIfPreference = $WhatIfPreference
try {
    $WhatIfPreference = $false
    Import-MigrationModules
} finally {
    $WhatIfPreference = $savedWhatIfPreference
}

if (-not (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) {
    Stop-Safely 'Get-CimInstance is unavailable; cannot verify processes/listeners safely'
}
if (-not (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue)) {
    Stop-Safely 'Get-ScheduledTask is unavailable; cannot verify the legacy task safely'
}

$scriptRoot = $PSScriptRoot
if (-not $scriptRoot) { $scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path }
$scriptRoot = Get-NormalizedPath $scriptRoot
$projectRoot = Get-NormalizedPath (Split-Path -Parent $scriptRoot)
$script:LauncherPath = Get-NormalizedPath (Join-Path $scriptRoot 'start-gateway.vbs')
$script:ServerPath = Get-NormalizedPath (Join-Path $projectRoot 'server.mjs')

Write-Step "project root : $projectRoot"
Write-Step "launcher     : $script:LauncherPath"
Write-Step "server       : $script:ServerPath"
Write-Step "task         : $TaskName"
Write-Step "port         : $Port"

if (-not (Test-Path -LiteralPath $script:LauncherPath -PathType Leaf)) {
    Stop-Safely "launcher not found: $script:LauncherPath"
}
if (-not (Test-Path -LiteralPath $script:ServerPath -PathType Leaf)) {
    Stop-Safely "server.mjs not found: $script:ServerPath"
}
$lifecycleScript = Get-NormalizedPath (Join-Path $scriptRoot 'dsh-gateway-lifecycle.mjs')
if (-not (Test-Path -LiteralPath $lifecycleScript -PathType Leaf)) {
    Stop-Safely "lifecycle plugin not found: $lifecycleScript"
}

Assert-NoDshRunning
Write-Step 'DSH is not running (precondition satisfied)'

$task = Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue
if ($null -eq $task) {
    Write-Step "no legacy task named '$TaskName' exists; nothing to migrate"
    Write-Step 'if a gateway is still listening, verify and stop it manually; this script does not touch an unowned process'
    exit 0
}

$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
try {
    $taskXml = [xml](Export-ScheduledTask -TaskName $TaskName -TaskPath '\')
} catch {
    Stop-Safely "cannot read the stored task definition: $($_.Exception.Message)"
}
$principalNode = $taskXml.SelectSingleNode("//*[local-name()='Principal']")
if ($null -eq $principalNode) {
    Stop-Safely "task '$TaskName' has no principal; refusing to touch it"
}
$taskUser = [string]$principalNode.UserId
$taskSid = $null
if ($taskUser -match '^S-\d-') {
    $taskSid = $taskUser
} else {
    try {
        $taskSid = (New-Object System.Security.Principal.NTAccount($taskUser)).Translate([System.Security.Principal.SecurityIdentifier]).Value
    } catch {
        $taskSid = $null
    }
}
if ([string]::IsNullOrEmpty($taskSid)) {
    Stop-Safely "cannot resolve the task principal SID (UserId '$taskUser'); refusing to touch it"
}
if ($taskSid -ne $currentSid) {
    Stop-Safely "task '$TaskName' belongs to SID '$taskSid', not the current user SID '$currentSid'; refusing to touch it"
}

$actions = @($task.Actions | Where-Object { $null -ne $_ })
$actionCount = Get-SafeCount $actions
if ($actionCount -ne 1) {
    Stop-Safely "task '$TaskName' has $actionCount actions; refusing to guess which one is the old gateway"
}
$action = @($actions)[0]
$actionExecutable = [string]$action.Execute
$actionArguments = [string]$action.Arguments
$actionWorkingDirectory = [string]$action.WorkingDirectory

if ([System.IO.Path]::GetFileName($actionExecutable).ToLowerInvariant() -ne 'wscript.exe') {
    Stop-Safely "task action is not wscript.exe (found: $actionExecutable)"
}
if (-not (Test-ContainsPath $actionArguments $script:LauncherPath)) {
    Stop-Safely "task action does not point at this project's start-gateway.vbs; refusing to touch it"
}
if (-not [string]::Equals($actionWorkingDirectory.TrimEnd([char]'\'), $projectRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    Stop-Safely "task working directory is '$actionWorkingDirectory', expected '$projectRoot'; refusing to touch it"
}
Write-Step 'scheduled task action verified'

$profilePatch = Get-NormalizedPath $ProfilePatch
$lifecycleRowPresent = $false
if (Test-Path -LiteralPath $profilePatch -PathType Leaf) {
    try {
        $lifecycleRowPresent = Test-LifecycleRowPresent -Path $profilePatch
    } catch {
        Write-Step "warning: cannot read the desktop profile patch: $($_.Exception.Message)"
    }
}
if ($lifecycleRowPresent) {
    Write-Step 'lifecycle plugin row found in the desktop profile patch'
} elseif (-not $AllowMissingLifecycleRow) {
    Stop-Safely "the desktop profile patch '$profilePatch' does not contain the lifecycle plugin row; install it and verify DSH once before retiring the old task (or pass -AllowMissingLifecycleRow if it is installed through another profile/patch)"
} else {
    Write-Step 'warning: lifecycle plugin row not found; proceeding because -AllowMissingLifecycleRow was supplied'
}

$listener = Get-GatewayListener
$gatewayPid = 0
$launcherPid = 0
if ($null -ne $listener) {
    $gatewayPid = [int]$listener.OwningProcess
    $launcherPid = Assert-ValidLegacyGateway -GatewayPid $gatewayPid
    Write-Step "legacy gateway verified (PID $gatewayPid, launcher PID $launcherPid)"
} else {
    Write-Step "no loopback listener on port $Port; nothing to stop"
}

$initialTaskStatus = Get-ScheduledTaskStatus -TaskName $TaskName
$taskAlreadyDisabled = Test-ScheduledTaskDisabled $initialTaskStatus
if ($taskAlreadyDisabled) {
    Write-Step "scheduled task is already disabled (State=$($initialTaskStatus.State), Enabled=false); no task change needed"
}

# ---------------------------------------------------------------------------
# Mutations (only through ShouldProcess)
# ---------------------------------------------------------------------------

$disabledByUs = $false
$stoppedGateway = $false
$stopApproved = $false

try {
    if (-not $taskAlreadyDisabled) {
        if ($PSCmdlet.ShouldProcess("scheduled task '$TaskName'", 'Disable (kept for rollback)')) {
            Assert-NoDshRunning
            Disable-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop | Out-Null
            $disabledByUs = $true
            $afterStatus = Get-ScheduledTaskStatus -TaskName $TaskName
            if (-not (Test-ScheduledTaskDisabled $afterStatus)) {
                Write-Step "scheduled task disable check: $(Format-ScheduledTaskStatus $afterStatus)"
                Stop-Safely "task '$TaskName' did not become disabled (Enabled=false was not confirmed)"
            }
            Write-Step "scheduled task disabled (State=$($afterStatus.State), Enabled=false; a running instance may continue)"
        }
    } else {
        Write-Step 'scheduled task already disabled; no task change needed'
    }

    if ($gatewayPid -gt 0) {
        if ($WhatIfPreference) {
            [void]$PSCmdlet.ShouldProcess("legacy gateway PID $gatewayPid", 'Stop process')
        } elseif (-not $taskAlreadyDisabled -and -not $disabledByUs) {
            Write-Step 'scheduled task disable was not approved; leaving the gateway running'
        } else {
            $stopApproved = $PSCmdlet.ShouldProcess("legacy gateway PID $gatewayPid", 'Stop process')
            if ($stopApproved) {
                Assert-NoDshRunning
                $preStopStatus = Get-ScheduledTaskStatus -TaskName $TaskName
                if (-not (Test-ScheduledTaskDisabled $preStopStatus)) {
                    Write-Step "scheduled task pre-stop check: $(Format-ScheduledTaskStatus $preStopStatus)"
                    Stop-Safely "task '$TaskName' is not confirmed disabled before stopping the gateway"
                }
                $currentListener = Get-GatewayListener
                if ($null -eq $currentListener -or [int]$currentListener.OwningProcess -ne $gatewayPid) {
                    Stop-Safely "the listener on port $Port changed while preparing to stop it; aborting"
                }
                $launcherNow = Assert-ValidLegacyGateway -GatewayPid $gatewayPid
                Stop-Process -Id $gatewayPid -ErrorAction Stop
                $stoppedGateway = $true
                Write-Step "stopped legacy gateway PID $gatewayPid"

                if (-not (Wait-PortFree -TimeoutSeconds 15)) {
                    Stop-Safely "port $Port is still listening after stopping gateway PID $gatewayPid"
                }
                Write-Step "port $Port is free"

                $launcherDeadline = (Get-Date).AddSeconds(10)
                while ((Get-Date) -lt $launcherDeadline) {
                    if ($null -eq (Get-ProcessRecord -ProcessId $launcherNow)) { break }
                    Start-Sleep -Milliseconds 200
                }
                if ($null -ne (Get-ProcessRecord -ProcessId $launcherNow)) {
                    Write-Step "warning: launcher wscript.exe PID $launcherNow is still present; the disabled task will not restart it"
                } else {
                    Write-Step 'launcher wscript.exe exited'
                }
            }
        }
    }
} catch {
    if ($disabledByUs -and -not $stoppedGateway) {
        Write-Step 'an error occurred before stopping the gateway; re-enabling the task to restore the previous state'
        try {
            Enable-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop | Out-Null
            Write-Step 'scheduled task re-enabled'
        } catch {
            Write-Step "warning: could not re-enable the task: $($_.Exception.Message)"
        }
    }
    Stop-Safely $_.Exception.Message
}

if ($WhatIfPreference) {
    Write-Step 'WhatIf: no scheduled-task or process changes were made'
    exit 0
}

if ($disabledByUs -and $gatewayPid -gt 0 -and -not $stopApproved) {
    Write-Step 'the gateway stop was not approved; re-enabling the task to restore the previous state'
    try {
        Enable-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop | Out-Null
        Write-Step 'scheduled task re-enabled'
    } catch {
        Write-Step "warning: could not re-enable the task: $($_.Exception.Message)"
    }
    Stop-Safely 'the gateway stop was not approved; migration aborted without stopping the gateway'
}

if ($gatewayPid -gt 0 -and -not $stoppedGateway -and -not $WhatIfPreference) {
    Stop-Safely 'the gateway was not stopped; migration is incomplete'
}

Write-Step 'migration finished without deleting the legacy task'
Write-Step 'next: launch DSH and verify the lifecycle plugin starts the gateway'
Write-Step "rollback: Enable-ScheduledTask -TaskName '$TaskName'; Start-ScheduledTask -TaskName '$TaskName'"
exit 0