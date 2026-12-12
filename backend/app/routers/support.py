from fastapi import APIRouter, Depends, HTTPException, Body, Request
from backend.app.dependencies import get_current_user, require_admin
from backend.app.database.connection import get_connection
from backend.app.services.security_audit import log_audit_event

router = APIRouter(prefix="/support", tags=["Transport Support"])

CATEGORIES = {
    "Bus & Route Issue", "Live Tracking Issue", "Driver & Trip Issue",
    "Timetable Issue", "Account & Login Issue", "Other Transport Support"
}
STATUSES = {"Pending", "In Progress", "Resolved"}

def ensure_table(cur):
    cur.execute("""
        CREATE TABLE IF NOT EXISTS support_requests (
            request_id BIGSERIAL PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(user_id),
            category VARCHAR(100) NOT NULL,
            subject VARCHAR(200) NOT NULL,
            description TEXT NOT NULL,
            status VARCHAR(30) NOT NULL DEFAULT 'Pending',
            admin_response TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    """)

def serialize(row):
    return {
        "request_id": row[0], "student_name": row[1], "student_email": row[2],
        "category": row[3], "subject": row[4], "description": row[5],
        "status": row[6], "admin_response": row[7],
        "created_at": row[8].isoformat() if row[8] else None,
        "updated_at": row[9].isoformat() if row[9] else None,
        "display_number": row[10]
    }

@router.post("/requests")
def create_request(request: Request, data: dict = Body(...), user=Depends(get_current_user)):
    category = str(data.get("category", "")).strip()
    subject = str(data.get("subject", "")).strip()
    description = str(data.get("description", "")).strip()
    if category not in CATEGORIES or not subject or not description:
        raise HTTPException(422, "Select a category and enter subject and description")
    if len(subject) > 200 or len(description) > 5000:
        raise HTTPException(422, "Subject or description is too long")
    conn = get_connection()
    try:
        with conn.cursor() as cur:
            ensure_table(cur)
            cur.execute("""
                INSERT INTO support_requests(user_id, category, subject, description)
                VALUES (%s,%s,%s,%s) RETURNING request_id
            """, (user["user_id"], category, subject, description))
            request_id = cur.fetchone()[0]

            cur.execute("SELECT name, email, role FROM users WHERE user_id=%s", (user["user_id"],))
            actor = cur.fetchone()

            log_audit_event(
                cur,
                event_type="SUPPORT_REQUEST_CREATED",
                description=f"Support request #{request_id} submitted: {subject}",
                user_id=user["user_id"],
                user_name=actor[0],
                user_email=actor[1],
                user_role=actor[2],
                ip_address=request.client.host if request.client else None,
                user_agent=request.headers.get("user-agent"),
                details={"request_id": request_id, "category": category}
            )

            cur.execute("""
                INSERT INTO notifications (user_id, title, message, notification_type)
                SELECT user_id, %s, %s, %s FROM users WHERE role='ADMIN'
            """, (
                "New Support Request",
                f"{actor[0]} submitted support request #{request_id}: {subject}",
                "SUPPORT_REQUEST"
            ))
            cur.execute("""
                SELECT display_number
                FROM (
                    SELECT request_id,
                           ROW_NUMBER() OVER (
                               PARTITION BY user_id
                               ORDER BY created_at ASC, request_id ASC
                           ) AS display_number
                    FROM support_requests
                    WHERE user_id=%s
                ) numbered
                WHERE request_id=%s
            """, (user["user_id"], request_id))
            display_number = cur.fetchone()[0]
        conn.commit()
        return {
            "message": "Support request submitted",
            "request_id": request_id,
            "display_number": display_number
        }
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

@router.get("/requests")
def my_requests(user=Depends(get_current_user)):
    conn = get_connection()
    try:
        with conn.cursor() as cur:
            ensure_table(cur)
            cur.execute("""
                SELECT r.request_id,u.name,u.email,r.category,r.subject,r.description,
                       r.status,r.admin_response,r.created_at,r.updated_at,
                       ROW_NUMBER() OVER (PARTITION BY r.user_id ORDER BY r.created_at ASC, r.request_id ASC)
                FROM support_requests r JOIN users u ON u.user_id=r.user_id
                WHERE r.user_id=%s ORDER BY r.created_at DESC
            """, (user["user_id"],))
            rows = cur.fetchall()
        conn.commit()
        return {"requests": [serialize(r) for r in rows]}
    finally:
        conn.close()

@router.get("/admin/requests")
def all_requests(user=Depends(require_admin)):
    conn = get_connection()
    try:
        with conn.cursor() as cur:
            ensure_table(cur)
            cur.execute("""
                SELECT r.request_id,u.name,u.email,r.category,r.subject,r.description,
                       r.status,r.admin_response,r.created_at,r.updated_at,
                       ROW_NUMBER() OVER (PARTITION BY r.user_id ORDER BY r.created_at ASC, r.request_id ASC)
                FROM support_requests r JOIN users u ON u.user_id=r.user_id
                ORDER BY r.created_at DESC
            """)
            rows = cur.fetchall()
        conn.commit()
        return {"requests": [serialize(r) for r in rows]}
    finally:
        conn.close()

@router.patch("/admin/requests/{request_id}")
def update_request(request: Request, request_id: int, data: dict = Body(...), user=Depends(require_admin)):
    status = data.get("status")
    response = str(data.get("admin_response", "")).strip()
    if status not in STATUSES:
        raise HTTPException(422, "Invalid status")
    conn = get_connection()
    try:
        with conn.cursor() as cur:
            ensure_table(cur)
            cur.execute("""
                UPDATE support_requests SET status=%s, admin_response=%s,
                updated_at=CURRENT_TIMESTAMP WHERE request_id=%s
                RETURNING request_id, user_id
            """, (status, response or None, request_id))
            updated = cur.fetchone()
            if not updated:
                raise HTTPException(404, "Support request not found")

            target_user_id = updated[1]

            log_audit_event(
                cur,
                event_type="SUPPORT_STATUS_UPDATED",
                description=f"Support request #{request_id} status changed to {status}.",
                user_id=user["user_id"],
                user_role=user["role"],
                ip_address=request.client.host if request.client else None,
                user_agent=request.headers.get("user-agent"),
                details={"request_id": request_id, "target_user_id": target_user_id, "new_status": status}
            )

            cur.execute("""
                INSERT INTO notifications (user_id, title, message, notification_type)
                VALUES (%s, %s, %s, %s)
            """, (
                target_user_id,
                "Support Request Updated",
                f"Your support request #{request_id} is now {status}.",
                "SUPPORT_STATUS"
            ))
        conn.commit()
        return {"message": "Support request updated"}
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
