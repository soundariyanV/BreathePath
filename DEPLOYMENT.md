# Amplify preview deployment

BreathePath serves the Vite production bundle with AWS Amplify Gen 3 Hosting. A regional API Gateway HTTP API invokes the existing Python 3.13 FastAPI application through Mangum. AWS SAM packages it as an ARM64 Lambda function. The Gen 3 managed database and sign-in services are unnecessary for local player progress.

## Prerequisites

Use AWS CLI v2 with `aws amplifygen3`, SAM CLI, Python with pip, Node and npm. The deployment scripts use boto3 and python-dotenv from the project environment. For profiles established with `aws login`, install `botocore[crt]` in that local environment. The Linux Lambda dependencies build on macOS or Linux without Docker.

Set `AWS_PROFILE` to the authorized deployment profile and `AWS_REGION` to the intended account region. The existing app was created in `us-west-2`. Check identity and account inventory before creating resources.

```sh
export AWS_PROFILE=breathepath AWS_REGION=us-west-2
aws sts get-caller-identity
aws amplifygen3 app list
aws amplifygen3 app get --app breathepath
```

If a fresh account has no BreathePath app, run `aws amplifygen3 create --name breathepath` from the frontend directory. The existing app only needs an upload. The official Amplify skill is available through `aws agent-toolkit add-skill --skill-name aws-amplify --agent codex`.

## Deploy or update

Populate the root and frontend environment files as described in the README. Only the Google browser key and HTTPS API base URL enter the Vite bundle. Restrict the browser key to Maps JavaScript API and the deployed preview's exact HTTPS referrer. The backend Google key requires Geocoding, Routes and Air Quality APIs.

From the project root, run:

```sh
sam validate --lint
.venv/bin/python scripts/deploy_backend.py
.venv/bin/python scripts/deploy_frontend.py
```

The backend deploy reuses the named CloudFormation stack and Google secret. On its first run, it initializes the secret from the local server key. On each cold start and every five minutes, Lambda reads the key from Secrets Manager. Rotate it using the Secrets Manager console. The Lambda role can read only that secret, write to its log group and invoke the chosen Bedrock model. Preview uses the Amazon Nova 2 Lite US inference profile by default. Set `BEDROCK_DEPLOY_MODEL_ID` to override it with a different tool-capable model or inference profile available in the chosen region. For a cross-region inference profile the deploy resolves the exact model ARNs for its destination regions. The Lambda role supplies all Bedrock authentication. The local developer bearer token is excluded from packaging and deployment.

SAM creates a regional packaging bucket if the account has no SAM-managed bucket. The stack creates one API, one Lambda, an execution role and a log group with 14-day retention. Stage-level route throttles supplement application-level per-client limits. The HTTP API request budget is 30 seconds. The planner has a shorter overall budget and can return a labeled deterministic result when the agent runs out of time. Request bodies and provider credentials are excluded from access logs.

If the default connection to Open-Meteo fails, the preview retries using a public IPv4 answer from Google Public DNS. The DNS lookup sends only the provider hostname. The retry still verifies the Open-Meteo TLS certificate.

The frontend script builds with the stack's API endpoint, checks the bundle for backend credentials, and performs `aws amplifygen3 deploy --app breathepath --env preview --prebuilt dist` from the frontend directory. It adds the issued HTTPS preview origin to the API's CORS allowlist and verifies the page, health endpoint, and authorization for the browser's plan preflight. Initial provisioning uses an unresolvable placeholder origin until AWS assigns the preview URL. Subsequent deploys preserve the configured origins. To replace the configured origins, pass one `--origin https://...` argument per desired origin to the backend script.

The app configuration in `frontend/amplify.jsonc` also supports Gen 3 source builds. The root `amplify.yml` provides the equivalent build instructions for Git-connected Amplify Hosting. The deployment uses preview. Production promotion and access control are separate operations.

## Check a deployment

```sh
aws amplifygen3 deployment get --app breathepath --env preview
aws amplifygen3 env get --app breathepath --env preview --query Url --output text
aws cloudformation describe-stacks --stack-name breathepath-api --query 'Stacks[0].Outputs' --output table
```

Open the reported preview and plan a trip. Confirm the selected Google route, source timestamps, execution activity and environmental coverage. A 403 or an authorization screen requires checking the preview's access controls. A Google Maps referrer error requires adding the reported Amplify host to the browser key allowlist in Google Cloud.

[Official Amplify deployment guide](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-with-ai-agents.html) · [AWS Agent Toolkit setup](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/quick-start.html) · [Bedrock inference profile permissions](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html)
