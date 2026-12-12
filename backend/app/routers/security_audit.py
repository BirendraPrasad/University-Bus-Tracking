from datetime import date
from fastapi import APIRouter, Depends, HTTPException, Query, Request

from backend.app.dependencies import require_admin
from backend.app.database.connection import get_connection
from backend.app.services.security_audit import ensure_audit_table

router = APIRouter(
    prefix="/security-audit",
    tags=["Security Audit"]
)


@router.get("/summary")
def audit_summary(current_user: dict = Depends(require_admin)):
    conn = get_connection()

    try:
        with conn.cursor() as cursor:
            ensure_audit_table(cursor)

            cursor.execute("SELECT COUNT(*) FROM users")
            total_users = cursor.fetchone()[0]

            cursor.execute("""
                SELECT COUNT(*) FROM users
                WHERE created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
            """)
            new_registrations = cursor.fetchone()[0]

            cursor.execute("SELECT COUNT(*) FROM security_audit_logs")
            total_activities = cursor.fetchone()[0]

            cursor.execute("""
                SELECT COUNT(*) FROM security_audit_logs
                WHERE event_type IN (
                    'LOGIN_FAILED',
                    'SUSPICIOUS_ACTIVITY',
                    'ACCOUNT_LOCKED'
                )
                AND created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
            """)
            security_alerts = cursor.fetchone()[0]

            conn.commit()

            return {
                "total_users": total_users,
                "new_registrations_24h": new_registrations,
                "total_activities": total_activities,
                "security_alerts_30d": security_alerts
            }
    finally:
        conn.close()


@router.get("/logs")
def get_audit_logs(
    role: str | None = None,
    event_type: str | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    search: str | None = None,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    current_user: dict = Depends(require_admin)
):
    conn = get_connection()

    try:
        with conn.cursor() as cursor:
            ensure_audit_table(cursor)

            conditions = []
            params = []

            if role:
                conditions.append("user_role = %s")
                params.append(role.upper())

            if event_type:
                conditions.append("event_type = %s")
                params.append(event_type.upper())

            if from_date:
                conditions.append("created_at >= %s")
                params.append(from_date)

            if to_date:
                conditions.append("created_at < %s + INTERVAL '1 day'")
                params.append(to_date)

            if search:
                conditions.append("""
                    (
                        user_name ILIKE %s OR
                        user_email ILIKE %s OR
                        description ILIKE %s OR
                        ip_address ILIKE %s
                    )
                """)
                term = f"%{search}%"
                params.extend([term, term, term, term])

            where_clause = (
                "WHERE " + " AND ".join(conditions)
                if conditions else ""
            )

            cursor.execute(f"""
                SELECT
                    audit_id, user_id, user_name, user_email,
                    user_role, event_type, description,
                    ip_address, user_agent, details, created_at
                FROM security_audit_logs
                {where_clause}
                ORDER BY created_at DESC
                LIMIT %s OFFSET %s
            """, params + [limit, offset])

            rows = cursor.fetchall()
            conn.commit()

            return [
                {
                    "audit_id": row[0],
                    "user_id": row[1],
                    "user_name": row[2],
                    "user_email": row[3],
                    "user_role": row[4],
                    "event_type": row[5],
                    "description": row[6],
                    "ip_address": row[7],
                    "user_agent": row[8],
                    "details": row[9],
                    "created_at": row[10].isoformat() if row[10] else None
                }
                for row in rows
            ]
    finally:
        conn.close()


@router.get("/users/{user_id}")
def get_audited_user(
    user_id: int,
    current_user: dict = Depends(require_admin)
):
    conn = get_connection()

    try:
        with conn.cursor() as cursor:
            ensure_audit_table(cursor)

            cursor.execute("""
                SELECT
                    u.user_id, u.name, u.email, u.role,
                    u.created_at, u.is_active,
                    s.enrollment_no, s.department, s.semester,
                    f.employee_id, f.department,
                    COALESCE(d.phone, drr.phone) AS phone,
                    d.license_number
                FROM users u
                LEFT JOIN students s ON s.user_id = u.user_id
                LEFT JOIN faculty f ON f.user_id = u.user_id
                LEFT JOIN drivers d ON d.user_id = u.user_id
                LEFT JOIN LATERAL (
                    SELECT phone
                    FROM driver_registration_requests
                    WHERE user_id = u.user_id
                    ORDER BY created_at DESC
                    LIMIT 1
                ) drr ON TRUE
                WHERE u.user_id = %s
            """, (user_id,))

            user = cursor.fetchone()

            if not user:
                raise HTTPException(status_code=404, detail="User not found")

            cursor.execute("""
                SELECT COUNT(*)
                FROM support_requests
                WHERE user_id = %s
            """, (user_id,))
            support_count = cursor.fetchone()[0]

            cursor.execute("""
                SELECT event_type, description, ip_address, created_at
                FROM security_audit_logs
                WHERE user_id = %s
                ORDER BY created_at DESC
                LIMIT 100
            """, (user_id,))
            events = cursor.fetchall()

            cursor.execute("""
                SELECT MAX(created_at)
                FROM security_audit_logs
                WHERE user_id = %s
            """, (user_id,))
            last_activity = cursor.fetchone()[0]

            conn.commit()

            return {
                "user_id": user[0],
                "name": user[1],
                "email": user[2],
                "role": user[3],
                "registration_date": user[4].isoformat() if user[4] else None,
                "is_active": user[5],
                "enrollment_no": user[6],
                "student_department": user[7],
                "semester": user[8],
                "employee_id": user[9],
                "faculty_department": user[10],
                "phone": user[11],
                "license_number": user[12],
                "total_support_requests": support_count,
                "last_activity": last_activity.isoformat() if last_activity else None,
                "activities": [
                    {
                        "event_type": event[0],
                        "description": event[1],
                        "ip_address": event[2],
                        "created_at": event[3].isoformat() if event[3] else None
                    }
                    for event in events
                ]
            }
    finally:
        conn.close()
