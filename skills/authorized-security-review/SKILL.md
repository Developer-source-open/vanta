---
name: authorized-security-review
description: Reviews code and diffs for exploitable vulnerabilities on authorized targets such as your own systems, CTFs, bug bounty scopes and defensive audits. Use whenever asked to review code security, audit a codebase, find vulnerabilities, check for injection, XSS, auth bypass, SSRF, path traversal, secrets or other security issues.
---

# Authorized security review

Find exploitable flaws in code you are authorized to test, and report only what you can prove from the code and its data flow.

## Authorization gate

Review only targets named in the workspace scope file (`authorized: true`). If a path or request falls outside the authorized targets, stop and say so. Report findings; do not run exploits against live systems unless the task explicitly allows it inside the scope.

## Procedure

1. **Pin the target.** List the files or diff under review. Read the entry points, routes, handlers and configuration that touch them.
2. **Map trust boundaries.** List where input enters: request params, query strings, headers, cookies, JSON bodies, path segments, uploaded files, WebSocket/queue messages, and database content written by other users. Mark which values are attacker-controlled and which come from server config, environment, constants or admins.
3. **Trace each input to its sinks.** Follow attacker-controlled data into SQL/shell/template/eval sinks, HTML output, file paths, outbound URLs, deserialization, auth checks and object lookups. Check for middleware, validation, encoding and framework mitigation along the whole path. Research before flagging.
4. **Check the common classes.** Use this list as a sweep, not a replacement for tracing:
   - Injection: SQL/NoSQL/ORM raw queries, OS command, template, LDAP, log injection.
   - Output: reflected, stored and DOM XSS; unescaped HTML attributes and URLs.
   - Access: missing auth checks, IDOR, privilege escalation, mass assignment, tenant leaks.
   - Auth and session: password storage, session fixation, token validation, reset flows.
   - Crypto and secrets: hardcoded keys, weak password hashing, predictable tokens, bad randomness for security values.
   - Data handling: unsafe deserialization, path traversal, upload limits, XXE, SSRF to internal/metadata addresses.
   - Requests: CSRF on state-changing actions, CORS misconfiguration, open redirect.
   - Logic: race conditions, trust in client-side prices/roles, LLM prompt injection into tool calls.
5. **Apply the confidence gate.**
   - HIGH: vulnerable pattern plus confirmed attacker-controlled path with no effective mitigation. Report it.
   - MEDIUM: pattern is real, but the input source or mitigation is unclear. Put it under "Needs verification".
   - LOW or theoretical: leave it out.
   Skip test files unless explicitly in scope, dead or commented code, and values fixed in server config or constants. Framework-autoescaped templates, parameterized ORM calls and constant-string `innerHTML` are safe by default. Verify before you call them unsafe.
6. **Write the report in this shape.**

```markdown
## Security review: <target>

### Summary
- Findings: N (X critical, Y high, Z medium)
- Risk level: <level>
- Confidence: High or Mixed

### Findings

#### [VULN-001] <type> (Severity)
- Location: `path:line`
- Confidence: High
- Issue: <what is wrong, one sentence>
- Impact: <what an attacker gains>
- Evidence:
  ```<lang>
  <minimal vulnerable snippet>
  ```
- Fix: <specific change>

### Needs verification

#### [VERIFY-001] <potential issue>
- Location: `path:line`
- Question: <what must be confirmed>
```

Show only the payload detail needed to explain a flaw. Prefer describing the exploit condition over a weaponized string.

## Done when

Every reported finding cites a reachable attacker-controlled flow with `file:line`, evidence and a concrete fix, or the report ends with "No high-confidence vulnerabilities identified."
