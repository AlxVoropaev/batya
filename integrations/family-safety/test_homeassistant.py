"""Load the generated HA sensor with fictional responses, without authentication."""

import argparse
import asyncio
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import patch, AsyncMock


async def exercise(stage):
    sys.path[:0] = [str(stage), str(stage / "packages")]
    from custom_components.microsoft_family_safety import _pyfamilysafety_compat as compat
    from custom_components.microsoft_family_safety import coordinator as C
    from custom_components.microsoft_family_safety import sensor as S
    from custom_components.microsoft_family_safety.const import PLATFORMS
    assert PLATFORMS == ["sensor"]

    class Fake:
        async def send_request(self, endpoint, **args):
            if endpoint == "get_user_devices":
                return {"json": {"devices": [{"deviceId": "g:demo", "deviceName": "TEST", "osName": "Windows"}]}}
            assert endpoint == "get_user_device_screentime_usage", endpoint
            ms = int(args["USER_ID"]) * 60000
            return {"json": {"deviceUsageAggregates": {"totalScreenTime": ms, "dailyAverage": ms, "deviceAggregates": [{"deviceId": "demo", "timeUsed": ms}]}}}

    for method in (compat._patch_account_roster_tolerance, compat._patch_roster_parallel_members, compat._patch_parallel_usage_reports):
        method()
    members = [dict(id=str(n), isDigitalSafetyEnabled=True, role="User", user=dict(firstName="Test", lastName="Profile " + str(n))) for n in (0, 25, 15)]
    members += [dict(id="99", isDigitalSafetyEnabled=True, role="Admin", user=dict(firstName="Test", lastName="Adult"))]
    with patch.object(asyncio, "sleep", AsyncMock()):
        accounts = await compat.Account.from_dict(Fake(), {"members": members}, False)
    assert len(accounts) == 3
    for account in accounts:
        assert len(account.usage_by_day_ms) == 7
        assert account.devices[0].today_time_used == int(account.user_id) * 60000
        dummy = SimpleNamespace(_merge_blocked_platforms=lambda item: [], _merge_extra_time=lambda item: {})
        _, data = C.FamilySafetyDataUpdateCoordinator._transform_account_data(dummy, account)
        sensor = SimpleNamespace(_get_account_data=lambda: data, coordinator=SimpleNamespace(update_interval=None))
        attributes = S.FamilySafetyScreenTimeSensor.extra_state_attributes.fget(sensor)
        assert attributes["devices_by_profile"][0]["ms"] == int(account.user_id) * 60000
        assert len(attributes["usage_by_day_ms"]) == 7
        assert S.FamilySafetyScreenTimeSensor.native_value.fget(sensor) == int(account.user_id)
    print("OK: HA imports, sensor-only platform, three profiles on one device, admin excluded, history and units")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", type=Path)
    asyncio.run(exercise(parser.parse_args().stage.resolve()))
