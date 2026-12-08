# CampusConnect — Smart Campus Management Platform

CampusConnect is a full-stack web application and end-to-end DevOps integration project built on Node.js, Express, and SQLite, deployed on AWS EC2 behind an Nginx reverse proxy and Docker Compose, configured and verified with Terraform, Ansible, Puppet, Nagios, and GitHub Actions.

- **Live Application URL:** `http://13.206.209.223`
- **Live Health Endpoint:** `http://13.206.209.223/api/health`
- **Repository:** `https://github.com/rahulyadavjeela/CampusConnect`

---

## 1. Architecture

```mermaid
flowchart TD
    User["Students & Administrators (Browser)"] -->|"HTTP :80"| SG["AWS Security Group (sg-086946b6e21f6e019)"]
    SG -->|"Port 80"| Nginx["Nginx Reverse Proxy (EC2 Ubuntu 24.04)"]
    Nginx -->|"proxy_pass http://127.0.0.1:5000"| Docker["Docker Compose Container (campusconnect)"]
    Docker -->|"Node.js 22 + Express 5"| API["REST API + Static Frontend"]
    API -->|"Host Bind Mount /opt/campusconnect-data:/app/database"| SQLite["SQLite (WAL Mode)"]
    API -->|"SMTP (Nodemailer)"| Mail["Email Verification Service"]

    TF["Terraform (Read-Only AWS Discovery)"] -.->|"Discovers EC2 & SG"| SG
    Puppet["Puppet 8 (Standalone apply)"] -.->|"Manages dirs, packages & services"| Nginx
    Ansible["Ansible 2.16"] -.->|"Configures host, Nginx & health checks"| Nginx
    Nagios["Nagios Core 4.4.6 (127.0.0.1:8081)"] -->|"Monitors HTTP, /api/health, Nginx, Docker & Disk"| Docker
    GHA["GitHub Actions (self-hosted runner)"] -->|"CI + Safe Candidate Deploy & Rollback"| Docker
```

---

## 2. Technology Stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | HTML5, CSS3, Vanilla JavaScript | Campus portal UI, session persistence (`/api/me`), auth flows, admin & student dashboards |
| Backend | Node.js 22, Express 5 | REST API, static hosting, JWT + bcrypt RBAC, rate limiting, origin-restricted CORS, Nodemailer verification |
| Database | SQLite (`better-sqlite3`, WAL mode) | Persistent student, attendance, notice, event, and verification records |
| Containerization | Multi-stage Dockerfile, Docker Compose v2 | Isolated runtime with `HEALTHCHECK` and host-mounted database |
| Reverse Proxy | Nginx 1.24 | Public port 80 entry point proxying to `127.0.0.1:5000` |
| Cloud / IaC | AWS EC2 (`ap-south-1`, `t3.micro`), Terraform | Read-only AWS resource discovery and state documentation |
| Configuration Mgmt | Puppet 8 (`puppet apply` standalone) | Declarative host directory, package, and service baseline |
| Automation | Ansible 2.16 | Idempotent host provisioning, Nginx deployment, and health verification |
| Monitoring | Nagios Core 4.4.6 + `monitoring-plugins` | Localhost-restricted monitoring for host, HTTP, `/api/health`, Nginx, Docker, Disk |
| CI/CD | GitHub Actions (`self-hosted`) | Syntax check, Docker build validation, safe candidate deploy with rollback |

---

## 3. DevOps Tool Integration

