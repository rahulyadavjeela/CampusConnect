# CampusConnect Read-Only Platform Audit

- **Audit Date:** 2026-12-09 00:37 IST (2026-12-08 19:08 UTC)
- **Target Host:** AWS EC2 `i-038af585aafa066f0` (`13.206.209.223`, `ap-south-1`, Ubuntu 24.04.5 LTS, `t3.micro`)
- **Local Project:** `J:\projects\CampusConnect` (HEAD: `1b86273`)
- **Audit Mode:** Strictly read-only & non-destructive (no production mutations, no container restarts, no `terraform apply`/`destroy`, no secrets exposed).

---

## Executive Summary

| Component | Audit Status | Notes |
|---|---|---|
| Backend API & Authentication | **PASS (Read-Only Verified)** / **NOT VERIFIED (Mutating Flows)** | Health, JWT auth, `401`/`400`/`404` checks, and admin read endpoints passed live; mutating routes excluded by read-only scope |
| Registration & Login | **PASS (Read-Only Verified)** / **NOT VERIFIED (Registration Email Flow)** | Static UI, invalid login (`401`), valid admin login (`200`), and invalid registration (`400`) passed; mutating registration/verification excluded |
| Attendance, Notices & Events | **PASS (Read-Only Verified)** / **NOT VERIFIED (Write/Delete & Student 403)** | Admin `GET` endpoints and `400`/`401` guards passed; `POST`/`DELETE` and student RBAC `403` excluded by read-only scope |
| SQLite Persistence | **PASS** | WAL mode active, `PRAGMA integrity_check` = `ok`, host bind mount `/opt/campusconnect-data:/app/database`, 3 backups present |
| Docker & Docker Compose | **PASS (EC2)** / **WARN (Local Compose Config)** | EC2 container `Up (healthy)` on `127.0.0.1:5000`; local `docker compose config` fails without `.env.production` |
| Nginx Configuration | **PASS** | `nginx -t` OK, `active (enabled)`, bound to `:80` (`[::]:80`), proxying to `127.0.0.1:5000`, `/nagios4/` returns `404` |
| GitHub Actions CI/CD | **PASS (Deployment Verified via Runner Logs)** / **NOT VERIFIED (Live Rollback Trigger)** | Runner `Runner.Listener` online, latest run (`18:56 UTC`) `Succeeded` at `1b86273`; rollback branch not triggered |
| Ansible Playbook | **FAIL (`--check` Mode)** / **PASS (`--syntax-check`)** | `--syntax-check` passed, but `--check` failed because `command` tasks lack `check_mode: false` |
| Puppet Manifest | **PASS** | `puppet parser validate` OK and `puppet apply --noop` completed with zero drift |
| Terraform Configuration | **PASS** | Zero `resource` blocks (read-only `data` sources); `fmt`, `validate`, and `plan` succeeded |
| Nagios Monitoring | **PASS** | `nagios4 -v` (`0` warnings, `0` errors), `13/13` services `OK`, `2/2` hosts `Up`, UI bound strictly to `127.0.0.1:8081` |

---

## Component-by-Component Audit & Evidence

### 1. Backend API & Authentication (`server.js`)
- **Status:** **PASS** (read-only endpoints & guards); **NOT VERIFIED** (mutating endpoints and live SMTP email send in this pass).
- **Evidence:**
  - `node.exe --check server.js` exited `0` (`node --check server.js: OK`).
  - Live HTTP checks against `http://13.206.209.223`:
    - `GET /api/health` → `200`, `{"success":true,"project":"CampusConnect","message":"Backend and SQLite database running"}`
    - `GET /api/me`, `/api/students`, `/api/attendance`, `/api/notices`, `/api/events` (unauthenticated) → all `401`
    - `GET /api/me` with `Bearer invalid.jwt` → `401`
    - `GET /api/verify-email?token=badtoken` → `400`
    - `GET /api/does-not-exist` → `404`
    - `GET /api/me` with admin JWT → `200`
