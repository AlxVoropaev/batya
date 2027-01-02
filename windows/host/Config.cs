using System.Security.Principal;
using System.Text.Json;

namespace Klodik.Windows;

public sealed record Config(string NodePath, string WorkerPath, string DataDir, string DeviceId, string ChildId, string[] ChildSids, string OpenAIKeyFile, int DailyRequestLimit = 100, string? Model = null)
{
    public static Config Load(string path)
    {
        var cfg = JsonSerializer.Deserialize<Config>(File.ReadAllText(path)) ?? throw new InvalidDataException();
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        if (!Policy.IsId(cfg.DeviceId) || !Policy.IsId(cfg.ChildId) || cfg.DailyRequestLimit < 1 || cfg.ChildSids.Length == 0) throw new InvalidDataException();
        foreach (var sid in cfg.ChildSids)
        {
            var parsed = new SecurityIdentifier(sid);
            if (!parsed.IsAccountSid() || !sid.StartsWith("S-1-5-21-", StringComparison.Ordinal)) throw new InvalidDataException();
        }
        foreach (var p in new[] { cfg.NodePath, cfg.WorkerPath, cfg.DataDir, cfg.OpenAIKeyFile })
            if (!Path.IsPathFullyQualified(p) || p.StartsWith("\\\\", StringComparison.Ordinal)) throw new InvalidDataException();
        if (!File.Exists(cfg.NodePath) || !File.Exists(cfg.WorkerPath) || !File.Exists(cfg.OpenAIKeyFile)) throw new InvalidDataException();
        return cfg;
    }
}
