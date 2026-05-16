import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { Logger } from '@nestjs/common';

@WebSocketGateway({
  cors: {
    origin:      true,
    credentials: true,
  },
  namespace: 'notifications',
})
export class NotificationGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(NotificationGateway.name);

  constructor(private readonly jwtService: JwtService) {}

  async handleConnection(client: Socket) {
    try {
      const token = this.extractToken(client);
      if (!token) {
        this.logger.warn(`Client ${client.id} connected without token`);
        client.disconnect();
        return;
      }

      const payload = await this.jwtService.verifyAsync<{ sub: string }>(token);
      const userId = payload.sub;

      // Join a room specific to the user
      await client.join(`user:${userId}`);
      this.logger.log(`User ${userId} connected to notifications gateway`);
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown connection error';
      this.logger.error(`Connection error: ${errorMessage}`);
      client.disconnect();
    }
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  /**
   * Sends a notification to a specific user via WebSockets
   */
  sendToUser(userId: string, event: string, data: any) {
    this.server.to(`user:${userId}`).emit(event, data);
  }

  /**
   * Broadcasts a notification to all connected users
   */
  broadcast(event: string, data: any) {
    this.server.emit(event, data);
  }

  private extractToken(client: Socket): string | null {
    // Check both headers and auth object (from client side handshake)
    const auth = client.handshake.auth as Record<string, any>;
    const headers = client.handshake.headers as Record<string, any>;
    const token =
      (auth?.token as string | undefined) ||
      (headers['authorization'] as string | undefined)?.split(' ')[1];
    return token || null;
  }
}