1. **Docker & Docker Compose:** The multi-stage [Dockerfile](Dockerfile) compiles native `better-sqlite3` dependencies in the builder stage and ships a minimal Node 22 production image with a built-in `HEALTHCHECK`. [deployment/docker/docker-compose.yml](deployment/docker/docker-compose.yml) binds the container strictly to `127.0.0.1:5000:5000`, mounts `/opt/campusconnect-data:/app/database`, loads `/opt/campusconnect/.env.production`, and sets `restart: unless-stopped`.
2. **Nginx Reverse Proxy:** [deployment/nginx/campusconnect.conf](deployment/nginx/campusconnect.conf) accepts public HTTP on port 80 and forwards traffic to `http://127.0.0.1:5000`, keeping the Node.js container off `0.0.0.0`.
3. **Terraform (Read-Only Discovery):** [deployment/terraform/main.tf](deployment/terraform/main.tf) uses `data` sources (`aws_caller_identity`, `aws_region`, `aws_instance`, `aws_vpc`, `aws_subnet`, `aws_security_group`, `aws_vpc_security_group_rules`) to inspect and document the existing EC2 instance `i-038af585aafa066f0` without creating, modifying, or destroying AWS infrastructure.
4. **Puppet (Standalone Mode):** [deployment/puppet/site.pp](deployment/puppet/site.pp) runs locally on the EC2 host via `puppet apply` without a Puppet Server, ensuring `/etc/campusconnect`, `/opt/campusconnect`, `/opt/campusconnect-data`, `/opt/campusconnect-backups`, required packages (`nginx`, `curl`, `sqlite3`), and services (`nginx`, `docker`) stay in desired state.
5. **Ansible:** [deployment/ansible/site.yml](deployment/ansible/site.yml) and [deployment/ansible/inventory.ini](deployment/ansible/inventory.ini) automate package installation (`nginx`, `curl`, `docker-compose-v2`, `sqlite3`), directory creation, `.env.production` presence checks (without exposing secrets), `nginx -t` config validation, and `/api/health` assertions on both `127.0.0.1:5000` and `127.0.0.1:80`.
6. **Nagios Core:** [deployment/nagios/campusconnect.cfg](deployment/nagios/campusconnect.cfg) and [deployment/nagios/check_campusconnect_docker](deployment/nagios/check_campusconnect_docker) monitor EC2 host availability, HTTP availability, `/api/health` JSON response (`"success":true`), Nginx worker processes, Docker daemon + `campusconnect` container health, and root disk usage. The Nagios web UI (Apache2) is bound strictly to `127.0.0.1:8081` ([deployment/nagios/ports-localhost.conf](deployment/nagios/ports-localhost.conf)) and is never exposed publicly.
7. **GitHub Actions CI/CD:** [.github/workflows/deploy.yml](.github/workflows/deploy.yml) runs `npm ci`, `node --check server.js`, Docker build validation, and a safe candidate-verified SSH deployment on EC2 (backing up SQLite first, testing `campusconnect-candidate` on `127.0.0.1:5001/api/health` before removing the running container, and rolling back to `campusconnect:rollback` if post-swap health checks fail).

---

## 4. Directory Structure

```text
CampusConnect/
├── .github/workflows/deploy.yml           # CI/CD pipeline (self-hosted runner -> EC2)
├── .dockerignore                          # Excludes .git, .env*, database/, node_modules/
├── .env.example                           # Non-secret environment variable template
├── Dockerfile                             # Multi-stage Node 22 build + HEALTHCHECK
├── package.json                           # Node dependencies and scripts
├── scripts/
│   └── seed-sample-attendance.js          # Optional dev script: 5-day timetable sample attendance
├── server.js                              # Express API, SQLite schema, JWT, Nodemailer
├── test-smtp.js                           # SMTP connection & auth verification helper
├── test-email-delivery.js                 # SMTP test email sender
├── public/
│   ├── index.html                         # Landing page, auth tabs, dashboards
│   ├── script.js                          # Frontend API integration & RBAC UI logic
│   └── style.css                          # Responsive portal styling
├── database/                              # Local SQLite database directory
├── CampusConnect_Final_Presentation.pptx  # Editable 9-slide DevOps & viva presentation
├── CAMPUSCONNECT_FINAL_REPORT.md          # Complete technical & DevOps report
├── CAMPUSCONNECT_DEMO_GUIDE.md            # Live demonstration walkthrough & commands
├── CAMPUSCONNECT_VIVA_QUESTIONS.md        # Viva Q&A covering stack & DevOps tools
├── CAMPUSCONNECT_FINAL_TEST_REPORT.md     # Executed local & production test evidence
└── deployment/
    ├── PROJECT_VERIFICATION.md            # Executed checks & verification evidence
    ├── ansible/
    │   ├── inventory.ini                  # EC2 inventory (13.206.209.223)
    │   └── site.yml                       # Idempotent host, Nginx & health playbook
    ├── docker/
    │   └── docker-compose.yml             # Localhost-bound container & persistent volume
    ├── nagios/
    │   ├── campusconnect.cfg              # Host, commands & service checks
    │   ├── check_campusconnect_docker     # Custom Nagios plugin for Docker health
    │   └── ports-localhost.conf           # Restricts Apache2/Nagios UI to 127.0.0.1:8081
    ├── nginx/
    │   └── campusconnect.conf             # Nginx reverse proxy (:80 -> 127.0.0.1:5000)
    ├── puppet/
    │   ├── managed-by-puppet.txt          # Reference marker file
    │   └── site.pp                        # Standalone Linux Puppet manifest
    └── terraform/
        ├── .gitignore
        ├── deployment-manifest.txt
        ├── main.tf                        # Read-only AWS EC2/VPC/SG data sources & outputs
        ├── variables.tf                   # Region and existing instance ID defaults
        └── versions.tf                    # Terraform >= 1.5.0 and AWS provider ~> 6.0
```

