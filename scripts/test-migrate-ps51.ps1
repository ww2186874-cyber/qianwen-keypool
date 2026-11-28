#Requires -Version 5.1
<#
.SYNOPSIS
    Safe Windows PowerShell 5.1 regression checks for the keypool migration script.

.DESCRIPTION
    This test never executes the migration entry point, never touches the scheduled
    task, the gateway, the profile, or any process. It parses the migration script,
    extracts only the self-contained helper functions, and exercises them with fake
    0/1/N process, listener, and row inputs.

    It exists because Windows PowerShell 5.1 StrictMode throws on `.Count` for a
    $null value: with DSH fully exited, `Get-RunningDshProcesses` returns no output
    and a raw `.Count` access aborts the preflight. The migration script now routes
    every collection count through Get-SafeCount/@(...); these tests cover 0/1/N.

.EXAMPLE
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-migrate-ps51.ps1
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$migrationPath = Join-Path $PSScriptRoot 'migrate-to-dsh-lifecycle.ps1'
if (-not (Test-Path -LiteralPath $migrationPath -PathType Leaf)) {
    throw "migration script not found: $migrationPath"
}

$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($migrationPath, [ref]$tokens, [ref]$parseErrors)
if ((@($parseErrors).Count) -gt 0) {
    throw "migration script has parser errors: $((@($parseErrors) | ForEach-Object { $_.Message }) -join '; ')"
}

function Get-FunctionSource {
    param([string]$Name)
    $node = $ast.Find({
        param($candidate)
        $candidate -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $candidate.Name -eq $Name
    }, $true)
    if ($null -eq $node) { throw "function not found in migration script: $Name" }
    return $node.Extent.Text
}

function Assert-TestEqual {
    param([string]$Label, [object]$Actual, [object]$Expected)
    if ($Actual -ne $Expected) {
        throw "$Label expected '$Expected', got '$Actual'"
    }
    Write-Host "[test-migrate-ps51] PASS $Label = $Actual"
}

# --- Get-SafeCount: 0 / 1 / N -------------------------------------------------
Invoke-Expression (Get-FunctionSource 'Get-SafeCount')
Assert-TestEqual 'safeCount null' (Get-SafeCount $null) 0
Assert-TestEqual 'safeCount empty array' (Get-SafeCount @()) 0
Assert-TestEqual 'safeCount single object' (Get-SafeCount ([pscustomobject]@{ ProcessId = 1 })) 1
Assert-TestEqual 'safeCount three objects' (Get-SafeCount @(1, 2, 3)) 3

# --- Assert-NoDshRunning: 0 must not throw; 1/N must still refuse -------------
function Stop-Safely {
    param([string]$Message)
    throw [System.InvalidOperationException]::new($Message)
}
Invoke-Expression (Get-FunctionSource 'Assert-NoDshRunning')

function Get-RunningDshProcesses { return @() }
Assert-NoDshRunning
Write-Host '[test-migrate-ps51] PASS Assert-NoDshRunning with 0 processes does not throw'

function Get-RunningDshProcesses { return @([pscustomobject]@{ ProcessId = 1 }) }
$caught = $null
try { Assert-NoDshRunning } catch [System.InvalidOperationException] { $caught = $_ }
if ($null -eq $caught -or $caught.Exception.Message -notmatch 'DSH is still running') {
    throw 'Assert-NoDshRunning with 1 process did not refuse'
}
Write-Host '[test-migrate-ps51] PASS Assert-NoDshRunning with 1 process still refuses'

function Get-RunningDshProcesses {
    return @(
        [pscustomobject]@{ ProcessId = 1 },
        [pscustomobject]@{ ProcessId = 2 }
    )
}
$caught = $null
try { Assert-NoDshRunning } catch [System.InvalidOperationException] { $caught = $_ }
if ($null -eq $caught -or $caught.Exception.Message -notmatch 'DSH is still running') {
    throw 'Assert-NoDshRunning with 2 processes did not refuse'
}
Write-Host '[test-migrate-ps51] PASS Assert-NoDshRunning with 2 processes still refuses'

# --- Real PS5.1 no-match semantics on an unused loopback port -----------------
# Get-NetTCPConnection -ErrorAction Stop throws CmdletizationQuery_NotFound when
# the CIM query matches nothing; Get-CimInstance returns an empty set. The
# migration script uses the latter so Wait-PortFree can observe "free".
$probe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$probe.Start()
try {
    $unusedPort = ([System.Net.IPEndPoint]$probe.LocalEndpoint).Port
} finally {
    $probe.Stop()
}
Start-Sleep -Milliseconds 100

$realCim = @(Get-CimInstance -Namespace 'root/StandardCimv2' -ClassName 'MSFT_NetTCPConnection' -Filter "LocalPort=$unusedPort AND State=2" -ErrorAction Stop)
if ((@($realCim).Count) -ne 0) {
    throw "unused port $unusedPort unexpectedly has a CIM listener"
}
Write-Host '[test-migrate-ps51] PASS real CIM no-match on unused port returns empty'

