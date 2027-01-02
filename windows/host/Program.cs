using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.Json;

namespace Klodik.Windows;

public sealed class KlodikService : ServiceBase
{
    public const string PipeName = "Klodik.v1";
    private readonly Config cfg;
    private readonly CancellationTokenSource stop = new();
    private Worker? worker;
    private Task? listener;
    private readonly List<Task> clients = [];
    private readonly SemaphoreSlim capacity = new(12);
    public KlodikService(Config cfg) { this.cfg = cfg; ServiceName = "Klodik"; CanStop = true; AutoLog = false; }
    protected override void OnStart(string[] args)
    {
        worker = new Worker(cfg);
        listener = Listen(stop.Token);
        if (listener.IsFaulted) throw new InvalidOperationException("Pipe startup failed");
    }
    protected override void OnStop()
    {
        stop.Cancel();
        try { listener?.Wait(TimeSpan.FromSeconds(5)); } catch (AggregateException) { }
        worker?.Dispose();
    }
    private NamedPipeServerStream NewPipe()
    {
        var security = new PipeSecurity();
        security.SetAccessRuleProtection(true, false);
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
        security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User!, PipeAccessRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        foreach (var sid in cfg.ChildSids) security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(sid), PipeAccessRights.ReadWrite | PipeAccessRights.Synchronize, AccessControlType.Allow));
        return NamedPipeServerStreamAcl.Create(PipeName, PipeDirection.InOut, 16, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 65536, 65536, security);
    }
    private async Task Listen(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            await capacity.WaitAsync(token);
            var pipe = NewPipe();
            try { await pipe.WaitForConnectionAsync(token); }
            catch { pipe.Dispose(); throw; }
            clients.RemoveAll(t => t.IsCompleted);
            clients.Add(Handle(pipe, token).ContinueWith(_ => capacity.Release(), CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default));
        }
    }
    private async Task Handle(NamedPipeServerStream pipe, CancellationToken token)
    {
        using (pipe)
        using (var lifetime = CancellationTokenSource.CreateLinkedTokenSource(token))
        {
            lifetime.CancelAfter(TimeSpan.FromSeconds(120));
            string? sid = null;
            string? id = null;
            using var reader = new StreamReader(pipe, new UTF8Encoding(false, true), false, 65536, leaveOpen: true);
            using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 65536, leaveOpen: true) { AutoFlush = true };
            try
            {
                var req = Policy.Parse(await Policy.ReadLine(reader, lifetime.Token));
                id = req.Id;
                pipe.RunAsClient(() => { using var identity = WindowsIdentity.GetCurrent(true); sid = identity?.User?.Value; });
                if (sid is null || !cfg.ChildSids.Contains(sid, StringComparer.Ordinal)) throw new UnauthorizedAccessException();
                var result = await worker!.Request(sid, cfg.ChildId, req, lifetime.Token);
                var response = result.TryGetProperty("result", out var value)
                    ? JsonSerializer.Serialize(new { id, result = value })
                    : JsonSerializer.Serialize(new { id, error = result.GetProperty("error") });
                await writer.WriteLineAsync(response.AsMemory(), lifetime.Token);
            }
            catch (Exception) when (!token.IsCancellationRequested)
            {
                try { await writer.WriteLineAsync(JsonSerializer.Serialize(new { id, error = new { code = "unavailable" } })); } catch (IOException) { }
            }
        }
    }
    public static async Task<int> Main(string[] args)
    {
        if (!OperatingSystem.IsWindows()) return 2;
        try
        {
            if (args is ["--client"]) return await Client.Run();
            if (args is not ["--service", var config]) return 2;
            ServiceBase.Run(new KlodikService(Config.Load(config)));
            return 0;
        }
        catch { Console.Error.WriteLine("Клодик недоступен. Проверь службу и установку."); return 1; }
    }
}