---

## 5. Local Startup Instructions

1. Copy `.env.example` to `.env` and fill in `JWT_SECRET` and SMTP settings (`PORT=5000`, `APP_URL=http://localhost:5000`).
2. Install dependencies and verify syntax:
   ```bash
   npm install
   node --check server.js
   ```
3. Verify SMTP configuration (optional if testing email verification):
   ```bash
   node test-smtp.js
   ```
4. Start the development server:
   ```bash
   npm start
   ```
5. Optionally populate a five-day realistic timetable attendance dataset for local development:
   ```bash
   node scripts/seed-sample-attendance.js --reset
   ```
6. Open `http://localhost:5000` and verify `http://localhost:5000/api/health`.

---

## 5A. Database Storage & Local Development Accounts

- **Storage Engine & Path:** CampusConnect uses SQLite only via `better-sqlite3` (no external DB server). In [server.js](server.js), `dbPath` resolves to `process.env.DB_PATH || path.join(__dirname, "database", "campusconnect.db")`, with `journal_mode = WAL` and `foreign_keys = ON`.
- **Database Schema (`database/campusconnect.db`):**
  - `users` (`id`, `name`, `email`, `password`, `role`, `email_verified`) — stores student and administrator names (`name`), lowercase unique emails (`email`), and `bcrypt` password hashes (`password`).
  - `subjects` (`id`, `code`, `name`, `description`, `created_at`) — stores the five core subjects (`DSA`, `DBMS`, `OS`, `CN`, `SE`).
  - `enrollments` (`id`, `student_id`, `subject_id`, `enrolled_at`) — maps students to subjects.
  - `attendance` (`id`, `student_id`, `subject`, `date`, `status`, `subject_id`, `created_at`, `updated_at`, `start_time`, `end_time`) — stores attendance records and class slot timings.
  - `notices` (`id`, `title`, `content`, `created_at`, `publication_date`, `expiry_date`, `audience_type`, `category`, `priority`, `is_published`, `updated_at`) & `notice_subjects` (`notice_id`, `subject_id`).
  - `events` (`id`, `title`, `description`, `event_date`, `created_at`, `start_time`, `end_time`, `venue`, `category`, `audience_type`, `is_published`, `updated_at`) & `event_subjects` (`event_id`, `subject_id`).
  - Supporting tables: `email_verification_tokens`, `audit_logs`, `app_metadata`.
- **Persistence & Git Exclusion:** Local development data lives in `database/campusconnect.db` on disk and survives application restarts. On AWS EC2 production, data lives separately in `/opt/campusconnect-data/campusconnect.db`. Database files (`database/*.db`, `*.db-shm`, `*.db-wal`) and `.env` are excluded from Git by `.gitignore` and are never pushed to GitHub.
- **Local Development Accounts:** Contains 1 administrator (`admin@campusconnect.com`) and 30 seeded student accounts (`aarav.sharma01@gmail.com` through `vivek.thakur30@gmail.com` with development password `123456789` hashed via `bcrypt`; do not assume external Gmail inboxes are verified).
- **Safe Read-Only Inspection (without reading hashes or tokens):**
  ```bash
  sqlite3 database/campusconnect.db "SELECT id, name, email, role FROM users ORDER BY id;"
  ```

---

## 6. EC2 Deployment Instructions