- **Issues Found:**
  1. Hardcoded fallback admin password (`"Admin@123"`) in `server.js:132-144`.
  2. No rate limiting on `/api/login`, `/api/register`, or `/api/resend-verification`.
  3. Wildcard `app.use(cors())` in `server.js:29` allows any origin.
  4. `user.name` is interpolated unescaped into HTML verification email in `server.js:123`.
  5. No `DELETE /api/events/:id` endpoint exists (only `GET` and `POST`).

### 2. Registration & Login (`server.js`, `public/index.html`, `public/script.js`)
- **Status:** **PASS** (read-only login, static UI, and validation); **NOT VERIFIED** (live registration `201`, SMTP dispatch, `/api/verify-email` `200`, unverified `403`, and verified student login `200` were not executed to preserve read-only DB state).
- **Evidence:**
  - `GET /`, `GET /style.css`, `GET /script.js` → all `200` (`Server: nginx`).
  - `POST /api/login` with invalid password → `401`.
  - `POST /api/login` with admin credentials → `200` (`role=admin`, JWT issued).
  - `POST /api/register` with invalid payload → `400`.
- **Issues Found:**
  - In `public/script.js`, `resendVerificationButton.hidden` is not reset to `true` inside `setAuthMode()` or `$("logoutButton")` click handler, so the button can remain visible if a user switches to the Register tab or signs out after an unverified-login error.

### 3. Attendance, Notices & Events (`server.js`, `public/script.js`)
- **Status:** **PASS** (admin read endpoints & input validation); **NOT VERIFIED** (`POST`/`DELETE` mutations and student-role `403` protection were not executed in this read-only pass).
- **Evidence:**
  - `GET /api/students` (admin JWT) → `200`, `count=1`
  - `GET /api/notices` (admin JWT) → `200`, `count=0`
  - `GET /api/events` (admin JWT) → `200`, `count=0`
  - `GET /api/attendance` (admin JWT, missing `student_id`) → `400`
  - `GET /api/attendance?student_id=2` (admin JWT) → `200`, `count=0`

### 4. SQLite Persistence (`/opt/campusconnect-data`, `/opt/campusconnect-backups`)
- **Status:** **PASS**
- **Evidence:**
  - Container mount: `Source=/opt/campusconnect-data -> Destination=/app/database (rw)`.
  - `sudo sqlite3 /opt/campusconnect-data/campusconnect.db "PRAGMA journal_mode; PRAGMA integrity_check;"` → `wal`, `ok`.
  - Read-only row counts: `users 2`, `attendance 0`, `notices 0`, `events 0`, `email_verification_tokens 0`.
  - Backups in `/opt/campusconnect-backups/`: `campusconnect-pre-migration-20261208-172455.db` (`28K`), `campusconnect-20261208-185110.db` (`36K`), `campusconnect-20261208-185512.db` (`36K`).
- **Issues Found:**
  1. Local git still tracks `database/campusconnect.db-shm` and `database/campusconnect.db-wal` (both show `M` in `git status -s`), and `.gitignore` does not list `*.db-shm` / `*.db-wal`.
  2. `/opt/campusconnect-backups/` has no retention/rotation policy and will accumulate backup files indefinitely.

### 5. Docker & Docker Compose (`Dockerfile`, `deployment/docker/docker-compose.yml`)
- **Status:** **PASS** (EC2 runtime & Compose validation); **WARN** (local `docker compose config` requires `.env.production`).
- **Evidence:**
  - `sudo docker ps -a`: `f7b42614f959` (`campusconnect:latest`), `Up 12 minutes (healthy)`, `127.0.0.1:5000->5000/tcp`.
  - `docker inspect`: `Status=running Health=healthy Restart={"Name":"unless-stopped"}`.
  - On EC2: `sudo docker compose -f /opt/campusconnect/deployment/docker/docker-compose.yml config --quiet` exited `0`.
  - Locally: `docker.exe compose -f deployment/docker/docker-compose.yml config --quiet` printed `env file J:\projects\CampusConnect\.env.production not found`.
- **Issues Found:**
  1. Local `docker compose` fails unless `.env.production` exists locally (or `env_file` uses `required: false` / an override variable).
  2. `Dockerfile` runs Node as `root` inside the container instead of a non-root user (`USER node`).
  3. Disk usage on EC2 is `54%` (`5.7G / 11G`); repeated CI builds/rollback tags have no automated prune policy.

