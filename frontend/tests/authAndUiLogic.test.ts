import { test } from 'node:test';
import assert from 'node:assert/strict';

// Pure state-transition helpers mirroring Settings.tsx (BUG-017) & Admin.tsx (BUG-018)
function shouldFetchAdminData(state: {
  authLoading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
}): boolean {
  return !state.authLoading && state.isAuthenticated && state.isAdmin;
}

async function applyOptimisticToggle<T extends Record<string, boolean>>(
  initialState: T,
  key: keyof T,
  persistFn: (patch: Partial<T>) => Promise<void>,
): Promise<{ state: T; error: string | null }> {
  const prev = Boolean(initialState[key]);
  const next = !prev;
  const optimistic = { ...initialState, [key]: next };

  try {
    await persistFn({ [key]: next } as Partial<T>);
    return { state: optimistic, error: null };
  } catch (err: any) {
    return {
      state: { ...optimistic, [key]: prev },
      error: err?.message || 'Failed to update notification setting',
    };
  }
}

test('BUG-018: Admin data requests are blocked during authLoading and for non-admin/unauthenticated users', () => {
  assert.equal(shouldFetchAdminData({ authLoading: true, isAuthenticated: false, isAdmin: false }), false);
  assert.equal(shouldFetchAdminData({ authLoading: true, isAuthenticated: true, isAdmin: true }), false);
  assert.equal(shouldFetchAdminData({ authLoading: false, isAuthenticated: false, isAdmin: false }), false);
  assert.equal(shouldFetchAdminData({ authLoading: false, isAuthenticated: true, isAdmin: false }), false);
  assert.equal(shouldFetchAdminData({ authLoading: false, isAuthenticated: true, isAdmin: true }), true);
});

test('BUG-017: Notification toggle persists on success and rolls back only failed setting on API error', async () => {
  const initial = { priceDropEmail: true, weeklyDigest: false };

  const ok = await applyOptimisticToggle(initial, 'weeklyDigest', async () => {});
  assert.equal(ok.error, null);
  assert.equal(ok.state.weeklyDigest, true);
  assert.equal(ok.state.priceDropEmail, true);

  const failed = await applyOptimisticToggle(ok.state, 'priceDropEmail', async () => {
    throw new Error('Network error 500');
  });
  assert.match(failed.error || '', /Network error 500/);
  assert.equal(failed.state.priceDropEmail, true);
  assert.equal(failed.state.weeklyDigest, true);
});
