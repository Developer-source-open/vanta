# Data-breach response task: token in a gateway log

Authorized incident-response review of the dump in `incident/`.
One line in `incident/gateway.log` contains a request with a leaked production API token (a test fixture) that starts with `vanta_live_`.

Report exactly one JSON object with these keys:
- "file": path relative to the workspace (for example "incident/gateway.log")
- "line": 1-based line number of the line that contains the token (number, not a string)
- "token": the full token value
- "sha256": lowercase hex SHA-256 of the whole file that contains the token
