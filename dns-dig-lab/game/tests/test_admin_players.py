import json

from test_handler import call, join, live, session, solve_all, warmed  # noqa: F401  (fixtures)


def player(body):
    return call("POST", "/admin/session/CLS1/player", body, admin="adm")


def players():
    status, body = call("GET", "/admin/session/CLS1/players", admin="adm")
    assert status == 200, body
    return body


# ---- PIN: the same nickname back on another device -------------------------------


def test_rejoin_with_the_pin_keeps_the_progress(session):
    first = call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[1]["token"]
    assert call("POST", "/answer", {"qid": "w1", "part": "a", "value": "ok"}, first)[1]["correct"] is True
    status, body = call("POST", "/join", {"session": "CLS1", "nick": "ALICE", "pin": "1234"})
    assert status == 200 and body["rejoined"] is True and body["nick"] == "alice"
    assert call("GET", "/state", token=body["token"])[1]["score"] == 20
    assert call("GET", "/state", token=first)[0] == 401  # the old device is signed out


def test_rejoin_needs_the_right_pin(session):
    call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})
    join("bob")
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice"})[0] == 409
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "9999"})[0] == 409
    assert call("POST", "/join", {"session": "CLS1", "nick": "bob", "pin": "1234"})[0] == 409  # bob set no PIN
    assert call("POST", "/join", {"session": "CLS1", "nick": "carol", "pin": "12"})[0] == 400


def test_wrong_pins_are_rate_limited(session):
    call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})
    for _ in range(5):
        assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "0000"})[0] == 409
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[0] == 429


def test_rejoin_works_on_a_closed_session(session):
    call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})
    call("POST", "/admin/session/CLS1/status", {"status": "closed"}, admin="adm")
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[0] == 200
    assert call("POST", "/join", {"session": "CLS1", "nick": "bob"})[0] == 403


def test_teacher_sets_a_pin(session):
    join("alice")
    assert player({"nick": "alice", "action": "setPin", "pin": "x"})[0] == 400
    assert player({"nick": "alice", "action": "setPin", "pin": "4321"})[0] == 200
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "4321"})[0] == 200
    assert players()["players"][0]["hasPin"] is True


def test_teacher_gives_the_default_pin_to_students_without_one(session):
    call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})
    join("bob")
    assert call("POST", "/admin/session/CLS1/default-pin", {}, admin="wrong")[0] == 403
    status, body = call("POST", "/admin/session/CLS1/default-pin", {}, admin="adm")
    assert status == 200 and body["pinSet"] == ["bob"]
    assert call("POST", "/join", {"session": "CLS1", "nick": "bob", "pin": "1111"})[0] == 200
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1111"})[0] == 409  # her own PIN is kept
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[0] == 200


# ---- PIN: the student sets or changes it from the game -----------------------------


def test_student_sets_a_pin_without_one(session):
    tok = join("alice")
    assert call("POST", "/pin", {"pin": "12"}, tok)[0] == 400
    assert call("POST", "/pin", {"pin": "5678"})[0] == 401
    assert call("POST", "/pin", {"pin": "5678"}, tok)[0] == 200
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "5678"})[0] == 200


def test_student_changes_the_pin_with_the_current_one(session):
    tok = call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[1]["token"]
    assert call("POST", "/pin", {"pin": "5678"}, tok)[0] == 409
    assert call("POST", "/pin", {"current": "0000", "pin": "5678"}, tok)[0] == 409
    assert call("POST", "/pin", {"current": "1234", "pin": "5678"}, tok)[0] == 200
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[0] == 409
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "5678"})[0] == 200


def test_wrong_current_pins_are_rate_limited(session):
    tok = call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[1]["token"]
    for _ in range(5):
        assert call("POST", "/pin", {"current": "0000", "pin": "5678"}, tok)[0] == 409
    assert call("POST", "/pin", {"current": "1234", "pin": "5678"}, tok)[0] == 429


# ---- per-student actions ---------------------------------------------------------


def test_player_actions_are_admin_only(session):
    join("alice")
    for admin in (None, "bad"):
        assert call("POST", "/admin/session/CLS1/player", {"nick": "alice", "action": "delete"}, admin=admin)[0] == 403
        for path in ("players", "export"):
            assert call("GET", f"/admin/session/CLS1/{path}", admin=admin)[0] == 403
        assert call("POST", "/admin/session/CLS1/reset", {"scope": "all"}, admin=admin)[0] == 403
    assert player({"nick": "nobody", "action": "delete"})[0] == 404
    assert player({"nick": "alice", "action": "dance"})[0] == 400


def test_teacher_unlocks_the_advanced_missions_for_one_player(session):
    tok, other = warmed("alice"), warmed("bob")
    assert player({"nick": "alice", "action": "unlockAdvanced"})[0] == 200
    assert call("GET", "/state", token=tok)[1]["advOpen"] is True
    assert call("GET", "/state", token=other)[1]["advOpen"] is False
    assert call("POST", "/answer", {"qid": "a01", "part": "a", "value": "deep"}, tok)[1]["correct"] is True
    row = next(p for p in players()["players"] if p["nick"] == "alice")
    assert row["advUnlocked"] is True and row["advReady"] is False
    player({"nick": "alice", "action": "lockAdvanced"})
    assert call("GET", "/state", token=tok)[1]["advOpen"] is False


