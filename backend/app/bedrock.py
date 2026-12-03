"""Choose one native SDK authentication scheme per runtime."""
import os

import boto3
from botocore.config import Config
from botocore.exceptions import (
    ClientError, EndpointConnectionError, InvalidRegionError, NoCredentialsError,
    UnknownRegionError,
)


def runtime():
    region = os.getenv("BEDROCK_REGION") or os.getenv("AWS_REGION") or "us-west-2"
    session = boto3.Session(region_name=region)
    # Botocore lists Bedrock's shared endpoints under its control-plane name.
    try:
        partition = session.get_partition_for_region(region)
    except UnknownRegionError:
        raise InvalidRegionError(region_name=region) from None
    if region not in session.get_available_regions("bedrock", partition_name=partition):
        raise InvalidRegionError(region_name=region)
    bearer = bool(os.getenv("AWS_BEARER_TOKEN_BEDROCK")) and not os.getenv("AWS_LAMBDA_FUNCTION_NAME")
    config = Config(
        signature_version="bearer" if bearer else "v4",
        auth_scheme_preference="httpBearerAuth" if bearer else "sigv4",
        connect_timeout=2, read_timeout=8, retries={"total_max_attempts": 1},
    )
    return session.client("bedrock-runtime", config=config)


def diagnosis(exc):
    if isinstance(exc, InvalidRegionError):
        return "Invalid or unsupported Bedrock region. Check BEDROCK_REGION or AWS_REGION."
    if isinstance(exc, NoCredentialsError):
        return "Bedrock credentials are missing. Set the local bearer token or configure AWS IAM credentials."
    if isinstance(exc, EndpointConnectionError):
        return "Bedrock regional endpoint is unreachable. Check the region and connection."
    if isinstance(exc, ClientError):
        error = exc.response.get("Error", {})
        code = error.get("Code", "")
        message = error.get("Message", "").lower()
        if "expir" in message or "Expired" in code:
            return "Bedrock credentials expired. Renew the local token or AWS session."
        if "invalid api key" in message or code in {"InvalidBearerTokenException", "UnrecognizedClientException", "InvalidClientTokenId", "InvalidSignatureException"}:
            return "Bedrock rejected the credentials. Verify the token in its issuing region and replace it if expired or revoked."
        if "region" in message and ("invalid" in message or "not supported" in message):
            return "The token or model is unavailable in the configured region."
        if code in {"AccessDeniedException", "UnauthorizedException"}:
            return "Bedrock denied access. Check bedrock:InvokeModel permissions for the model and inference profile."
        if code in {"ResourceNotFoundException", "ValidationException"}:
            return "Bedrock rejected the model, region or Converse tool configuration."
        if code == "ThrottlingException":
            return "Bedrock rate limit reached."
    return "Bedrock could not complete the tool call."
