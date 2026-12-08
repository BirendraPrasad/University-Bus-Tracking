from backend.app.routers.driver import (
    _distance_meters,
    CAMPUS_LAT,
    CAMPUS_LNG,
    GEOFENCE_RADIUS_METERS,
)

def test_campus_center_is_inside():
    assert _distance_meters(
        CAMPUS_LAT, CAMPUS_LNG, CAMPUS_LAT, CAMPUS_LNG
    ) <= GEOFENCE_RADIUS_METERS

def test_nearby_location_is_inside():
    distance = _distance_meters(
        CAMPUS_LAT, CAMPUS_LNG, CAMPUS_LAT + 0.001, CAMPUS_LNG
    )
    assert distance <= GEOFENCE_RADIUS_METERS

def test_far_location_is_outside():
    distance = _distance_meters(
        CAMPUS_LAT, CAMPUS_LNG, CAMPUS_LAT + 0.002, CAMPUS_LNG
    )
    assert distance > GEOFENCE_RADIUS_METERS

from datetime import datetime, timedelta, timezone
import pytest
from fastapi import HTTPException
from backend.app.routers.driver import LocationIn, _process_geofence_location

def test_stale_gps_is_rejected():
    loc = LocationIn(
        latitude=13.219992,
        longitude=77.753943,
        recorded_at=datetime.now(timezone.utc) - timedelta(seconds=120)
    )
    with pytest.raises(HTTPException) as exc:
        _process_geofence_location(999, loc, "SIMULATED")
    assert exc.value.status_code == 422

def test_future_gps_is_rejected():
    loc = LocationIn(
        latitude=13.219992,
        longitude=77.753943,
        recorded_at=datetime.now(timezone.utc) + timedelta(seconds=30)
    )
    with pytest.raises(HTTPException) as exc:
        _process_geofence_location(999, loc, "SIMULATED")
    assert exc.value.status_code == 422

def test_invalid_gps_source_is_rejected():
    loc = LocationIn(
        latitude=13.219992,
        longitude=77.753943
    )
    with pytest.raises(HTTPException) as exc:
        _process_geofence_location(999, loc, "INVALID")
    assert exc.value.status_code == 400
