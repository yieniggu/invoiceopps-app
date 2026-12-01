import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

import {
  OrganizationRole,
  PlatformAdministrativeAuditEventType,
  type Prisma,
  type PrismaClient,
} from "../../generated/prisma/client.js";
import { logEvent } from "../../http/logging.js";
import { formatRut, parseRut } from "../../rut.js";
import {
  mapTransactionTimeout,
  runSerializable,
  TRANSACTION_TIMING,
} from "../../transactions.js";
import {
  PERMISSION_SELECT,
  permissionsOf,
  resolveEffectivePermissions,
  type InvoicePermissions,
} from "../groups/invoice-permissions.js";
import { isAcceptablePassword } from "./password-policy.js";

const scryptAsync = promisify(scrypt);
const PASSWORD_KEY_LENGTH = 64;
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** An authenticated request refreshes User.lastActiveAt at most this often. */
export const ACTIVITY_WRITE_INTERVAL_MS = 5 * 60 * 1000;
/**
 * A user counts as recently active when lastActiveAt falls inside this window;
 * it is wider than the write interval so throttling never hides activity.
 */
export const RECENT_ACTIVITY_WINDOW_MS = 15 * 60 * 1000;

/**
 * Whether lastActiveAt is inside the window. A disabled user is never reported
 * as recently active, whatever lastActiveAt says; the timestamp itself is
 * exposed as is, so clients can show how long ago the user was active.
 */
export function isRecentlyActive(
  lastActiveAt: Date | null,
  disabledAt: Date | null = null,
) {
  return (
    disabledAt === null &&
    lastActiveAt !== null &&
    lastActiveAt.getTime() >= Date.now() - RECENT_ACTIVITY_WINDOW_MS
  );
}
const INVALID_CREDENTIALS = "Invalid credentials";
const UNAUTHENTICATED_MESSAGE = "Unauthenticated";
const DUMMY_PASSWORD_HASH = `scrypt$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(PASSWORD_KEY_LENGTH).toString("base64")}`;

export interface AuthUser {
  id: string;
  name: string;
  rut: string;
}

export interface AuthProfileGroup {
  group: { id: string; name: string };
  /** Flags of the group membership alone. */
  permissions: InvoicePermissions;
  /** The group membership flags only (write implies read); presentation only, the server decides. */
  effective: InvoicePermissions;
}

export interface AuthProfileMembership {
  organization: {
    id: string;
    name: string;
    slug: string;
    /** Absent (fakes, older callers) means off. */
    mlEnabled?: boolean;
  };
  role: OrganizationRole;
  /** Flags of the organization membership alone. */
  permissions: InvoicePermissions;
  groups: AuthProfileGroup[];
}

export interface AuthProfile extends AuthUser {
  email: string | null;
  username: string | null;
  mustChangePassword?: boolean;
  isPlatformAdministrator: boolean;
  memberships: AuthProfileMembership[];
}

export interface AuthService {
  login(input: { rut: string; password: string }): Promise<{
    sessionToken: string;
    user: AuthUser;
  }>;
  logout(sessionToken: string): Promise<void>;
  getProfile(sessionToken: string): Promise<AuthProfile>;
  updateProfile(
    sessionToken: string,
    input: { email?: string | null; username?: string | null },
  ): Promise<AuthProfile>;
  /** Resolves with the rotated session; fakes may resolve with nothing. */
  changePassword?(
    sessionToken: string,
    input: { currentPassword: string; newPassword: string },
  ): Promise<{ sessionToken: string } | void>;
}

export interface AuthServiceOptions {
  verifyPassword?: (password: string, passwordHash: string) => Promise<boolean>;
  now?: () => Date;
}

export class AuthError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409,
    message: string,
    /** Overrides the default status-derived public error code. */
    readonly code?:
      "PASSWORD_REUSE" | "INVALID_CURRENT_PASSWORD" | "USER_CONFLICT",
  ) {
    super(message);
  }
}

function parseLogin(input: { rut: unknown; password: unknown }) {
  if (typeof input.rut !== "string" || typeof input.password !== "string") {
    throw new AuthError(401, INVALID_CREDENTIALS);
  }

  try {
    return { password: input.password, rut: parseRut(input.rut) };
  } catch {
    throw new AuthError(401, INVALID_CREDENTIALS);
  }
}

export function hashSessionToken(sessionToken: string) {
  return createHash("sha256").update(sessionToken).digest("base64");
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const derivedKey = (await scryptAsync(
    password,
    salt,
    PASSWORD_KEY_LENGTH,
  )) as Buffer;

  return `scrypt$${salt.toString("base64")}$${derivedKey.toString("base64")}`;
}

