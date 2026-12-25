import { z } from 'zod';

/**
 * A driver's app login, as typed by dispatch.
 *
 * Mirrors the backend's rules so a mistake is explained in the window: a 400
 * from the server only says "Validation failed".
 */
export const driverPasswordSchema = z.object({
  // Never trimmed: the phone sends it exactly as the driver types it.
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must be at most 72 characters'),
});

export const driverLoginSchema = driverPasswordSchema.extend({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email('Enter a valid email address').max(160, 'Email must be at most 160 characters')),
});
