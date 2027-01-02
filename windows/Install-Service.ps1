# Run by an adult from an elevated Windows PowerShell. No installation occurs unless invoked explicitly.
[CmdletBinding(SupportsShouldProcess=$true)]
param(
    [Parameter(Mandatory=$true)][string]$SourceBundle,
    [Parameter(Mandatory=$true)][string[]]$ChildSids,
    [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9_-]{1,64}$')][string]$DeviceId,
    [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9_-]{1,64}$')][string]$ChildId,
    [Parameter(Mandatory=$true)][string]$OpenAIKeyFile,
    [ValidateRange(1,10000)][int]$DailyRequestLimit = 100,
    [switch]$Start
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Administrator rights are required for installation.' }
if (Get-Service -Name 'Klodik','Batya' -ErrorAction SilentlyContinue) { throw 'A service is already installed. An upgrade requires a separate checked procedure.' }
$installDir = Join-Path $env:ProgramFiles 'Klodik'
$dataDir = Join-Path $env:ProgramData 'Klodik'
if ((Test-Path $installDir) -or (Test-Path $dataDir)) { throw 'Destination already exists. Review it before installation.' }
$bundle = (Resolve-Path -LiteralPath $SourceBundle).Path
$keySource = (Resolve-Path -LiteralPath $OpenAIKeyFile).Path
foreach ($part in @('host\Klodik.Service.exe','node.exe','service\worker.cjs')) {
    if (-not (Test-Path -LiteralPath (Join-Path $bundle $part) -PathType Leaf)) { throw 'Bundle is incomplete.' }
}
$members = @(Get-LocalGroupMember -SID 'S-1-5-32-544' | ForEach-Object { $_.SID.Value })
foreach ($sid in $ChildSids) {
    if ($sid -notmatch '^S-1-5-21-(\d+-){3}\d+$') { throw 'Supply local user SIDs.' }
    $localUser = Get-LocalUser -SID ([Security.Principal.SecurityIdentifier]$sid)
    if (-not $localUser.Enabled -or $members -contains $sid) { throw 'Child accounts must be enabled standard users.' }
}
if (-not $PSCmdlet.ShouldProcess('Klodik Windows service', 'Create protected installation and data directories and register service')) { return }
New-Item -ItemType Directory -Path $installDir,$dataDir | Out-Null
# Remove inherited user write/read access before copying any application files or key.
& icacls.exe $installDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot protect installation.' }
& icacls.exe $dataDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot protect data.' }
Copy-Item -Path (Join-Path $bundle '*') -Destination $installDir -Recurse
Copy-Item -LiteralPath $keySource -Destination (Join-Path $dataDir 'openai.key')
$configPath = Join-Path $dataDir 'host.json'
[ordered]@{
    NodePath = Join-Path $installDir 'node.exe'
    WorkerPath = Join-Path $installDir 'service\worker.cjs'
    DataDir = $dataDir
    DeviceId = $DeviceId
    ChildId = $ChildId
    ChildSids = $ChildSids
    OpenAIKeyFile = Join-Path $dataDir 'openai.key'
    DailyRequestLimit = $DailyRequestLimit
} | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $configPath -Encoding UTF8
$exe = Join-Path $installDir 'host\Klodik.Service.exe'
$binaryPath = '"' + $exe + '" --service "' + $configPath + '"'
& sc.exe create Klodik binPath= $binaryPath start= auto obj= 'NT SERVICE\Klodik' DisplayName= 'Клодик'
if ($LASTEXITCODE -ne 0) { throw 'Could not register service. Protected files remain for review.' }
& sc.exe sidtype Klodik unrestricted | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not enable service SID.' }
& icacls.exe $installDir /grant 'NT SERVICE\Klodik:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot grant service read access.' }
# Electron invokes the --client bridge as the signed-in child. Allow only
# traversal of the installation root and execution of the host and its runtime.
foreach ($sid in $ChildSids) {
    & icacls.exe $installDir /grant "*${sid}:(X)" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot grant client path traversal.' }
    & icacls.exe (Join-Path $installDir 'host') /grant "*${sid}:(OI)(CI)RX" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot grant client execution.' }
}
& icacls.exe $dataDir /grant 'NT SERVICE\Klodik:(OI)(CI)M' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot grant service data access.' }
& sc.exe failure Klodik reset= 86400 actions= restart/10000/restart/30000/restart/60000 | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not configure restart.' }
if ($Start) { Start-Service -Name Klodik }
Write-Output 'Klodik registered. Test standard-user access and reboot before regular use.'
