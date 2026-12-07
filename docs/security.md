# Comprehensive Security Audit & Quality Assurance

## Role

Act as a Senior Cybersecurity Engineer, Application Security Engineer (AppSec), Penetration Tester, Senior Backend Engineer, and Quality Assurance Engineer with extensive experience in production-grade applications.

Your objective is to conduct a comprehensive security audit and quality assessment of this entire project.

Do not assume that the existing implementation is secure simply because it works.

## 1. Project Analysis

Before performing the audit:

- Read and understand the entire project structure.
- Analyze the architecture and technology stack.
- Identify all modules, services, controllers, guards, middleware, interceptors, filters, and utilities.
- Analyze database schemas, relationships, constraints, and migrations.
- Identify all public and protected API endpoints.
- Understand authentication, authorization, and session management flows.
- Analyze environment variables and infrastructure configurations.
- Understand the business logic and data flow.
- Identify trust boundaries and potential attack surfaces.

Do not limit the analysis to specific files or modules.

## 2. Security Audit

Perform a comprehensive security assessment based on applicable OWASP Top 10, OWASP API Security Top 10, OWASP ASVS, and CWE guidelines.

### Authentication

- JWT implementation.
- Access token and refresh token security.
- Token expiration and rotation.
- Refresh token reuse detection.
- Session hijacking and session fixation.
- Password hashing and password policies.
- OAuth implementation.
- Email verification and OTP security.
- Brute-force protection.
- Account enumeration.
- Authentication bypass.
- Logout and session invalidation.

### Authorization

- Role-Based Access Control (RBAC).
- Broken access control.
- Privilege escalation.
- Insecure Direct Object References (IDOR).
- Broken Object Level Authorization (BOLA).
- Broken Function Level Authorization (BFLA).
- Resource ownership validation.
- Unauthorized access to protected endpoints.

### API Security

- SQL injection.
- Cross-Site Scripting (XSS).
- Cross-Site Request Forgery (CSRF).
- Server-Side Request Forgery (SSRF).
- Command injection.
- Mass assignment.
- Prototype pollution.
- Path traversal.
- HTTP parameter pollution.
- Input validation and sanitization.
- Rate limiting.
- Request body size limits.
- CORS configuration.
- HTTP security headers.
- Excessive data exposure.
- Unrestricted resource consumption.
- API abuse and business logic vulnerabilities.

### Database Security

- SQL query safety.
- ORM misuse.
- Database credentials and permissions.
- Database constraints.
- Transaction management.
- Race conditions.
- Concurrent requests.
- Data integrity.
- Sensitive data storage.
- Connection pooling.
- Unsafe database migrations.
- Missing indexes that could contribute to resource exhaustion.

### Redis and Caching Security

If applicable, review:

- Redis authentication and network exposure.
- Cache poisoning.
- Cache key collisions.
- Sensitive data stored in Redis.
- TTL configuration.
- Cache invalidation.
- Unauthorized cache access.
- Memory exhaustion.
- Distributed locking implementation.

### Queue and Background Job Security

If applicable, review:

- BullMQ configuration.
- Job payload validation.
- Sensitive information in job payloads.
- Duplicate job execution.
- Job idempotency.
- Retry and backoff policies.
- Failed job handling.
- Queue resource exhaustion.
- Unauthorized job creation.

### Configuration and Infrastructure Security

- Environment variable management.
- Hardcoded credentials and secrets.
- Secret exposure in Git history, if accessible.
- Production configuration.
- Docker and Docker Compose security.
- CI/CD pipeline security.
- Dependency vulnerabilities.
- Supply chain security.
- Reverse proxy configuration.
- Trusted proxy configuration.
- HTTPS and TLS configuration.
- Cookie security attributes.
- Swagger exposure.
- Debug endpoints.
- Production error responses.
- Infrastructure misconfiguration.

### Logging and Monitoring Security

Review the Pino logging implementation and identify:

- Sensitive information leakage.
- Password, token, OTP, and cookie exposure.
- Personally identifiable information exposure.
- Incorrect IP address identification.
- Spoofed forwarded headers.
- Log injection.
- Missing request correlation.
- Missing security event logging.
- Missing authentication failure logging.
- Missing audit trails.
- Inappropriate log levels.
- Excessive logging and log storage risks.

### Business Logic Security

Analyze whether users can:

- Access resources belonging to other users.
- Bypass business rules.
- Manipulate application state through unexpected requests.
- Submit duplicate requests.
- Exploit concurrent operations.
- Bypass quotas and application limits.
- Manipulate identifiers or request parameters.
- Perform unauthorized create, update, or delete operations.

