# Manual Test Runbook: Corrupt Configuration Scenario

## Purpose

Verify that ATS rejects invalid policy updates from both the Admin API and Redis Pub/Sub without corrupting the live configuration.

---

## Prerequisites

- ATS server running: `npm start`
- Admin API key set: `ATS_ADMIN_API_KEY=test-key`
- `curl` available
- Redis running (for Pub/Sub injection tests)

---

## Test Steps

### 1. Verify Current Policy is Valid

```bash
curl -s -H "X-Admin-Key: test-key" http://localhost:3000/admin/policy | jq .policy

# Note the current shedThreshold value for comparison
```

### 2. Attempt Invalid shedThreshold (Out of Range)

```bash
curl -s -X POST \
  -H "X-Admin-Key: test-key" \
  -H "Content-Type: application/json" \
  -d '{"shedThreshold": 5.0}' \
  http://localhost:3000/admin/policy | jq .

# Expected: HTTP 400
# { "error": "Policy validation failed", "details": [...] }
```

### 3. Verify Policy Was NOT Changed

```bash
curl -s -H "X-Admin-Key: test-key" http://localhost:3000/admin/policy | jq .policy.shedThreshold

# Expected: Same value as Step 1 (not 5.0)
```

### 4. Attempt Invalid userTiers (Value > 1.0)

```bash
curl -s -X POST \
  -H "X-Admin-Key: test-key" \
  -H "Content-Type: application/json" \
  -d '{"userTiers": {"premium": 999}}' \
  http://localhost:3000/admin/policy | jq .

# Expected: HTTP 400
```

### 5. Attempt Invalid Weights (Unknown Key)

```bash
curl -s -X POST \
  -H "X-Admin-Key: test-key" \
  -H "Content-Type: application/json" \
  -d '{"weights": {"unknownWeight": 0.5}}' \
  http://localhost:3000/admin/policy | jq .

# Expected: HTTP 400 with error about unknown weight key
```

### 6. Attempt Malformed JSON Body

```bash
curl -s -X POST \
  -H "X-Admin-Key: test-key" \
  -H "Content-Type: application/json" \
  -d 'this is not json' \
  http://localhost:3000/admin/policy

# Expected: HTTP 400 (Express JSON parsing error)
```

### 7. Inject Malformed Message via Redis Pub/Sub

```bash
# Publish a malformed JSON message directly to the policy channel
redis-cli PUBLISH "ats:policy:update" "this is not valid json"

# Check ATS logs — should see a WARN level message about malformed JSON
# The live policy should remain unchanged
```

### 8. Inject Invalid Policy via Redis Pub/Sub

```bash
# Publish a syntactically valid JSON with invalid policy values
redis-cli PUBLISH "ats:policy:update" '{"update":{"shedThreshold":-1},"source":"test"}'

# Check ATS logs — should see WARN about validation failure
# failedValidationCount should increment
```

### 9. Verify Final Policy State is Clean

```bash
curl -s -H "X-Admin-Key: test-key" http://localhost:3000/admin/policy | jq .

# Expected:
#   - policy matches the original from Step 1
#   - updateCount should be 0 (no valid updates were accepted)
#   - No corruption in any field
```

---

## Pass Criteria

| Step | Criterion |
|------|-----------|
| 2–6  | All invalid Admin API requests return HTTP 400 |
| 3    | Policy unchanged after rejected update |
| 7    | Malformed Redis message logged as warn, policy unchanged |
| 8    | Invalid Redis message rejected, `failedValidationCount++` |
| 9    | Final policy is identical to initial policy |

## Failure Indicators

- ❌ Any invalid policy is accepted and applied
- ❌ Partial corruption (e.g., shedThreshold changed but userTiers corrupted)
- ❌ Process crashes on invalid input
- ❌ No error/warn log emitted for rejected updates
- ❌ Malformed Redis message causes exception
