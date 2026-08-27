'use strict';

const { RingBuffer } = require('../../src/telemetry/ringBuffer');

describe('RingBuffer', () => {
  // ─── Constructor Validation ──────────────────────────────
  describe('constructor', () => {
    it('should create a buffer with the given capacity', () => {
      const buf = new RingBuffer(10);
      expect(buf.capacity).toBe(10);
      expect(buf.length).toBe(0);
      expect(buf.isFull).toBe(false);
    });

    it('should throw on non-positive capacity', () => {
      expect(() => new RingBuffer(0)).toThrow(RangeError);
      expect(() => new RingBuffer(-5)).toThrow(RangeError);
      expect(() => new RingBuffer(1.5)).toThrow(RangeError);
    });
  });

  // ─── Push & Length ───────────────────────────────────────
  describe('push', () => {
    it('should increment length until full', () => {
      const buf = new RingBuffer(3);
      buf.push(10);
      expect(buf.length).toBe(1);
      buf.push(20);
      expect(buf.length).toBe(2);
      buf.push(30);
      expect(buf.length).toBe(3);
      expect(buf.isFull).toBe(true);
    });

    it('should not grow beyond capacity', () => {
      const buf = new RingBuffer(3);
      buf.push(10);
      buf.push(20);
      buf.push(30);
      buf.push(40); // overwrites oldest (10)
      expect(buf.length).toBe(3);
      expect(buf.isFull).toBe(true);
    });

    it('should overwrite oldest values when wrapping', () => {
      const buf = new RingBuffer(3);
      buf.push(10);
      buf.push(20);
      buf.push(30);
      buf.push(40); // overwrites 10
      buf.push(50); // overwrites 20
      expect(buf.toArray()).toEqual([30, 40, 50]);
    });
  });

  // ─── Get (Logical Indexing) ──────────────────────────────
  describe('get', () => {
    it('should return values by logical index (oldest = 0)', () => {
      const buf = new RingBuffer(5);
      buf.push(100);
      buf.push(200);
      buf.push(300);
      expect(buf.get(0)).toBe(100);
      expect(buf.get(1)).toBe(200);
      expect(buf.get(2)).toBe(300);
    });

    it('should return correct values after wrapping', () => {
      const buf = new RingBuffer(3);
      buf.push(1);
      buf.push(2);
      buf.push(3);
      buf.push(4); // overwrites 1
      expect(buf.get(0)).toBe(2); // oldest is now 2
      expect(buf.get(1)).toBe(3);
      expect(buf.get(2)).toBe(4); // newest
    });

    it('should return undefined for out-of-range indices', () => {
      const buf = new RingBuffer(5);
      buf.push(10);
      expect(buf.get(-1)).toBeUndefined();
      expect(buf.get(1)).toBeUndefined();
      expect(buf.get(100)).toBeUndefined();
    });
  });

  // ─── Latest ──────────────────────────────────────────────
  describe('latest', () => {
    it('should return the most recently pushed value', () => {
      const buf = new RingBuffer(5);
      buf.push(10);
      buf.push(20);
      buf.push(30);
      expect(buf.latest()).toBe(30);
    });

    it('should return undefined when buffer is empty', () => {
      const buf = new RingBuffer(5);
      expect(buf.latest()).toBeUndefined();
    });
  });

  // ─── toArray ─────────────────────────────────────────────
  describe('toArray', () => {
    it('should return an empty array for empty buffer', () => {
      const buf = new RingBuffer(5);
      expect(buf.toArray()).toEqual([]);
    });

    it('should return values oldest → newest after wrapping', () => {
      const buf = new RingBuffer(3);
      for (let i = 1; i <= 7; i++) {
        buf.push(i * 10);
      }
      // Buffer should contain [50, 60, 70]
      expect(buf.toArray()).toEqual([50, 60, 70]);
    });
  });

  // ─── Percentile ──────────────────────────────────────────
  describe('percentile', () => {
    it('should return 0 for empty buffer', () => {
      const buf = new RingBuffer(10);
      expect(buf.percentile(99)).toBe(0);
    });

    it('should return the only value for single-element buffer', () => {
      const buf = new RingBuffer(10);
      buf.push(42);
      expect(buf.percentile(50)).toBe(42);
      expect(buf.percentile(99)).toBe(42);
    });

    it('should compute p50 (median) correctly', () => {
      const buf = new RingBuffer(5);
      [10, 20, 30, 40, 50].forEach(v => buf.push(v));
      expect(buf.percentile(50)).toBe(30);
    });

    it('should compute p99 correctly for a larger dataset', () => {
      const buf = new RingBuffer(100);
      for (let i = 1; i <= 100; i++) {
        buf.push(i);
      }
      const p99 = buf.percentile(99);
      // p99 of [1..100] should be very close to 99.01
      expect(p99).toBeGreaterThanOrEqual(99);
      expect(p99).toBeLessThanOrEqual(100);
    });

    it('should throw on invalid percentile values', () => {
      const buf = new RingBuffer(10);
      buf.push(1);
      expect(() => buf.percentile(-1)).toThrow(RangeError);
      expect(() => buf.percentile(101)).toThrow(RangeError);
    });

    it('should handle p0 and p100', () => {
      const buf = new RingBuffer(5);
      [10, 20, 30, 40, 50].forEach(v => buf.push(v));
      expect(buf.percentile(0)).toBe(10);
      expect(buf.percentile(100)).toBe(50);
    });
  });

  // ─── Median ──────────────────────────────────────────────
  describe('median', () => {
    it('should compute median correctly for odd count', () => {
      const buf = new RingBuffer(5);
      [3, 1, 4, 1, 5].forEach(v => buf.push(v));
      expect(buf.median()).toBe(3);
    });

    it('should interpolate median for even count', () => {
      const buf = new RingBuffer(4);
      [10, 20, 30, 40].forEach(v => buf.push(v));
      // median of [10, 20, 30, 40] → 25 (interpolation between 20 and 30)
      expect(buf.median()).toBe(25);
    });
  });

  // ─── Slope ───────────────────────────────────────────────
  describe('getSlope', () => {
    it('should return 0 for empty or single-element buffer', () => {
      const buf = new RingBuffer(10);
      expect(buf.getSlope(5)).toBe(0);
      buf.push(10);
      expect(buf.getSlope(5)).toBe(0);
    });

    it('should compute positive slope for increasing latency', () => {
      const buf = new RingBuffer(10);
      [10, 20, 30, 40, 50].forEach(v => buf.push(v));
      // slope over 4 samples: (50 - 10) / 4 = 10
      expect(buf.getSlope(4)).toBe(10);
    });

    it('should compute negative slope for decreasing latency', () => {
      const buf = new RingBuffer(10);
      [50, 40, 30, 20, 10].forEach(v => buf.push(v));
      // slope over 4 samples: (10 - 50) / 4 = -10
      expect(buf.getSlope(4)).toBe(-10);
    });

    it('should compute zero slope for constant latency', () => {
      const buf = new RingBuffer(10);
      [50, 50, 50, 50, 50].forEach(v => buf.push(v));
      expect(buf.getSlope(4)).toBe(0);
    });

    it('should clamp lookback to available data', () => {
      const buf = new RingBuffer(10);
      buf.push(10);
      buf.push(20);
      // Only 2 samples, lookback of 100 should be clamped to 1
      expect(buf.getSlope(100)).toBe(10);
    });

    it('should return 0 for lookback < 1', () => {
      const buf = new RingBuffer(10);
      buf.push(10);
      buf.push(20);
      expect(buf.getSlope(0)).toBe(0);
    });
  });

  // ─── Reset ───────────────────────────────────────────────
  describe('reset', () => {
    it('should clear all data without reallocating', () => {
      const buf = new RingBuffer(5);
      [10, 20, 30, 40, 50].forEach(v => buf.push(v));
      expect(buf.length).toBe(5);

      buf.reset();

      expect(buf.length).toBe(0);
      expect(buf.isFull).toBe(false);
      expect(buf.latest()).toBeUndefined();
      expect(buf.toArray()).toEqual([]);
      // Capacity should remain unchanged
      expect(buf.capacity).toBe(5);
    });

    it('should work correctly after reset + re-push', () => {
      const buf = new RingBuffer(3);
      buf.push(1);
      buf.push(2);
      buf.push(3);
      buf.reset();
      buf.push(100);
      buf.push(200);
      expect(buf.toArray()).toEqual([100, 200]);
      expect(buf.length).toBe(2);
    });
  });

  // ─── Edge Cases / Stress ─────────────────────────────────
  describe('edge cases', () => {
    it('should handle capacity of 1', () => {
      const buf = new RingBuffer(1);
      buf.push(42);
      expect(buf.length).toBe(1);
      expect(buf.isFull).toBe(true);
      expect(buf.latest()).toBe(42);
      buf.push(99);
      expect(buf.latest()).toBe(99);
      expect(buf.length).toBe(1);
    });

    it('should handle many wraps around the buffer', () => {
      const buf = new RingBuffer(3);
      for (let i = 0; i < 1000; i++) {
        buf.push(i);
      }
      expect(buf.length).toBe(3);
      expect(buf.toArray()).toEqual([997, 998, 999]);
    });
  });
});
