import {
  Injectable,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Socket } from 'socket.io';

/**
 * Socket handshake shape used for token extraction. A browser client supplies
 * the JWT either via `io(url, { auth: { token } })` or, like the REST API,
 * through an `Authorization: Bearer <token>` header on the handshake request.
 */
type HandshakeWithAuth = {
  auth?: { token?: unknown };
  headers?: { authorization?: string };
};

export type AuthenticatedSocket = Socket & {
  data: { userId?: string } & Record<string, unknown>;
};

export function extractWsToken(client: Socket): string | undefined {
  const handshake = client.handshake as HandshakeWithAuth;

  const authToken = handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.length > 0) {
    return authToken;
  }

  const header = handshake.headers?.authorization;
  if (typeof header === 'string' && header.length > 0) {
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() === 'bearer' && token) {
      return token;
    }
    return header;
  }

  return undefined;
}

/**
 * Guards WebSocket traffic with the same JWT that protects the REST API.
 *
 * Applied to the `@SubscribeMessage` handlers of a gateway (and invoked
 * directly from `handleConnection`, because Nest does not run guards for the
 * connection hook). On success the authenticated user id is stored on
 * `client.data.userId` so handlers can scope every room and broadcast to that
 * user only (#1541).
 */
@Injectable()
export class WsJwtGuard {
  constructor(private readonly jwtService: JwtService) {}

  canActivate(context: ExecutionContext): boolean {
    const client = context.switchToWs().getClient<Socket>();
    this.authenticate(client);
    return true;
  }

  /**
   * Validates the handshake token and records the authenticated user id on
   * the socket. Throws `UnauthorizedException` so callers can reject the
   * connection with a 401 signal.
   */
  authenticate(client: Socket): { userId: string } {
    const token = extractWsToken(client);
    if (!token) {
      throw new UnauthorizedException('Missing WebSocket authentication token');
    }

    let payload: { sub?: unknown };
    try {
      payload = this.jwtService.verify<{ sub: string }>(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired WebSocket authentication token');
    }

    const userId = typeof payload?.sub === 'string' ? payload.sub : undefined;
    if (!userId) {
      throw new UnauthorizedException('WebSocket token payload has no subject');
    }

    const authenticated = client as AuthenticatedSocket;
    authenticated.data = { ...authenticated.data, userId };
    return { userId };
  }
}
