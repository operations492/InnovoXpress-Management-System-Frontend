import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setBusinessTimeZone, wallToMoment } from '@/domain/businessTime';
import { businessInstant, defaultImportDate, excelTimeText, parseTimeCell, resolveRowTimes } from './importTimes';

const DAY = '2026-12-24';
/** The four times as Toronto clock text (UTC-5 in December), in lifecycle order. */
const clock = (values: Parameters<typeof resolveRowTimes>[0], date = DAY) => {
  const { instants } = resolveRowTimes(values, date);
  if (!instants) return null;
  const at = (iso: string) => new Date(Date.parse(iso) - 5 * 3_600_000).toISOString().slice(5, 16);
  return [instants.pickupAfter, instants.pickupBefore, instants.deliverAfter, instants.deliverBefore].map(at);
};
const problems = (values: Parameters<typeof resolveRowTimes>[0]) => resolveRowTimes(values, DAY).problems;

afterEach(() => setBusinessTimeZone('America/Toronto'));

describe('parseTimeCell', () => {
  it.each([
    ['11:00', null, '11:00'],
    ['14:30:00', null, '14:30'],
    ['2 PM', null, '14:00'],
    ['9:05 a.m.', null, '09:05'],
    ['12:00 AM', null, '00:00'],
    ['2026-12-11', '2026-12-11', null],
    ['2026-12-11T14:00', '2026-12-11', '14:00'],
    ['Dec 11, 2026 2:30 PM', '2026-12-11', '14:30'],
    ['Friday, December 11, 2026 5:00 PM', '2026-12-11', '17:00'],
    ['11-Dec-26', '2026-12-11', null],
    ['12/25/2026 11:00', '2026-12-25', '11:00'],
    ['25/12/2026', '2026-12-25', null],
    ['12/12/2026', '2026-12-12', null],
    // An export's way of writing a date with no time.
    ['2026-12-11 00:00:00', '2026-12-11', null],
  ])('reads %s', (text, date, time) => {
    expect(parseTimeCell(text)).toEqual({ date, time });
  });

  it('never picks one of two dates', () => {
    expect(parseTimeCell('12/11/26')).toBe('ambiguous');
    expect(parseTimeCell('12/11/2026 11:00')).toBe('ambiguous');
  });

  it.each(['soon', '11', '1100', '9:00 - 11:00', '24:00', '13:00 PM', 'Dec 11', '2026-02-31', '2026-12-11T14:00:00Z'])(
    'refuses %s',
    (text) => expect(parseTimeCell(text)).toBe('unreadable'),
  );
});

describe('excelTimeText', () => {
  it('reads date, time and date-time cells, and repairs Excel fractions of a second', () => {
    expect(excelTimeText(new Date('1899-12-31T11:00:00Z'))).toBe('11:00');
    expect(excelTimeText(new Date('1904-01-01T11:00:00Z'))).toBe('11:00');
    expect(excelTimeText(new Date('2026-12-11T10:59:59.999Z'))).toBe('2026-12-11 11:00');
    expect(excelTimeText(new Date('1900-01-01T01:00:00Z'))).toBe(''); // 25:00, a duration
  });

  it.each(['23:59:29', '23:59:30', '23:59:59', '23:59:59.997', '23:59:59.999'])(
    'keeps an end-of-day %s on its own day',
    (time) => {
      expect(excelTimeText(new Date(`2026-12-26T${time}Z`))).toBe('2026-12-26 23:59');
      expect(excelTimeText(new Date(`1899-12-31T${time}Z`))).toBe('23:59');
    },
  );

  it('a real midnight is still the start of its day', () => {
    expect(excelTimeText(new Date('2026-12-26T00:00:00Z'))).toBe('2026-12-26 00:00');
    expect(excelTimeText(new Date('1899-12-31T00:00:00Z'))).toBe('00:00');
  });
});

