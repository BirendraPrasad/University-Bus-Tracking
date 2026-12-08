import pytest
from datetime import datetime, timedelta, timezone

import backend.app.routers.driver as driver


class FakeCursor:
    def __init__(self, scenario):
        self.scenario = scenario
        self.one = None
        self.all = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def execute(self, query, params=None):
        q = " ".join(query.split()).lower()
        self.one = None
        self.all = []

        if q.startswith("select bus_id, bus_number"):
            self.one = (1, "TEST-BUS", 1, 10)

        elif q.startswith("select is_active"):
            self.one = (True,)

        elif "select is_inside" in q:
            self.one = None if self.scenario == "start" else (False,)

        elif "select candidate_inside" in q:
            if self.scenario == "start":
                self.one = (None, None, None, 0, None)
            else:
                now = datetime.now(timezone.utc)
                self.one = (
                    True,
                    now - timedelta(seconds=22),
                    now - timedelta(seconds=5),
                    4,
                    now - timedelta(seconds=1),
                )

        elif "select trip_id, route_id, source" in q:
            if self.scenario == "start":
                self.all = []
            else:
                self.all = [(501, 1, "SIMULATED")]

        elif "status = 'scheduled'" in q:
            self.one = None

        elif q.startswith("insert into trips"):
            self.one = (501,)

        elif q.startswith("update trips") and "returning trip_id" in q:
            self.one = (501,)

        elif q.startswith("select trip_id from trips"):
            self.one = (501,)

    def fetchone(self):
        return self.one

    def fetchall(self):
        return self.all


class FakeConnection:
    def __init__(self, scenario):
        self.fake_cursor = FakeCursor(scenario)

    def cursor(self):
        return self.fake_cursor

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


def setup_fake_db(monkeypatch, scenario):
    connection = FakeConnection(scenario)
    monkeypatch.setattr(driver, "get_connection", lambda: connection)
    monkeypatch.setattr(driver, "producer", None)


def test_simulated_gps_starts_trip(monkeypatch):
    setup_fake_db(monkeypatch, "start")

    loc = driver.LocationIn(
        latitude=driver.CAMPUS_LAT + 0.02,
        longitude=driver.CAMPUS_LNG,
        recorded_at=datetime.now(timezone.utc),
    )

    result = driver._process_geofence_location(1, loc, "SIMULATED")

    assert result["trip_action"] == "TRIP_STARTED"
    assert result["trip_id"] == 501
    assert result["source"] == "SIMULATED"


def test_simulated_gps_completes_trip(monkeypatch):
    setup_fake_db(monkeypatch, "complete")

    loc = driver.LocationIn(
        latitude=driver.CAMPUS_LAT,
        longitude=driver.CAMPUS_LNG,
        recorded_at=datetime.now(timezone.utc),
    )

    result = driver._process_geofence_location(1, loc, "SIMULATED")

    assert result["trip_action"] == "TRIP_COMPLETED"
    assert result["trip_id"] == 501
    assert result["geofence_confirmed"] is True


def test_duplicate_gps_timestamp_rejected(monkeypatch):
    connection = FakeConnection("complete")
    recorded_at = datetime.now(timezone.utc)
    original_execute = connection.fake_cursor.execute

    def patched_execute(query, params=None):
        original_execute(query, params)
        if "select candidate_inside" in " ".join(query.split()).lower():
            connection.fake_cursor.one = (
                True, recorded_at, recorded_at, 4, recorded_at
            )

    connection.fake_cursor.execute = patched_execute
    monkeypatch.setattr(driver, "get_connection", lambda: connection)

    loc = driver.LocationIn(
        latitude=driver.CAMPUS_LAT,
        longitude=driver.CAMPUS_LNG,
        recorded_at=recorded_at,
    )

    with pytest.raises(driver.HTTPException) as exc:
        driver._process_geofence_location(1, loc, "SIMULATED")

    assert exc.value.status_code == 409


def test_out_of_order_gps_timestamp_rejected(monkeypatch):
    connection = FakeConnection("complete")
    recorded_at = datetime.now(timezone.utc)
    original_execute = connection.fake_cursor.execute

    def patched_execute(query, params=None):
        original_execute(query, params)
        if "select candidate_inside" in " ".join(query.split()).lower():
            connection.fake_cursor.one = (
                True, recorded_at, recorded_at, 4,
                recorded_at + timedelta(seconds=5)
            )

    connection.fake_cursor.execute = patched_execute
    monkeypatch.setattr(driver, "get_connection", lambda: connection)

    loc = driver.LocationIn(
        latitude=driver.CAMPUS_LAT,
        longitude=driver.CAMPUS_LNG,
        recorded_at=recorded_at,
    )

    with pytest.raises(driver.HTTPException) as exc:
        driver._process_geofence_location(1, loc, "SIMULATED")

    assert exc.value.status_code == 409


def test_insufficient_gps_readings_do_not_complete_trip(monkeypatch):
    connection = FakeConnection("complete")
    original_execute = connection.fake_cursor.execute

    def patched_execute(query, params=None):
        original_execute(query, params)
        if "select candidate_inside" in " ".join(query.split()).lower():
            now = datetime.now(timezone.utc)
            connection.fake_cursor.one = (
                True,
                now - timedelta(seconds=10),
                now - timedelta(seconds=5),
                3,
                now - timedelta(seconds=1),
            )

    connection.fake_cursor.execute = patched_execute
    monkeypatch.setattr(driver, "get_connection", lambda: connection)
    monkeypatch.setattr(driver, "producer", None)

    loc = driver.LocationIn(
        latitude=driver.CAMPUS_LAT,
        longitude=driver.CAMPUS_LNG,
        recorded_at=datetime.now(timezone.utc),
    )

    result = driver._process_geofence_location(1, loc, "SIMULATED")

    assert result["trip_action"] == "NONE"
    assert result["geofence_confirmed"] is False


def test_other_source_active_trip_is_rejected(monkeypatch):
    connection = FakeConnection("start")
    original_execute = connection.fake_cursor.execute

    def patched_execute(query, params=None):
        original_execute(query, params)
        if "select trip_id, route_id, source" in " ".join(query.split()).lower():
            connection.fake_cursor.all = [(501, 1, "REAL")]

    connection.fake_cursor.execute = patched_execute
    monkeypatch.setattr(driver, "get_connection", lambda: connection)

    loc = driver.LocationIn(
        latitude=driver.CAMPUS_LAT + 0.02,
        longitude=driver.CAMPUS_LNG,
        recorded_at=datetime.now(timezone.utc),
    )

    with pytest.raises(driver.HTTPException) as exc:
        driver._process_geofence_location(1, loc, "SIMULATED")

    assert exc.value.status_code == 409
