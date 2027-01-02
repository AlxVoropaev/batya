"""Build the pinned read-only fixture without loading Home Assistant or credentials."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tarfile
import tempfile
import zipfile

LOCK = json.loads(Path(__file__).with_name("sources.json").read_text())


def checked(path, kind):
    if hashlib.sha256(path.read_bytes()).hexdigest() != LOCK[kind]["sha256"]:
        raise ValueError(f"Unexpected {kind} archive")


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError("Pinned upstream source no longer matches")
    return text.replace(old, new, 1)


def splice(text, left, right, replacement):
    if text.count(left) != 1:
        raise ValueError("Pinned upstream source no longer matches")
    start = text.index(left)
    end = text.index(right, start)
    return text[:start] + replacement + text[end:]


def transform(source, output):
    def write(name, text):
        compile(text, name, "exec")
        (output / name).write_text(text)

    text = (source / "const.py").read_text()
    write("const.py", splice(text, 'PLATFORMS: Final = ["sensor",', "]", 'PLATFORMS: Final = ["sensor"'))

    text = (source / "__init__.py").read_text()
    write("__init__.py", splice(text, "    # The dashboard cards", "    # Reload on options change", ""))

    text = (source / "sensor.py").read_text()
    text = splice(text, "        FamilySafetyAccountInfoSensor(", "    return sensors", "    ]\n\n")
    text = replace_once(text, '"raw_microsoft_ms": account_data.get("raw_today_screentime_ms"),', '''"raw_microsoft_ms": account_data.get("raw_today_screentime_ms"),
            "usage_by_day_ms": account_data["usage_by_day_ms"],
            "devices_by_profile": account_data["devices_by_profile"],''')
    text = replace_once(text, 'return account_data.get("today_screentime_usage", 0) if account_data else None', 'return account_data.get("today_screentime_usage") if account_data and account_data["raw_today_screentime_ms"] is not None else None')
    write("sensor.py", text)

    text = (source / "coordinator.py").read_text()
    text = replace_once(text, "experimental=True,", "experimental=False,")
    text = splice(text, "        if not self.web_api:\n            return result\n        # These endpoints", "        return result\n\n    async def", "")
    text = replace_once(text, '"raw_today_screentime_ms": raw_ms,', '''"raw_today_screentime_ms": account.today_screentime_usage,
            "usage_by_day_ms": getattr(account, "usage_by_day_ms", {}),
            "devices_by_profile": [
                {"name": d.device_name, "os": d.os_name, "ms": d.today_time_used}
                for d in (account.devices or [])
            ],''')
    write("coordinator.py", text)

    text = (source / "_pyfamilysafety_compat.py").read_text()
    text = replace_once(text, '    """Retry one mobile API 401 after forcing a fresh access token."""', '''    """Read the roster, devices and device screen time only."""
    if body is not None or endpoint not in ("get_accounts", "get_user_devices", "get_user_device_screentime_usage"):
        raise PermissionError("Not part of read-only report")''')
    text = splice(text, '        await asyncio.gather(\n            _guarded(self, "devices"', "        if self.devices is None:", '        await _guarded(self, "devices", self._get_devices())\n')
    text = splice(text, "        device_usage, application_usage = await asyncio.gather(", "        if not default:", '''        device_usage = await self._api.send_request(
            endpoint="get_user_device_screentime_usage", headers=headers,
            USER_ID=self.user_id, BEGIN_TIME=begin, END_TIME=end, DEVICE_COUNT=device_count)
        application_usage = {"json": {"appActivity": []}}
''')
    text = replace_once(text, '        self.today_screentime_usage = aggregates["totalScreenTime"]', '''        from datetime import timedelta
        self.today_screentime_usage = aggregates.get("totalScreenTime")
        days = getattr(self, "usage_by_day_ms", {})
        days[start_time.date().isoformat()] = self.today_screentime_usage
        for offset in range(1, 7):
            day = start_time - timedelta(days=offset)
            key = day.date().isoformat()
            if key in days and days[key] is not None:
                continue
            try:
                await asyncio.sleep(0.35)
                report = await self.get_screentime_usage(start_time=day, end_time=end_time - timedelta(days=offset))
                days[key] = report["devices"]["deviceUsageAggregates"].get("totalScreenTime")
            except Exception:
                break
        wanted = {(start_time - timedelta(days=i)).date().isoformat() for i in range(7)}
        self.usage_by_day_ms = {key: value for key, value in days.items() if key in wanted}''')
    text = replace_once(text, '        for member in raw_response.get("members") or []:', '''        for member in raw_response.get("members") or []:
            if str(member.get("role")).casefold() in ("admin", "adult", "organizer", "parent"):
                continue''')
    write("_pyfamilysafety_compat.py", text)


def build(archive, wheel, destination):
    checked(archive, "integration")
    checked(wheel, "library")
    if destination.exists():
        raise FileExistsError("Output must be a new directory")
    with tempfile.TemporaryDirectory(prefix="klodik-family-build-") as temporary:
        work = Path(temporary)
        with tarfile.open(archive) as bundle:
            bundle.extractall(work, filter="data")
        root = work / "HAFamilySafety-2.3.4"
        source = root / "custom_components/microsoft_family_safety"
        stage = work / "stage"
        output = stage / "custom_components/microsoft_family_safety"
        shutil.copytree(source, output)
        transform(source, output)
        authentication_files = [Path("config_flow.py"), *(file.relative_to(source) for file in (source / "auth").rglob("*.py"))]
        for name in authentication_files:
            assert (source / name).read_bytes() == (output / name).read_bytes()
        with zipfile.ZipFile(wheel) as bundle:
            for name in bundle.namelist():
                if name.startswith("/") or ".." in Path(name).parts:
                    raise ValueError("Invalid library archive")
            bundle.extractall(stage / "packages")
        shutil.copyfile(root / "LICENSE", stage / "HAFamilySafety-LICENSE")
        (stage / "fixture-build.json").write_text(json.dumps(LOCK, indent=2) + "\n")
        shutil.copytree(stage, destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--wheel", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    build(args.archive, args.wheel, args.output)
    print("Read-only fixture built, stock authentication unchanged")
