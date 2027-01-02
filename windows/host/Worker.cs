using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Klodik.Windows;

public sealed class Worker : IDisposable
{
    private readonly Process process;
    private readonly SemaphoreSlim writerLock = new(1);
    private readonly ConcurrentDictionary<string, TaskCompletionSource<JsonElement>> pending = new();
    private readonly CancellationTokenSource stop = new();
    public Worker(Config cfg)
    {
        var info = new ProcessStartInfo(cfg.NodePath) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, WorkingDirectory = Path.GetDirectoryName(cfg.WorkerPath)!, StandardInputEncoding = new UTF8Encoding(false) };
        info.StandardOutputEncoding = new UTF8Encoding(false, true);
        info.ArgumentList.Add(cfg.WorkerPath);
        foreach (var key in info.Environment.Keys.Where(k => k.StartsWith("OPENAI", StringComparison.OrdinalIgnoreCase) || k.StartsWith("KLODIK", StringComparison.OrdinalIgnoreCase)).ToArray()) info.Environment.Remove(key);
        info.Environment["KLODIK_DATA_DIR"] = cfg.DataDir;
        info.Environment["KLODIK_DEVICE_ID"] = cfg.DeviceId;
        info.Environment["KLODIK_CHILD_ID"] = cfg.ChildId;
        info.Environment["KLODIK_OPENAI_KEY_FILE"] = cfg.OpenAIKeyFile;
        info.Environment["KLODIK_DAILY_REQUEST_LIMIT"] = cfg.DailyRequestLimit.ToString(System.Globalization.CultureInfo.InvariantCulture);
        if (cfg.Model is not null) info.Environment["KLODIK_MODEL"] = cfg.Model;
        process = Process.Start(info) ?? throw new InvalidOperationException();
        process.ErrorDataReceived += (_, _) => { }; // Never forward model content or secrets to the Windows event log.
        process.BeginErrorReadLine();
        _ = ReadResponses();
    }
    public async Task<JsonElement> Request(string sid, string childId, Request req, CancellationToken token)
    {
        var key = sid + ":" + req.Id;
        var waiter = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        if (!pending.TryAdd(key, waiter)) throw new InvalidDataException();
        try
        {
            var json = JsonSerializer.Serialize(new { id = req.Id, callerSid = sid, childId, operation = req.Operation, payload = req.Payload });
            await writerLock.WaitAsync(token);
            try { await process.StandardInput.WriteLineAsync(json.AsMemory(), token); await process.StandardInput.FlushAsync(token); }
            finally { writerLock.Release(); }
            return await waiter.Task.WaitAsync(token);
        }
        finally { pending.TryRemove(key, out _); }
    }
    private async Task ReadResponses()
    {
        try
        {
            while (!stop.IsCancellationRequested)
            {
                var line = await Policy.ReadLine(process.StandardOutput, stop.Token);
                using var doc = JsonDocument.Parse(line);
                var r = doc.RootElement;
                var sid = r.GetProperty("callerSid").GetString();
                var id = r.GetProperty("id").GetString();
                if (pending.TryGetValue(sid + ":" + id, out var waiter)) waiter.TrySetResult(r.Clone());
            }
        }
        catch (Exception) when (!stop.IsCancellationRequested) { foreach (var w in pending.Values) w.TrySetException(new IOException("Worker stopped")); }
        catch (OperationCanceledException) { }
    }
    public void Dispose()
    {
        stop.Cancel();
        if (!process.HasExited) process.Kill(entireProcessTree: true);
        foreach (var w in pending.Values) w.TrySetCanceled();
        process.Dispose(); stop.Dispose(); writerLock.Dispose();
    }
}
