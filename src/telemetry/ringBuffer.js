'use strict';

/**
 * RingBuffer — A constant-memory, O(1) circular buffer for storing
 * latency samples used by the Health Monitor.
 *
 * Unlike a dynamic array or sliding window, this never allocates
 * beyond its initial capacity. When full, the oldest sample is
 * silently overwritten.
 *
 * Supports:
 *   - push(value)       — O(1) insert
 *   - percentile(p)     — O(N log N) via sort (N is buffer capacity, not traffic volume)
 *   - getSlope(lookback) — O(1) slope over last `lookback` samples
 *   - median()          — O(N log N) convenience method
 */
class RingBuffer {
  /**
   * @param {number} capacity — Maximum number of samples to retain.
   */
  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError('RingBuffer capacity must be a positive integer');
    }

    this._capacity = capacity;
    this._buffer = new Float64Array(capacity); // pre-allocated, zero-filled
    this._head = 0;     // next write index
    this._count = 0;    // number of samples written (capped at capacity)
  }

  /**
   * Current number of samples stored.
   */
  get length() {
    return this._count;
  }

  /**
   * Maximum number of samples this buffer can hold.
   */
  get capacity() {
    return this._capacity;
  }

  /**
   * Whether the buffer has been filled at least once.
   */
  get isFull() {
    return this._count === this._capacity;
  }

  /**
   * Push a new sample into the buffer. O(1).
   * Overwrites the oldest sample if the buffer is full.
   *
   * @param {number} value — The latency sample (in ms).
   */
  push(value) {
    this._buffer[this._head] = value;
    this._head = (this._head + 1) % this._capacity;
    if (this._count < this._capacity) {
      this._count++;
    }
  }

  /**
   * Retrieve the sample at a given logical index (0 = oldest, count-1 = newest).
   * Returns undefined if index is out of range.
   *
   * @param {number} logicalIndex
   * @returns {number|undefined}
   */
  get(logicalIndex) {
    if (logicalIndex < 0 || logicalIndex >= this._count) {
      return undefined;
    }
    // Oldest sample is at (_head - _count + capacity) % capacity
    const start = (this._head - this._count + this._capacity) % this._capacity;
    const physicalIndex = (start + logicalIndex) % this._capacity;
    return this._buffer[physicalIndex];
  }

  /**
   * Get the most recently pushed value.
   * @returns {number|undefined}
   */
  latest() {
    if (this._count === 0) {
      return undefined;
    }
    return this._buffer[(this._head - 1 + this._capacity) % this._capacity];
  }

  /**
   * Return all stored values as a plain array, ordered oldest → newest.
   * @returns {number[]}
   */
  toArray() {
    const result = new Array(this._count);
    for (let i = 0; i < this._count; i++) {
      result[i] = this.get(i);
    }
    return result;
  }

  /**
   * Compute the p-th percentile of stored values (0–100).
   * Uses linear interpolation between adjacent ranks.
   *
   * Complexity: O(N log N) where N = buffer capacity — not traffic volume.
   *
   * @param {number} p — Percentile (0–100), e.g. 99 for p99.
   * @returns {number} The percentile value, or 0 if buffer is empty.
   */
  percentile(p) {
    if (this._count === 0) {
      return 0;
    }
    if (p < 0 || p > 100) {
      throw new RangeError('Percentile must be between 0 and 100');
    }

    // Copy and sort (do not mutate the ring buffer)
    const sorted = this.toArray().sort((a, b) => a - b);
    const rank = (p / 100) * (sorted.length - 1);
    const lower = Math.floor(rank);
    const upper = Math.ceil(rank);

    if (lower === upper) {
      return sorted[lower];
    }

    // Linear interpolation
    const fraction = rank - lower;
    return sorted[lower] + fraction * (sorted[upper] - sorted[lower]);
  }

  /**
   * Compute the median of stored values.
   * @returns {number}
   */
  median() {
    return this.percentile(50);
  }

  /**
   * Compute the slope (rate of change) over the last `lookback` samples.
   *
   * slope = (latest_value - value_N_samples_ago) / lookback
   *
   * A positive slope means latency is increasing (system degrading).
   * A negative slope means latency is decreasing (system recovering).
   *
   * @param {number} lookback — Number of samples to look back.
   * @returns {number} Slope in ms/sample, or 0 if insufficient data.
   */
  getSlope(lookback) {
    if (this._count < 2 || lookback < 1) {
      return 0;
    }
    const effectiveLookback = Math.min(lookback, this._count - 1);
    const newest = this.get(this._count - 1);
    const older = this.get(this._count - 1 - effectiveLookback);
    return (newest - older) / effectiveLookback;
  }

  /**
   * Reset the buffer to empty state without reallocating memory.
   */
  reset() {
    this._head = 0;
    this._count = 0;
    // Float64Array retains allocation — no GC pressure
  }
}

module.exports = { RingBuffer };
