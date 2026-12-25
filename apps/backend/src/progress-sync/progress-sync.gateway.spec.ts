import type { JwtService } from '@nestjs/jwt';
import type { ConfigService } from '@nestjs/config';
import type { Server, Socket } from 'socket.io';
import { WsJwtGuard } from '../auth/ws-jwt.guard';

/**
 * The workspace resolves `@nestjs/websockets` to an ESM-only package that this
 * CommonJS Jest run cannot `require`. The gateway only needs the decorators at
 * framework wiring time (metadata the spec never exercises), so they are
 * stubbed here and the spec drives the gateway methods directly.
 */
jest.mock('@nestjs/websockets', () => ({
  WebSocketGateway: () => (target: unknown) => target,
  OnGatewayConnection: () => (target: unknown) => target,
  OnGatewayDisconnect: () => (target: unknown) => target,
  OnGatewayInit: () => (target: unknown) => target,
  WebSocketServer: () => () => undefined,
  SubscribeMessage: () => (descriptor?: unknown) => descriptor,
  MessageBody: () => () => undefined,
  ConnectedSocket: () => () => undefined,
}));

import { ProgressSyncGateway } from './progress-sync.gateway';

type EmitSpy = jest.Mock;
type RoomEmitter = { emit: EmitSpy };

type SocketStub = {
  id: string;
  handshake: { auth?: { token?: string }; headers?: { authorization?: string } };
  data: Record<string, unknown>;
  join: jest.Mock;
  emit: EmitSpy;
  disconnect: jest.Mock;
  to: jest.Mock<RoomEmitter>;
};

function makeSocket(id: string, token?: string): SocketStub {
  const roomEmitter: RoomEmitter = { emit: jest.fn() };
  return {
    id,
    handshake: token ? { auth: { token } } : {},
    data: {},
    join: jest.fn(),
    emit: jest.fn(),
    disconnect: jest.fn(),
    to: jest.fn(() => roomEmitter),
  };
}

/**
 * Returns the room name passed to the last `server.to(...)` call.
 */
function lastRoom(server: { to: jest.Mock<RoomEmitter> }): string {
  return server.to.mock.calls[server.to.mock.calls.length - 1][0];
}

