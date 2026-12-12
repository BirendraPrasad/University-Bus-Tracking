from backend.app.database.connection import get_connection


def ensure_audit_table(cursor):
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS security_audit_logs (
            audit_id BIGSERIAL PRIMARY KEY,
            user_id INTEGER NULL,
            user_name VARCHAR(255),
            user_email VARCHAR(255),
            user_role VARCHAR(50),
            event_type VARCHAR(100) NOT NULL,
            description TEXT,
            ip_address VARCHAR(45),
            user_agent TEXT,
            details JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    """)

    cursor.execute("""
        CREATE INDEX IF NOT EXISTS idx_audit_user_id
        ON security_audit_logs(user_id)
    """)

    cursor.execute("""
        CREATE INDEX IF NOT EXISTS idx_audit_event_type
        ON security_audit_logs(event_type)
    """)

    cursor.execute("""
        CREATE INDEX IF NOT EXISTS idx_audit_created_at
        ON security_audit_logs(created_at DESC)
    """)


def log_audit_event(
    cursor,
    event_type,
    description,
    user_id=None,
    user_name=None,
    user_email=None,
    user_role=None,
    ip_address=None,
    user_agent=None,
    details=None
):
    ensure_audit_table(cursor)

    cursor.execute("""
        INSERT INTO security_audit_logs (
            user_id,
            user_name,
            user_email,
            user_role,
            event_type,
            description,
            ip_address,
            user_agent,
            details
        )
        VALUES (
            %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb
        )
        RETURNING audit_id
    """, (
        user_id,
        user_name,
        user_email,
        user_role,
        event_type,
        description,
        ip_address,
        user_agent,
        __import__("json").dumps(details or {})
    ))

    return cursor.fetchone()[0]
