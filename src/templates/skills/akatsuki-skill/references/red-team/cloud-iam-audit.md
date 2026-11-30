# Cloud IAM & Infrastructure Misconfiguration Audit Reference

Authorized red-team posture audit and defensive IAM review reference across AWS, Azure, GCP, and container storage surfaces inside isolated local sandboxes (`akatsuki-lab`, LocalStack) or read-only authorized configuration audits.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`cloud-iam-deep` and `hunt-cloud-misconfig`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## Hard Authorization & Boundary Rule
- NEVER scan external cloud accounts, S3 buckets, or endpoints without explicit written authorization.
- Verify local/cloud-misconfig proofs against **LocalStack 3.0** inside `akatsuki-lab` or perform **read-only IAM/IaC static audits** on repository Terraform/Helm/CloudFormation/JS config files.
- Never persist, echo, or commit discovered real cloud secrets; report findings with redacted key prefixes only.

## 1. Exposed Credential & Telemetry Fingerprints (SAST / Bundle Audit)
- **AWS Access Key Prefixes**: `AKIA` (long-term IAM key), `ASIA` (temporary STS key) paired with 40-char secrets in source, CI logs, mobile builds, or frontend bundles.
- **AWS CloudWatch RUM / Cognito Identity Pools**: Flag public JS telemetry snippets containing `identityPoolId` + `guestRoleArn`; verify the unauthenticated guest IAM role strictly permits `rum:PutRumEvents` on the specific AppMonitor ARN and zero S3/DynamoDB/STS/IAM actions.
- **Azure / GCP / Kubernetes Signals**: Exposed storage `AccountKey=`, Service Principal client secrets, GCP `service_account` private key JSON blobs, and unencrypted cluster ServiceAccount bearer JWTs committed or returned by endpoints.

## 2. IAM Privilege-Escalation & Trust-Policy Audit Matrix
When reviewing IAM JSON policies, Terraform HCL, CDK stacks, or authorized read-only IAM dumps (`sts get-caller-identity` baseline + attached/inline/group policies), flag dangerous action combinations (`CWE-269`, `CWE-732`):
- **Policy Self-Modification**: `iam:AttachUserPolicy`, `iam:AttachRolePolicy`, `iam:AttachGroupPolicy`, `iam:PutUserPolicy`, `iam:PutRolePolicy`, `iam:CreatePolicyVersion`, `iam:SetDefaultPolicyVersion`.
- **Credential Provisioning**: `iam:CreateAccessKey`, `iam:CreateLoginProfile`, `iam:UpdateLoginProfile` over `*` principals.
- **Service Role Passing**: `iam:PassRole` combined with `lambda:CreateFunction` + `lambda:InvokeFunction`, `ec2:RunInstances`, `ecs:RegisterTaskDefinition`, or `glue:CreateDevEndpoint`.
- **Trust Policy / Confused Deputy**: Wildcard `Principal: "*"`, missing `aws:SourceArn` / `aws:SourceAccount` / `sts:ExternalId` conditions in `AssumeRolePolicyDocument`.

## 3. Cloud Storage, Broker & Admin Panel Checks
- Audit S3 / GCS / Azure Blob / Firebase configs for anonymous read/write ACLs (`allUsers`, anonymous `s3:GetObject` / `PutObjectAcl`).
- Audit exposed management surfaces (`/swagger-ui.html`, `/api-docs`, Jenkins script console missing domain OAuth allowlists, RabbitMQ `:15672` with default credentials, unprotected IMDSv1).

## Root-Cause Remediation Controls
- Replace long-lived static `AKIA*` keys with short-lived OIDC federation / IRSA / Managed Identities.
- Scope `iam:PassRole` and Cognito guest roles to exact resource ARNs; enforce `sts:ExternalId` and `aws:SourceArn` on cross-account/service trusts.
- Block public bucket ACLs account-wide and mandate AWS IMDSv2 (`HttpTokens: required`).
