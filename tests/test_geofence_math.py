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
