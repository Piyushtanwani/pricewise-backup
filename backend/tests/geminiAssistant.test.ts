import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GEMINI_TOOLS } from '../src/services/gemini/toolRegistry';
import { conversationManager } from '../src/services/gemini/conversationManager';
import { ResponseFormatter } from '../src/services/gemini/responseFormatter';
import { ToolExecutor } from '../src/services/gemini/toolExecutor';
import { AIOrchestrator } from '../src/services/gemini/aiOrchestrator';
import { setGeminiClientForTesting } from '../src/services/gemini/geminiClient';
import { GroqFormatter } from '../src/services/gemini/groqFormatter';
import { env } from '../src/config/env';

test('1. Tool Registry declares all 11 required Gemini functions with valid parameters', () => {
  const expectedTools = [
    'search_products',
    'get_product_details',
    'get_category_information',
    'compare_products',
    'get_best_deals',
    'get_store_prices',
    'get_price_history',
    'get_price_prediction',
    'get_category_recommendations',
    'get_cheaper_alternatives',
    'get_product_reviews_summary',
  ];

  const declaredNames = GEMINI_TOOLS.map((t) => t.name);
  for (const expected of expectedTools) {
    assert.ok(declaredNames.includes(expected), `Tool ${expected} must be registered in GEMINI_TOOLS`);
    const tool = GEMINI_TOOLS.find((t) => t.name === expected);
    assert.ok(tool?.description && tool.description.length > 10, `${expected} must have detailed description`);
    assert.ok(tool?.parameters, `${expected} must define parameter schema`);
  }
  assert.equal(declaredNames.length, 11);
});

test('2. ConversationManager maintains session isolation, user authentication scoping, and turn history', () => {
  const guestSessionA = 'guest_session_aaa';
  const guestSessionB = 'guest_session_bbb';
  const authenticatedUserId = 'user_998877';

  conversationManager.addTurn(guestSessionA, undefined, {
    userMessage: 'Show me OnePlus phones',
    modelResponse: 'Here are OnePlus smartphones',
    productIds: ['prod_oneplus_1'],
  });

  const sessionA = conversationManager.getSession(guestSessionA);
  assert.equal(sessionA.turns.length, 2);
  assert.deepEqual(conversationManager.getShortlistedProducts(guestSessionA), ['prod_oneplus_1']);

  const sessionB = conversationManager.getSession(guestSessionB);
  assert.equal(sessionB.turns.length, 0);

  conversationManager.addTurn(undefined, authenticatedUserId, {
    userMessage: 'Compare Samsung and iPhone',
    modelResponse: 'Here is the comparison',
    productIds: ['prod_samsung_1', 'prod_apple_1'],
  });

  const authSession = conversationManager.getSession(undefined, authenticatedUserId);
  assert.equal(authSession.turns.length, 2);
  assert.deepEqual(conversationManager.getShortlistedProducts(undefined, authenticatedUserId), [
    'prod_samsung_1',
    'prod_apple_1',
  ]);

  conversationManager.clearSession(guestSessionA);
  conversationManager.clearSession(guestSessionB);
  conversationManager.clearSession(undefined, authenticatedUserId);
});

test('3. ResponseFormatter resolves follow-up prompt suggestions correctly', () => {
  const followUpsTech = ResponseFormatter.generateFollowUps('technical_qa', [], 'AMOLED vs OLED');
  assert.ok(followUpsTech.length > 0);

  const mockProductCard: any = {
    id: 'test_prod_1',
    name: 'Apple iPhone 16 Pro',
    brand: 'Apple',
    bestPrice: 119900,
    mrp: 119900,
    discount: 0,
    bestStore: 'Amazon',
    rating: 4.8,
    reviews: 500,
  };

  const followUpsSingle = ResponseFormatter.generateFollowUps('buy_now', [mockProductCard], 'iPhone 16');
  assert.ok(followUpsSingle.some((f) => f.includes('Apple') || f.includes('iPhone')));

  const followUpsMulti = ResponseFormatter.generateFollowUps(
    'compare',
    [mockProductCard, { ...mockProductCard, id: 'test_prod_2', name: 'Samsung Galaxy S25' }],
    'Compare',
  );
  assert.ok(followUpsMulti.some((f) => f.includes('Compare')));
});

