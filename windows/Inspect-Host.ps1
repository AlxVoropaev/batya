# Read-only report. Does not output names, SIDs, serial numbers, paths or network settings.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this report on Windows.' }
$osInfo = Get-CimInstance Win32_OperatingSystem
$computerInfo = Get-CimInstance Win32_ComputerSystem
$processors = @(Get-CimInstance Win32_Processor)
$volume = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$($env:SystemDrive)'"
$edition = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID
$hyperVAvailable = $edition -match 'Professional|Enterprise|Education'
$enabledFeature = $null
try { $enabledFeature = (Get-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All -ErrorAction Stop).State.ToString() } catch { $enabledFeature = 'Unknown; repeat elevated only if needed' }
[ordered]@{
    windowsEdition = $edition
    build = $osInfo.BuildNumber
    architecture = $osInfo.OSArchitecture
    memoryGiB = [math]::Round($computerInfo.TotalPhysicalMemory / 1GB, 1)
    availableMemoryGiB = [math]::Round($osInfo.FreePhysicalMemory / 1MB, 1)
    systemVolumeFreeGiB = [math]::Round($volume.FreeSpace / 1GB, 1)
    logicalProcessors = ($processors | Measure-Object NumberOfLogicalProcessors -Sum).Sum
    hypervisorPresent = [bool]$computerInfo.HypervisorPresent
    firmwareVirtualization = @($processors | ForEach-Object { [bool]$_.VirtualizationFirmwareEnabled })
    secondLevelAddressTranslation = @($processors | ForEach-Object { [bool]$_.SecondLevelAddressTranslationExtensions })
    hyperVEditionSupported = $hyperVAvailable
    hyperVFeature = $enabledFeature
    hypervisorCandidate = $(if ($hyperVAvailable) { 'Hyper-V; confirm virtualization, free resources and startup before use' } else { 'VirtualBox candidate; confirm unattended startup before use' })
} | ConvertTo-Json -Depth 3
