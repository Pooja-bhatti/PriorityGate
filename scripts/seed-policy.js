'use strict';

/**
 * seed-policy.js — Seed an initial policy configuration via the Admin API.
 *
 * Usage:
 *   ATS_ADMIN_API_KEY=mykey node scripts/seed-policy.js http://localhost:3000
 *   ATS_ADMIN_API_KEY=mykey node scripts/seed-policy.js http://localhost:3000 --reset
 *
 * Seeds the system with a production-ready policy configuration.
 * Useful for initial deployment setup, CI/CD pipelines, and disaster recovery.
 */

const http = require('http');
const https = require('https');

const args = process.argv.slice(2);
const baseUrl = args.find(a => a.startsWith('http')) || 'http://localhost:3000';
const doReset = args.includes('--reset');
const apiKey = process.env.ATS_ADMIN_API_KEY;

if (!apiKey) {
  console.error('❌ ATS_ADMIN_API_KEY environment variable is required.');
  console.error('   Usage: ATS_ADMIN_API_KEY=mykey node scripts/seed-policy.js <url>');
  process.exit(1);
}

/** Production-ready seed policy */
const SEED_POLICY = {
  shedThreshold: 0.35,
  userTiers: {
    premium: 1.0,
    standard: 0.5,
    guest: 0.1,
    bot: 0.05,
  },
  defaultUserTier: 'guest',
  weights: {
    userTier: 0.5,
    taskCriticality: 0.3,
    endpointCost: 0.2,
  },
  retryAfterSeconds: 5,
  auditBandwidthLimit: 20,
};

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const transport = url.protocol === 'https:' ? https : http;

    const options = {
      method,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      headers: {
        'X-Admin-Key': apiKey,
        'Content-Type': 'application/json',
      },
    };

    const req = transport.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });

    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function main() {
  console.log(`\n🌱 ATS Policy Seeder`);
  console.log('─'.repeat(50));
  console.log(`  Target: ${baseUrl}`);
  console.log(`  Action: ${doReset ? 'RESET to safe defaults' : 'SEED production policy'}`);
  console.log('─'.repeat(50));

  try {
    // Step 1: Health check
    console.log('\n[1/3] Checking health...');
    const health = await request('GET', '/admin/health');
    console.log(`  ✅ Server is ${health.body.state} (HTTP ${health.status})`);

    // Step 2: Apply policy
    if (doReset) {
      console.log('\n[2/3] Resetting to safe defaults...');
      const reset = await request('POST', '/admin/policy/reset');
      if (reset.status === 200) {
        console.log('  ✅ Policy reset to safe defaults');
      } else {
        console.error(`  ❌ Reset failed (HTTP ${reset.status}):`, reset.body);
        process.exit(1);
      }
    } else {
      console.log('\n[2/3] Applying seed policy...');
      console.log('  Policy:', JSON.stringify(SEED_POLICY, null, 2).split('\n').map((l, i) => i === 0 ? l : '  ' + l).join('\n'));
      const apply = await request('POST', '/admin/policy', SEED_POLICY);
      if (apply.status === 200) {
        console.log(`  ✅ Policy applied (broadcasted: ${apply.body.broadcasted})`);
      } else {
        console.error(`  ❌ Apply failed (HTTP ${apply.status}):`, apply.body);
        process.exit(1);
      }
    }

    // Step 3: Verify
    console.log('\n[3/3] Verifying active policy...');
    const verify = await request('GET', '/admin/policy');
    console.log('  Active policy:', JSON.stringify(verify.body.policy, null, 2).split('\n').map((l, i) => i === 0 ? l : '  ' + l).join('\n'));
    console.log(`  Redis available: ${verify.body.redisAvailable}`);
    console.log(`  Update count: ${verify.body.updateCount}`);

    console.log('\n✅ Seed complete.\n');
  } catch (err) {
    console.error(`\n❌ Error: ${err.message}`);
    console.error('  Is the ATS server running at', baseUrl, '?');
    process.exit(1);
  }
}

main();