Prerequisites on EC2 (`ubuntu@13.206.209.223`, `/opt/campusconnect`):
- `/opt/campusconnect/.env.production` exists with `JWT_SECRET`, `PORT=5000`, `SMTP_*`, and `APP_URL=http://13.206.209.223` (`chmod 600`).
- `/opt/campusconnect-data` holds the persistent `campusconnect.db`.

Deploy or update using Docker Compose:
```bash
ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223
cd /opt/campusconnect
sudo docker compose -f deployment/docker/docker-compose.yml up -d --build
curl -fsS http://127.0.0.1:5000/api/health
curl -fsS http://127.0.0.1/api/health
```

---

## 7. How to Start Everything After Shutting Down Your Laptop

The AWS EC2 instance (`i-038af585aafa066f0`) runs independently in AWS (`ap-south-1`). Docker (`restart: unless-stopped`), Nginx, and Nagios4 are enabled as systemd services on EC2 and keep running even when your laptop is shut down.

When you turn your laptop back on for a college demonstration:

1. **Check if AWS EC2 is running** (if you stopped the EC2 instance in AWS Console, start it again — note that stopping/starting without an Elastic IP may assign a new public IP):
   ```bash
   wsl -e bash -lc "aws ec2 describe-instances --region ap-south-1 --instance-ids i-038af585aafa066f0 --query 'Reservations[0].Instances[0].{State:State.Name,PublicIp:PublicIpAddress}'"
   ```
2. **Verify the live site from your browser or terminal:**
   ```bash
   curl -i http://13.206.209.223/api/health
   ```
3. **If your laptop's public IP changed**, update the inbound SSH rule (Port 22) in AWS Security Group `sg-086946b6e21f6e019` to your current IP, then SSH into EC2:
   ```bash
   wsl -e bash -lc "ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223"
   ```
4. **If you want to run a live GitHub Actions demo from your laptop:**
   Start Docker Desktop on Windows and start the WSL self-hosted runner:
   ```bash
   wsl -e bash -lc "cd ~/actions-runner && ./run.sh"
   ```
5. **If you want to view the private Nagios dashboard on your laptop browser:**
   Open an SSH tunnel (keeps Nagios private on `127.0.0.1:8081`):
   ```bash
   wsl -e bash -lc "ssh -i ~/.ssh/campusconnect-devops-key.pem -N -L 8081:127.0.0.1:8081 ubuntu@13.206.209.223"
   ```
   Then open `http://127.0.0.1:8081/nagios4/` in your browser.

---

## 8. Checking Docker, Nginx, Puppet, Ansible, and Nagios

Run these commands from WSL (`~/.ssh/campusconnect-devops-key.pem`) or directly on EC2:

- **Docker & Persistent Database:**
  ```bash
  ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223 "sudo docker ps && sudo docker inspect campusconnect --format '{{.State.Health.Status}} {{json .Mounts}}'"
  ```
- **Nginx:**
  ```bash
  ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223 "sudo nginx -t && systemctl is-active nginx && sudo ss -tlnp | grep -E ':80 |:5000 '"
  ```
- **Puppet (Standalone):**
  ```bash
  ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223 "sudo /opt/puppetlabs/bin/puppet parser validate /opt/campusconnect/deployment/puppet/site.pp && sudo /opt/puppetlabs/bin/puppet apply --detailed-exitcodes /opt/campusconnect/deployment/puppet/site.pp"
  ```
- **Ansible (from WSL):**
  ```bash
  cd /mnt/j/projects/CampusConnect/deployment/ansible
  ansible-playbook --syntax-check -i inventory.ini site.yml
  ansible-playbook -i inventory.ini site.yml
  ```
- **Nagios:**
  ```bash
  ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223 "sudo nagios4 -v /etc/nagios4/nagios.cfg && sudo nagios4stats | grep -E 'Total Services|Services Ok|Hosts Up'"
  ```

---

## 9. Terraform Commands

Run inside `deployment/terraform` from WSL (configured with AWS credentials for `ap-south-1`):
```bash
cd /mnt/j/projects/CampusConnect/deployment/terraform
terraform fmt -check
terraform init
terraform validate
terraform plan -no-color
```
> **Note:** This configuration uses read-only `data` sources to discover the existing EC2 instance (`i-038af585aafa066f0`) and security group (`sg-086946b6e21f6e019`). Do not run `terraform destroy`.

