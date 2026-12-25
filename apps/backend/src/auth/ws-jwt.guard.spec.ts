import { UnauthorizedException } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import type { Socket } from 'socket.io';
import { WsJwtGuard, extractWsToken } from './ws-jwt.guard';

type Handshake = {
  auth?: { token?: unknown };
  headers?: { authorization?: string };
};

function makeSocket(handshake: Handshake): Socket {
  return { handshake, data: {} } as unknown as Socket;
}

describe('WsJwtGuard', () => {
  let verify: jest.Mock;
  let guard: WsJwtGuard;

  beforeEach(() => {
    verify = jest.fn();
    guard = new WsJwtGuard({ verify } as unknown as JwtService);
  });

  describe('extractWsToken', () => {
    it('prefers the handshake auth token', () => {
      const client = makeSocket({
        auth: { token: 'auth-token' },
        headers: { authorization: 'Bearer header-token' },
      });

      expect(extractWsToken(client)).toBe('auth-token');
    });

    it('falls back to the Authorization Bearer header used by the REST API', () => {
      const client = makeSocket({ headers: { authorization: 'Bearer header-token' } });

      expect(extractWsToken(client)).toBe('header-token');
    });

    it('returns undefined when neither source carries a token', () => {
      expect(extractWsToken(makeSocket({}))).toBeUndefined();
      expect(extractWsToken(makeSocket({ auth: {}, headers: {} }))).toBeUndefined();
      expect(extractWsToken(makeSocket({ auth: { token: '' } }))).toBeUndefined();
    });
  });

  describe('authenticate', () => {
    it('verifies the token and stores userId on client.data', () => {
      verify.mockReturnValue({ sub: 'user-1', email: 'user@example.com' });
      const client = makeSocket({ auth: { token: 'valid-token' } });

      expect(guard.authenticate(client)).toEqual({ userId: 'user-1' });
      expect(verify).toHaveBeenCalledWith('valid-token');
      expect((client as { data: { userId?: string } }).data.userId).toBe('user-1');
    });

    it('accepts a bearer token supplied through the handshake headers', () => {
      verify.mockReturnValue({ sub: 'user-2' });
      const client = makeSocket({ headers: { authorization: 'Bearer header-token' } });

      expect(guard.authenticate(client)).toEqual({ userId: 'user-2' });
      expect(verify).toHaveBeenCalledWith('header-token');
    });

    it('throws 401 Unauthorized when no token is present', () => {
      expect(() => guard.authenticate(makeSocket({}))).toThrow(UnauthorizedException);
      expect(verify).not.toHaveBeenCalled();
    });

    it('throws 401 Unauthorized when the token fails verification', () => {
      verify.mockImplementation(() => {
        throw new Error('jwt expired');
      });
      const client = makeSocket({ auth: { token: 'expired-token' } });

      expect(() => guard.authenticate(client)).toThrow(UnauthorizedException);
    });

    it('throws 401 Unauthorized when the payload carries no subject', () => {
      verify.mockReturnValue({ email: 'user@example.com' });
      const client = makeSocket({ auth: { token: 'subjectless-token' } });

      expect(() => guard.authenticate(client)).toThrow(UnauthorizedException);
    });
  });

  describe('canActivate', () => {
    it('authenticates the ws client and allows the message', () => {
      verify.mockReturnValue({ sub: 'user-1' });
      const client = makeSocket({ auth: { token: 'valid-token' } });
      const context = {
        switchToWs: () => ({ getClient: () => client }),
      } as never;

      expect(guard.canActivate(context)).toBe(true);
      expect((client as { data: { userId?: string } }).data.userId).toBe('user-1');
    });
  });
});
