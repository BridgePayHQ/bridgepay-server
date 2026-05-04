# BridgePay Real-Time Notifications: Frontend Implementation Guide

This guide explains how to connect to the BridgePay notification system using WebSockets (Socket.io) and how to consume the notification history API using Axios.

## 📡 WebSocket Integration

The notification system uses **Socket.io** on the `/notifications` namespace.

### 1. Installation
Ensure you have the Socket.io client library installed:

```bash
npm install socket.io-client
# or
yarn add socket.io-client
```

### 2. Establishing a Connection
To connect, you must provide a valid JWT `accessToken` in the `auth` object.

**Note:** The base connection URL is the domain root, while the namespace is `/notifications`.

```typescript
import { io, Socket } from 'socket.io-client';

// For WebSockets, connect to the base domain (without /api/v1 prefix)
// Example: https://staging-api.bridgepay.com.ng/notifications
const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL || 'https://staging-api.bridgepay.com.ng';

const socket: Socket = io(`${SOCKET_URL}/notifications`, {
  auth: {
    token: accessToken // Your JWT access token
  }
});

socket.on('connect', () => {
  console.log('Connected to notifications gateway');
});

socket.on('connect_error', (error) => {
  console.error('Connection failed:', error.message);
});
```

### 3. Listening for Notifications
Listen for the `notification` event to receive real-time updates.

```typescript
interface NotificationPayload {
  id: string;
  activity_type: 'transfer_success' | 'transfer_failed' | 'kyc_update' | 'system';
  title: string;
  message: string;
  createdAt: string;
  is_read: boolean;
  metadata?: Record<string, any>;
}

socket.on('notification', (data: NotificationPayload) => {
  console.log('New notification received:', data);
});
```

---

## 📜 Notification History API (Axios)

Use the REST API to fetch historical notifications for the notification center.

### ⚠️ Implementation Note for Agents
The REST API endpoint follows the standard project orchestration. You **MUST** read the base API URL from your environment variables (e.g., `process.env.NEXT_PUBLIC_API_URL`), appending the `/notifications` path as per standard endpoint configuration.

```typescript
import axios from 'axios';

// Standard REST API orchestration (using ENV variable)
const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL; 

async function fetchNotifications(page = 1, limit = 20) {
  try {
    const response = await axios.get(`${API_BASE_URL}/notifications`, {
      params: { page, limit },
      headers: {
        'Authorization': `Bearer ${accessToken}`
      }
    });
    
    const { status, data } = response.data;
    
    if (status === 'success') {
      return data; // Contains { docs, totalDocs, page, totalPages, ... }
    }
  } catch (error) {
    console.error('Error fetching notifications:', error);
    throw error;
  }
}
```

---

## 💡 Implementation Tips

1.  **Reconnection**: Socket.io handles reconnection automatically. If the connection is lost, it will attempt to reconnect and re-authenticate using the provided `auth` token.
2.  **Room Joining**: The server automatically places each connected user into a private room based on their `userId`. You do not need to emit any "join" events.
3.  **State Sync**: When a real-time notification arrives, prepending it to your local "notifications" state and incrementing an "unread count" badge is recommended.
4.  **Error Handling**: If the token expires, the server will disconnect the client. Ensure your frontend logic refreshes the token and updates the socket `auth` object before reconnecting.

```typescript
// Updating the token without creating a new socket instance
socket.auth.token = newAccessToken;
socket.disconnect().connect();
```
