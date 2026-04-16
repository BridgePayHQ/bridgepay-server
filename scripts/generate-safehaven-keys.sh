#!/bin/bash

# SafeHaven RSA Key Generation Script
# This script generates a 2048-bit RSA key pair and X.509 certificate for SafeHaven JWT authentication

echo "🔐 SafeHaven RSA Key & X.509 Certificate Generation Script"
echo "=========================================================="
echo ""

# Check if OpenSSL is available
if ! command -v openssl &> /dev/null; then
    echo "❌ Error: OpenSSL is not installed or not in PATH"
    echo "Please install OpenSSL first"
    exit 1
fi

# Create keys directory if it doesn't exist
mkdir -p keys

# Generate private key (1024 bits as per SafeHaven specification)
echo "🔑 Generating 1024-bit RSA private key..."
echo "   Command: openssl genrsa -out keys/privatekey.pem 1024"
openssl genrsa -out keys/privatekey.pem 1024

if [ $? -eq 0 ]; then
    echo "✅ Private key generated successfully: keys/privatekey.pem"
else
    echo "❌ Failed to generate private key"
    exit 1
fi

# Generate X.509 certificate (as required by SafeHaven)
echo "🔑 Generating X.509 certificate for SafeHaven..."
echo "   Command: openssl req -new -x509 -key keys/privatekey.pem -out keys/publickey.cer -days 1825"
openssl req -new -x509 -key keys/privatekey.pem -out keys/publickey.cer -days 1825 -subj "/CN=SafeHaven-OAuth"

if [ $? -eq 0 ]; then
    echo "✅ X.509 certificate generated successfully: keys/publickey.cer"
else
    echo "❌ Failed to generate X.509 certificate"
    exit 1
fi

# Also generate standard public key for reference
echo "🔑 Generating standard public key for reference..."
echo "   Command: openssl rsa -in keys/privatekey.pem -pubout -out keys/publickey.pem"
openssl rsa -in keys/privatekey.pem -pubout -out keys/publickey.pem

if [ $? -eq 0 ]; then
    echo "✅ Public key generated successfully: keys/publickey.pem"
else
    echo "❌ Failed to generate public key"
    exit 1
fi

echo ""
echo "✅ SafeHaven Official Commands Used"
echo "==================================="
echo ""
echo "Using SafeHaven's official key generation commands:"
echo "✅ openssl genrsa -out privatekey.pem 1024"
echo "✅ openssl req -new -x509 -key privatekey.pem -out publickey.cer -days 1825"
echo ""
echo "Commands executed:"
echo "   openssl genrsa -out keys/privatekey.pem 1024"
echo "   openssl req -new -x509 -key keys/privatekey.pem -out keys/publickey.cer -days 1825 -subj \"/CN=SafeHaven-OAuth\""
echo ""
echo "🏦 SafeHaven Dashboard Setup"
echo "============================"
echo ""
echo "IMPORTANT: SafeHaven requires an X.509 certificate (not just a public key):"
echo ""
echo "1. 📱 Log into your SafeHaven dashboard"
echo "2. 🔧 Navigate to your OAuth application settings"
echo "3. 📤 Upload the X.509 certificate file: keys/publickey.cer"
echo "4. 📝 Note down your Client ID"
echo "5. ✅ Ensure the environment URLs match:"
echo "   - Sandbox: https://api.sandbox.safehavenmfb.com"
echo "   - Production: https://api.safehavenmfb.com"
echo ""
echo "📋 X.509 Certificate Content"
echo "============================"
echo ""
echo "Upload this X.509 certificate content to SafeHaven dashboard:"
echo ""
cat keys/publickey.cer
echo ""
echo "📋 Environment Variable Setup"
echo "============================"
echo ""
echo "Copy the following to your .env file:"
echo ""
echo "# SafeHaven Sandbox OAuth Configuration"
echo "SAFEHAVEN_SANDBOX_CLIENT_ID=your_client_id_here"
echo 'SAFEHAVEN_SANDBOX_OAUTH_CLIENT_PRIVATE_KEY="'$(cat keys/privatekey.pem | tr '\n' '\\n')'"'
echo ""
echo "# SafeHaven Production OAuth Configuration (when ready)"
echo "SAFEHAVEN_CLIENT_ID=your_production_client_id_here"
echo 'SAFEHAVEN_OAUTH_CLIENT_PRIVATE_KEY="'$(cat keys/privatekey.pem | tr '\n' '\\n')'"'
echo ""
echo "📝 Next Steps:"
echo "=============="
echo ""
echo "1. 🔑 Upload keys/publickey.cer (X.509 certificate) to SafeHaven dashboard"
echo "2. 📝 Replace 'your_client_id_here' with your actual SafeHaven client ID"
echo "3. 🔄 Restart your application to test the new configuration"
echo ""
echo "🔍 File Types Generated:"
echo "======================="
echo ""
echo "📄 keys/privatekey.pem  → Private key for JWT signing (keep secret)"
echo "📄 keys/publickey.cer   → X.509 certificate for SafeHaven dashboard upload"
echo "📄 keys/publickey.pem   → Standard public key (for reference only)"
echo ""
echo "🔍 Troubleshooting:"
echo "=================="
echo ""
echo "If you get 'Not a valid public key/redirect uri' error:"
echo "- ✅ Ensure you uploaded the .cer file (X.509 certificate), not .pem"
echo "- ✅ Verify the client ID matches exactly (no extra spaces)"
echo "- ✅ Check that you're using the correct environment (sandbox/production)"
echo "- ✅ Ensure redirect URI is configured in SafeHaven dashboard"
echo ""
echo "🔒 Security Reminders:"
echo "====================="
echo ""
echo "- 🚫 Add keys/ to your .gitignore file"
echo "- 🔐 Use different certificates for production and sandbox environments"
echo "- 🔄 Rotate certificates periodically for security"
echo "- 🚫 Never commit private keys to version control"
echo ""
echo "✅ Key generation and X.509 certificate creation complete!"
echo ""
echo "📖 For detailed troubleshooting, see: docs/SAFEHAVEN_TROUBLESHOOTING.md" 