describe('ProgressSyncGateway authentication and scoping (#1541)', () => {
  let verify: jest.Mock;
  let gateway: ProgressSyncGateway;
  let server: { to: jest.Mock<RoomEmitter>; sockets: { sockets: Map<string, unknown> } };

  beforeEach(() => {
    verify = jest.fn();

    const configService = {
      get: jest.fn().mockReturnValue(undefined),
    } as unknown as ConfigService;

    server = {
      to: jest.fn().mockReturnValue({ emit: jest.fn() }),
      sockets: { sockets: new Map<string, unknown>() },
    };

    gateway = new ProgressSyncGateway(
      configService,
      new WsJwtGuard({ verify } as unknown as JwtService),
    );
    (gateway as unknown as { server: Server }).server = server as unknown as Server;
  });

  describe('handleConnection', () => {
    it('rejects a connection without a token with a 401 signal and a disconnect', async () => {
      const client = makeSocket('socket-anon');

      await gateway.handleConnection(client as unknown as Socket);

      expect(client.emit).toHaveBeenCalledWith('sync:error', {
        code: 401,
        statusCode: 401,
        message: 'Missing WebSocket authentication token',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
      expect(gateway.getSessionCount('user-1')).toBe(0);
    });

    it('rejects an invalid or expired token with a 401 signal', async () => {
      verify.mockImplementation(() => {
        throw new Error('jwt expired');
      });
      const client = makeSocket('socket-bad', 'expired-token');

      await gateway.handleConnection(client as unknown as Socket);

      expect(client.emit).toHaveBeenCalledWith(
        'sync:error',
        expect.objectContaining({ statusCode: 401 }),
      );
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
    });

    it('authenticates a valid token, stores userId on client.data and joins only their room', async () => {
      verify.mockReturnValue({ sub: 'user-1' });
      const client = makeSocket('socket-1', 'valid-token');

      await gateway.handleConnection(client as unknown as Socket);

      expect(client.data.userId).toBe('user-1');
      expect(client.join).toHaveBeenCalledTimes(1);
      expect(client.join).toHaveBeenCalledWith('progress:user-1');
      expect(client.emit).toHaveBeenCalledWith(
        'sync:connected',
        expect.objectContaining({ sessionId: 'socket-1', activeSessions: 1 }),
      );
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('caps concurrent sessions per user and rejects the excess socket', async () => {
      verify.mockReturnValue({ sub: 'user-capped' });

      for (let i = 0; i < 5; i += 1) {
        const client = makeSocket(`socket-${i}`, 'valid-token');
        await gateway.handleConnection(client as unknown as Socket);
      }
      expect(gateway.getSessionCount('user-capped')).toBe(5);

      const sixth = makeSocket('socket-5', 'valid-token');
      await gateway.handleConnection(sixth as unknown as Socket);

      expect(sixth.emit).toHaveBeenCalledWith(
        'error',
        expect.objectContaining({ message: expect.stringContaining('Maximum session limit') }),
      );
      expect(sixth.disconnect).toHaveBeenCalled();
      expect(gateway.getSessionCount('user-capped')).toBe(5);
    });
  });

  describe('handleProgressUpdate', () => {
    it('answers unauthenticated sockets with a 401 error instead of broadcasting', async () => {
      const client = makeSocket('socket-anon');

      await gateway.handleProgressUpdate(client as unknown as Socket, {
        courseId: 'course-1',
        progressPct: 40,
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      expect(client.emit).toHaveBeenCalledWith(
        'sync:error',
        expect.objectContaining({ statusCode: 401 }),
      );
      expect(client.to).not.toHaveBeenCalled();
    });

    it('broadcasts an authenticated update only inside the sender user room', async () => {
      verify.mockReturnValue({ sub: 'user-1' });
      const client = makeSocket('socket-1', 'valid-token');
      await gateway.handleConnection(client as unknown as Socket);

      await gateway.handleProgressUpdate(client as unknown as Socket, {
        courseId: 'course-1',
        progressPct: 55,
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      expect(client.to).toHaveBeenCalledWith('progress:user-1');
      const room = client.to.mock.results[0].value;
      expect(room.emit).toHaveBeenCalledWith(
        'sync:progress',
        expect.objectContaining({ courseId: 'course-1', progressPct: 55, sourceSocketId: 'socket-1' }),
      );
      expect(client.emit).toHaveBeenCalledWith(
        'sync:ack',
        expect.objectContaining({ courseId: 'course-1' }),
      );
    });
  });

  describe('cross-user event isolation', () => {
    it('emits progress.updated only to the room of the affected user', async () => {
      verify.mockReturnValueOnce({ sub: 'user-a' }).mockReturnValueOnce({ sub: 'user-b' });

      const clientA = makeSocket('socket-a', 'token-a');
      const clientB = makeSocket('socket-b', 'token-b');
      await gateway.handleConnection(clientA as unknown as Socket);
      await gateway.handleConnection(clientB as unknown as Socket);

      gateway.handleProgressUpdatedEvent({
        userId: 'user-a',
        courseId: 'course-1',
        progressPct: 80,
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      expect(server.to).toHaveBeenCalledTimes(1);
      expect(server.to).toHaveBeenCalledWith('progress:user-a');
      expect(lastRoom(server)).toBe('progress:user-a');
      expect(server.to.mock.results[0].value.emit).toHaveBeenCalledWith(
        'sync:progress',
        expect.objectContaining({ authoritative: true, courseId: 'course-1' }),
      );

      gateway.handleProgressUpdatedEvent({
        userId: 'user-b',
        courseId: 'course-2',
        progressPct: 10,
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      expect(server.to).toHaveBeenCalledTimes(2);
      expect(server.to).toHaveBeenLastCalledWith('progress:user-b');
      expect(server.to.mock.calls.map((call) => call[0])).toEqual([
        'progress:user-a',
        'progress:user-b',
      ]);
    });

    it('keeps broadcastProgressUpdate scoped to the requested user room', () => {
      gateway.broadcastProgressUpdate('user-b', {
        courseId: 'course-9',
        progressPct: 25,
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      expect(server.to).toHaveBeenCalledTimes(1);
      expect(server.to).toHaveBeenCalledWith('progress:user-b');
      expect(server.to.mock.results[0].value.emit).toHaveBeenCalledWith(
        'sync:progress',
        expect.objectContaining({ courseId: 'course-9', authoritative: true }),
      );
    });
  });

  describe('handleDisconnect', () => {
    it('removes the socket from the user session bookkeeping', async () => {
      verify.mockReturnValue({ sub: 'user-1' });
      const client = makeSocket('socket-1', 'valid-token');
      await gateway.handleConnection(client as unknown as Socket);
      expect(gateway.getSessionCount('user-1')).toBe(1);

      gateway.handleDisconnect(client as unknown as Socket);

      expect(gateway.getSessionCount('user-1')).toBe(0);
    });

    it('is a no-op for sockets that never authenticated', () => {
      const client = makeSocket('socket-anon');
      expect(() =>
        gateway.handleDisconnect(client as unknown as Socket),
      ).not.toThrow();
    });
  });
});