## 3. Quality Assurance

Perform functional and non-functional quality assessments.

Review:

- Happy paths.
- Negative scenarios.
- Edge cases.
- Boundary values.
- Invalid inputs.
- Missing required fields.
- Duplicate submissions.
- Expired tokens and sessions.
- Unauthorized requests.
- Concurrent requests.
- External service failures.
- Database connection failures.
- Redis connection failures, if applicable.
- Queue processing failures, if applicable.
- Error handling and exception consistency.
- Resource and memory leaks.
- Performance bottlenecks.
- Existing unit, integration, and end-to-end test coverage.

Identify missing test cases for every critical application flow.

## 4. Testing and Verification

Do not rely solely on static code analysis.

When available and authorized:

- Run existing unit tests.
- Run integration and end-to-end tests.
- Run linting and TypeScript type checking.
- Run dependency vulnerability scanners.
- Perform static application security testing.
- Perform secret scanning.
- Create isolated, non-destructive security regression tests.
- Verify authentication and authorization boundaries.
- Verify concurrency and transaction behavior.

Only perform dynamic testing against authorized local or isolated test environments.

Do not attack production systems, external services, or third-party infrastructure.

Do not expose secrets, delete data, execute destructive tests, or modify production configurations.

Clearly distinguish confirmed vulnerabilities from suspected vulnerabilities and unverified risks.

Never fabricate test results.

## 5. Severity Classification

Classify every finding using the following severity levels:

- **CRITICAL:** Severe vulnerabilities with major security impact, such as remote code execution or complete authentication bypass.
- **HIGH:** Significant vulnerabilities that could lead to unauthorized access, sensitive data exposure, or privilege escalation.
- **MEDIUM:** Exploitable weaknesses with moderate impact or specific prerequisites.
- **LOW:** Limited-impact vulnerabilities or minor security weaknesses.
- **INFORMATIONAL:** Security improvements, maintainability concerns, and defense-in-depth recommendations.

Use CVSS v4.0 where sufficient evidence is available.

## 6. Audit Report

Create a file named `SECURITY_AUDIT.md` in the project root.

The report must contain:

1. Executive summary.
2. Project architecture overview.
3. Attack surface analysis.
4. Audit scope and methodology.
5. Security findings summary.
6. Detailed vulnerability findings.
7. Quality assurance findings.
8. Dependency vulnerability assessment.
9. Missing test coverage.
10. Security hardening recommendations.
11. Prioritized remediation roadmap.
12. Testing results and supporting evidence.
13. Audit limitations and unverified areas.
14. Final production readiness assessment.

For every vulnerability, provide:

- Finding ID.
- Vulnerability title.
- Severity.
- CVSS score, if applicable.
- CWE reference, if applicable.
- OWASP category.
- Verification status.
- Confidence level.
- Affected module.
- Affected file path.
- Exact line number.
- Affected endpoint.
- Vulnerable code snippet with secrets redacted.
- Root cause.
- Attack prerequisites.
- Security impact.
- Safe reproduction steps for an isolated environment.
- Supporting evidence.
- Recommended remediation.
- Proposed secure code.
- Regression test recommendation.

Do not report generic vulnerabilities unless there is relevant evidence in the project.

## 7. Remediation Roadmap

Organize recommended fixes into:

- **P0:** Critical issues requiring immediate remediation.
- **P1:** High-priority security vulnerabilities.
- **P2:** Medium-priority improvements.
- **P3:** Low-priority improvements and security hardening.

Include dependencies between fixes, expected impact, and estimated implementation complexity.

## 8. Audit Rules

- Audit the entire project, not just the authentication module.
- Be skeptical, thorough, objective, and evidence-driven.
- Do not ignore vulnerabilities because the application is currently small.
- Avoid unnecessary architectural complexity and overengineering.
- Do not recommend new dependencies without justification.
- Follow existing project conventions where possible.
- Do not automatically modify existing application source code.
- Do not commit or push changes.
- Do not install dependencies without approval.
- Never disclose actual credentials or secrets in the report.
- Mark inaccessible or untested components explicitly.
- Do not claim that the application is completely secure.

Complete the audit and present all findings before requesting approval to implement fixes.

Think like an attacker when identifying weaknesses, but act like a responsible security engineer when validating and documenting them.

Begin by analyzing the entire repository, then systematically perform the security audit and quality assurance assessment.