$netErr = $null
try {
    @(Get-NetTCPConnection -State Listen -LocalPort $unusedPort -ErrorAction Stop) | Out-Null
} catch {
    $netErr = $_
}
if ($null -eq $netErr) {
    throw "Get-NetTCPConnection unexpectedly returned no error for unused port $unusedPort"
}
if ([string]$netErr.FullyQualifiedErrorId -notlike '*CmdletizationQuery_NotFound*') {
    throw "unexpected Get-NetTCPConnection no-match error: $($netErr.FullyQualifiedErrorId)"
}
Write-Host '[test-migrate-ps51] PASS real Get-NetTCPConnection no-match uses CmdletizationQuery_NotFound'

$cimErr = $null
try {
    Get-CimInstance -Namespace 'root/KeypoolNoSuchNamespace' -ClassName 'MSFT_NetTCPConnection' -Filter 'LocalPort=1 AND State=2' -ErrorAction Stop | Out-Null
} catch {
    $cimErr = $_
}
if ($null -eq $cimErr) {
    throw 'real CIM query failure did not throw'
}
Write-Host '[test-migrate-ps51] PASS real CIM query failure still throws'

# --- Get-GatewayListener: 0 / 1 / N listeners and query failure ----------------
$Port = 8788
Invoke-Expression (Get-FunctionSource 'Get-GatewayListener')
function Get-CimInstance {
    [CmdletBinding()]
    param([string]$Namespace, [string]$ClassName, [string]$Filter)
    return $script:FakeListeners
}

$script:FakeListeners = @()
if ($null -ne (Get-GatewayListener)) { throw 'Get-GatewayListener with 0 listeners did not return null' }
Write-Host '[test-migrate-ps51] PASS Get-GatewayListener with 0 listeners returns null'

$script:FakeListeners = @([pscustomobject]@{ LocalAddress = '127.0.0.1'; OwningProcess = 123 })
$one = Get-GatewayListener
if ($null -eq $one -or [int]$one.OwningProcess -ne 123) { throw 'Get-GatewayListener with 1 listener returned the wrong object' }
Write-Host '[test-migrate-ps51] PASS Get-GatewayListener with 1 listener returns that listener'

$script:FakeListeners = @(
    [pscustomobject]@{ LocalAddress = '127.0.0.1'; OwningProcess = 123 },
    [pscustomobject]@{ LocalAddress = '127.0.0.1'; OwningProcess = 456 }
)
$caught = $null
try { Get-GatewayListener | Out-Null } catch [System.InvalidOperationException] { $caught = $_ }
if ($null -eq $caught -or $caught.Exception.Message -notmatch '2 listeners') {
    throw 'Get-GatewayListener with 2 listeners did not refuse'
}
Write-Host '[test-migrate-ps51] PASS Get-GatewayListener with 2 listeners still refuses'

function Get-CimInstance {
    [CmdletBinding()]
    param([string]$Namespace, [string]$ClassName, [string]$Filter)
    throw [System.InvalidOperationException]::new('fake CIM failure')
}
$caught = $null
try { Get-GatewayListener | Out-Null } catch [System.InvalidOperationException] { $caught = $_ }
if ($null -eq $caught -or $caught.Exception.Message -notmatch 'fake CIM failure') {
    throw 'Get-GatewayListener did not propagate a CIM query failure'
}
Write-Host '[test-migrate-ps51] PASS Get-GatewayListener propagates CIM query failure'

# --- Test-LifecycleRowPresent: commented vs valid rows ------------------------
Invoke-Expression (Get-FunctionSource 'Test-LifecycleRowPresent')
$temp = Join-Path $env:TEMP ('keypool-lifecycle-row-' + [guid]::NewGuid().ToString('N') + '.yml')
try {
    Set-Content -LiteralPath $temp -Value @(
        '# - insert:',
        '#     - id: keypool-gateway-lifecycle',
        '#       name: ''D:\x\dsh-gateway-lifecycle.mjs'''
    ) -Encoding UTF8
    if (Test-LifecycleRowPresent -Path $temp) { throw 'commented lifecycle row was treated as present' }
    Write-Host '[test-migrate-ps51] PASS commented lifecycle row is ignored'

    Set-Content -LiteralPath $temp -Value @(
        '- insert:',
        '    - id: keypool-gateway-lifecycle',
        '      name: ''D:\x\dsh-gateway-lifecycle.mjs'''
    ) -Encoding UTF8
    if (-not (Test-LifecycleRowPresent -Path $temp)) { throw 'valid lifecycle row was not detected' }
    Write-Host '[test-migrate-ps51] PASS valid lifecycle row is detected'
} finally {
    Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue
}

# --- Scheduled-task disabled semantics: Enabled, not State, is authoritative ---
Invoke-Expression (Get-FunctionSource 'Test-ScheduledTaskDisabled')