describe('resolveRowTimes', () => {
  it('gives a row with no times the standard day, and says so', () => {
    expect(clock({})).toEqual(['12-24T09:00', '12-24T12:00', '12-24T12:00', '12-24T21:00']);
    expect(resolveRowTimes({}, DAY).standard).toBe(true);
  });

  it('fits the missing times around the ones given', () => {
    expect(clock({ deliverBefore: '11:00' })).toEqual(['12-24T09:00', '12-24T11:00', '12-24T09:00', '12-24T11:00']);
    expect(clock({ pickupAfter: '14:00' })).toEqual(['12-24T14:00', '12-24T21:00', '12-24T14:00', '12-24T21:00']);
    expect(clock({ pickupAfter: '22:00' })?.[3]).toBe('12-25T21:00');
    expect(resolveRowTimes({ deliverBefore: '11:00' }, DAY).standard).toBe(false);
  });

  it('noon on the edge of a window never makes one of no minutes', () => {
    expect(clock({ pickupAfter: '12:00' })).toEqual(['12-24T12:00', '12-24T21:00', '12-24T12:00', '12-24T21:00']);
    expect(clock({ deliverBefore: '12:00 PM' })).toEqual(['12-24T09:00', '12-24T12:00', '12-24T09:00', '12-24T12:00']);
  });

  it('says so when only the hour of the deadline is the standard one', () => {
    for (const deliverBefore of ['2026-12-26', '2026-12-26 00:00']) {
      expect(resolveRowTimes({ deliverBefore }, DAY)).toMatchObject({ deliverBefore: '2026-12-26T21:00', standard: true });
    }
    expect(resolveRowTimes({ deliverBefore: '2026-12-26 21:00' }, DAY).standard).toBe(false);
  });

  it('tells the operator what to do when the column holds no times at all', () => {
    expect(problems({ pickupAfter: 'Warehouse A' })).toEqual([
      "Pickup after can't be read (got \"Warehouse A\"). Write it like 14:30 or 2026-12-31 14:30. If that column is something else, set it to Don't import",
    ]);
  });

  it('a cell with its own date uses it; the rest stay on the file’s date where they can', () => {
    expect(clock({ deliverBefore: '2026-12-27 11:00' })).toEqual([
      '12-24T09:00',
      '12-24T12:00',
      '12-24T12:00',
      '12-27T11:00',
    ]);
    expect(clock({ deliverBefore: '2026-12-23' })).toEqual(['12-23T09:00', '12-23T12:00', '12-23T12:00', '12-23T21:00']);
    expect(clock({ pickupAfter: '2026-12-27 10:00' })?.[3]).toBe('12-27T21:00');
  });

  it('stops a deadline that leaves no time to collect, instead of inventing one', () => {
    expect(problems({ deliverBefore: '5:00' })).toEqual([
      'Deliver before is 5:00 AM, but pickup opens at 9:00 AM. Check AM or PM, or fill in Pickup after',
    ]);
    expect(problems({ pickupBefore: '8:30' })).toEqual([
      'Pickup before is 8:30 AM, but pickup opens at 9:00 AM. Check AM or PM, or fill in Pickup after',
    ]);
    expect(problems({ deliverBefore: '9:00' })).toHaveLength(1);
    expect(problems({ deliverBefore: '9:01' })).toEqual([]);
    // Early on a later day leaves plenty of time, and so does a Pickup after of its own.
    expect(problems({ deliverBefore: '2026-12-25 5:00' })).toEqual([]);
    expect(problems({ pickupAfter: '4:00', deliverBefore: '5:00' })).toEqual([]);
  });

  it('stops windows that contradict each other, and names every cell it cannot read', () => {
    expect(problems({ pickupAfter: '10:00', deliverBefore: '9:00' })).toEqual(['Delivery window ends before pickup opens']);
    expect(problems({ pickupAfter: '16:00', pickupBefore: '15:00' })).toEqual(['Pickup window ends before it starts']);
    expect(problems({ deliverAfter: '15:00', deliverBefore: '14:00' })).toEqual(['Delivery window ends before it starts']);
    expect(problems({ pickupAfter: '12/11/26', deliverBefore: 'soon' })).toHaveLength(2);
  });

  it('reads every time in the business zone', () => {
    setBusinessTimeZone('Asia/Karachi');
    expect(resolveRowTimes({ deliverBefore: '11:00' }, DAY).instants?.deliverBefore).toBe('2026-12-24T06:00:00.000Z');
  });
});

describe.each([
  ['America/Toronto', 300],
  ['Asia/Karachi', -300],
  ['Europe/London', 0],
])('on a computer set to %s', (tz, offset) => {
  beforeEach(() => {
    vi.stubEnv('TZ', tz);
    // Proof that the switch took hold; without it these would pass while testing one zone three times.
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(offset);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('reads the business clock, winter and summer', () => {
    expect(clock({ deliverBefore: '11:00' })).toEqual(['12-24T09:00', '12-24T11:00', '12-24T09:00', '12-24T11:00']);
    expect(businessInstant('2026-07-01', '11:00')?.toISOString()).toBe('2026-07-01T15:00:00.000Z');
  });

  it('keeps an hour that this computer’s own clock skips that night', () => {
    // London goes from 01:00 to 02:00 on 29 March 2026; Toronto does not.
    expect(businessInstant('2026-03-29', '01:30')?.toISOString()).toBe('2026-03-29T05:30:00.000Z');
    // Toronto goes from 02:00 to 03:00 on 8 March 2026; Karachi never does.
    setBusinessTimeZone('Asia/Karachi');
    expect(businessInstant('2026-03-08', '02:30')?.toISOString()).toBe('2026-03-07T21:30:00.000Z');
  });

  it('agrees with the rest of the console beside the business’s own clock changes', () => {
    // As picked in a time field: a local Date whose fields are the business clock.
    for (const [day, hour] of [[8, 1], [8, 3], [8, 4], [9, 9]] as const) {
      const time = `0${hour}:30`;
      expect(businessInstant(`2026-03-0${day}`, time)).toEqual(wallToMoment(new Date(2026, 2, day, hour, 30)));
    }
    expect(businessInstant('2026-11-01', '03:30')?.toISOString()).toBe('2026-11-01T08:30:00.000Z');
  });

  it('offers the business’s today, and tomorrow from 5 PM', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-24T21:59:00Z')); // 4:59 PM in Toronto
    expect(defaultImportDate()).toBe('2026-12-24');
    vi.setSystemTime(new Date('2026-12-31T22:00:00Z')); // 5:00 PM in Toronto
    expect(defaultImportDate()).toBe('2027-01-01');
  });
});
