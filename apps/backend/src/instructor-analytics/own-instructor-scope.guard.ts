import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

/**
 * Rejects requests that name an `instructorId` other than the caller's own.
 *
 * Handlers always take the instructor identity from the JWT and never read this
 * parameter; the guard makes a cross-instructor attempt fail with a 403 instead
 * of silently answering with the caller's own data. It applies to admins too,
 * since these routes only ever describe the authenticated user.
 *
 * Must run after JwtAuthGuard, which populates `request.user`.
 */
@Injectable()
export class OwnInstructorScopeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { user, query } = context.switchToHttp().getRequest();
    const requested = query?.instructorId;
    if (requested === undefined) return true;

    // Repeated parameters (?instructorId=a&instructorId=b) arrive as an array.
    const ids: unknown[] = Array.isArray(requested) ? requested : [requested];
    const ownId = user?.id ?? user?.sub;
    if (!ownId || ids.some((id) => id !== ownId)) {
      throw new ForbiddenException(
        "You do not have permission to access another instructor's analytics",
      );
    }
    return true;
  }
}
