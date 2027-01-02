using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Runtime.CompilerServices;

namespace Klodik.Windows;

public sealed record Request(string Id, string Operation, JsonElement Payload);

public static partial class Policy
{
    public const int Limit = 10 * 1024 * 1024;
    [GeneratedRegex("^[A-Za-z0-9_-]{1,64}$", RegexOptions.CultureInvariant)]
    private static partial Regex Identifier();
    public static bool IsId(string? value) => value is not null && Identifier().IsMatch(value);
    public static Request Parse(string line)
    {
        if (Encoding.UTF8.GetByteCount(line) > Limit) throw new InvalidDataException();
        using var doc = JsonDocument.Parse(line, new JsonDocumentOptions { MaxDepth = 32 });
        var root = doc.RootElement;
        if (root.ValueKind != JsonValueKind.Object) throw new InvalidDataException();
        var fields = root.EnumerateObject().Select(x => x.Name).ToArray();
        if (fields.Length != 3 || fields.Distinct().Count() != 3 || fields.Except(["id", "operation", "payload"]).Any()) throw new InvalidDataException();
        var id = root.GetProperty("id").GetString();
        var op = root.GetProperty("operation").GetString();
        if (!IsId(id) || op is not ("plan.list" or "plan.get" or "ask" or "transcribe" or "stop" or "status")) throw new InvalidDataException();
        var payload = root.GetProperty("payload");
        if (payload.ValueKind != JsonValueKind.Object) throw new InvalidDataException();
        if (payload.TryGetProperty("callerSid", out _) || payload.TryGetProperty("childId", out _)) throw new InvalidDataException();
        if (op == "stop" && (!payload.TryGetProperty("requestId", out var rid) || rid.ValueKind != JsonValueKind.String || !IsId(rid.GetString()))) throw new InvalidDataException();
        return new Request(id!, op!, payload.Clone());
    }
    private static readonly ConditionalWeakTable<StreamReader, BufferedLineReader> Readers = new();
    public static Task<string> ReadLine(StreamReader reader, CancellationToken token) => Readers.GetValue(reader, r => new BufferedLineReader(r)).Read(token);
    private sealed class BufferedLineReader(StreamReader reader)
    {
        private readonly char[] buffer = new char[65536];
        private int offset;
        private int available;
        public async Task<string> Read(CancellationToken token)
        {
            var result = new StringBuilder();
            var bytes = 0;
            while (true)
            {
                if (offset == available)
                {
                    available = await reader.ReadAsync(buffer.AsMemory(), token);
                    offset = 0;
                    if (available == 0) throw new EndOfStreamException();
                }
                var newline = Array.IndexOf(buffer, '\n', offset, available - offset);
                var length = (newline >= 0 ? newline : available) - offset;
                bytes += Encoding.UTF8.GetByteCount(buffer, offset, length);
                if (bytes > Limit) throw new InvalidDataException();
                result.Append(buffer, offset, length);
                offset += length;
                if (newline >= 0)
                {
                    offset++;
                    return result.ToString().TrimEnd('\r');
                }
            }
        }
    }
}
