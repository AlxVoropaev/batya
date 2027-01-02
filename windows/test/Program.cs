using System.Text;
using System.Text.Json;
using Klodik.Windows;
int count = 0;
void Assert(bool value) { if (!value) throw new Exception("Assertion failed"); count++; }
void Deny(string json) { try { Policy.Parse(json); throw new Exception("Accepted unsafe request"); } catch (Exception e) when (e is System.Text.Json.JsonException or InvalidDataException or InvalidOperationException) { count++; } }
foreach (var op in new[] {"plan.list", "plan.get", "ask", "transcribe", "status"}) Assert(Policy.Parse(JsonSerializer.Serialize(new { id = "demo", operation = op, payload = new { } })).Operation == op);
Assert(Policy.Parse("""{"id":"cancel","operation":"stop","payload":{"requestId":"demo"}}""").Id == "cancel");
Deny("""{"id":"demo","operation":"attempt.record","payload":{}}""");
Deny("""{"id":"demo","operation":"ask","payload":{},"callerSid":"x"}""");
Deny("""{"id":"demo","operation":"ask","payload":{"childId":"other"}}""");
Deny("""{"id":"demo","operation":"stop","payload":{}}""");
Deny("""{"id":"demo","id":"duplicate","operation":"status","payload":{}}""");
Deny("""{"id":"../x","operation":"status","payload":{}}""");
var large = JsonSerializer.Serialize(new { id = "large", operation = "ask", payload = new { photo = new string('a', 8_500_000) } });
Assert(Policy.Parse(large).Id == "large");
Deny(JsonSerializer.Serialize(new { id = "large", operation = "ask", payload = new { photo = new string('a', Policy.Limit) } }));
using var reader = new StreamReader(new MemoryStream(Encoding.UTF8.GetBytes("request\nnext\n")));
Assert(await Policy.ReadLine(reader, CancellationToken.None) == "request");
Assert(await Policy.ReadLine(reader, CancellationToken.None) == "next");
using (var multi = new StreamReader(new MemoryStream(Encoding.UTF8.GetBytes(new string('a', 8_500_000) + "\nnext\n"))))
{
    Assert((await Policy.ReadLine(multi, CancellationToken.None)).Length == 8_500_000);
    Assert(await Policy.ReadLine(multi, CancellationToken.None) == "next");
}
using (var over = new StreamReader(new MemoryStream(Encoding.UTF8.GetBytes(new string('a', Policy.Limit + 1) + "\n"))))
{
    try { await Policy.ReadLine(over, CancellationToken.None); throw new Exception("Accepted oversized line"); }
    catch (InvalidDataException) { count++; }
}
var node = Environment.GetEnvironmentVariable("KLODIK_TEST_NODE");
if (node is not null)
{
    var fixture = Path.GetFullPath("windows/test/mock-worker.cjs");
    var cfg = new Config(node, fixture, Path.GetTempPath(), "demo", "student", ["demo-sid"], Path.GetTempFileName());
    using var worker = new Worker(cfg);
    using var lifetime = new CancellationTokenSource(TimeSpan.FromSeconds(10));
    Request Req(string id, string op, string payload = "{}") => Policy.Parse("{\"id\":\"" + id + "\",\"operation\":\"" + op + "\",\"payload\":" + payload + "}");
    var one = worker.Request("sid1", "student", Req("same", "ask"), lifetime.Token);
    var two = worker.Request("sid2", "student", Req("same", "status"), lifetime.Token);
    Assert((await two).GetProperty("result").GetProperty("childId").GetString() == "student");
    var denied = await worker.Request("sid2", "student", Req("cancel", "stop", "{\"requestId\":\"same\"}"), lifetime.Token);
    Assert(!denied.GetProperty("result").GetProperty("stopped").GetBoolean());
    var cancel = await worker.Request("sid1", "student", Req("cancel", "stop", "{\"requestId\":\"same\"}"), lifetime.Token);
    Assert(cancel.GetProperty("result").GetProperty("stopped").GetBoolean());
    Assert((await one).GetProperty("result").GetProperty("cancelled").GetBoolean());
    File.Delete(cfg.OpenAIKeyFile);
}
Console.WriteLine($"Policy and worker checks passed: {count}");
