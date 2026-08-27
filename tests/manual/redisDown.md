# Manual Test Runbook: Redis Down Scenario

## Purpose

Verify that ATS fails open (continues serving traffic) when Redis becomes unavailable.

---

## Prerequisites

- ATS server running: `npm start`
- Redis running: `redis-server`
- Admin API key set: `ATS_ADMIN_API_KEY=test-key`
- `curl` available

---

## Test Steps

### 1. Verify Baseline (Redis UP)

```bash
# Confirm ATS is healthy and Redis is connected
curl -s -H "X-Admin-Key: test-key" http://localhost:3000/admin/policy | jq .

# Expected: { "policy": {...}, "redisAvailable": true, "updateCount": 0 }
```

### 2. Apply a Custom Policy via Admin API

```bash
curl -s -X POST \
  -H "X-Admin-Key: test-key" \
  -H "Content-Type: application/json" \
  -d '{"shedThreshold": 0.6}' \
  http://localhost:3000/admin/policy | jq .

# Expected: { "message": "Policy updated", "policy": { "shedThreshold": 0.6, ... } }
```

### 3. Kill Redis

```bash
# Stop Redis (the control plane connection will drop)
redis-cli shutdown

# OR kill the process
# pkill redis-server
```

### 4. Verify ATS Continues Operating

```bash
# Send a normal request — should still be served
curl -s -H "Authorization: Bearer $(node scripts/test-token.js --tier premium 2>/dev/null | grep 'Token:' | awk '{print $2}')" \
  http://localhost:3000/checkout

# Expected: 200 OK (not 503)
```

### 5. Verify Policy is Preserved (Cached)

```bash
curl -s -H "X-Admin-Key: test-key" http://localhost:3000/admin/policy | jq .

# Expected:
#   "policy.shedThreshold" = 0.6 (the custom policy we set in step 2)
#   "redisAvailable" = false
#   The policy should NOT have reverted to safe defaults
```

### 6. Verify Policy Updates Degrade Gracefully

```bash
curl -s -X POST \
  -H "X-Admin-Key: test-key" \
  -H "Content-Type: application/json" \
  -d '{"shedThreshold": 0.8}' \
  http://localhost:3000/admin/policy | jq .

# Expected: 200 OK — local update succeeds, "broadcasted": false
# The update applies locally but won't reach other nodes until Redis recovers
```

### 7. Restart Redis and Verify Reconnection

```bash
redis-server &

# Wait a few seconds for ATS to reconnect
sleep 5

curl -s -H "X-Admin-Key: test-key" http://localhost:3000/admin/policy | jq .

# Expected: "redisAvailable" = true
```

---

## Pass Criteria

| Step | Criterion |
|------|-----------|
| 4 | ATS serves requests with 200 OK (not 503/500) |
| 5 | Last custom policy is preserved in memory cache |
| 6 | Local policy updates succeed, `broadcasted: false` |
| 7 | Redis reconnection restores cluster sync capability |

## Failure Indicators

- ❌ ATS returns 503 for authenticated requests after Redis dies
- ❌ Policy reverts to safe defaults while cached policy exists
- ❌ Process crashes or throws unhandled exceptions
- ❌ ATS does not reconnect when Redis restarts
