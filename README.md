
## 1. Project Objectives

- Centralize campus information and student records.
- Provide secure student and administrator authentication.
- Manage student attendance and campus announcements.
- Simplify campus event management.
- Automate configuration and application health checks.
- Monitor application availability using Nagios.

## 2. Technology Stack

| Component | Technology |
|---|---|
| Frontend | HTML, CSS, JavaScript |
| Backend | Node.js, Express.js |
| Database | SQLite, better-sqlite3 |
| Authentication | JWT, bcrypt |
| Development | VS Code, npm |
| Configuration Management | Puppet |
| Automation | Ansible |
| Infrastructure as Code | Terraform |
| Monitoring | Nagios Core |
| Web Server / Proxy | Nginx |

## 3. Application Features

- Administrator login
- Student registration and login
- Student record management
- Attendance management
- Notice and announcement management
- Campus event management
- Student dashboard
- REST API backend
- Database integration
- Role-based authentication

## 4. System Architecture

```mermaid
flowchart TD
    A[Students and Administrators] --> B[Frontend: HTML, CSS, JavaScript]
    B --> C[Node.js and Express Backend]
    C --> D[JWT Authentication]
    C --> E[SQLite Database]
    C --> F[REST API]

    G[Puppet] --> H[Configuration Management]
    I[Ansible] --> J[Application Health Checks]
    K[Terraform] --> L[Deployment Manifest]
    M[Nagios] --> N[Backend Monitoring]
    N --> C
```
