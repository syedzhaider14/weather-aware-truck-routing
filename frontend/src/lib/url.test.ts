import { describe, expect, it } from 'vitest';

import { compactDuration, duration, mph, rate, zonedParts } from './format';
import { type TripForm, formToQuery, queryToForm } from './url';

describe('shareable trip links', () => {
  const form: TripForm = {
    origin: { label: 'Denver, CO', lat: 39.7392, lon: -104.9903 },
    destination: { label: 'Salt Lake City, UT', lat: 40.7608, lon: -111.891 },
    departureLocal: '2026-12-05T08:30',
    loadLbs: 42000,
    interval: 10,
    hos: false,
    windBasis: 'gust',
  };

  it('round-trips every field', () => {
    expect(queryToForm(formToQuery(form))).toEqual(form);
  });

  it('omits defaults to keep links short', () => {
    const q = formToQuery({ ...form, hos: true, windBasis: 'sustained' });
    expect(q).not.toContain('hos=');
    expect(q).not.toContain('wind=');
  });

  it('rejects links without both places and ignores invalid values', () => {
    expect(queryToForm('?from=Denver')).toBeNull();
    const parsed = queryToForm('?from=A&to=B&every=7&load=-5&depart=nope');
    expect(parsed).toEqual({ origin: { label: 'A' }, destination: { label: 'B' } });
  });
});

describe('formatting', () => {
  it('formats durations', () => {
    expect(duration(45 * 60)).toBe('45 min');
    expect(duration(10 * 3600)).toBe('10 h');
    expect(duration(8 * 3600 + 5 * 60)).toBe('8 h 05 m');
    expect(compactDuration(28 * 3600 + 19 * 60)).toBe('28h 19m');
  });

  it('splits a local time from its zone abbreviation', () => {
    const [main, zone] = zonedParts('2026-12-05T21:48:00Z', 'America/Denver');
    expect(main.replace(/\s/g, ' ')).toBe('Sat 2:48 PM');
    expect(zone).toBe('MST');
  });

  it('shows a missing forecast value as a dash, never as zero', () => {
    expect(rate(null)).toBe('–');
    expect(mph(null)).toBe('–');
    expect(rate(0)).toBe('0');
    expect(rate(0.004)).toBe('<0.01');
    expect(mph(41.6)).toBe('42');
  });
});
