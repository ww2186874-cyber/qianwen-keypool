#Requires -Version 5.1
<#
.SYNOPSIS
    Registers the per-user "Keypool Gateway" logon task.

.DESCRIPTION
    Creates a Task Scheduler entry that runs scripts\start-gateway.vbs with
    wscript //B //NoLogo at this user's logon:

      * current user, Interactive / Limited (least privilege),
      * IgnoreNew, StartWhenAvailable, ExecutionTimeLimit 00:00:00,
      * restarted 5 times, one minute apart, after a failure.

    Re-running the script overwrites the same task, so it is also the update
    path. It never reads keys.json, never starts or stops the gateway, and
    only prints paths and task settings.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
#>
[CmdletBinding()]
param(
    [string]$TaskName = 'Keypool Gateway'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$scriptRoot = $PSScriptRoot
if (-not $scriptRoot) { $scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path }
$scriptRoot = (Resolve-Path -LiteralPath $scriptRoot).ProviderPath
$projectRoot = Split-Path -Parent $scriptRoot
$launcherPath = Join-Path $scriptRoot 'start-gateway.vbs'
$wscriptPath = Join-Path $env:SystemRoot 'System32\wscript.exe'

function Write-Info {
    param([string]$Message)
    Write-Host "[keypool-autostart] $Message"
}

function Stop-WithError {
    param([string]$Message)
    Write-Host "[keypool-autostart] ERROR: $Message" -ForegroundColor Red
    exit 1
}

$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$currentUserSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value

Write-Info "project root : $projectRoot"
Write-Info "launcher     : $launcherPath"
Write-Info "task         : $TaskName"

if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'server.mjs'))) {
    Stop-WithError "server.mjs not found in $projectRoot"
}
if (-not (Test-Path -LiteralPath $launcherPath)) {
    Stop-WithError "launcher not found: $launcherPath"
}
if (-not (Test-Path -LiteralPath $wscriptPath)) {
    Stop-WithError "wscript.exe not found: $wscriptPath"
}
foreach ($path in @($launcherPath, $projectRoot)) {
    if ($path -match '[%`"<>|*?]') {
        Stop-WithError "path cannot be passed to the task: $path"
    }
}

