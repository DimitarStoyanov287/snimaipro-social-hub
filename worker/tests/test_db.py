import json

import httpx

from worker.db import Db


def make_db(handler):
    return Db("https://x.supabase.co", "key", client=httpx.Client(transport=httpx.MockTransport(handler)))


def test_claim_returns_job_and_sends_status_filter():
    calls = []

    def handler(req: httpx.Request):
        calls.append(req)
        if req.method == "GET":
            return httpx.Response(200, json=[{"id": "j1"}])
        return httpx.Response(200, json=[{"id": "j1", "title": "t", "status": "processing"}])

    job = make_db(handler).claim_next()
    assert job["id"] == "j1"
    get, patch = calls
    assert get.url.params["status"] == "eq.queued" and get.url.params["order"] == "created_at.asc"
    assert patch.url.params["id"] == "eq.j1" and patch.url.params["status"] == "eq.queued"
    assert patch.headers["prefer"] == "return=representation"
    assert patch.headers["authorization"] == "Bearer key"
    body = json.loads(patch.content)
    assert body["status"] == "processing" and body["progress"] == 5


def test_claim_lost_race_tries_next_then_none():
    state = {"get": 0}

    def handler(req):
        if req.method == "GET":
            state["get"] += 1
            return httpx.Response(200, json=[{"id": f"j{state['get']}"}] if state["get"] < 3 else [])
        return httpx.Response(200, json=[] if req.url.params["id"] == "eq.j1" else [{"id": "j2"}])

    assert make_db(handler).claim_next()["id"] == "j2"


def test_claim_nothing_queued():
    assert make_db(lambda r: httpx.Response(200, json=[])).claim_next() is None


def test_reset_deletes_children_first():
    seen = []
    make_db(lambda r: (seen.append((r.method, r.url.path, r.url.params["job_id"])), httpx.Response(204))[1]).reset_job_data("J")
    assert [p for _, p, _ in seen] == ["/rest/v1/edit_takes", "/rest/v1/edit_segments", "/rest/v1/edit_clips"]
    assert all(m == "DELETE" and j == "eq.J" for m, _, j in seen)


def test_retries_5xx_then_succeeds(monkeypatch):
    monkeypatch.setattr("worker.db.time.sleep", lambda s: None)
    n = {"c": 0}

    def handler(req):
        n["c"] += 1
        return httpx.Response(503) if n["c"] < 3 else httpx.Response(200, json=[])

    assert make_db(handler).claim_next() is None
    assert n["c"] == 3


def test_4xx_error_has_no_body():
    db = make_db(lambda r: httpx.Response(400, json={"message": "secret transcript text"}))
    try:
        db.update_job("j", progress=1)
    except RuntimeError as e:
        assert "secret" not in str(e) and "400" in str(e)
    else:
        raise AssertionError


def test_bulk_insert_batches():
    sizes = []
    db = make_db(lambda r: (sizes.append(len(json.loads(r.content))), httpx.Response(201))[1])
    db.insert_segments([{"a": i} for i in range(1200)])
    assert sizes == [500, 500, 200]
