# Local Docker staging

Run the deployment script with PowerShell, Docker Desktop in Linux container mode, and an authenticated GitHub CLI. Run it from an isolated Git checkout for the revision being deployed.

```powershell
./scripts/deploy-staging.ps1 -RunId <successful-main-ci-run-id>
```

The script checks that the GitHub CI run succeeded for the clean checkout at the current tip of `main`. It builds the staging image locally and starts the `viewmark-staging` Compose project. PostgreSQL, Redis, and model storage use project-scoped volumes. Only the web and API ports are published, on loopback at 21300 and 21400. The script checks direct API readiness, readiness through the web proxy, and the running API's source revision.

For the initial database or a pending migration, use `-Migrate` after approving the schema change for this staging database. Without that flag, the script checks migration status before updating application containers.

To validate staging changes against a successful pull request run, use `-Preview` in the isolated checkout of the PR's head commit. Preview allows local deployment-file changes and marks the resulting output accordingly. The image then uses the PR revision for the application source, with the local staging configuration.

The preview starts the standard processing worker. Blender and Autodesk conversion need their separate worker setup. Access uses loopback HTTP and is intended for local acceptance. There is no unattended scheduler or GitHub self-hosted runner registration in this setup.
