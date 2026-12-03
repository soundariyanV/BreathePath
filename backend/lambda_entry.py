"""Fetch the server-only Google key for the existing FastAPI/Mangum handler."""
import os
import time
import boto3
from botocore.config import Config

_secret_client = None
_refresh_after = 0.0


def handler(event, context):
    global _secret_client, _refresh_after
    if time.monotonic() >= _refresh_after:
        try:
            if _secret_client is None:
                _secret_client = boto3.client(
                    "secretsmanager", config=Config(connect_timeout=2, read_timeout=3, retries={"total_max_attempts": 1})
                )
            value = _secret_client.get_secret_value(SecretId=os.environ["GOOGLE_SECRET_ARN"])["SecretString"]
            if not value.strip():
                raise ValueError("Empty secret")
            os.environ["GOOGLE_MAPS_SERVER_KEY"] = value.strip()
            _refresh_after = time.monotonic() + 300
        except Exception:
            return {
                "statusCode": 503,
                "headers": {"content-type": "application/json", "cache-control": "no-store"},
                "body": '{"detail":"Backend service configuration is unavailable."}',
            }
    from app.main import handler as asgi_handler
    return asgi_handler(event, context)
