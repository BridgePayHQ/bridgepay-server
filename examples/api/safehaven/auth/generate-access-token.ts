/**
 * Example of how to generate a SafeHaven access token as a super admin
 *
 * This example demonstrates how to call the super admin endpoint to obtain
 * a SafeHaven access token.
 */

// Example HTTP request
/**
 * POST /api/master/safehaven/auth/token
 * Headers:
 * - Authorization: Bearer {jwt_token}
 * - Content-Type: application/json
 */

// Example response
/**
 * Status code: 201 Created
 * Response body:
 * {
 *   "access_token": "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIwYWZhMWNkYzIwMjhmOWIzYmVlYzk2OGMwMzViYjNhZiIsImlhdCI6MTY4MjUzMjM4OTAwMCwiZXhwIjoxNjgyNTM1OTg5MDAwfQ.YbHFv2cITR3NgzwR1H",
 *   "token_type": "Bearer",
 *   "expires_in": 3600,
 *   "generated_at": 1682532389000,
 *   "generated_at_formatted": "2023-04-26T12:33:09.000Z",
 *   "expires_at_formatted": "2023-04-26T13:33:09.000Z"
 * }
 */

// Example fetch usage in JavaScript
async function generateSafeHavenToken() {
  try {
    const response = await fetch(
      'https://api.bridgepay.com.ng/api/master/safehaven/auth/token',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer YOUR_SUPER_ADMIN_JWT_TOKEN',
          'Content-Type': 'application/json',
        },
      },
    );

    if (!response.ok) {
      throw new Error(`Error: ${response.status} - ${response.statusText}`);
    }

    const data = await response.json();
    console.log('SafeHaven token generated successfully:');
    console.log(`Access Token: ${data.access_token}`);
    console.log(`Token Type: ${data.token_type}`);
    console.log(`Expires In: ${data.expires_in} seconds`);
    console.log(`Generated At: ${data.generated_at_formatted}`);
    console.log(`Expires At: ${data.expires_at_formatted}`);

    return data;
  } catch (error) {
    console.error('Failed to generate SafeHaven token:', error);
    throw error;
  }
}

// Example Axios usage in TypeScript
/**
 * import axios from 'axios';
 *
 * async function generateSafeHavenToken() {
 *   try {
 *     const response = await axios.post(
 *       'https://api.bridgepay.com.ng/api/master/safehaven/auth/token',
 *       {},
 *       {
 *         headers: {
 *           'Authorization': `Bearer ${yourSuperAdminJwtToken}`
 *         }
 *       }
 *     );
 *
 *     console.log('SafeHaven token generated successfully:', response.data);
 *     return response.data;
 *   } catch (error) {
 *     console.error('Failed to generate SafeHaven token:', error);
 *     throw error;
 *   }
 * }
 */

// Example usage with NestJS HttpService
/**
 * @Injectable()
 * export class YourService {
 *   constructor(private httpService: HttpService) {}
 *
 *   async generateSafeHavenToken(): Promise<any> {
 *     try {
 *       const response = await this.httpService.axiosRef.post(
 *         'https://api.bridgepay.com.ng/api/master/safehaven/auth/token',
 *         {},
 *         {
 *           headers: {
 *             'Authorization': `Bearer ${yourSuperAdminJwtToken}`
 *           }
 *         }
 *       );
 *
 *       return response.data;
 *     } catch (error) {
 *       throw new Error(`Failed to generate SafeHaven token: ${error.message}`);
 *     }
 *   }
 * }
 */
