import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolExecutor } from '../src/services/gemini/toolExecutor';
import { conversationManager } from '../src/services/gemini/conversationManager';
import { answer } from '../src/services/assistant';

const runLive = process.env.GEMINI_LIVE_TEST === 'true';

test('Live ToolExecutor: get_category_information returns indexed categories and brands', { skip: !runLive }, async () => {
  const res = await ToolExecutor.execute('get_category_information', {});
  assert.ok(Array.isArray(res.categories));
  assert.ok(res.categories.length > 0);
});

test('Live Assistant: answers technical queries via Gemini API', { skip: !runLive }, async () => {
  const res = await answer('What is the difference between AMOLED and OLED screens?');
  assert.equal(res.role, 'assistant');
  assert.ok(res.content.length > 50);
  assert.ok(/amoled|oled|contrast|pixel/i.test(res.content));
});

test('Live Assistant: multi-turn follow up context resolution via Gemini API', { skip: !runLive }, async () => {
  const testSession = 'test_multi_turn_' + Date.now();
  const turn1 = await answer('Best phone under ₹40,000', { sessionId: testSession });
  assert.equal(turn1.role, 'assistant');
  assert.ok(turn1.products.length > 0);

  const turn2 = await answer('Which of these has the best camera and battery life?', { sessionId: testSession });
  assert.equal(turn2.role, 'assistant');
  assert.ok(turn2.content.length > 30);
  conversationManager.clearSession(testSession);
});
