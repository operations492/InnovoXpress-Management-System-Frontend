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

/** "On shift" · "Off shift" · "Inactive" — employment beats availability. */
export function shiftLabel(driver: Driver): string {
  if (!driver.active) return 'Inactive';
  return driver.onShift ? 'On shift' : 'Off shift';
}

/* ------------------------------------------------------- the Drivers page */

export type DriverTab = 'all' | 'inhouse' | 'normal' | 'onshift' | 'offshift' | 'inactive';

export const DRIVER_TABS: { value: DriverTab; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'inhouse', label: 'In-house' },
  { value: 'normal', label: 'Normal' },
  { value: 'onshift', label: 'On shift' },
  { value: 'offshift', label: 'Off shift' },
  { value: 'inactive', label: 'Inactive' },
];

/**
 * Every tab but Inactive holds active drivers only, so In-house + Normal = All
 * and On shift + Off shift = All.
 */
export function inDriverTab(d: Driver, tab: DriverTab): boolean {
  if (tab === 'inactive') return !d.active;
  if (!d.active) return false;
  switch (tab) {
    case 'all':
      return true;
    case 'inhouse':
      return d.inHouse;
    case 'normal':
      return !d.inHouse;
    case 'onshift':
      return d.onShift;
    case 'offshift':
      return !d.onShift;
  }
}

export function driverTabCounts(drivers: Driver[]): Record<DriverTab, number> {
  const count = (tab: DriverTab) => drivers.filter((d) => inDriverTab(d, tab)).length;
  return {
    all: count('all'),
    inhouse: count('inhouse'),
    normal: count('normal'),
    onshift: count('onshift'),
    offshift: count('offshift'),
    inactive: count('inactive'),
  };
}

const digitsOf = (text: string) => text.replace(/\D/g, '');

/** By name, External ID, phone or login email. A phone is found however it is written. */
export function searchDrivers(drivers: Driver[], text: string): Driver[] {
  const needle = text.trim().toLowerCase();
  if (!needle) return drivers;
  // Only for a text that is a phone number: the "02" of "D02" is in half the phones.
  const digits = /^[\d\s()+.-]+$/.test(needle) ? digitsOf(needle) : '';
  return drivers.filter(
    (d) =>
      [d.name, d.code, d.mobile, d.loginEmail].some((v) => v?.toLowerCase().includes(needle)) ||
      (digits !== '' && digitsOf(d.mobile ?? '').includes(digits)),
  );
}

/** On shift first, then by name. */
export function sortDrivers(drivers: Driver[]): Driver[] {
  const off = (d: Driver) => (d.active && d.onShift ? 0 : 1);
  return [...drivers].sort((a, b) => off(a) - off(b) || a.name.localeCompare(b.name));
}
