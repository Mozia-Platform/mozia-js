# Deployment & Branch Strategy

@mozia/js uses a 3-phase development workflow with dedicated branches and CI/CD, aligned with the Mozia platform.

## Branches

| Phase | Branch | Purpose |
|-------|--------|---------|
| 1. Development | `develop` | Active development, feature work |
| 2. Pre-production | `staging` | QA, integration testing before release |
| 3. Production | `main` | Live production, npm publish |

## Flow

```
develop → staging → main
```

1. **Development**: Work on `develop`. Merge feature branches into `develop`.
2. **Pre-production**: When ready for QA, merge `develop` → `staging`.
3. **Production**: When validated, merge `staging` → `main`. Publish to npm from `main`.

## GitHub Actions

| Workflow | Triggers | Runs on |
|----------|----------|---------|
| **tests** | push, pull_request | `develop`, `staging`, `main` |
| **linter** | push, pull_request | `develop`, `staging`, `main` |

All three branches run the same CI (build + typecheck + lint). Add phase-specific workflows (e.g. npm publish) as needed.

## Setup

Branches are already created. To recreate from scratch:

```bash
# From main
git checkout -b develop
git push -u origin develop

git checkout main
git checkout -b staging
git push -u origin staging
```

## Recommended Default

Set `develop` as the default branch for new work. Protect `main` and optionally `staging` with branch protection rules requiring PR reviews and passing CI.
