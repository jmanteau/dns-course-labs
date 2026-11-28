from test_handler import call, join, live, session  # noqa: F401  (fixtures)


def sessions():
    status, body = call("GET", "/admin/sessions", admin="adm")
    assert status == 200, body
    return {s["code"]: s for s in body["sessions"]}


def test_the_overview_is_admin_only(db):
    assert call("GET", "/admin/sessions")[0] == 403
    assert call("GET", "/admin/sessions", admin="bad")[0] == 403


def test_every_session_with_its_players_and_status(session):
    assert call("POST", "/admin/session", {"code": "cls2", "name": "Class 2"}, admin="adm")[0] == 200
    join("alice")
    join("bob")
    join("carol", "CLS2")
    assert call("POST", "/admin/session/CLS2/status", {"status": "closed"}, admin="adm")[0] == 200
    out = sessions()
    assert set(out) == {"CLS1", "CLS2"}
    assert out["CLS1"]["players"] == 2 and out["CLS1"]["status"] == "open" and out["CLS1"]["name"] == "Class 1"
    assert out["CLS2"]["players"] == 1 and out["CLS2"]["status"] == "closed"
    assert out["CLS1"]["quizLive"] is False


def test_open_sessions_come_first(session):
    call("POST", "/admin/session", {"code": "cls2"}, admin="adm")
    call("POST", "/admin/session/CLS1/status", {"status": "closed"}, admin="adm")
    body = call("GET", "/admin/sessions", admin="adm")[1]
    assert [s["code"] for s in body["sessions"]] == ["CLS2", "CLS1"]


def test_a_live_question_shows(session):
    qid = call("GET", "/quiz/board", admin="adm", query={"session": "CLS1"})[1]["rounds"][0]["questions"][0]["id"]
    assert call("POST", "/admin/quiz/CLS1", {"action": "open", "qid": qid}, admin="adm")[0] == 200
    assert sessions()["CLS1"]["quizLive"] is True
