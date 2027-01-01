# A fixed read-only WinRT query. No policy override, no user-provided arguments.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$sensorType = [Windows.Devices.Sensors.HingeAngleSensor, Windows.Devices.Sensors, ContentType=WindowsRuntime]
$readingType = [Windows.Devices.Sensors.HingeAngleReading, Windows.Devices.Sensors, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Length -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Read-Operation($operation, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    return $task.GetAwaiter().GetResult()
}
$sensor = Read-Operation ($sensorType::GetDefaultAsync()) $sensorType
if ($null -eq $sensor) { exit 0 }
while ($true) {
    $reading = Read-Operation ($sensor.GetCurrentReadingAsync()) $readingType
    if ($null -eq $reading) { exit 0 }
    [Console]::WriteLine([int][Math]::Round($reading.AngleInDegrees))
    Start-Sleep -Milliseconds 500
}
