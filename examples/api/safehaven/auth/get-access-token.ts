/**
 * Example of how to get an access token from SafeHaven API
 *
 * This example demonstrates how to use the SafeHaven auth resource to obtain
 * an access token using client credentials.
 */

import { SafeHavenService } from '../../../../src/common/http/safehaven/safehaven.service';
import { ConfigService } from '@nestjs/config';

// Example usage (inside a NestJS service)
async function getSafeHavenAccessTokenExample() {
  // Create a new SafeHavenService instance
  // In a real NestJS app, you would inject this service
  const configService = new ConfigService();
  const safeHavenService = new SafeHavenService(configService);

  try {
    // Define grant type and assertion type
    const grant_type = 'client_credentials';
    const client_assertion_type =
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

    // Get client assertion and client ID from environment config
    // These would typically be stored in your .env file
    const SH_CLIENT_ASSERTION =
      process.env.NODE_ENV === 'development'
        ? configService.get('SAFEHAVEN_SANDBOX_CLIENT_ASSERTION')
        : configService.get('SAFEHAVEN_CLIENT_ASSERTION');

    const SH_CLIENT_ID =
      process.env.NODE_ENV === 'development'
        ? configService.get('SAFEHAVEN_SANDBOX_CLIENT_ID')
        : configService.get('SAFEHAVEN_CLIENT_ID');

    console.log('Using client ID:', SH_CLIENT_ID);

    // Request payload for getting an access token using client credentials
    const tokenRequest = {
      grant_type,
      client_assertion_type,
      client_assertion: SH_CLIENT_ASSERTION,
      client_id: SH_CLIENT_ID,
    };

    // SafeHaven service handles the form encoding internally
    const tokenResponse = await safeHavenService
      .auth()
      .getAccessToken(tokenRequest);

    console.log('Access token obtained successfully');
    console.log('Token type:', tokenResponse.token_type);
    console.log('Expires in:', tokenResponse.expires_in, 'seconds');

    return tokenResponse;
  } catch (error) {
    console.error('Failed to get access token:', error.message);
    throw error;
  }
}

// Example of direct fetch implementation with form encoding
async function getTokenWithFetch() {
  try {
    // Define your credentials
    const SH_BASEURL =
      process.env.NODE_ENV !== 'production'
        ? 'https://api.sandbox.safehavenmfb.com'
        : 'https://api.safehavenmfb.com';

    const SH_OAUTH_CLIENT_ID =
      process.env.NODE_ENV !== 'production'
        ? process.env.SAFEHAVEN_SANDBOX_CLIENT_ID
        : process.env.SAFEHAVEN_CLIENT_ID;

    const SH_CLIENT_ASSERTION =
      process.env.NODE_ENV !== 'production'
        ? process.env.SAFEHAVEN_SANDBOX_CLIENT_ASSERTION
        : process.env.SAFEHAVEN_CLIENT_ASSERTION;

    const SH_CLIENT_ASSERTION_TYPE =
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
    const grant_type = 'client_credentials';

    // Log for debugging
    console.log('Using client ID:', SH_OAUTH_CLIENT_ID);

    // Create a credentials object with proper typing
    const credentials: Record<string, string> = {
      grant_type: grant_type,
      client_assertion_type: SH_CLIENT_ASSERTION_TYPE,
    };

    // Only add properties if they're defined
    if (SH_OAUTH_CLIENT_ID) {
      credentials['client_id'] = SH_OAUTH_CLIENT_ID;
    }

    if (SH_CLIENT_ASSERTION) {
      credentials['client_assertion'] = SH_CLIENT_ASSERTION;
    }

    // Convert credentials to form data format using URLSearchParams
    const formBody = new URLSearchParams();

    // Add each credential to the form data
    Object.entries(credentials).forEach(([key, value]) => {
      formBody.append(key, value);
    });

    // Make the request to SafeHaven
    const response = await fetch(`${SH_BASEURL}/oauth2/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: formBody.toString(),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        `HTTP error! status: ${response.status}, message: ${data.error_description || data.error}`,
      );
    }

    console.log('Token obtained successfully:', data);
    return data;
  } catch (error) {
    console.error('Error getting token:', error);
    throw error;
  }
}

// Example request and response

/*
REQUEST:
POST /oauth2/token HTTP/1.1
Host: api.sandbox.safehavenmfb.com
Content-Type: application/x-www-form-urlencoded;charset=UTF-8

grant_type=client_credentials&client_assertion_type=urn%3Aietf%3Aparams%3Aoauth%3Aclient-assertion-type%3Ajwt-bearer&client_assertion=eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJodHRwczovL2JyaWRnZXBheS5jb20ubmciLCJzdWIiOiIwYWZhMWNkYzIwMjhmOWIzYmVlYzk2OGMwMzViYjNhZiIsImF1ZCI6Imh0dHBzOi8vYXBpLnNhbmRib3guc2FmZWhhdmVubWZiLmNvbSIsImlhdCI6MTc0NzgxOTc3NSwiZXhwIjoiMTc3OTM1NTUyMiJ9.YJeHvq1dggnCPzsVc1ekegpO27nYSFG-mWwfSFCWR0g_6W4J6MQOMPTE95ZleGZl1pToOlHHF8IKJ5HEokbnXxlp1kE4Ow3e0DZ2vbqWUoWGKAIOa7xYcqqrZQAMaJNtq3k2oN3T4rzB8mtFjyC1vEzTgNY5VMp460PrrxI3qq8&client_id=0afa1cdc2028f9b3beec968c035bb3af

RESPONSE:
{
  "access_token": "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9...",
  "token_type": "Bearer",
  "expires_in": 3600
}
*/

export { getSafeHavenAccessTokenExample as default, getTokenWithFetch };
