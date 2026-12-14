import { describe, expect, it } from 'vitest';
import { parsePort } from '../../../server';

describe('Karya Batch 3 — Server PORT Selection & Validation', () => {
  it('1. Returns default port 3000 when PORT is missing, undefined, null, or empty', () => {
    expect(parsePort(undefined)).toBe(3000);
    expect(parsePort(null as unknown as string)).toBe(3000);
    expect(parsePort('')).toBe(3000);
    expect(parsePort('   ')).toBe(3000);
  });

  it('2. Accepts PORT=3000 correctly', () => {
    expect(parsePort('3000')).toBe(3000);
  });

  it('3. Accepts PORT=8080 correctly (previously rejected and forced 3000)', () => {
    expect(parsePort('8080')).toBe(8080);
  });

  it('4. Accepts other valid ports across the valid TCP port range (1-65535)', () => {
    expect(parsePort('80')).toBe(80);
    expect(parsePort('443')).toBe(443);
    expect(parsePort('5000')).toBe(5000);
    expect(parsePort('65535')).toBe(65535);
  });

  it('5. Falls back to default port 3000 on non-numeric or malformed values', () => {
    expect(parsePort('abc')).toBe(3000);
    expect(parsePort('NaN')).toBe(3000);
    expect(parsePort('3000.5')).toBe(3000);
    expect(parsePort('3000px')).toBe(3000);
  });

  it('6. Falls back to default port 3000 on out-of-range port numbers', () => {
    expect(parsePort('0')).toBe(3000);
    expect(parsePort('-1')).toBe(3000);
    expect(parsePort('65536')).toBe(3000);
    expect(parsePort('99999')).toBe(3000);
    expect(parsePort('-8080')).toBe(3000);
  });

  it('7. Respects custom defaultPort argument if provided', () => {
    expect(parsePort(undefined, 4000)).toBe(4000);
    expect(parsePort('invalid', 8000)).toBe(8000);
  });
});
