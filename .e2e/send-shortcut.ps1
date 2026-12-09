$ErrorActionPreference = 'Stop'
$shortcutProfile = $env:CLICKVIDEO_PERMISSION_PROFILE
if (!$shortcutProfile) { throw 'Missing test browser profile' }
$shortcutBrowser = Get-CimInstance Win32_Process -Filter "name = 'chrome.exe'" |
    Where-Object { $_.CommandLine.Contains($shortcutProfile) -and $_.CommandLine -notlike '*--type=*' } |
    Select-Object -First 1
if (!$shortcutBrowser) { throw 'Test browser was not found' }
$shortcutProcess = Get-Process -Id $shortcutBrowser.ProcessId
if (!$shortcutProcess.MainWindowTitle.StartsWith('Production permissions fixture')) { throw 'Unexpected test browser window' }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ClickVideoTestKeyboard {
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    public struct Input {
        [FieldOffset(0)] public uint type;
        [FieldOffset(8)] public ushort key;
        [FieldOffset(10)] public ushort scan;
        [FieldOffset(12)] public uint flags;
        [FieldOffset(16)] public uint time;
        [FieldOffset(24)] public UIntPtr extra;
    }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, Input[] inputs, int size);
}
'@
$shortcutSender = New-Object -ComObject WScript.Shell
if (!$shortcutSender.AppActivate([int]$shortcutBrowser.ProcessId)) { throw 'Test browser activation failed' }
[void][ClickVideoTestKeyboard]::SetForegroundWindow($shortcutProcess.MainWindowHandle)
if ([ClickVideoTestKeyboard]::GetForegroundWindow() -ne $shortcutProcess.MainWindowHandle) {
    $shortcutForeground = [ClickVideoTestKeyboard]::GetForegroundWindow()
    $shortcutForegroundProcess = [uint32]0
    $shortcutForegroundThread = [ClickVideoTestKeyboard]::GetWindowThreadProcessId($shortcutForeground, [ref]$shortcutForegroundProcess)
    $shortcutCurrentThread = [ClickVideoTestKeyboard]::GetCurrentThreadId()
    $shortcutAttached = [ClickVideoTestKeyboard]::AttachThreadInput($shortcutCurrentThread, $shortcutForegroundThread, $true)
    try { [void][ClickVideoTestKeyboard]::SetForegroundWindow($shortcutProcess.MainWindowHandle) }
    finally { if ($shortcutAttached) { [void][ClickVideoTestKeyboard]::AttachThreadInput($shortcutCurrentThread, $shortcutForegroundThread, $false) } }
}
Start-Sleep -Milliseconds 300
if ([ClickVideoTestKeyboard]::GetForegroundWindow() -ne $shortcutProcess.MainWindowHandle) { throw 'Test browser does not have keyboard focus' }
$shortcutInputs = @()
foreach ($shortcutKey in @(0x11, 0x10, 0x55, 0x55, 0x10, 0x11)) {
    $shortcutInput = New-Object ClickVideoTestKeyboard+Input
    $shortcutInput.type = 1
    $shortcutInput.key = $shortcutKey
    if ($shortcutInputs.Count -ge 3) { $shortcutInput.flags = 2 }
    $shortcutInputs += $shortcutInput
}
$shortcutSent = [ClickVideoTestKeyboard]::SendInput(6, $shortcutInputs, 40)
if ($shortcutSent -ne 6) { throw "Native keyboard injection failed: $shortcutSent of 6 events" }
