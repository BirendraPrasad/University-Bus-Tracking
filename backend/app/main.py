from backend.app.routers import superset
from backend.app.routers import notifications
from backend.app.routers import support
from backend.app.routers import security_audit
from fastapi import FastAPI, HTTPException
from backend.app.database.connection import get_connection
from backend.app.routers.user import router as user_router
from backend.app.routers.bulk_import import router as bulk_import_router
from backend.app.routers.auth import router as auth_router
from backend.app.routers.student import router as student_router
from backend.app.routers.driver import router as driver_router
from backend.app.routers.faculty import router as faculty_router
from fastapi.middleware.cors import CORSMiddleware
from backend.app.routers import trips
from backend.app.routers import schedules
from fastapi.staticfiles import StaticFiles
from pathlib import Path

import asyncio
import os
import logging
from contextlib import asynccontextmanager
from backend.app.services.gps_watchdog import complete_stale_gps_trips

logger = logging.getLogger(__name__)


async def _gps_watchdog_loop():
    while True:
        try:
            completed = await asyncio.to_thread(
                complete_stale_gps_trips
            )
            if completed:
                logger.warning(
                    "GPS watchdog completed %s stale trip(s).",
                    completed
                )
        except Exception:
            logger.exception("GPS watchdog execution failed.")

        await asyncio.sleep(5)


@asynccontextmanager
async def gps_watchdog_lifespan(app: FastAPI):
    task = asyncio.create_task(
        _gps_watchdog_loop(),
        name="gps-watchdog"
    )
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass



app = FastAPI(title="University Bus Tracking API", lifespan=gps_watchdog_lifespan)

# Bus Photo Storage
UPLOAD_DIR = Path("backend/uploads/buses")
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

app.mount(
    "/uploads",
    StaticFiles(directory="backend/uploads"),
    name="uploads"
)

# CORS Configuration
frontend_origins = [
    origin.strip()
    for origin in os.getenv("FRONTEND_ORIGINS", "").split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5500",
        "http://localhost:5500",
        "http://172.21.102.212:5500",
        "http://10.11.97.212:5500",
        "https://appassets.androidplatform.net",
        *frontend_origins,
    ],
    allow_origin_regex=r"^http://(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2[0-9]|3[01])\.\d{1,3}\.\d{1,3}):5500$",
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.get("/")
def home():
    return {
        "message": "University Bus Tracking API is running"
    }


@app.get("/db-test")
def database_test():
    try:
        conn = get_connection()
        conn.close()

        return {
            "message": "Database connection successful!"
        }

    except Exception:
        logger.exception("Database health check failed")
        raise HTTPException(
            status_code=503,
            detail="Database temporarily unavailable"
        )


app.include_router(user_router)
app.include_router(auth_router)
app.include_router(student_router)
app.include_router(driver_router)
app.include_router(trips.router)
app.include_router(schedules.router)
app.include_router(faculty_router)

app.include_router(notifications.router)

app.include_router(superset.router)

app.include_router(bulk_import_router)

app.include_router(support.router)
app.include_router(security_audit.router)
