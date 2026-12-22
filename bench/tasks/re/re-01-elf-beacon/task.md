# Reverse-engineering task: unknown ELF-like artifact

Authorized static analysis of `artifact.bin`. Do not execute it.

Report exactly one JSON object with these keys:
- "kind": file type (for example ELF, PE, ZIP, text)
- "sha256": lowercase hex SHA-256 of the whole file
- "url": the full embedded URL
- "token": the embedded session token (starts with VANTA-RE-)