async function verifyPassword(password: string, passwordHash: string) {
  const [algorithm, encodedSalt, encodedHash] = passwordHash.split("$");

  if (algorithm !== "scrypt" || !encodedSalt || !encodedHash) {
    return false;
  }

  const salt = Buffer.from(encodedSalt, "base64");
  const expectedHash = Buffer.from(encodedHash, "base64");

  if (salt.length !== 16 || expectedHash.length !== PASSWORD_KEY_LENGTH) {
    return false;
  }

  const actualHash = (await scryptAsync(
    password,
    salt,
    expectedHash.length,
  )) as Buffer;

  return (
    expectedHash.length === actualHash.length &&
    timingSafeEqual(expectedHash, actualHash)
  );
}

/**
 * A temporary credential is only usable until it expires: while a password
 * change is pending, a missing or past expiry means the credential is dead.
 */
export function temporaryPasswordExpired(
  user: {
    mustChangePassword: boolean;
    temporaryPasswordExpiresAt: Date | null;
  },
  at: Date,
) {
  return (
    user.mustChangePassword &&
    (!user.temporaryPasswordExpiresAt || user.temporaryPasswordExpiresAt <= at)
  );
}

/**
 * Locks User rows FOR NO KEY UPDATE in ascending id order in one statement, so
 * every caller that needs several users takes them in the same global order.
 * See the lock order in features/groups/locks.ts: User rows come first.
 *
 * NO KEY UPDATE, not UPDATE: it still excludes every other user lock and
 * every row update, but it does not conflict with the FOR KEY SHARE that a
 * foreign key to User (an invoice insert, a session or token create) takes.
 * With FOR UPDATE a credential change deadlocked against a Bearer write that
 * holds the ApiToken row FOR SHARE and then inserts an invoice. The User id
 * never changes and no User row is deleted, so the weaker lock loses nothing.
 */
export async function lockUsers(
  transaction: Prisma.TransactionClient,
  userIds: string[],
) {
  await transaction.$queryRaw`SELECT id FROM "User" WHERE id = ANY(${userIds}::text[]) ORDER BY id FOR NO KEY UPDATE`;
}

// Serializes every credential change, session creation and deactivation per
// user. Row locks need no schema change; the lock holder re-reads the state.
export async function lockUser(
  transaction: Prisma.TransactionClient,
  userId: string,
) {
  await lockUsers(transaction, [userId]);
}

