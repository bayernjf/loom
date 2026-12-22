import { AppError } from '../errors.js';

export const OPERATIONS = 'operations';
export const PRODUCT_REVIEWER = 'product_reviewer';
export const DICTIONARY_ADMIN = 'dictionary_admin';
export const INTERNAL_COMPLIANCE = 'internal_compliance';
export const WHITELIST_OWNER = 'whitelist_owner';
export const PLATFORM_ADMIN = 'platform_admin';

export const INTERNAL_ROLES = new Set([
  OPERATIONS,
  PRODUCT_REVIEWER,
  DICTIONARY_ADMIN,
  INTERNAL_COMPLIANCE,
  PLATFORM_ADMIN,
]);

export interface ActorLike {
  id: string;
  roles: string[];
}

export function requireAnyRole(actor: ActorLike, ...roles: string[]): void {
  if (!roles.some((role) => actor.roles.includes(role))) {
    throw new AppError(403, `requires one of roles: ${roles.join(', ')}`);
  }
}

export function hasAnyRole(actor: ActorLike, ...roles: string[]): boolean {
  return roles.some((role) => actor.roles.includes(role));
}