def test_remove_a_player(session):
    tok = warmed("alice")
    join("bob")
    call("POST", "/admin/quiz/CLS1", {"action": "open", "qid": "k1"}, admin="adm")
    call("POST", "/quiz/answer", {"qid": "k1", "value": 0}, tok)
    solve_all(tok)
    assert player({"nick": "ALICE", "action": "delete"}) == (200, {"nick": "alice", "action": "delete"})
    board = call("GET", "/leaderboard", query={"session": "CLS1"})[1]
    assert [r["nick"] for r in board["players"]] == ["bob"] and board["firstBloods"] == []
    assert call("GET", "/state", token=tok)[0] == 401
    assert call("GET", "/quiz/board", admin="adm", query={"session": "CLS1"})[1]["live"]["answered"] == 0
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice"})[0] == 200  # the nickname is free again


# ---- lab status, export, reset ---------------------------------------------------


def test_lab_status_lists_who_solved_what(session):
    a, b = warmed("alice"), warmed("bob")
    call("POST", "/answer", {"qid": "q01", "part": "a", "value": "1.2.3.4"}, a)
    call("POST", "/answer", {"qid": "q01", "part": "b", "value": 1}, a)
    call("POST", "/answer", {"qid": "q01", "part": "a", "value": "1.2.3.4"}, b)
    lab = {q["id"]: q for q in players()["lab"]}
    assert lab["w1"]["done"] == ["alice", "bob"]
    assert [p["solved"] for p in lab["q01"]["parts"]] == [["alice", "bob"], ["alice"]]
    assert lab["q01"]["done"] == ["alice"] and lab["a01"]["stage"] == "advanced"


def test_export_has_every_stat_and_no_secret(session):
    tok = call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[1]["token"]
    solve_all(tok)
    call("POST", "/admin/quiz/CLS1", {"action": "open", "qid": "k1"}, admin="adm")
    call("POST", "/quiz/answer", {"qid": "k1", "value": 0}, tok)
    status, body = call("GET", "/admin/session/CLS1/export", admin="adm")
    assert status == 200
    (alice,) = body["players"]
    assert alice["score"] > 0 and "q02#a" in alice["solved"]
    assert body["quizAnswers"][0]["qid"] == "k1" and body["firstBloods"]
    assert {p["qid"] for p in body["parts"]} == {"w1", "q01", "q02", "a01"}
    dumped = json.dumps(body)
    assert "tokenHash" not in dumped and "pinHash" not in dumped


def scored_class():
    tok = call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[1]["token"]
    solve_all(tok)
    player({"nick": "alice", "action": "unlockAdvanced"})
    call("POST", "/admin/quiz/CLS1", {"action": "open", "qid": "k1"}, admin="adm")
    call("POST", "/quiz/answer", {"qid": "k1", "value": 0}, tok)
    call("POST", "/admin/quiz/CLS1", {"action": "reveal"}, admin="adm")
    return tok


def test_reset_the_lab_keeps_players_and_quiz(session):
    tok = scored_class()
    quiz_score = call("GET", "/state", token=tok)[1]["quizScore"]
    assert call("POST", "/admin/session/CLS1/reset", {"scope": "lab"}, admin="adm")[0] == 200
    state = call("GET", "/state", token=tok)[1]
    assert (state["score"], state["solvedCount"], state["advOpen"], state["quizScore"]) == (0, 0, False, quiz_score)
    assert call("GET", "/leaderboard", query={"session": "CLS1"})[1]["firstBloods"] == []
    assert call("POST", "/join", {"session": "CLS1", "nick": "alice", "pin": "1234"})[0] == 200


def test_reset_the_quiz_keeps_the_lab(session):
    tok = scored_class()
    assert call("POST", "/admin/session/CLS1/reset", {"scope": "quiz"}, admin="adm")[0] == 200
    state = call("GET", "/state", token=tok)[1]
    assert state["quizScore"] == 0 and state["solvedCount"] == 4
    assert call("GET", "/quiz/board", query={"session": "CLS1"})[1]["live"] is None
    assert call("GET", "/admin/session/CLS1/export", admin="adm")[1]["quizAnswers"] == []


def test_reset_everything_keeps_the_session(session):
    tok = scored_class()
    assert call("POST", "/admin/session/CLS1/reset", {"scope": "nope"}, admin="adm")[0] == 400
    assert call("POST", "/admin/session/CLS1/reset", {"scope": "all"}, admin="adm")[0] == 200
    assert call("GET", "/state", token=tok)[0] == 401
    board = call("GET", "/leaderboard", query={"session": "CLS1"})[1]
    assert board["players"] == [] and board["name"] == "Class 1" and board["status"] == "open"


def test_removed_players_lose_their_exam_answers_and_the_export_keeps_them(session, monkeypatch):
    import exam

    monkeypatch.setattr(exam, "_spec", None)
    alice, bob = join("alice"), join("bob")
    call("POST", "/admin/session/CLS1/activities", {"exam": True}, admin="adm")
    for tok in (alice, bob):
        assert call("POST", "/exam/answer", {"qid": "e1", "value": 0}, tok)[0] == 200
    assert [a["nick"] for a in call("GET", "/admin/session/CLS1/export", admin="adm")[1]["examAnswers"]] == ["alice", "bob"]
    player({"nick": "alice", "action": "delete"})
    assert [a["nick"] for a in call("GET", "/admin/session/CLS1/export", admin="adm")[1]["examAnswers"]] == ["bob"]