$action = New-ScheduledTaskAction -Execute $wscriptPath -Argument ('//B //NoLogo "' + $launcherPath + '"') -WorkingDirectory $projectRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 5 `
    -RestartInterval (New-TimeSpan -Minutes 1)
$settings.StartWhenAvailable = $true
$settings.DisallowStartIfOnBatteries = $false

$task = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Runs the Keypool gateway hidden at user logon.'

$existed = [bool](Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue)
# -Force overwrites an existing task of the same name instead of failing.
Register-ScheduledTask -TaskName $TaskName -InputObject $task -User $currentUser -Force | Out-Null
Write-Info $(if ($existed) { 'existing task replaced' } else { 'task created' })

$registered = Get-ScheduledTask -TaskName $TaskName -TaskPath '\'
if (-not $registered) {
    Stop-WithError "task '$TaskName' cannot be read back"
}

# Verify what Task Scheduler actually stored, not what was passed in.
#
# Task Scheduler omits optional nodes, notably <RunLevel> for the default
# (least privilege) principal. Under StrictMode, a plain `$node.Child` access
# on a missing element throws PropertyNotFoundException -- a preceding
# `$null -ne $node` guard does not help, because the throw happens while the
# property is being read. So every lookup goes through Get-XmlNode, which
# probes PSObject.Properties first and returns $null when the node is absent.
function Get-XmlNode {
    param([object]$Parent, [string]$Name)
    if ($null -eq $Parent) { return $null }
    $property = $Parent.PSObject.Properties[$Name]
    if ($null -eq $property) { return $null }
    return $property.Value
}

$xml = [xml](Export-ScheduledTask -TaskName $registered.TaskName -TaskPath $registered.TaskPath)
$taskNode = Get-XmlNode $xml 'Task'
$storedSettings = Get-XmlNode $taskNode 'Settings'
$storedPrincipal = Get-XmlNode (Get-XmlNode $taskNode 'Principals') 'Principal'
$storedAction = Get-XmlNode (Get-XmlNode $taskNode 'Actions') 'Exec'
$storedTrigger = Get-XmlNode (Get-XmlNode $taskNode 'Triggers') 'LogonTrigger'
$storedRestart = Get-XmlNode $storedSettings 'RestartOnFailure'

# A missing RunLevel means "LeastPrivilege"; any present value must match.
$storedRunLevel = Get-XmlNode $storedPrincipal 'RunLevel'
if ($null -eq $storedRunLevel) { $storedRunLevel = 'LeastPrivilege' }
$storedRunLevel = [string]$storedRunLevel
$storedUserId = [string](Get-XmlNode $storedPrincipal 'UserId')
$storedLogonType = [string](Get-XmlNode $storedPrincipal 'LogonType')
$storedCommand = [string](Get-XmlNode $storedAction 'Command')
$storedArguments = [string](Get-XmlNode $storedAction 'Arguments')
$storedWorkingDirectory = [string](Get-XmlNode $storedAction 'WorkingDirectory')
$storedTriggerUser = [string](Get-XmlNode $storedTrigger 'UserId')
$storedMultipleInstances = [string](Get-XmlNode $storedSettings 'MultipleInstancesPolicy')
$storedStartWhenAvailable = [string](Get-XmlNode $storedSettings 'StartWhenAvailable')
$storedTimeLimit = [string](Get-XmlNode $storedSettings 'ExecutionTimeLimit')
$storedRestartCount = [string](Get-XmlNode $storedRestart 'Count')
$storedRestartInterval = [string](Get-XmlNode $storedRestart 'Interval')

$problems = @()
if ($null -eq $storedSettings) { $problems += '<Settings> missing' }
else {
    if ($storedMultipleInstances -ne 'IgnoreNew') { $problems += "MultipleInstancesPolicy=$storedMultipleInstances" }
    if ($storedStartWhenAvailable -ne 'true') { $problems += "StartWhenAvailable=$storedStartWhenAvailable" }
    if ($storedTimeLimit -ne 'PT0S') { $problems += "ExecutionTimeLimit=$storedTimeLimit" }
    if ($null -eq $storedRestart) { $problems += 'RestartOnFailure missing' }
    else {
        if ($storedRestartCount -ne '5') { $problems += "RestartCount=$storedRestartCount" }
        if ($storedRestartInterval -ne 'PT1M') { $problems += "RestartInterval=$storedRestartInterval" }
    }
}

if ($null -eq $storedTrigger) { $problems += 'logon trigger missing' }
elseif ($storedTriggerUser -ne $currentUser) { $problems += "trigger user=$storedTriggerUser" }

if ($null -eq $storedPrincipal) { $problems += '<Principal> missing' }
else {
    if ($storedLogonType -ne 'InteractiveToken') { $problems += "LogonType=$storedLogonType" }
    if ($storedRunLevel -ne 'LeastPrivilege') { $problems += "RunLevel=$storedRunLevel" }
    if ($storedUserId -ne $currentUser -and $storedUserId -ne $currentUserSid) { $problems += "user=$storedUserId" }
}

if ($null -eq $storedAction) { $problems += '<Exec> action missing' }
else {
    if ($storedCommand -notmatch 'wscript\.exe$') { $problems += "command=$storedCommand" }
    if ($storedArguments -notmatch '//B\s+//NoLogo') { $problems += "arguments=$storedArguments" }
    if ($storedWorkingDirectory -ne $projectRoot) { $problems += "workingDirectory=$storedWorkingDirectory" }
}

if ($problems.Count -gt 0) {
    foreach ($problem in $problems) { Write-Host "  - $problem" -ForegroundColor Yellow }
    Stop-WithError 'stored task does not match the requested definition'
}

Write-Info 'task registered'
Write-Host ("  user            : {0} ({1}/{2})" -f $storedUserId, $storedLogonType, $storedRunLevel)
Write-Host ("  action          : {0} {1}" -f $storedCommand, $storedArguments)
Write-Host ("  working dir     : {0}" -f $storedWorkingDirectory)
Write-Host ("  trigger         : at logon of {0}" -f $storedTriggerUser)
Write-Host ("  multiple inst.  : {0}" -f $storedMultipleInstances)
Write-Host ("  start if missed: {0}" -f $storedStartWhenAvailable)
Write-Host ("  time limit      : {0}" -f $storedTimeLimit)
Write-Host ("  restart on fail : {0} x every {1}" -f $storedRestartCount, $storedRestartInterval)

exit 0