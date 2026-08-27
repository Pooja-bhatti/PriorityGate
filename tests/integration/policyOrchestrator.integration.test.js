'use strict';

const { PolicyOrchestrator } = require('../../src/control-plane/policyOrchestrator');
const { getSafePolicy, mergePolicy } = require('../../src/control-plane/safePolicy');
const { CHANNELS } = require('../../src/shared/constants');
const { PolicyValidationError } = require('../../src/shared/errors');

/**
 * Mock Redis clients for testing without a real Redis server.
 *
 * The mock subscriber uses EventEmitter-style callbacks to simulate
 * incoming Pub/Sub messages.
 */
function makeMockRedis() {
  const listeners = {};

  const subscriber = {
    _listeners: listeners,
    subscribe: jest.fn().mockResolvedValue(1),
    unsubscribe: jest.fn().mockResolvedValue(1),
    on(event, cb) {
      listeners[event] = cb;
    },
    // Helper: simulate incoming message from another instance
    simulateMessage(channel, message) {
      if (listeners['message']) {
        listeners['message'](channel, message);
      }
    },
  };

  const publisher = {
    ping: jest.fn().mockResolvedValue('PONG'),
    publish: jest.fn().mockResolvedValue(1),
  };

  return { subscriber, publisher };
}

describe('PolicyOrchestrator — Integration', () => {
  // ─── Standalone mode (no Redis) ──────────────────────────────
  describe('standalone mode (no Redis clients)', () => {
    it('should initialize with safe policy when no Redis is provided', () => {
      const orch = new PolicyOrchestrator();
      const policy = orch.getPolicy();
      expect(policy.shedThreshold).toBe(getSafePolicy().shedThreshold);
    });

    it('should accept initialPolicy override', () => {
      const orch = new PolicyOrchestrator({ initialPolicy: { shedThreshold: 0.6 } });
      expect(orch.getPolicy().shedThreshold).toBe(0.6);
    });

    it('should apply local update without broadcasting in standalone mode', async () => {
      const orch = new PolicyOrchestrator();
      await orch.connect(); // no-op in standalone

      const result = await orch.applyUpdate({ shedThreshold: 0.6 });
      expect(result.policy.shedThreshold).toBe(0.6);
      expect(result.broadcasted).toBe(false); // no Redis → not broadcast
    });

    it('should emit "policy:update" event on local update', async () => {
      const orch = new PolicyOrchestrator();
      const handler = jest.fn();
      orch.on('policy:update', handler);

      await orch.applyUpdate({ shedThreshold: 0.7 });

      expect(handler).toHaveBeenCalledTimes(1);
      const [newPolicy, update] = handler.mock.calls[0];
      expect(newPolicy.shedThreshold).toBe(0.7);
      expect(update.shedThreshold).toBe(0.7);
    });

    it('should reject invalid policy and throw PolicyValidationError', async () => {
      const orch = new PolicyOrchestrator();
      await expect(orch.applyUpdate({ shedThreshold: 5.0 }))
        .rejects.toThrow(PolicyValidationError);
    });

    it('should preserve existing policy keys on partial update', async () => {
      const orch = new PolicyOrchestrator({ initialPolicy: { shedThreshold: 0.5, retryAfterSeconds: 10 } });
      await orch.applyUpdate({ shedThreshold: 0.6 });

      const policy = orch.getPolicy();
      expect(policy.shedThreshold).toBe(0.6);
      expect(policy.retryAfterSeconds).toBe(10); // unchanged
    });

    it('should accumulate updateCount on each successful update', async () => {
      const orch = new PolicyOrchestrator();
      await orch.applyUpdate({ shedThreshold: 0.4 });
      await orch.applyUpdate({ shedThreshold: 0.5 });
      expect(orch.getSnapshot().updateCount).toBe(2);
    });
  });

  // ─── Redis mode ───────────────────────────────────────────────
  describe('with mocked Redis', () => {
    let orch;
    let subscriber;
    let publisher;

    beforeEach(async () => {
      const mocks = makeMockRedis();
      subscriber = mocks.subscriber;
      publisher = mocks.publisher;

      orch = new PolicyOrchestrator({ redisPublisher: publisher, redisSubscriber: subscriber });
      await orch.connect();
    });

    afterEach(async () => {
      await orch.shutdown();
    });

    it('should ping Redis on connect and mark as available', () => {
      expect(publisher.ping).toHaveBeenCalledTimes(1);
      expect(orch.getSnapshot().redisAvailable).toBe(true);
    });

    it('should subscribe to the policy update channel', () => {
      expect(subscriber.subscribe).toHaveBeenCalledWith(CHANNELS.POLICY_UPDATE);
    });

    it('should PUBLISH to Redis after a successful update', async () => {
      await orch.applyUpdate({ shedThreshold: 0.5 });
      expect(publisher.publish).toHaveBeenCalledWith(
        CHANNELS.POLICY_UPDATE,
        expect.stringContaining('"shedThreshold":0.5')
      );
    });

    it('should mark result.broadcasted = true when Redis is available', async () => {
      const result = await orch.applyUpdate({ shedThreshold: 0.4 });
      expect(result.broadcasted).toBe(true);
      expect(orch.getSnapshot().broadcastCount).toBe(1);
    });

    it('should apply remote update received via Pub/Sub', async () => {
      const handler = jest.fn();
      orch.on('policy:update', handler);

      // Simulate another instance publishing a policy update
      const remoteMessage = JSON.stringify({
        update: { shedThreshold: 0.8 },
        meta: { source: 'cluster_peer', operator: 'admin' },
        timestamp: Date.now(),
      });
      subscriber.simulateMessage(CHANNELS.POLICY_UPDATE, remoteMessage);

      expect(orch.getPolicy().shedThreshold).toBe(0.8);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('should ignore malformed JSON from Pub/Sub', () => {
      const handler = jest.fn();
      orch.on('policy:update', handler);

      subscriber.simulateMessage(CHANNELS.POLICY_UPDATE, 'not valid json{{{{');

      // Policy unchanged, no event emitted
      expect(handler).not.toHaveBeenCalled();
      expect(orch.getPolicy().shedThreshold).toBe(getSafePolicy().shedThreshold);
    });

    it('should reject invalid update received from Pub/Sub and increment failedValidationCount', () => {
      const badMessage = JSON.stringify({
        update: { shedThreshold: 999 }, // invalid value
        meta: {},
        timestamp: Date.now(),
      });
      subscriber.simulateMessage(CHANNELS.POLICY_UPDATE, badMessage);

      expect(orch.getSnapshot().failedValidationCount).toBe(1);
      expect(orch.getPolicy().shedThreshold).toBe(getSafePolicy().shedThreshold); // unchanged
    });

    it('should ignore Pub/Sub message with missing update field', () => {
      const handler = jest.fn();
      orch.on('policy:update', handler);

      subscriber.simulateMessage(CHANNELS.POLICY_UPDATE, JSON.stringify({ meta: {} }));
      expect(handler).not.toHaveBeenCalled();
    });

    it('should NOT re-broadcast a remote Pub/Sub update (prevent infinite loop)', async () => {
      // Apply one local update first (1 publish)
      await orch.applyUpdate({ shedThreshold: 0.4 });
      const publishCountBefore = publisher.publish.mock.calls.length;

      // Now receive a remote update
      const remoteMessage = JSON.stringify({
        update: { shedThreshold: 0.5 },
        meta: {},
        timestamp: Date.now(),
      });
      subscriber.simulateMessage(CHANNELS.POLICY_UPDATE, remoteMessage);

      // publish count should NOT have increased from the remote update
      expect(publisher.publish.mock.calls.length).toBe(publishCountBefore);
    });

    it('should fall back gracefully when Redis ping fails on connect', async () => {
      const failPublisher = { ping: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) };
      const orchFail = new PolicyOrchestrator({
        redisPublisher: failPublisher,
        redisSubscriber: subscriber,
      });
      await expect(orchFail.connect()).resolves.not.toThrow();
      expect(orchFail.getSnapshot().redisAvailable).toBe(false);
    });
  });

  // ─── resetToSafePolicy ────────────────────────────────────────
  describe('resetToSafePolicy', () => {
    it('should restore the policy to safe defaults', async () => {
      const orch = new PolicyOrchestrator({ initialPolicy: { shedThreshold: 0.9 } });
      const policy = orch.resetToSafePolicy();
      expect(policy.shedThreshold).toBe(getSafePolicy().shedThreshold);
      expect(orch.getPolicy().shedThreshold).toBe(getSafePolicy().shedThreshold);
    });

    it('should emit "policy:update" after reset', () => {
      const orch = new PolicyOrchestrator();
      const handler = jest.fn();
      orch.on('policy:update', handler);
      orch.resetToSafePolicy();
      expect(handler).toHaveBeenCalledTimes(1);
    });
  });

  // ─── broadcastTelemetry ───────────────────────────────────────
  describe('broadcastTelemetry', () => {
    it('should publish telemetry to the TELEMETRY_SYNC channel when Redis is available', async () => {
      const { subscriber, publisher } = makeMockRedis();
      const orch = new PolicyOrchestrator({ redisPublisher: publisher, redisSubscriber: subscriber });
      await orch.connect();

      const snap = { health: { state: 'HEALTHY' }, admission: { total: 100 } };
      await orch.broadcastTelemetry(snap);

      expect(publisher.publish).toHaveBeenCalledWith(
        CHANNELS.TELEMETRY_SYNC,
        expect.stringContaining('"type":"telemetry"')
      );

      await orch.shutdown();
    });

    it('should be a no-op in standalone mode', async () => {
      const orch = new PolicyOrchestrator();
      await orch.connect();
      // Should not throw
      await expect(orch.broadcastTelemetry({ health: {} })).resolves.not.toThrow();
    });
  });

  // ─── getSnapshot ─────────────────────────────────────────────
  describe('getSnapshot', () => {
    it('should return snapshot with all expected fields', async () => {
      const orch = new PolicyOrchestrator();
      await orch.applyUpdate({ shedThreshold: 0.4 });

      const snap = orch.getSnapshot();
      expect(snap).toHaveProperty('redisAvailable');
      expect(snap).toHaveProperty('updateCount', 1);
      expect(snap).toHaveProperty('broadcastCount', 0);
      expect(snap).toHaveProperty('failedValidationCount', 0);
      expect(snap).toHaveProperty('activePolicy');
      expect(snap.activePolicy.shedThreshold).toBe(0.4);
    });
  });
});
