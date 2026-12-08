# CampusConnect — Final Project Report

**Project Title:** CampusConnect — Smart Campus Management Platform
**Repository:** `https://github.com/rahulyadavjeela/CampusConnect`
**Live Deployment:** `http://13.206.209.223` (AWS EC2 `i-038af585aafa066f0`, `ap-south-1`, Ubuntu 24.04.5 LTS)

---

## 1. Executive Summary

CampusConnect is a full-stack Smart Campus Management Platform built with Node.js 22, Express 5, SQLite (`better-sqlite3` in WAL mode), and HTML/CSS/JavaScript, integrated with a complete DevOps toolchain: Docker and Docker Compose, Nginx reverse proxy, AWS EC2, GitHub Actions CI/CD (self-hosted runner), Ansible, Puppet (standalone), Terraform (read-only discovery), and Nagios Core monitoring.

---

## 2. Implemented Full-Stack Application

### Backend (`server.js`)
- **Database Schema (SQLite, WAL mode, `foreign_keys = ON`):**
  - `users` (`id`, `name`, `email`, `password`, `role`, `email_verified`)
  - `email_verification_tokens` (`id`, `user_id`, `token_hash` SHA-256, `expires_at`)
  - `attendance` (`id`, `student_id`, `subject`, `date`, `status`)
  - `notices` (`id`, `title`, `content`, `created_at`)
  - `events` (`id`, `title`, `description`, `event_date`, `created_at`)
- **Authentication & Security:**
  - `bcrypt` (12 rounds) password hashing; JWT tokens (`2h` expiry) signed with `JWT_SECRET`.
  - Email verification flow (`POST /api/register`, `GET /api/verify-email`, `POST /api/resend-verification`) using Nodemailer SMTP with HTML escaping (`escapeHtml`).
  - Environment-driven initial admin seeding (`ADMIN_EMAIL` / `ADMIN_PASSWORD`) that never overwrites an existing administrator.
  - `express-rate-limit` (`authLimiter`) on `/api/login`, `/api/register`, and `/api/resend-verification` with `app.set("trust proxy", 1)` for accurate client IP detection behind Nginx.
  - Origin-restricted CORS (`CORS_ORIGIN` / `APP_URL`), rejecting disallowed cross-origin browser requests with `403`.
- **REST API Endpoints:**
  - Public: `GET /api/health`, `POST /api/register`, `GET /api/verify-email`, `POST /api/resend-verification`, `POST /api/login`
  - Authenticated (`authenticate`): `GET /api/me`, `GET /api/attendance` (student own records or admin `?student_id=...`), `GET /api/notices`, `GET /api/events`
  - Admin-only (`authenticate` + `adminOnly`): `GET/POST/DELETE /api/students`, `POST /api/attendance`, `POST/DELETE /api/notices`, `POST/DELETE /api/events`

### Frontend (`public/index.html`, `public/script.js`, `public/style.css`)
- Landing overview, tabbed Sign In / Create Account workflow, and role-aware Dashboard.
- Session persistence across browser refreshes using `localStorage` (`campusconnect_token`) validated via `GET /api/me`, clearing invalid/expired sessions automatically.
- Admin workflows for student onboarding, attendance recording (with automatic refresh of the selected student's attendance view), notice publishing/deletion, and event creation/deletion.
- Loading states on form submissions, clear error/empty states, and logout cleanup across all panels.

---

## 3. DevOps Integration Architecture

1. **Docker & Docker Compose (`Dockerfile`, `deployment/docker/docker-compose.yml`):**
   - Multi-stage Node 22 build compiling `better-sqlite3` in the builder stage and copying runtime artifacts + built-in `HEALTHCHECK` into a slim image.
   - Compose binds `127.0.0.1:5000:5000`, sets `restart: unless-stopped`, loads `.env.production`, and mounts `/opt/campusconnect-data:/app/database`.
2. **Nginx Reverse Proxy (`deployment/nginx/campusconnect.conf`):**
   - Terminates public HTTP traffic on port 80 (`0.0.0.0:80` / `[::]:80`) and forwards requests to `http://127.0.0.1:5000` with `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto` headers.
3. **AWS EC2 (`ap-south-1`):**
   - Existing `t3.micro` instance (`i-038af585aafa066f0`, `13.206.209.223`, SG `sg-086946b6e21f6e019`) with 1 GB `/swapfile` configured for memory stability.
4. **GitHub Actions CI/CD (`.github/workflows/deploy.yml`):**
   - Self-hosted runner (`campusconnect-wsl`) runs `npm ci`, `node --check server.js`, Docker build validation, SSH host-key verification, pre-deploy SQLite backup (`sudo sqlite3 .backup`), `campusconnect-candidate` health verification on `127.0.0.1:5001` before replacing the live container, post-swap verification, `rollback_live()` fallback on failure, 10-backup scheduled retention (`YYYYMMDD-HHMMSS`), and `docker image prune -f` (dangling layers only).
5. **Ansible (`deployment/ansible/inventory.ini`, `site.yml`):**
   - Idempotent host configuration for `nginx`, `curl`, `docker-compose-v2`, `sqlite3`, directories, `.env.production` presence check (`no_log: true`), Nginx validation (`nginx -t`), and health assertions — passing both `--syntax-check` and `--check` mode.
6. **Puppet (`deployment/puppet/site.pp`):**
   - Standalone manifest (`puppet apply`) managing `/etc/campusconnect`, `/etc/campusconnect/managed-by-puppet.txt`, `/opt/campusconnect*` directories, required packages, and `nginx`/`docker` services.
7. **Terraform (`deployment/terraform/main.tf`, `variables.tf`, `versions.tf`):**
   - Read-only `data` sources discovering and outputting existing EC2, VPC, subnet, and security group metadata without creating or destroying resources.
8. **Nagios Core (`deployment/nagios/campusconnect.cfg`, `check_campusconnect_docker`, `ports-localhost.conf`):**
   - Monitors EC2 host availability, HTTP `:80`, `/api/health` JSON, Nginx processes, Docker container health, and `/` disk usage. Apache2 Nagios UI is bound strictly to `127.0.0.1:8081` (not exposed publicly).

---

## 4. Known Limitations & Pending Items

- **Pending Git Push & CI Redeploy:** Local security, frontend session-persistence, and `DELETE /api/events/:id` updates (along with commit `b870e82`) are verified locally and await user approval to commit/push to GitHub `main` so CI/CD deploys them to EC2 (`1b86273` is currently running live on EC2).
- **HTTP Only:** Live server uses HTTP on port 80 (HTTPS/TLS requires attaching a domain name and certificate).
- **Manual Password Rotation:** Existing `admin@campusconnect.com` password hash in `/opt/campusconnect-data/campusconnect.db` remains active until rotated manually.
- **Rollback Drill:** `rollback_live()` in `deploy.yml` was verified by static code review rather than forcing a live failure on EC2.
