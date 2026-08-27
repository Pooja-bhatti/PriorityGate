'use strict';

/**
 * test-token.js — Generate test JWT tokens for development and manual testing.
 *
 * Usage:
 *   node scripts/test-token.js                           # guest token
 *   node scripts/test-token.js --tier premium --sub u-1  # premium user
 *   node scripts/test-token.js --tier guest --expired     # expired token
 *
 * Output: A base64url-encoded JWT (no signature) usable as:
 *   Authorization: Bearer <token>
 */

const args = process.argv.slice(2);

function parseArgs(argv) {
  const opts = { tier: 'guest', sub: 'test-user-1', expired: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--tier' && argv[i + 1]) {
      opts.tier = argv[i + 1].toLowerCase();
      i++;
    } else if (argv[i] === '--sub' && argv[i + 1]) {
      opts.sub = argv[i + 1];
      i++;
    } else if (argv[i] === '--expired') {
      opts.expired = true;
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log(`
Usage: node scripts/test-token.js [options]

Options:
  --tier <tier>   User tier: premium, standard, guest (default: guest)
  --sub <subject> JWT subject / user ID (default: test-user-1)
  --expired       Generate an expired token (exp in the past)
  --help, -h      Show this help message

Examples:
  node scripts/test-token.js --tier premium --sub user-123
  node scripts/test-token.js --tier guest --expired
`);
      process.exit(0);
    }
  }
  return opts;
}

function base64url(str) {
  return Buffer.from(str)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function generateToken(opts) {
  const header = { alg: 'HS256', typ: 'JWT' };

  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: opts.sub,
    tier: opts.tier,
    iat: now,
    exp: opts.expired ? now - 3600 : now + 86400, // -1h or +24h
  };

  const headerB64 = base64url(JSON.stringify(header));
  const payloadB64 = base64url(JSON.stringify(payload));
  // Signature is a placeholder — ATS does not verify signatures
  const signatureB64 = base64url('test-signature-placeholder');

  return `${headerB64}.${payloadB64}.${signatureB64}`;
}

const opts = parseArgs(args);
const token = generateToken(opts);

console.log('\n🔑 Generated JWT Token');
console.log('─'.repeat(60));
console.log(`  Tier:    ${opts.tier}`);
console.log(`  Sub:     ${opts.sub}`);
console.log(`  Expired: ${opts.expired}`);
console.log('─'.repeat(60));
console.log(`\nToken:\n  ${token}`);
console.log(`\ncurl usage:`);
console.log(`  curl -H "Authorization: Bearer ${token}" http://localhost:3000/checkout`);
console.log('');