test('4. AIOrchestrator executes mocked Gemini tool-calling loop and attaches verified product cards', async (t) => {
  const origExecute = ToolExecutor.execute;
  const origResolveCards = ResponseFormatter.resolveProductCards;
  const origFormat = GroqFormatter.format;
  const origGeminiKey = env.gemini.apiKey;
  env.gemini.apiKey = 'test-mock-gemini-key';

  t.after(() => {
    setGeminiClientForTesting(null);
    ToolExecutor.execute = origExecute;
    ResponseFormatter.resolveProductCards = origResolveCards;
    GroqFormatter.format = origFormat;
    env.gemini.apiKey = origGeminiKey;
  });

  let callCount = 0;
  setGeminiClientForTesting({
    models: {
      generateContent: async () => {
        callCount++;
        if (callCount === 1) {
          return {
            functionCalls: [
              {
                name: 'search_products',
                args: { query: 'phone', maxBudget: 30000, category: 'Smartphones', limit: 2 },
              },
            ],
            candidates: [{ content: { role: 'model', parts: [{ text: 'calling tool' }] } }],
          };
        }
        return {
          text: 'Here are the best phones under ₹30,000: **Moto Edge 50** at **₹24,999**.',
        };
      },
    },
  } as any);

  ToolExecutor.execute = async (name: string) => {
    assert.equal(name, 'search_products');
    return {
      products: [
        {
          id: 'prod_moto_1',
          name: 'Moto Edge 50',
          brand: 'Motorola',
          bestPrice: 24999,
          bestStore: 'Flipkart',
        },
      ],
    };
  };

  ResponseFormatter.resolveProductCards = async (ids: string[]) => {
    assert.deepEqual(ids, ['prod_moto_1']);
    return [
      {
        id: 'prod_moto_1',
        name: 'Moto Edge 50',
        brand: 'Motorola',
        category: 'Smartphones',
        image: 'https://example.com/moto.jpg',
        bestPrice: 24999,
        originalPrice: 29999,
        discount: 17,
        bestStore: 'Flipkart',
        rating: 4.4,
        reviews: 120,
        aiVerdict: 'Great Value',
        stores: 2,
        storePrices: [],
      },
    ] as any;
  };

  GroqFormatter.format = async (raw: string) => raw;

  const sessionId = 'det_test_session_' + Date.now();
  const res = await AIOrchestrator.answer('Best phone under ₹30,000', { sessionId });
  assert.equal(callCount, 2);
  assert.equal(res.role, 'assistant');
  assert.equal(res.products.length, 1);
  assert.equal(res.products[0].id, 'prod_moto_1');
  assert.equal(res.parsed.budget, 30000);
  assert.equal(res.parsed.category, 'Smartphones');
  assert.ok(res.content.includes('Moto Edge 50'));
  conversationManager.clearSession(sessionId);
});

test('5. AIOrchestrator handles technical QA queries without tool calls', async (t) => {
  const origFormat = GroqFormatter.format;
  const origGeminiKey = env.gemini.apiKey;
  env.gemini.apiKey = 'test-mock-gemini-key';
  t.after(() => {
    setGeminiClientForTesting(null);
    GroqFormatter.format = origFormat;
    env.gemini.apiKey = origGeminiKey;
  });

  setGeminiClientForTesting({
    models: {
      generateContent: async () => ({
        text: 'AMOLED uses organic light-emitting diodes with an active matrix for deeper blacks and lower power usage.',
      }),
    },
  } as any);
  GroqFormatter.format = async (raw: string) => raw;

  const res = await AIOrchestrator.answer('AMOLED vs OLED difference');
  assert.equal(res.role, 'assistant');
  assert.equal(res.parsed.intent, 'technical_qa');
  assert.equal(res.products.length, 0);
  assert.ok(res.content.includes('AMOLED'));
});