### 6. Nginx Configuration (`deployment/nginx/campusconnect.conf`)
- **Status:** **PASS**
- **Evidence:**
  - `sudo nginx -t`: `syntax is ok`, `test is successful`.
  - `systemctl is-active nginx`: `active (enabled: enabled)`.
  - `ss -tlnp`: `0.0.0.0:80` and `[::]:80` owned by `nginx`; `127.0.0.1:5000` owned by `docker-proxy`.
  - Public `GET http://13.206.209.223/nagios4/` → `404` (Nagios not exposed via Nginx).
- **Issues Found:**
  - Port 80 HTTP only (no TLS/HTTPS termination on 443; expected without a custom domain/certificate).

### 7. GitHub Actions CI/CD (`.github/workflows/deploy.yml`)
- **Status:** **PASS** (pipeline execution & runner verified); **NOT VERIFIED** (automatic rollback branch not exercised on a failing build).
- **Evidence:**
  - Self-hosted runner online in WSL: `Runner.Listener run` (PID `11634`).
  - Latest worker log (`/home/rahul/actions-runner/_diag/Worker_20261208-185455-utc.log`) at `2026-12-08 18:56:14Z`: `Job result after all job steps finish: Succeeded`.
  - EC2 git HEAD (`1b86273`), container creation time (`12 minutes ago`), and DB backup (`campusconnect-20261208-185512.db`) confirm the live CI/CD run deployed `1b86273` cleanly.
  - Note: Unauthenticated `curl https://api.github.com/repos/rahulyadavjeela/CampusConnect/actions/runs` returned HTTP `403`.
- **Issues Found:**
  1. Brief ~1–2s cutover gap in `deploy.yml` between `sudo docker rm -f campusconnect` and `docker compose up -d` (after candidate `:5001` already passed health checks).
  2. No pruning of dangling/old Docker images or old SQLite backups on EC2.

### 8. Ansible Playbook (`deployment/ansible/inventory.ini`, `deployment/ansible/site.yml`)
- **Status:** **FAIL in `--check` (dry-run) mode** / **PASS in `--syntax-check`**.
- **Evidence:**
  - `ansible-playbook --syntax-check -i inventory.ini site.yml` → exited `0`.
  - `ansible-playbook --check -i inventory.ini site.yml` → `ok=9 changed=0 unreachable=0 failed=1 skipped=4`. Failed at `TASK [Assert CampusConnect container is running]` because `Check running CampusConnect container` (`ansible.builtin.command`) was skipped in `--check` mode (`container_state.stdout` empty).
- **Issues Found:**
  1. **Bug in `deployment/ansible/site.yml`:** Read-only `ansible.builtin.command` tasks (`Verify Docker daemon is responsive`, `Validate Nginx configuration before starting or reloading`, `Check running CampusConnect container`) do not set `check_mode: false`, breaking `ansible-playbook --check` dry runs.
  2. `site.yml` does not deploy or validate Nagios configs/plugins (`deployment/nagios/`).

### 9. Puppet Manifest (`deployment/puppet/site.pp`)
- **Status:** **PASS**
- **Evidence:**
  - `/opt/puppetlabs/bin/puppet --version` → `8.10.0`.
  - `sudo /opt/puppetlabs/bin/puppet parser validate /opt/campusconnect/deployment/puppet/site.pp` → `OK`.
  - `sudo /opt/puppetlabs/bin/puppet apply --noop /opt/campusconnect/deployment/puppet/site.pp` → `Compiled catalog ... in 0.74 seconds`, `Applied catalog in 0.73 seconds`, zero pending changes.
- **Issues Found:**
  - `/opt/puppetlabs/bin` is not on `sudo`'s `secure_path`, so `sudo puppet ...` fails without full path `/opt/puppetlabs/bin/puppet` (or a `/usr/local/bin/puppet` symlink).

