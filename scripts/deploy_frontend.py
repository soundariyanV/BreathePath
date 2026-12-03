"""Build and deploy the preview, allow its exact HTTPS origin, and verify CORS."""
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit
import boto3
import httpx
from botocore.config import Config
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT/"frontend"
STACK = "breathepath-api"
APP = "breathepath"


def main():
    env = {**os.environ, "CI": "true", "AWS_REGION": os.getenv("AWS_REGION", "us-west-2")}
    connection = Config(connect_timeout=5, read_timeout=15, retries={"mode": "standard", "total_max_attempts": 4})
    cf = boto3.client("cloudformation", region_name=env["AWS_REGION"], config=connection)
    stack = cf.describe_stacks(StackName=STACK)["Stacks"][0]
    api = next(o["OutputValue"] for o in stack["Outputs"] if o["OutputKey"]=="ApiUrl")
    key = os.getenv("VITE_GOOGLE_MAPS_BROWSER_KEY") or dotenv_values(FRONTEND/".env").get("VITE_GOOGLE_MAPS_BROWSER_KEY")
    if not key:
        raise SystemExit("Set VITE_GOOGLE_MAPS_BROWSER_KEY in frontend/.env.")
    key = key.strip()
    cli = ["aws", "--cli-connect-timeout", "5", "--cli-read-timeout", "20", "amplifygen3"]
    subprocess.run(cli+["app", "get", "--app", APP, "--output", "off"], cwd=FRONTEND, env=env, check=True)
    subprocess.run(["npm", "run", "build"], cwd=FRONTEND, env={**env, "VITE_API_BASE_URL":api, "VITE_GOOGLE_MAPS_BROWSER_KEY":key}, check=True)
    # Refuse to upload artifacts containing a backend-only credential.
    server = {**dotenv_values(ROOT/".env"), **os.environ}
    sensitive = [server[k].encode() for k in ("GOOGLE_MAPS_SERVER_KEY","AWS_BEARER_TOKEN_BEDROCK") if server.get(k)]
    for f in (FRONTEND/"dist").rglob("*"):
        if f.is_file() and (f.name.startswith(".env") or any(v in f.read_bytes() for v in sensitive)):
            raise SystemExit("Production bundle unexpectedly contains server configuration.")
    subprocess.run(cli+["var", "set", "VITE_API_BASE_URL", api, "--app",APP,"--env","preview"], cwd=FRONTEND, env=env, check=True, stdout=subprocess.DEVNULL)
    # A Maps JS browser key is intentionally public to the client. Pipe it to keep it off command lines.
    subprocess.run(cli+["var","set","VITE_GOOGLE_MAPS_BROWSER_KEY","--secret","--app",APP,"--env","preview"], input=key.encode(), cwd=FRONTEND, env=env, check=True, stdout=subprocess.DEVNULL)
    subprocess.run(cli+["deploy","--app",APP,"--env","preview","--prebuilt","dist"], cwd=FRONTEND, env=env, check=True)
    data = json.loads(subprocess.check_output(cli+["env","get","--app",APP,"--env","preview","--output","json"], cwd=FRONTEND, env=env))
    url = data["Url"]
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise SystemExit("The preview URL is pending. Read the latest Amplify deployment status.")
    origin = f"{parsed.scheme}://{parsed.netloc}"
    params = stack["Parameters"]
    current = next(p["ParameterValue"] for p in params if p["ParameterKey"]=="AllowedOrigins")
    origins = [value for value in current.split(",") if value != "https://unconfigured.invalid"]
    if origin not in origins:
        origins.append(origin)
        cf.update_stack(StackName=STACK,UsePreviousTemplate=True,Capabilities=["CAPABILITY_IAM","CAPABILITY_AUTO_EXPAND"],
            Parameters=[{"ParameterKey":p["ParameterKey"],"ParameterValue":",".join(origins)} if p["ParameterKey"]=="AllowedOrigins"
                        else {"ParameterKey":p["ParameterKey"],"UsePreviousValue":True} for p in params])
        cf.get_waiter("stack_update_complete").wait(StackName=STACK,WaiterConfig={"Delay":3,"MaxAttempts":120})
    with httpx.Client(timeout=15, follow_redirects=False) as http:
        res=http.get(api+"/health",headers={"Origin":origin})
        res.raise_for_status()
        if not res.json()["routing_configured"] or res.headers.get("access-control-allow-origin")!=origin:
            raise SystemExit("Backend configuration or the preview CORS check failed.")
        pre=http.options(api+"/api/plan",headers={"Origin":origin,"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"content-type"})
        pre.raise_for_status()
        methods = {value.strip() for value in pre.headers.get("access-control-allow-methods", "").split(",")}
        headers = {value.strip() for value in pre.headers.get("access-control-allow-headers", "").lower().split(",")}
        if pre.headers.get("access-control-allow-origin") != origin or "POST" not in methods or "content-type" not in headers:
            raise SystemExit("The plan preflight did not authorize the preview origin, method and headers.")
        page=http.get(origin)
        if page.status_code!=200 or 'id="root"' not in page.text:
            raise SystemExit(f"Preview access requires verification in an authorized browser (HTTP {page.status_code}).")
    print("Verified Amplify preview:",origin)
    print("Verified connected API:",api)


if __name__=="__main__":
    main()