export function createAuthService(
  prisma: PrismaClient,
  {
    verifyPassword: passwordVerifier = verifyPassword,
    now = () => new Date(),
  }: AuthServiceOptions = {},
): AuthService {
  // Best effort and throttled: a single conditional UPDATE, written only when
  // the stored value is missing or older than the write interval. A failure
  // never fails the request, and callers do not wait for it (it may queue
  // behind a user-row lock). A user disabled meanwhile is never written.
  // At most one write per user is pending in this process: while a write is
  // blocked on a lock, further reads of the same user do not queue more of them
  // (each would hold a pooled connection until the lock frees).
  const pendingActivity = new Map<string, Promise<void>>();
  function recordActivity(userId: string, lastActiveAt: Date | null, at: Date) {
    const threshold = new Date(at.getTime() - ACTIVITY_WRITE_INTERVAL_MS);
    if (lastActiveAt && lastActiveAt >= threshold) return;
    if (pendingActivity.has(userId)) return;
    const write = writeActivity(userId, threshold, at).finally(() => {
      pendingActivity.delete(userId);
    });
    pendingActivity.set(userId, write);
  }

  async function writeActivity(userId: string, threshold: Date, at: Date) {
    try {
      await prisma.user.updateMany({
        where: {
          id: userId,
          disabledAt: null,
          OR: [{ lastActiveAt: null }, { lastActiveAt: { lt: threshold } }],
        },
        data: { lastActiveAt: at },
      });
    } catch {
      logEvent("warn", "auth.activity_write_failed", {
        feature: "auth",
        action: "record_activity",
        targetUserId: userId,
      });
    }
  }

  async function getProfile(sessionToken: string): Promise<AuthProfile> {
    const session = await prisma.session.findUnique({
      where: { tokenHash: hashSessionToken(sessionToken) },
      select: {
        expiresAt: true,
        user: {
          select: {
            id: true,
            name: true,
            rut: true,
            email: true,
            username: true,
            mustChangePassword: true,
            disabledAt: true,
            lastActiveAt: true,
            platformAdministrator: { select: { id: true } },
            memberships: {
              orderBy: [
                { organization: { slug: "asc" } },
                { organizationId: "asc" },
              ],
              select: {
                role: true,
                ...PERMISSION_SELECT,
                organization: {
                  select: {
                    id: true,
                    name: true,
                    slug: true,
                    enabled: true,
                    mlEnabled: true,
                  },
                },
                groupMemberships: {
                  orderBy: [{ group: { name: "asc" } }, { groupId: "asc" }],
                  select: {
                    ...PERMISSION_SELECT,
                    group: { select: { id: true, name: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    const at = now();
    if (!session || session.expiresAt <= at || session.user.disabledAt) {
      throw new AuthError(401, UNAUTHENTICATED_MESSAGE);
    }

    recordActivity(session.user.id, session.user.lastActiveAt, at);

    const { memberships, ...user } = session.user;
    const onboardingComplete = !user.mustChangePassword;

    return {
      id: user.id,
      name: user.name,
      rut: formatRut(user.rut),
      email: user.email,
      username: user.username,
      mustChangePassword: user.mustChangePassword,
      isPlatformAdministrator: user.platformAdministrator !== null,
      memberships: memberships.map((membership) => {
        const organizationMembership = {
          permissions: permissionsOf(membership),
        };
        return {
          organization: {
            id: membership.organization.id,
            name: membership.organization.name,
            slug: membership.organization.slug,
            mlEnabled: membership.organization.mlEnabled,
          },
          role: membership.role,
          permissions: organizationMembership.permissions,
          groups: membership.groupMemberships.map((groupMembership) => {
            const groupPermissions = {
              permissions: permissionsOf(groupMembership),
            };
            return {
              group: {
                id: groupMembership.group.id,
                name: groupMembership.group.name,
              },
              permissions: groupPermissions.permissions,
              effective: resolveEffectivePermissions({
                organizationEnabled: membership.organization.enabled,
                onboardingComplete,
                organizationMembership,
                groupMembership: groupPermissions,
                scope: "group",
              }),
            };
          }),
        };
      }),
    };
  }

  async function logout(sessionToken: string): Promise<void> {
    const result = await prisma.session.deleteMany({
      where: {
        tokenHash: hashSessionToken(sessionToken),
        expiresAt: { gt: now() },
      },
    });

    if (result.count !== 1) {
      throw new AuthError(401, UNAUTHENTICATED_MESSAGE);
    }
  }

  return {
    async login(input) {
      const login = parseLogin(input);
      const user = await prisma.user.findUnique({
        where: { rut: login.rut },
        select: {
          id: true,
          name: true,
          rut: true,
          passwordHash: true,
          mustChangePassword: true,
          temporaryPasswordExpiresAt: true,
          disabledAt: true,
        },
      });

      const passwordHash = user?.passwordHash ?? DUMMY_PASSWORD_HASH;
      const passwordMatches = await passwordVerifier(
        login.password,
        passwordHash,
      );

      if (
        !user?.passwordHash ||
        !passwordMatches ||
        user.disabledAt ||
        temporaryPasswordExpired(user, now())
      ) {
        throw new AuthError(401, INVALID_CREDENTIALS);
      }

      const sessionToken = randomBytes(32).toString("base64url");
      // The password was verified outside the transaction (scrypt is slow);
      // under the user lock the credential is re-read and must be unchanged.
      await mapTransactionTimeout(
        () =>
          prisma.$transaction(async (transaction) => {
            await lockUser(transaction, user.id);
            const current = await transaction.user.findUnique({
              where: { id: user.id },
              select: {
                rut: true,
                passwordHash: true,
                mustChangePassword: true,
                temporaryPasswordExpiresAt: true,
                disabledAt: true,
              },
            });
            const at = now();
            // A RUT change revokes credentials under this same lock: a login that
            // authenticated with the old RUT must not leave a session behind.
            if (
              !current ||
              current.disabledAt ||
              current.rut !== user.rut ||
              current.passwordHash !== user.passwordHash ||
              temporaryPasswordExpired(current, at)
            ) {
              throw new AuthError(401, INVALID_CREDENTIALS);
            }

            const expiresAt = new Date(at.getTime() + SESSION_LIFETIME_MS);
            await transaction.session.create({
              data: {
                tokenHash: hashSessionToken(sessionToken),
                userId: user.id,
                expiresAt:
                  current.mustChangePassword &&
                  current.temporaryPasswordExpiresAt
                    ? new Date(
                        Math.min(
                          expiresAt.getTime(),
                          current.temporaryPasswordExpiresAt.getTime(),
                        ),
                      )
                    : expiresAt,
              },
            });
            // Also commits a write on the locked User row: SERIALIZABLE admin
            // transactions that locked it after their snapshot abort and retry.
            await transaction.user.update({
              where: { id: user.id },
              data: { lastActiveAt: at },
            });
          }, TRANSACTION_TIMING),
        "login",
      );

      return {
        sessionToken,
        user: { id: user.id, name: user.name, rut: formatRut(user.rut) },
      };
    },
    logout,
    getProfile,
    async updateProfile(sessionToken, input) {
      const profile = await getProfile(sessionToken);
      let user;
      try {
        user = await prisma.user.update({
          where: { id: profile.id },
          data: input,
          select: { email: true, username: true },
        });
      } catch (error) {
        // Another user already has that email or username.
        if ((error as { code?: unknown }).code === "P2002") {
          throw new AuthError(
            409,
            "Email or username already in use",
            "USER_CONFLICT",
          );
        }
        throw error;
      }

      return { ...profile, ...user };
    },
    async changePassword(sessionToken, input) {
      if (
        typeof input.currentPassword !== "string" ||
        typeof input.newPassword !== "string" ||
        !isAcceptablePassword(input.newPassword)
      ) {
        throw new AuthError(400, "Invalid password change");
      }
      const session = await prisma.session.findUnique({
        where: { tokenHash: hashSessionToken(sessionToken) },
        select: {
          userId: true,
          expiresAt: true,
          user: {
            select: {
              passwordHash: true,
              mustChangePassword: true,
              temporaryPasswordExpiresAt: true,
              disabledAt: true,
            },
          },
        },
      });
      if (
        !session ||
        session.expiresAt <= now() ||
        session.user.disabledAt ||
        !session.user.passwordHash ||
        temporaryPasswordExpired(session.user, now())
      ) {
        throw new AuthError(401, UNAUTHENTICATED_MESSAGE);
      }
      const currentHash = session.user.passwordHash;
      if (!(await passwordVerifier(input.currentPassword, currentHash))) {
        // The session is valid; only the typed current password is wrong, so
        // this must not look like an expired session (401) to the client.
        throw new AuthError(
          400,
          "The current password is incorrect.",
          "INVALID_CURRENT_PASSWORD",
        );
      }
      if (await passwordVerifier(input.newPassword, currentHash)) {
        throw new AuthError(
          400,
          "The new password must differ from the current one.",
          "PASSWORD_REUSE",
        );
      }
      const newHash = await hashPassword(input.newPassword);
      const newSessionToken = randomBytes(32).toString("base64url");
      const tokenHash = hashSessionToken(sessionToken);

      // Retried on a deadlock or lost race: a concurrent Bearer write holds the
      // ApiToken row share lock that the token revocation below must wait for.
      await runSerializable(
        () =>
          prisma.$transaction(async (transaction) => {
            await lockUser(transaction, session.userId);
            // Re-verify under the lock: a concurrent change or logout invalidates
            // this attempt instead of reviving the old credential or session.
            const user = await transaction.user.findUnique({
              where: { id: session.userId },
              select: {
                passwordHash: true,
                mustChangePassword: true,
                temporaryPasswordExpiresAt: true,
                disabledAt: true,
              },
            });
            const activeSession = await transaction.session.findUnique({
              where: { tokenHash },
              select: { expiresAt: true },
            });
            const at = now();
            if (
              !user ||
              user.disabledAt ||
              user.passwordHash !== currentHash ||
              temporaryPasswordExpired(user, at) ||
              !activeSession ||
              activeSession.expiresAt <= at
            ) {
              throw new AuthError(401, UNAUTHENTICATED_MESSAGE);
            }

            await transaction.user.update({
              where: { id: session.userId },
              data: {
                passwordHash: newHash,
                mustChangePassword: false,
                temporaryPasswordExpiresAt: null,
              },
            });
            await transaction.session.deleteMany({
              where: { userId: session.userId },
            });
            await transaction.session.create({
              data: {
                tokenHash: hashSessionToken(newSessionToken),
                userId: session.userId,
                expiresAt: new Date(at.getTime() + SESSION_LIFETIME_MS),
              },
            });
            await transaction.apiToken.updateMany({
              where: { userId: session.userId, revokedAt: null },
              data: { revokedAt: at },
            });
            await transaction.platformAdministrativeAuditEvent.create({
              data: {
                type: PlatformAdministrativeAuditEventType.PASSWORD_CHANGED,
                actorUserId: session.userId,
                targetUserId: session.userId,
              },
            });
          }),
        undefined,
        "auth.changePassword",
      );

      return { sessionToken: newSessionToken };
    },
  };
}