### 10. Terraform Configuration (`deployment/terraform/`)
- **Status:** **PASS**
- **Evidence:**
  - `grep -rn "^resource " deployment/terraform/` → `0 resource blocks` (100% read-only `data` sources).
  - `terraform fmt -check -diff` → exited `0`.
  - `terraform validate` → `Success! The configuration is valid.`
  - `terraform plan -input=false -no-color` → discovered `i-038af585aafa066f0` (`t3.micro`, `running`, `13.206.209.223`, `172.31.40.224`, `ap-south-1a`), `vpc-01dc19d24bff9c100`, `subnet-0e2e5b0c8da6539eb`, `sg-086946b6e21f6e019` (`4` SG rule IDs), with zero infrastructure changes.

### 11. Nagios Monitoring (`deployment/nagios/`, `/etc/nagios4/`)
- **Status:** **PASS**
- **Evidence:**
  - `sudo nagios4 -v /etc/nagios4/nagios.cfg` → `Total Warnings: 0`, `Total Errors: 0`, `Syntax OK`.
  - `sudo nagios4stats`: `Total Services: 13`, `Services Checked: 13`, `Services Ok/Warn/Unk/Crit: 13 / 0 / 0 / 0`, `Total Hosts: 2`, `Hosts Up/Down/Unreach: 2 / 0 / 0`.
  - `systemctl is-active nagios4 apache2` → both `active (enabled: enabled)`.
  - `ss -tlnp`: Apache2 bound strictly to `127.0.0.1:8081`; `curl http://127.0.0.1:8081/nagios4/` → `200`; public `http://13.206.209.223/nagios4/` → `404`.
- **Issues Found:**
  - Nagios files (`campusconnect.cfg`, `check_campusconnect_docker`, `ports-localhost.conf`) are not yet synced/managed by Ansible (`site.yml`) or Puppet (`site.pp`).

---

## Recommended Fixes (Priority Order)

1. **P1 — Fix Ansible `--check` dry-run failure (`deployment/ansible/site.yml`):** Add `check_mode: false` to read-only `command` tasks (`Verify Docker daemon is responsive`, `Validate Nginx configuration...`, `Check running CampusConnect container`) so `ansible-playbook --check` runs cleanly.
2. **P1 — Security hardening in `server.js`:** Remove or gate the hardcoded `"Admin@123"` seed password via env var (or rotate the live admin password), add `express-rate-limit` to `/api/login` / `/api/register` / `/api/resend-verification`, escape `user.name` in the HTML verification email, and restrict `cors()` origin to `APP_URL`.
3. **P2 — Clean repo & backup hygiene:**
   - Remove tracked `database/campusconnect.db-shm` & `database/campusconnect.db-wal` from git index (`git rm --cached`) and add `*.db-shm` / `*.db-wal` to `.gitignore`; delete or archive local `*.backup` / `*.bak` files.
   - Add backup retention (e.g., keep last 10 DB backups) and periodic `docker image prune -f` in `.github/workflows/deploy.yml` so EC2's 11 GB disk stays healthy.
4. **P2 — Automate Nagios & Puppet path via IaC:**
   - Manage Nagios config/plugin deployment inside `deployment/ansible/site.yml`.
   - Symlink `/opt/puppetlabs/bin/puppet` -> `/usr/local/bin/puppet` (or document/manage via Puppet/Ansible) so `sudo puppet` works without full path.
5. **P3 — Frontend & API completeness:**
   - Reset `resendVerificationButton.hidden = true` on `setAuthMode()` and logout in `public/script.js`.
   - Add `DELETE /api/events/:id` in `server.js` (matching notices/students) and support local `docker compose config` (`required: false` or `.env.production` override).
   - Add TLS/HTTPS via Nginx + Certbot if a domain name is attached later.

---

## Estimated Remaining Work

- **Quick fixes (P1 Ansible `--check` + repo hygiene + `script.js` button reset):** ~20–30 minutes.
- **Security hardening (`server.js` rate limiting, CORS, HTML escaping, password rotation) + E2E mutating/RBAC re-verification:** ~45–60 minutes.
- **Ansible-Nagios automation + backup/image pruning + optional non-root Docker user:** ~30–45 minutes.
- **Total estimated remaining polish:** ~1.5–2 hours (all core DevOps and production services are already operational).