---

## 10. CI/CD Workflow

- Workflow file: [.github/workflows/deploy.yml](.github/workflows/deploy.yml)
- Trigger: push to `main` or manual `workflow_dispatch`
- Required GitHub Repository Configuration (Settings -> Secrets and variables -> Actions):
  - **Variable `EC2_HOST`:** `13.206.209.223`
  - **Variable `EC2_USER`:** `ubuntu` (optional; defaults to `ubuntu`)
  - **Secret `EC2_SSH_KEY`:** (optional if running on the `campusconnect-wsl` self-hosted runner that already has `~/.ssh/campusconnect-devops-key.pem`)
- Pipeline Stages:
  1. Checkout code & setup Node.js 22
  2. `npm ci` & `node --check server.js`
  3. Validate Docker image build (`docker build` / `docker.exe build`)
  4. SSH to EC2 -> back up SQLite DB to `/opt/campusconnect-backups/` -> `git pull --ff-only origin main` -> tag `campusconnect:rollback` -> build & start `campusconnect-candidate` on `127.0.0.1:5001` -> verify `/api/health` -> swap `campusconnect` via Docker Compose -> verify both `127.0.0.1:5000/api/health` and `127.0.0.1/api/health` (auto-rollback on failure).

---

## 11. Troubleshooting

| Symptom | Likely Cause | Fix |
|---|---|---|
| `sudo: puppet: command not found` | Puppet 8 installs to `/opt/puppetlabs/bin/puppet` outside `sudo`'s `secure_path` | Run `sudo /opt/puppetlabs/bin/puppet ...` |
| SSH connection times out | Laptop's public IP changed since SG rule was added | Update port 22 CIDR in `sg-086946b6e21f6e019` |
| Registration returns HTTP 503 | Missing or invalid `SMTP_*` / `APP_URL` in `.env.production` | Check `test-smtp.js` and keys in `/opt/campusconnect/.env.production` |
| GitHub Actions job stays queued | `campusconnect-wsl` runner is offline | Start runner in WSL: `cd ~/actions-runner && ./run.sh` |
| `EC2_HOST` error in GitHub Actions | `EC2_HOST` variable/secret not set in GitHub repo settings | Add Repository Variable `EC2_HOST=13.206.209.223` |
| Cannot open Nagios UI at public IP | Intentional security restriction (`127.0.0.1:8081` only) | Use SSH tunnel `ssh -L 8081:127.0.0.1:8081` and open `http://127.0.0.1:8081/nagios4/` |

---

## 12. College Demonstration & Screenshots Checklist

1. **Live Web Portal & Health:** Browser showing `http://13.206.209.223` and `http://13.206.209.223/api/health` (`Server: nginx` in response headers).
2. **Application Functionality:** Admin login (`admin@campusconnect.com`), creating a notice/event, adding a student, recording attendance, and student login viewing attendance & RBAC protection.
3. **Docker & Persistence:** `docker ps` showing `(healthy)` and `127.0.0.1:5000->5000/tcp`, plus `docker compose down && docker compose up -d` preserving SQLite records.
4. **Nginx Reverse Proxy:** `sudo nginx -t` and `sudo ss -tlnp` showing Nginx on `:80` and Node container restricted to `127.0.0.1:5000`.
5. **Terraform:** Output of `terraform validate` and `terraform plan` showing discovered EC2 `i-038af585aafa066f0` and security group `sg-086946b6e21f6e019`.
6. **Puppet:** Output of `sudo /opt/puppetlabs/bin/puppet apply --detailed-exitcodes /opt/campusconnect/deployment/puppet/site.pp` and `/etc/campusconnect/managed-by-puppet.txt`.
7. **Ansible:** Output of `ansible-playbook -i inventory.ini site.yml` showing `failed=0` and `changed=0` on repeat run.
8. **Nagios Dashboard (Private Tunnel):** SSH tunnel to `http://127.0.0.1:8081/nagios4/` showing `13 / 13` services `OK` (including `CampusConnect API Health`, `Docker Container Health`, `Nginx Reverse Proxy`, `HTTP Availability`, `Root Disk Usage`).
9. **GitHub Actions CI/CD:** Workflow run passing after pushing to `main` and setting `EC2_HOST`.