$runningDisabled = [pscustomobject]@{ Found = $true; State = 'Running'; Enabled = $false; XmlEnabled = 'false' }
if (-not (Test-ScheduledTaskDisabled $runningDisabled)) {
    throw 'State=Running + Enabled=false + XML false was not accepted'
}
Write-Host '[test-migrate-ps51] PASS State=Running + Enabled=false + XML false is accepted'

$runningEnabled = [pscustomobject]@{ Found = $true; State = 'Running'; Enabled = $true; XmlEnabled = $null }
if (Test-ScheduledTaskDisabled $runningEnabled) {
    throw 'State=Running + Enabled=true was accepted'
}
Write-Host '[test-migrate-ps51] PASS State=Running + Enabled=true is rejected'

$disabledDisabled = [pscustomobject]@{ Found = $true; State = 'Disabled'; Enabled = $false; XmlEnabled = 'false' }
if (-not (Test-ScheduledTaskDisabled $disabledDisabled)) {
    throw 'State=Disabled + Enabled=false + XML false was not accepted'
}
Write-Host '[test-migrate-ps51] PASS State=Disabled + Enabled=false + XML false is accepted'

$runningMissingXml = [pscustomobject]@{ Found = $true; State = 'Running'; Enabled = $false; XmlEnabled = $null }
if (Test-ScheduledTaskDisabled $runningMissingXml) {
    throw 'Enabled=false without XML Enabled=false was accepted'
}
Write-Host '[test-migrate-ps51] PASS Enabled=false without XML cross-check is rejected'

$runningMissingEnabled = [pscustomobject]@{ Found = $true; State = 'Running'; Enabled = $null; XmlEnabled = 'false' }
if (Test-ScheduledTaskDisabled $runningMissingEnabled) {
    throw 'missing Enabled property was accepted'
}
Write-Host '[test-migrate-ps51] PASS missing Enabled property is rejected'

$notFound = [pscustomobject]@{ Found = $false; State = ''; Enabled = $null; XmlEnabled = $null }
if (Test-ScheduledTaskDisabled $notFound) {
    throw 'Found=false was accepted'
}
Write-Host '[test-migrate-ps51] PASS missing task is rejected'

Invoke-Expression (Get-FunctionSource 'Format-ScheduledTaskStatus')
$formatted = Format-ScheduledTaskStatus $runningDisabled
if ($formatted -notmatch 'State=Running' -or $formatted -notmatch 'Enabled=False') {
    throw "unexpected status diagnostic: $formatted"
}
Write-Host '[test-migrate-ps51] PASS status diagnostic contains State/Enabled'

# --- Get-ScheduledTaskStatus: XML cross-check and query failures ---------------
Invoke-Expression (Get-FunctionSource 'Get-ScheduledTaskStatus')

function Get-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskName, [string]$TaskPath)
    return $script:FakeTask
}
function Export-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskName, [string]$TaskPath)
    return $script:FakeXml
}

$script:FakeTask = [pscustomobject]@{
    State = 'Running'
    Settings = [pscustomobject]@{ Enabled = $false }
}
$script:FakeXml = '<Task><Settings><Enabled>false</Enabled></Settings></Task>'
$status = Get-ScheduledTaskStatus -TaskName 'Keypool Gateway'
if (-not (Test-ScheduledTaskDisabled $status)) {
    throw 'Get-ScheduledTaskStatus did not recognize a running, disabled task'
}
Write-Host '[test-migrate-ps51] PASS Get-ScheduledTaskStatus recognizes running + Enabled=false + XML false'

$script:FakeTask.Settings.Enabled = $true
$script:FakeXml = '<Task><Settings></Settings></Task>'
$status = Get-ScheduledTaskStatus -TaskName 'Keypool Gateway'
if (Test-ScheduledTaskDisabled $status) {
    throw 'Get-ScheduledTaskStatus accepted an enabled task'
}
Write-Host '[test-migrate-ps51] PASS Get-ScheduledTaskStatus rejects an enabled task'

function Get-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskName, [string]$TaskPath)
    throw [System.InvalidOperationException]::new('fake query failure')
}
$caught = $null
try { Get-ScheduledTaskStatus -TaskName 'Keypool Gateway' | Out-Null } catch { $caught = $_ }
if ($null -eq $caught) { throw 'query failure was not propagated' }
Write-Host '[test-migrate-ps51] PASS query failure is rejected'

function Get-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskName, [string]$TaskPath)
    return $script:FakeTask
}
function Export-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskName, [string]$TaskPath)
    throw [System.InvalidOperationException]::new('fake XML failure')
}
$caught = $null
try { Get-ScheduledTaskStatus -TaskName 'Keypool Gateway' | Out-Null } catch { $caught = $_ }
if ($null -eq $caught) { throw 'XML export failure was not propagated' }
Write-Host '[test-migrate-ps51] PASS XML export failure is rejected'

Write-Host '[test-migrate-ps51] all checks passed'
exit 0