const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

/**
 * Debug script for SafeHaven JWT client assertion
 *
 * This script helps debug JWT generation issues by:
 * 1. Testing JWT creation with your private key
 * 2. Decoding the JWT to inspect payload
 * 3. Validating the signature if public key is available
 */

// Configuration - Update these values
const CONFIG = {
  // Your SafeHaven client ID
  CLIENT_ID: process.env.SAFEHAVEN_SANDBOX_CLIENT_ID || 'your-client-id-here',

  // Your private key (can be file path or the key itself)
  PRIVATE_KEY:
    process.env.SAFEHAVEN_SANDBOX_OAUTH_CLIENT_PRIVATE_KEY ||
    './path/to/your/private-key.pem',

  // Your public key for verification (optional)
  PUBLIC_KEY:
    process.env.SAFEHAVEN_SANDBOX_OAUTH_CLIENT_PUBLIC_KEY ||
    './path/to/your/public-key.pem',

  // Environment
  IS_SANDBOX: true,

  // Issuer URL (should match what's registered with SafeHaven)
  ISSUER: 'https://www.bridgepay.com.ng',
};

function loadKey(keyPath) {
  try {
    // If it looks like a file path, try to read it
    if (keyPath.includes('-----BEGIN') || keyPath.includes('-----END')) {
      return keyPath; // It's already the key content
    }

    // Try to read as file
    if (fs.existsSync(keyPath)) {
      return fs.readFileSync(keyPath, 'utf8');
    }

    // Try relative to script directory
    const relativePath = path.join(__dirname, keyPath);
    if (fs.existsSync(relativePath)) {
      return fs.readFileSync(relativePath, 'utf8');
    }

    throw new Error(`Key file not found: ${keyPath}`);
  } catch (error) {
    console.error(`Error loading key from ${keyPath}:`, error.message);
    return null;
  }
}

function generateJWT() {
  console.log('🔐 SafeHaven JWT Debug Tool\n');

  // Load private key
  const privateKey = loadKey(CONFIG.PRIVATE_KEY);
  if (!privateKey) {
    console.error('❌ Failed to load private key');
    return;
  }

  console.log('✅ Private key loaded successfully');
  console.log(
    `📝 Key format: ${privateKey.includes('RSA PRIVATE KEY') ? 'PKCS#1' : 'PKCS#8'}`,
  );
  console.log(`📏 Key length: ${privateKey.length} characters\n`);

  // Generate JWT payload
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 6 * 60 * 60; // 6 hours from now

  const payload = {
    iss: CONFIG.ISSUER,
    sub: CONFIG.CLIENT_ID,
    aud: CONFIG.IS_SANDBOX
      ? 'https://api.sandbox.safehavenmfb.com'
      : 'https://api.safehavenmfb.com',
    iat: now,
    exp: exp,
  };

  console.log('📋 JWT Payload:');
  console.log(JSON.stringify(payload, null, 2));
  console.log();

  try {
    // Generate JWT
    const token = jwt.sign(payload, privateKey, {
      algorithm: 'RS256',
      allowInsecureKeySizes: true,
    });

    console.log('✅ JWT generated successfully!');
    console.log(`📏 Token length: ${token.length} characters`);
    console.log(
      `🔍 Token preview: ${token.substring(0, 50)}...${token.substring(token.length - 20)}\n`,
    );

    // Decode JWT to verify structure
    const decoded = jwt.decode(token, { complete: true });
    console.log('🔍 Decoded JWT Header:');
    console.log(JSON.stringify(decoded.header, null, 2));
    console.log();

    console.log('🔍 Decoded JWT Payload:');
    console.log(JSON.stringify(decoded.payload, null, 2));
    console.log();

    // Try to verify with public key if available
    const publicKey = loadKey(CONFIG.PUBLIC_KEY);
    if (publicKey) {
      try {
        const verified = jwt.verify(token, publicKey, {
          algorithm: 'RS256',
          allowInsecureKeySizes: true,
        });
        console.log('✅ JWT signature verification: SUCCESS');
        console.log('🔐 Your key pair is valid!\n');
      } catch (verifyError) {
        console.log('❌ JWT signature verification: FAILED');
        console.log(`🚨 Error: ${verifyError.message}\n`);
      }
    } else {
      console.log(
        '⚠️  Public key not provided - skipping signature verification\n',
      );
    }

    // Output the complete token for testing
    console.log('📋 Complete JWT for testing:');
    console.log('─'.repeat(80));
    console.log(token);
    console.log('─'.repeat(80));
    console.log();

    // Provide curl command for testing
    console.log('🧪 Test with curl:');
    console.log(`curl -X POST ${payload.aud}/oauth2/token \\`);
    console.log(`  -H "Content-Type: application/x-www-form-urlencoded" \\`);
    console.log(`  -d "grant_type=client_credentials" \\`);
    console.log(`  -d "client_id=${CONFIG.CLIENT_ID}" \\`);
    console.log(
      `  -d "client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer" \\`,
    );
    console.log(`  -d "client_assertion=${token}"`);
  } catch (error) {
    console.error('❌ Failed to generate JWT:', error.message);
    console.error('🔍 Error details:', error);
  }
}

// Validation checks
function validateConfig() {
  console.log('🔍 Configuration Validation:\n');

  const checks = [
    {
      name: 'Client ID',
      value: CONFIG.CLIENT_ID,
      valid: !!CONFIG.CLIENT_ID && CONFIG.CLIENT_ID !== 'your-client-id-here',
    },
    {
      name: 'Private Key Path',
      value: CONFIG.PRIVATE_KEY,
      valid: !!CONFIG.PRIVATE_KEY,
    },
    { name: 'Issuer URL', value: CONFIG.ISSUER, valid: !!CONFIG.ISSUER },
    {
      name: 'Environment',
      value: CONFIG.IS_SANDBOX ? 'Sandbox' : 'Production',
      valid: true,
    },
  ];

  checks.forEach((check) => {
    const status = check.valid ? '✅' : '❌';
    console.log(`${status} ${check.name}: ${check.value}`);
  });

  console.log();

  const allValid = checks.every((check) => check.valid);
  if (!allValid) {
    console.log(
      '❌ Please update the CONFIG object in this script with your actual values\n',
    );
    return false;
  }

  return true;
}

// Main execution
if (validateConfig()) {
  generateJWT();
} else {
  console.log('💡 To use this script:');
  console.log('1. Update the CONFIG object with your actual values');
  console.log('2. Or set environment variables:');
  console.log('   - SAFEHAVEN_SANDBOX_CLIENT_ID');
  console.log('   - SAFEHAVEN_SANDBOX_OAUTH_CLIENT_PRIVATE_KEY');
  console.log('   - SAFEHAVEN_SANDBOX_OAUTH_CLIENT_PUBLIC_KEY (optional)');
}
