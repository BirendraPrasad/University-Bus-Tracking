import os
import secrets
import hashlib
import hmac
import json
import urllib.request
import urllib.error

from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parents[3]
load_dotenv(BASE_DIR / ".env")


def generate_email_otp() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def hash_email_otp(otp: str) -> str:
    secret = os.getenv("EMAIL_OTP_SECRET")
    if not secret:
        raise RuntimeError("EMAIL_OTP_SECRET is missing")

    return hmac.new(
        secret.encode("utf-8"),
        otp.encode("utf-8"),
        hashlib.sha256
    ).hexdigest()


def verify_email_otp_hash(otp: str, stored_hash: str) -> bool:
    return hmac.compare_digest(
        hash_email_otp(otp),
        stored_hash
    )


def send_email_otp(
    to_email: str,
    otp: str,
    purpose: str = "REGISTER"
) -> None:

    api_key = os.getenv("RESEND_API_KEY")
    sender = os.getenv("EMAIL_FROM", "onboarding@resend.dev")

    if not api_key:
        raise RuntimeError("RESEND_API_KEY is missing")

    if purpose == "RESET":
        subject = "University Bus Tracking - Password Reset OTP"
        heading = "Your password reset code is:"
        instruction = "Use this code to reset your password."
    else:
        subject = "University Bus Tracking - Email Verification"
        heading = "Your email verification code is:"
        instruction = "Use this code to verify your email address."

    body = f"""Hello,

{heading}

{otp}

This OTP is valid for 5 minutes.

{instruction}

If you did not request this code, please ignore this email.

University Bus Tracking Team
"""

    payload = {
        "from": sender,
        "to": [to_email],
        "subject": subject,
        "text": body
    }

    request = urllib.request.Request(
        "https://api.resend.com/emails",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "University-Bus-Tracking/1.0"
        },
        method="POST"
    )

    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            result = json.loads(response.read().decode("utf-8"))
            if response.status not in (200, 201) or not result.get("id"):
                raise RuntimeError("Resend did not confirm email delivery")

    except urllib.error.HTTPError as error:
        details = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(
            f"Resend API error ({error.code}): {details}"
        ) from error
    except urllib.error.URLError as error:
        raise RuntimeError(
            f"Could not connect to Resend: {error.reason}"
        ) from error
