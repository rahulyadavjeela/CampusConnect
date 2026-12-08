# CampusConnect — Viva Preparation Questions & Answers

## Architecture & Full-Stack
1. **What is the overall architecture of CampusConnect?**
   Users connect over HTTP port 80 to Nginx on AWS EC2 (`Ubuntu 24.04`). Nginx reverse-proxies requests to `127.0.0.1:5000`, where a Node.js 22 / Express 5 Docker container serves the static frontend (`public/`) and REST API (`/api/*`) backed by a persistent SQLite database mounted from `/opt/campusconnect-data:/app/database`.
2. **Why put Nginx in front of Node.js instead of exposing Node.js directly on port 80?**
   Nginx provides a production HTTP edge (`server_tokens off`, client body limits, request buffering/timeouts), allows Node.js to bind strictly to `127.0.0.1:5000` inside Docker without root port privileges, and supports clean upstream health verification.

## Authentication, JWT & Security
3. **How does authentication work in CampusConnect?**
   Passwords are hashed with `bcrypt` (cost factor 12). On `POST /api/login`, verified credentials return a signed JWT (`jsonwebtoken`, `2h` expiry) containing `{ id, role, name }`. Protected routes use `authenticate` (verifying `Authorization: Bearer <token>`) and admin routes also use `adminOnly` (`req.user.role === "admin"`).
4. **How does email verification work?**
   On registration or admin student creation, `makeVerificationToken()` generates 32 random bytes (`crypto.randomBytes`), stores only its SHA-256 hash (`token_hash`) with a 24-hour `expires_at` in `email_verification_tokens`, and emails the verification link via Nodemailer SMTP. Unverified students receive HTTP `403` on login until verified.
5. **Why is `app.set("trust proxy", 1)` needed with `express-rate-limit`?**
   Because requests arrive via Nginx on localhost, without `trust proxy = 1` Express would see `127.0.0.1` for every user and throttle everyone in one bucket. Setting `1` tells Express to trust the single local Nginx hop's `X-Forwarded-For` header.
6. **How did you harden the application against common security issues?**
   Removed the hardcoded default admin password in favor of `ADMIN_EMAIL`/`ADMIN_PASSWORD` env vars (skipping seed if an admin already exists), added `express-rate-limit` on auth routes, restricted CORS to `CORS_ORIGIN`/`APP_URL`, escaped HTML in verification emails (`escapeHtml`), and removed SQLite WAL/SHM files from Git tracking.

## REST APIs & SQLite
7. **Why use SQLite with `WAL` mode and `foreign_keys = ON`?**
   SQLite fits single-node deployments without needing a separate DB server. `journal_mode = WAL` improves concurrent reads/writes, and `foreign_keys = ON` enforces referential integrity (`ON DELETE CASCADE` for verification tokens and transactional attendance cleanup when deleting a student).
8. **How does data survive container recreation?**
   The host directory `/opt/campusconnect-data` is bind-mounted to `/app/database` inside the container via `docker-compose.yml`. Recreating the container (`docker compose down && up -d`) mounts the same host SQLite files.

## Docker, AWS, CI/CD, Ansible, Puppet, Terraform & Nagios
9. **Why use a multi-stage `Dockerfile`?**
   `better-sqlite3` compiles native C++ bindings (`python3`, `make`, `g++`). Building in stage 1 (`builder`) and copying only `node_modules`, `server.js`, and `public/` into stage 2 keeps compilers out of the production image.
10. **How does GitHub Actions deploy safely without downtime or data loss?**
    Before touching the live container, the pipeline backs up SQLite (`sudo sqlite3 .backup`), tags `campusconnect:latest` as `campusconnect:rollback`, builds `campusconnect:candidate`, tests `127.0.0.1:5001/api/health`, swaps via Docker Compose only after candidate passes, verifies `:5000` and `:80`, and invokes `rollback_live()` if post-swap verification fails.
11. **What is the difference between Terraform, Ansible, and Puppet in this project?**
    - **Terraform:** Read-only AWS resource discovery (`data` sources for EC2, VPC, subnet, security group) without creating duplicate infrastructure.
    - **Ansible:** Agentless SSH orchestration installing packages, validating/deploying Nginx configs, and asserting live `/api/health` endpoints idempotently.
    - **Puppet:** Standalone declarative configuration (`puppet apply site.pp`) enforcing host directories, packages, and `nginx`/`docker` service states locally without a Puppet server.
12. **How is Nagios secured so it isn't publicly exposed?**
    Apache2 serving `nagios4` CGI binds strictly to `127.0.0.1:8081` (`ports-localhost.conf`), Nginx does not proxy `/nagios4` (returns `404`), and AWS Security Group `sg-086946b6e21f6e019` does not open port `8081`. Authorized admins view it over an SSH tunnel (`ssh -L 8081:127.0.0.1:8081`).
