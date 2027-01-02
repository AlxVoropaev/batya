using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Klodik.Windows;

public static class Client
{
    [StructLayout(LayoutKind.Sequential)]
    private struct ServiceStatus
    {
        public uint Type, State, Accepted, Win32ExitCode, ServiceExitCode, Checkpoint, WaitHint, ProcessId, Flags;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenSCManager(string? machine, string? database, uint access);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenService(IntPtr manager, string name, uint access);
    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryServiceStatusEx(IntPtr service, int level, out ServiceStatus status, int size, out int needed);
    [DllImport("advapi32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseServiceHandle(IntPtr handle);
    private static void VerifyServer(NamedPipeClientStream pipe)
    {
        if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out var pid)) throw new UnauthorizedAccessException();
        var manager = OpenSCManager(null, null, 0x0001);
        if (manager == IntPtr.Zero) throw new UnauthorizedAccessException();
        try
        {
            var service = OpenService(manager, "Klodik", 0x0004);
            if (service == IntPtr.Zero) throw new UnauthorizedAccessException();
            try
            {
                if (!QueryServiceStatusEx(service, 0, out var status, Marshal.SizeOf<ServiceStatus>(), out _) || status.State != 4 || status.ProcessId != pid) throw new UnauthorizedAccessException();
            }
            finally { CloseServiceHandle(service); }
        }
        finally { CloseServiceHandle(manager); }
    }
    public static async Task<int> Run()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(125));
        using var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true));
        var line = await Policy.ReadLine(stdin, timeout.Token);
        _ = Policy.Parse(line);
        using var pipe = new NamedPipeClientStream(".", KlodikService.PipeName, PipeAccessRights.ReadWrite, PipeOptions.Asynchronous, TokenImpersonationLevel.Impersonation, HandleInheritability.None);
        await pipe.ConnectAsync(5000, timeout.Token);
        VerifyServer(pipe);
        using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 65536, true) { AutoFlush = true };
        using var reader = new StreamReader(pipe, new UTF8Encoding(false, true), false, 65536, true);
        await writer.WriteLineAsync(line.AsMemory(), timeout.Token);
        var response = await Policy.ReadLine(reader, timeout.Token);
        using var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        await stdout.WriteLineAsync(response);
        return 0;
    }
}
