"""Package and update the preview Lambda/API Gateway stack using AWS SAM."""
import argparse
import os
from pathlib import Path
import subprocess
from urllib.parse import urlparse

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
STACK = "breathepath-api"
SECRET = "breathepath/preview/google-maps-server"


def current_stack(cf):
    try:
        return cf.describe_stacks(StackName=STACK)["Stacks"][0]
    except ClientError as exc:
        err = exc.response["Error"]
        if err["Code"] == "ValidationError" and "does not exist" in err["Message"]:
            return None
        raise


def google_secret(sm, key):
    try:
        return sm.describe_secret(SecretId=SECRET)["ARN"]
    except sm.exceptions.ResourceNotFoundException:
        if not key:
            raise SystemExit("Set GOOGLE_MAPS_SERVER_KEY in the root .env before the initial deployment.")
        try:
            return sm.create_secret(
                Name=SECRET, SecretString=key.strip(),
                Description="Server-only Google Maps Platform key for BreathePath preview",
                Tags=[{"Key": "Application", "Value": "BreathePath"}],
            )["ARN"]
        except sm.exceptions.ResourceExistsException:
            return sm.describe_secret(SecretId=SECRET)["ARN"]


def model_resources(bedrock, model):
    try:
        profile = bedrock.get_inference_profile(inferenceProfileIdentifier=model)
        return [profile["inferenceProfileArn"], *[entry["modelArn"] for entry in profile["models"]]]
    except ClientError as exc:
        if exc.response["Error"]["Code"] not in ("ValidationException", "ResourceNotFoundException"):
            raise
    return [bedrock.get_foundation_model(modelIdentifier=model)["modelDetails"]["modelArn"]]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", action="append", help="Exact allowed Amplify HTTPS origin. Repeat for multiple URLs.")
    args = parser.parse_args()
    cfg = {**dotenv_values(ROOT/".env"), **os.environ}
    region = cfg.get("AWS_REGION", "us-west-2")
    session = boto3.Session(region_name=region)
    connection = Config(connect_timeout=5, read_timeout=15, retries={"mode": "standard", "total_max_attempts": 4})
    cf = session.client("cloudformation", config=connection)
    stack = current_stack(cf)
    origins = args.origin or [next((p["ParameterValue"] for p in (stack or {}).get("Parameters", []) if p["ParameterKey"]=="AllowedOrigins"), "https://unconfigured.invalid")]
    if args.origin:
        for origin in origins:
            u = urlparse(origin)
            if u.scheme != "https" or not u.hostname or u.username or u.password or u.path not in ("", "/") or u.query or u.fragment or "*" in origin:
                raise SystemExit("Use an exact HTTPS origin.")
    secret_arn = google_secret(session.client("secretsmanager", config=connection), cfg.get("GOOGLE_MAPS_SERVER_KEY"))
    model = cfg.get("BEDROCK_DEPLOY_MODEL_ID") or "us.amazon.nova-2-lite-v1:0"
    arns = model_resources(session.client("bedrock", config=connection), model)
    env = {**os.environ, "AWS_REGION": region, "AWS_DEFAULT_REGION": region, "SAM_CLI_TELEMETRY": "0"}
    # The build copies package source explicitly. Only the secret's ARN enters the stack.
    subprocess.run(["sam", "build"], cwd=ROOT, env=env, check=True)
    subprocess.run([
        "sam", "deploy", "--stack-name", STACK, "--region", region, "--capabilities", "CAPABILITY_IAM",
        "--resolve-s3", "--no-confirm-changeset", "--no-fail-on-empty-changeset", "--parameter-overrides",
        "GoogleSecretArn="+secret_arn, "BedrockModelId="+model, "BedrockResourceArns="+",".join(arns),
        "AllowedOrigins="+",".join(o.rstrip("/") for o in origins),
    ], cwd=ROOT, env=env, check=True)
    output = next(o["OutputValue"] for o in current_stack(cf)["Outputs"] if o["OutputKey"]=="ApiUrl")
    print("Deployed API:", output)


if __name__=="__main__":
    main()
