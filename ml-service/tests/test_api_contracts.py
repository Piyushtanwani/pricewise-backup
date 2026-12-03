import os
import pytest
from typing import Dict, Any, Optional
from fastapi import HTTPException

class MockResponse:
    def __init__(self, status_code: int, data: Dict[str, Any]):
        self.status_code = status_code
        self._data = data

    def json(self) -> Dict[str, Any]:
        return self._data

class DirectFastAPITestClient:
    """Fast, in-process contract client testing route validation and controllers without socket deadlocks."""
    def __init__(self):
        from main import init_app_state
        init_app_state()

    def get(self, path: str) -> MockResponse:
        if path == "/health":
            from main import health_check
            return MockResponse(200, health_check())
        raise NotImplementedError(path)

    def post(self, path: str, json: Dict[str, Any] = None, headers: Optional[Dict[str, str]] = None) -> MockResponse:
        payload = json or {}
        req_headers = headers or {}
        try:
            if path == "/predict":
                from main import predict_price, PredictionRequest
                req = PredictionRequest(**payload)
                res = predict_price(req)
                data = res if isinstance(res, dict) else (res.model_dump() if hasattr(res, 'model_dump') else res.dict())
                return MockResponse(200, data)
            elif path == "/recommend/alternatives":
                from main import recommend_alternatives, AlternativesRequest
                req = AlternativesRequest(**payload)
                res = recommend_alternatives(req)
                return MockResponse(200, res if isinstance(res, dict) else res.dict())
            elif path == "/assistant/chat":
                from main import assistant_chat, AssistantChatRequest
                req = AssistantChatRequest(**payload)
                res = assistant_chat(req)
                return MockResponse(200, res if isinstance(res, dict) else res.dict())
            elif path == "/forecast/invalidate":
                from main import invalidate_cache, InvalidateCacheRequest
                req = InvalidateCacheRequest(**payload)
                res = invalidate_cache(req, x_internal_key=req_headers.get("x-internal-key"))
                return MockResponse(200, res if isinstance(res, dict) else res.dict())
        except HTTPException as exc:
            return MockResponse(exc.status_code, {"detail": exc.detail})
        raise NotImplementedError(path)

client = DirectFastAPITestClient()

def test_health_endpoint():
    res = client.get("/health")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert "version" in data
    assert "cached_products" in data

def test_predict_cached():
    from datetime import datetime, timezone
    from main import forecast_cache, MODEL_VERSION
    cached_ids = list(forecast_cache.get("by_product", {}).keys())
    if not cached_ids:
        pytest.skip("No cached products available")

    success_ids = [pid for pid, item in forecast_cache.get("by_product", {}).items() if item.get("status") == "success"]
    test_id = success_ids[0] if success_ids else cached_ids[0]
    entry = forecast_cache["by_product"][test_id]
    original_ts = entry.get("forecast_timestamp")
    original_ver = entry.get("model_version")
    entry["forecast_timestamp"] = datetime.now(timezone.utc).isoformat()
    entry["model_version"] = MODEL_VERSION
    try:
        res = client.post("/predict", json={"product_id": test_id})
    finally:
        if original_ts is not None:
            entry["forecast_timestamp"] = original_ts
        if original_ver is not None:
            entry["model_version"] = original_ver
    assert res.status_code == 200
    data = res.json()
    assert data["product_id"] == test_id
    assert data["status"] in ["success", "insufficient_data"]
    assert data["predicted_7d"] > 0
    assert data["predicted_30d"] > 0
    assert data["recommendation"] in ["BUY", "WAIT", "MONITOR"]
    assert len(data["points"]) >= 4

def test_predict_dynamic_insufficient_data():
    res = client.post("/predict", json={
        "product_id": "temp-product-123",
        "historical_prices": [30000, 29500, 29000], # only 3 points
        "force_inference": True
    })
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "insufficient_data"
    assert data["confidence"] == "Insufficient Data"

def test_recommend_alternatives_endpoint():
    from main import recommender
    if not recommender or not recommender.products:
        pytest.skip("Recommender not initialized")

    test_id = recommender.products[0]["id"]
    res = client.post("/recommend/alternatives", json={"product_id": test_id, "limit": 3})
    assert res.status_code == 200
    data = res.json()
    assert data["product_id"] == test_id
    assert len(data["alternatives"]) <= 3

def test_assistant_chat_endpoint():
    res = client.post("/assistant/chat", json={"message": "Best phone under 35000"})
    assert res.status_code == 200
    data = res.json()
    assert data["role"] == "assistant"
    assert "content" in data
    assert len(data["products"]) > 0
    assert "source" in data

def test_cache_invalidation_on_price_shift():
    from main import forecast_cache
    cached_ids = list(forecast_cache.get("by_product", {}).keys())
    if not cached_ids:
        pytest.skip("No cached products available")

    test_id = cached_ids[0]
    cached_item = forecast_cache["by_product"][test_id]
    original_price = cached_item["predicted_price"]

    # When a live price differs by > 2% (e.g. +20% jump), cache must invalidate and run dynamic inference
    shifted_price = original_price * 1.20
    res = client.post("/predict", json={"product_id": test_id, "current_price": shifted_price})
    assert res.status_code == 200
    data = res.json()
    # Source should NOT be ml-cache because of the price mismatch invalidation
    assert data["source"] != "ml-cache"
    assert data["source"] in ("ml-inference", "baseline-insufficient-history")

def test_cache_invalidation_endpoint(monkeypatch):
    from main import forecast_cache
    monkeypatch.setenv("ML_INTERNAL_API_KEY", "test-ml-internal-secret")

    # Missing or wrong key must fail
    res_unauth = client.post("/forecast/invalidate", json={"product_id": "dummy-test-key"})
    assert res_unauth.status_code == 401

    res_wrong = client.post(
        "/forecast/invalidate",
        json={"product_id": "dummy-test-key"},
        headers={"x-internal-key": "wrong-key"},
    )
    assert res_wrong.status_code == 401

    forecast_cache.setdefault("by_product", {})["dummy-test-key"] = {"dummy": True}
    res = client.post(
        "/forecast/invalidate",
        json={"product_id": "dummy-test-key"},
        headers={"x-internal-key": "test-ml-internal-secret"},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["invalidated_count"] >= 1
    assert "dummy-test-key" not in forecast_cache["by_product"]


def test_predict_rejects_empty_and_invalid_inputs():
    res_empty = client.post("/predict", json={"product_id": "missing-all", "historical_prices": []})
    assert res_empty.status_code == 422

    res_neg = client.post("/predict", json={"product_id": "neg-price", "current_price": -100, "historical_prices": []})
    assert res_neg.status_code == 422

    res_hist_neg = client.post("/predict", json={"product_id": "neg-hist", "historical_prices": [10000, -50]})
    assert res_hist_neg.status_code == 422


def test_predict_current_price_only_returns_honest_baseline():
    res = client.post("/predict", json={
        "product_id": "baseline-only-1",
        "current_price": 24999,
        "historical_prices": [],
        "force_inference": True,
    })
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "insufficient_history"
    assert data["source"] == "baseline-insufficient-history"
    assert data["predicted_price"] == 24999.0
    assert data["confidence"] == "LOW"


def test_init_app_state_runs_once():
    import main
    before = main._init_count
    main.init_app_state()
    main.init_app_state()
    assert main._init_count == before
