/**
 * Drivers — the courier roster.
 *
 * A driver and their app login are created together on the Drivers tab, with the
 * email and password dispatch types (`/api/users/drivers`). Types alias the API
 * DTOs, the same as `serviceLevel.ts` and `client.ts`.
 */
import type {
  CreateDriverPayload,
  DriverAccountDto,
  DriverDetailDto,
  DriverDocKind,
  DriverDocumentsDto,
  DriverDto,
  SetDriverPasswordPayload,
  UnlinkedDriverDto,
  UpdateDriverPayload,
} from '@/lib/api';

export type Driver = DriverDto;
export type DriverDetail = DriverDetailDto;
export type DriverDocuments = DriverDocumentsDto;
export type DriverInput = CreateDriverPayload;
export type DriverPasswordInput = SetDriverPasswordPayload;
export type DriverAccount = DriverAccountDto;
export type DriverPatch = UpdateDriverPayload;
export type UnlinkedDriver = UnlinkedDriverDto;
export type { DriverDocKind };

/**
 * Deleting a driver erases who delivered what, so the server refuses once they
 * have any history. The console offers Delete only when it would succeed.
 */
export function canDelete(driver: Driver): boolean {
  return driver.activeLoad === 0;
}

/** "On shift" · "Off shift" · "Inactive" — employment beats availability. */
export function shiftLabel(driver: Driver): string {
  if (!driver.active) return 'Inactive';
  return driver.onShift ? 'On shift' : 'Off shift';
}
