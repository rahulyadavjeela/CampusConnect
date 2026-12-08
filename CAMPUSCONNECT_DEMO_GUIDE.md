# CampusConnect — Live Demonstration Guide

Use this exact sequence during your college demonstration and viva. All commands below are safe and non-destructive.

---

## 1. Access the Live Application
- Open in browser: `http://13.206.209.223`
- Open health endpoint: `http://13.206.209.223/api/health`
  - Expected JSON: `{"success":true,"project":"CampusConnect","message":"Backend and SQLite database running"}`

## 2. Demonstrate Login & Dashboards
1. Click **Login ↗** in the navbar (or **Get started →**).
2. Sign in with the administrator account (`admin@campusconnect.com`).
3. Point out that the **Administrator** panels (*Publish a notice*, *Create an event*, *Add a student*, *Student records*, *Record attendance*, *View student attendance*) appear only for `role === "admin"`.
4. Show **Sign out**, then switch between **Sign in** and **Create account** tabs to demonstrate registration + email verification workflow.

## 3. Demonstrate Attendance, Notices & Events
- **Notices:** In *Publish a notice*, enter a title/content and click **Publish notice →** (verify it appears immediately in *Campus Notices*; delete if using a temporary demo notice).
- **Events:** In *Create an event*, enter title, description, and date, and click **Create event →** (verify it appears in *Upcoming Events*).
- **Attendance:** In *Record attendance*, select a student from the dropdown, enter a subject (e.g., `DevOps Lab`), date, and `Present`, click **Save attendance →**, then select that student in *View student attendance* and click **View records**.
- **Persistence Proof:** Show that records survive container restart via Docker Compose (step 4).

## 4. Show Docker & Persistent SQLite Status
```bash
wsl -e bash -lc "ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223 'sudo docker ps --filter name=campusconnect && sudo docker inspect campusconnect --format \"Status={{.State.Status}} Health={{.State.Health.Status}} Mounts={{json .Mounts}}\"'"
```

## 5. Show AWS EC2 & Nginx Reverse Proxy
```bash
wsl -e bash -lc "curl -sS -i http://13.206.209.223/api/health"
wsl -e bash -lc "ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223 'sudo nginx -t && sudo ss -tlnp | grep -E \":80 |:5000 \"'"
```
- Point out `Server: nginx` in the HTTP response headers and `127.0.0.1:5000` (localhost-only) for `docker-proxy`.

## 6. Show GitHub Actions CI/CD
- Open: `https://github.com/rahulyadavjeela/CampusConnect/actions`
- Show `.github/workflows/deploy.yml` in the repo and explain:
  1. `npm ci` + `node --check server.js` + Docker build check on `campusconnect-wsl` self-hosted runner
  2. SQLite backup (`sudo sqlite3 .backup`)
  3. `campusconnect-candidate` verified on `127.0.0.1:5001/api/health` *before* stopping the live container
  4. `rollback_live()` safety mechanism and 10-backup retention

## 7. Show Ansible & Puppet
- **Ansible (from WSL):**
  ```bash
  wsl -e bash -lc "cd /mnt/j/projects/CampusConnect/deployment/ansible && ansible-playbook --syntax-check -i inventory.ini site.yml && ansible-playbook --check -i inventory.ini site.yml"
  ```
- **Puppet Standalone (on EC2):**
  ```bash
  wsl -e bash -lc "ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223 'sudo /opt/puppetlabs/bin/puppet parser validate /opt/campusconnect/deployment/puppet/site.pp && sudo /opt/puppetlabs/bin/puppet apply --noop /opt/campusconnect/deployment/puppet/site.pp && cat /etc/campusconnect/managed-by-puppet.txt'"
  ```

## 8. Show Terraform (Read-Only AWS Discovery)
```bash
wsl -e bash -lc "cd /mnt/j/projects/CampusConnect/deployment/terraform && terraform fmt -check && terraform validate && terraform plan -no-color"
```
- Highlight that all blocks are read-only `data` sources discovering `i-038af585aafa066f0` and `sg-086946b6e21f6e019` without modifying or destroying AWS resources.

## 9. Show Nagios Monitoring (Private SSH Tunnel)
1. Validate config & show live stats via SSH:
   ```bash
   wsl -e bash -lc "ssh -i ~/.ssh/campusconnect-devops-key.pem ubuntu@13.206.209.223 'sudo nagios4 -v /etc/nagios4/nagios.cfg | tail -n 5 && sudo nagios4stats | grep -E \"Total Services|Services Ok|Total Hosts|Hosts Up\"'"
   ```
2. Prove Nagios is NOT public: open `http://13.206.209.223/nagios4/` (returns `404`).
3. Open private SSH tunnel in a terminal:
   ```bash
   wsl -e bash -lc "ssh -i ~/.ssh/campusconnect-devops-key.pem -N -L 8081:127.0.0.1:8081 ubuntu@13.206.209.223"
   ```
4. Open `http://127.0.0.1:8081/nagios4/` in browser -> **Services** (`13/13 OK`: `CampusConnect API Health`, `Docker Container Health`, `HTTP Availability`, `Nginx Reverse Proxy`, `Root Disk Usage`, etc.).
