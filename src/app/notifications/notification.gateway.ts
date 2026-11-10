import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { Logger } from '@nestjs/common';
import { UserRole } from '@common/enums/roles.enum';

/** The socket room every connected payment assistant joins. */
export const ASSISTANTS_ROOM = 'assistants';

@WebSocketGateway({
  cors: {
    origin:      true,
    credentials: true,
  },
  namespace: 'notifications',
})
export class NotificationGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(NotificationGateway.name);

  constructor(private readonly jwtService: JwtService) {}

  afterInit(server: Server) {
    server.use((socket, next) => {
      (async () => {
        try {
          const token = this.extractToken(socket);
          if (!token) {
            this.logger.warn(`Client ${socket.id} attempted to connect without token`);
            return next(new Error('Authentication error'));
          }

          const payload = await this.jwtService.verifyAsync<{ sub: string; roles?: string[] }>(token);
          // Attach userId (and roles) to the socket's data object for use in handleConnection
          (socket.data as { userId?: string }).userId = payload.sub;
          (socket.data as { roles?: string[] }).roles = payload.roles ?? [];
          next();
        } catch (error: unknown) {
          const errorMessage =
            error instanceof Error ? error.message : 'Unknown connection error';
          this.logger.error(`Middleware authentication error: ${errorMessage}`);
          next(new Error('Authentication error'));
        }
      })().catch(() => next(new Error('Authentication error')));
    });
  }

  async handleConnection(client: Socket) {
    const userId = (client.data as { userId?: string }).userId;
    if (userId) {
      // Join a room specific to the user
      await client.join(`user:${userId}`);
      // Payment assistants share one room, so a queue change (a request
      // funded, picked or released) reaches every assistant at once.
      const roles = (client.data as { roles?: string[] }).roles ?? [];
      if (roles.includes(UserRole.PAYMENT_ASSISTANT)) {
        await client.join(ASSISTANTS_ROOM);
      }
      this.logger.log(`User ${userId} connected to notifications gateway`);
    } else {
      // This should never happen due to the middleware, but serves as a fallback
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
   * Whether this person has at least one socket open (a BridgePay tab).
   * Used to send Web Push only when nothing on screen will show the alert.
   */
  async isConnected(userId: string): Promise<boolean> {
    try {
      const sockets = await this.server.in(`user:${userId}`).fetchSockets();
      return sockets.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Sends an event to everyone in a room (e.g. ASSISTANTS_ROOM).
   */
  sendToRoom(room: string, event: string, data: any) {
    this.server.to(room).emit(event, data);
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
