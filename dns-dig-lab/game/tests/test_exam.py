import pytest

import checkers
import exam
from test_handler import call, join, session  # noqa: F401  (fixtures)


@pytest.fixture(autouse=True)
def fresh_spec(monkeypatch):
    monkeypatch.setattr(exam, "_spec", None)
    monkeypatch.setattr(checkers, "cached_expected", lambda check, cache=None, ttl=600: {"set": {"1.2.3.4"}, "rtype": "A"})


def switch(on, code="CLS1"):
    return call("POST", f"/admin/session/{code}/activities", {"exam": on}, admin="adm")


def send(tok, qid, value):
    return call("POST", "/exam/answer", {"qid": qid, "value": value}, tok)


def test_exam_is_closed_until_the_teacher_opens_it(session):
    alice = join("alice")
    assert call("GET", "/exam", token=alice)[0] == 403
    assert send(alice, "e1", 0)[0] == 403
    assert switch(True)[0] == 200
    status, body = call("GET", "/exam", token=alice)
    assert status == 200 and [q["id"] for q in body["questions"]] == ["e1", "e2", "e3", "e4"]
    q = body["questions"][0]
    assert q["options"] == ["53", "80"] and q["mine"] is None
    assert not any(k in q for k in ("answer", "explain", "check", "patterns"))  # never the key


def test_exam_hides_the_missions_and_the_debrief(session):
    alice = join("alice")
    switch(True)
    state = call("GET", "/state", token=alice)[1]
    assert state["activities"]["exam"] is True and all(q.get("locked") == "paused" for q in state["questions"])
    assert call("POST", "/answer", {"qid": "w1", "part": "a", "value": "9.18"}, alice)[0] == 403
    assert call("GET", "/explanations", token=alice)[0] == 403


def test_answers_are_saved_without_feedback_and_can_change(session):
    alice = join("alice")
    switch(True)
    assert send(alice, "e1", 1) == (200, {"saved": True})  # nothing says right or wrong
    assert send(alice, "e1", 0) == (200, {"saved": True})
    assert send(alice, "e2", "x")[0] == 400 and send(alice, "nope", 0)[0] == 404
    mine = {q["id"]: q["mine"] for q in call("GET", "/exam", token=alice)[1]["questions"]}
    assert mine == {"e1": 0, "e2": None, "e3": None, "e4": None}
    switch(False)
    assert send(alice, "e1", 1)[0] == 403  # closed: the answers stay as they were


def test_marks_export(session, monkeypatch):
    alice, bob = join("alice"), join("bob")
    join("carol")  # never answers
    switch(True)
    for qid, a, b in (("e1", 0, 1), ("e2", [0], [2]), ("e3", "1.2.3.4", "9.9.9.9"), ("e4", "root, then fr", "no idea")):
        send(alice, qid, a)
        send(bob, qid, b)
    assert call("GET", "/admin/session/CLS1/exam")[0] == 403
    status, data = call("GET", "/admin/session/CLS1/exam", admin="adm")
    assert status == 200 and [q["id"] for q in data["questions"]] == ["e1", "e2", "e3", "e4"]
    rows = {p["nick"]: p for p in data["players"]}
    assert rows["alice"]["totals"] == {"cours": 3.5, "tp": 2} and rows["alice"]["answers"]["e2"]["credit"] == 0.5
    assert rows["alice"]["answers"]["e4"] == {"value": "root, then fr", "credit": None, "mark": None}  # by hand
    assert rows["bob"]["totals"] == {"cours": 0, "tp": 0}
    assert rows["carol"]["answers"] == {} and rows["carol"]["totals"] == {"cours": 0, "tp": 0}

    def down(*a, **k):
        raise checkers.CheckError("timeout")

    monkeypatch.setattr(checkers, "cached_expected", down)
    e3 = call("GET", "/admin/session/CLS1/exam", admin="adm")[1]["players"][0]["answers"]["e3"]
    assert e3["mark"] is None and e3["checkFailed"] is True  # never a 0 for a DNS problem


def test_dig_console_is_open_during_the_exam(session, monkeypatch):
    import dig

    monkeypatch.setattr(dig, "run", lambda body: {"command": "dig example.com", "output": ""})
    alice = join("alice")  # warm-up not done
    assert call("POST", "/dig", {"names": "example.com"}, alice)[0] == 403
    switch(True)
    assert call("POST", "/dig", {"names": "example.com"}, alice)[0] == 200


def test_check_finds_problems():
    spec = {"title": "t", "questions": [
        {"id": "a", "type": "mcq", "text": "t", "options": ["x", "y"], "answer": 0},
        {"id": "b", "type": "poll", "text": "t", "options": ["x", "y"]},
        {"id": "c", "type": "static", "text": "t", "check": {"kind": "nope"}},
        {"id": "d", "type": "mcq", "text": "t", "options": ["x", "y"], "answer": 0, "points": -1}]}
    errors = "\n".join(exam.check(spec))
    for expected in ("b: the exam takes", "c: unknown check kind", "d: points must be a positive number"):
        assert expected in errors
    assert "a:" not in errors
