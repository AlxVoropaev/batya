"""Exercise the generated report code with fictional data and no HA installation."""

from __future__ import annotations

import argparse
import ast
import asyncio
from datetime import datetime, date, time as dt_time, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import quote_plus, unquote_plus
from unittest.mock import patch, AsyncMock


def adopt(file, names):
    tree = ast.parse(file.read_text())
    functions = [node for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in names]
    assert len(functions) == len(names)
    exec(compile(ast.Module(body=functions, type_ignores=[]), str(file), "exec"), globals())


async def exercise(stage):
    source = stage / "custom_components/microsoft_family_safety"
    adopt(source / "_pyfamilysafety_compat.py", ["_patched_get_screentime_usage", "_patched_send_request"])
    adopt(source / "coordinator.py", ["_ms_to_minutes"])
    setup = next(node for node in ast.parse((source / "__init__.py").read_text()).body if isinstance(node, ast.AsyncFunctionDef) and node.name == "async_setup_entry")
    assert not any(isinstance(node, ast.Name) and node.id == "_register_services" for node in ast.walk(setup))
    global API_TIMEZONE, localise_datetime, _original_send_request
    API_TIMEZONE = timezone.utc
    localise_datetime = lambda dt: dt.replace(tzinfo=timezone(timedelta(hours=3)))
    calls = []

    async def fake(endpoint, headers, USER_ID, BEGIN_TIME, END_TIME, DEVICE_COUNT):
        assert endpoint == "get_user_device_screentime_usage"
        start = datetime.strptime(unquote_plus(BEGIN_TIME), "%Y-%m-%dT%H:%M:%S%z")
        end = datetime.strptime(unquote_plus(END_TIME), "%Y-%m-%dT%H:%M:%S%z")
        assert end - start == timedelta(seconds=86399)
        assert start.utcoffset() == timedelta(hours=3)
        calls.append((USER_ID, start.date().isoformat()))
        ms = None if USER_ID is None else USER_ID * 60000
        aggregate = {"dailyAverage": 3000, "deviceAggregates": []}
        if ms is not None:
            aggregate["totalScreenTime"] = ms
        return {"json": {"deviceUsageAggregates": aggregate}}

    class Demo:
        get_screentime_usage = _patched_get_screentime_usage

        def __init__(self, value):
            self.user_id = value
            self._api = SimpleNamespace(send_request=fake)

    profiles = [Demo(value) for value in (0, 5, 21)]
    with patch.object(asyncio, "sleep", AsyncMock()):
        await asyncio.gather(*(item.get_screentime_usage() for item in profiles))
        assert len(calls) == len(set(calls)) == 21
        assert [_ms_to_minutes(item.today_screentime_usage) for item in profiles] == [0, 5, 21]
        assert all(len(item.usage_by_day_ms) == 7 for item in profiles)
        # A second poll refreshes today, reuses complete days, and drops older dates.
        profiles[0].usage_by_day_ms["1999-01-01"] = 999
        await profiles[0].get_screentime_usage()
        assert len(calls) == 22 and len(profiles[0].usage_by_day_ms) == 7
        missing = Demo(None)
        await missing.get_screentime_usage()
        assert missing.today_screentime_usage is None
        assert len(missing.usage_by_day_ms) == 7 and set(missing.usage_by_day_ms.values()) == {None}
        for endpoint in ("get_pending_requests", "get_user_app_screentime_usage", "get_user_spending", "set_app_policy", "update_schedule", "override_device_restriction"):
            try:
                await _patched_send_request(None, endpoint)
            except PermissionError:
                continue
            raise AssertionError(endpoint)
        for endpoint in ("get_accounts", "get_user_devices", "get_user_device_screentime_usage"):
            try:
                await _patched_send_request(None, endpoint, body={})
            except PermissionError:
                continue
            raise AssertionError(endpoint)
    for file in source.rglob("*.py"):
        compile(file.read_bytes(), str(file), "exec")
    print("OK: three profiles, seven MSK days, zero/missing, retry cache, old-day pruning, denied writes and extra reads")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", type=Path)
    asyncio.run(exercise(parser.parse_args().stage))
