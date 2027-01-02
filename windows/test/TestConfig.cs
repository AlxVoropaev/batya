namespace Klodik.Windows;
// Test copy keeps the platform-independent worker contract executable on macOS.
public sealed record Config(string NodePath, string WorkerPath, string DataDir, string DeviceId, string ChildId, string[] ChildSids, string OpenAIKeyFile, int DailyRequestLimit = 100, string? Model = null);
