import { describe, expect, it } from 'vitest';
import {
  DRIVER_TABS,
  driverTabCounts,
  inDriverTab,
  searchDrivers,
  sortDrivers,
  type Driver,
} from '../driver';

const driver = (name: string, over: Partial<Driver> = {}): Driver => ({
  id: name,
  name,
  code: null,
  mobile: null,
  active: true,
  activeLoad: 0,
  email: null,
  onShift: false,
  shiftStartedAt: null,
  shiftEndedAt: null,
  photoUrl: null,
  loginEmail: null,
  inHouse: false,
  defaultPassword: false,
  ...over,
});

const names = (drivers: Driver[]) => drivers.map((d) => d.name);

const AARON = driver('Aaron Mills', { inHouse: true, onShift: true });
const BILAL = driver('Bilal Aslam', {
  code: 'DRV-002',
  mobile: '+1 (647) 555-0112',
  loginEmail: 'Bilal@Example.com',
});
const DANA = driver('Dana Driver', { code: 'D02', onShift: true });
const GONE = driver('Gone Away', { active: false, inHouse: true });
const ALL = [GONE, DANA, BILAL, AARON];

describe('driver tabs', () => {
  it('counts a driver in every tab they are in, and an inactive one only in Inactive', () => {
    expect(driverTabCounts(ALL)).toEqual({
      all: 3,
      inhouse: 1,
      normal: 2,
      onshift: 2,
      offshift: 1,
      inactive: 1,
    });
    expect(DRIVER_TABS.filter((t) => inDriverTab(GONE, t.value)).map((t) => t.label)).toEqual([
      'Inactive',
    ]);
  });

  it('keeps an inactive driver out of On shift, whatever their shift says', () => {
    const left = driver('Left', { active: false, onShift: true });
    expect(inDriverTab(left, 'onshift')).toBe(false);
    expect(inDriverTab(left, 'inactive')).toBe(true);
  });
});

describe('searchDrivers', () => {
  it('finds by name, External ID and login email, ignoring case and outer spaces', () => {
    for (const text of ['bilal as', 'drv-002', ' BILAL@example ']) {
      expect(names(searchDrivers(ALL, text))).toEqual(['Bilal Aslam']);
    }
  });

  it('finds a phone however it is written', () => {
    for (const text of ['+1 (647)', '6475550112', '647 555 0112', '647.555']) {
      expect(names(searchDrivers(ALL, text))).toEqual(['Bilal Aslam']);
    }
  });

  it('does not look for the digits of an External ID in the phones', () => {
    expect(names(searchDrivers([...ALL, driver('Two', { mobile: '0200' })], 'd02'))).toEqual([
      'Dana Driver',
    ]);
  });

  it('gives everyone for an empty search', () => {
    expect(searchDrivers(ALL, '  ')).toEqual(ALL);
  });
});

describe('sortDrivers', () => {
  it('puts on shift first, then goes by name, and leaves the list it was given alone', () => {
    const given = [...ALL];
    expect(names(sortDrivers(given))).toEqual([
      'Aaron Mills',
      'Dana Driver',
      'Bilal Aslam',
      'Gone Away',
    ]);
    expect(given).toEqual(ALL);
  });
});
