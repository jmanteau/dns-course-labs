from test_handler import call, join, session, solve_all, warmed  # noqa: F401  (fixtures)


def switch(**body):
    return call("POST", "/admin/session/CLS1/activities", body, admin="adm")


DEFAULT = {"dig": True, "advanced": True, "advancedForAll": False, "exam": False}


def test_everything_runs_by_default(session):
    tok = join("alice")
    assert call("GET", "/state", token=tok)[1]["activities"] == DEFAULT
    assert call("GET", "/leaderboard", query={"session": "CLS1"})[1]["activities"] == DEFAULT
    assert call("GET", "/quiz", token=tok)[1]["activities"] == DEFAULT


def test_admin_only(session):
    assert call("POST", "/admin/session/CLS1/activities", {"dig": False})[0] == 403
    assert call("POST", "/admin/session/CLS1/activities", {"dig": False}, admin="bad")[0] == 403
    assert switch(dig=False) == (200, {"code": "CLS1", "activities": {**DEFAULT, "dig": False}})
    # one switch, the others kept
    assert switch(advanced=False)[1]["activities"] == {"dig": False, "advanced": False, "advancedForAll": False, "exam": False}


def test_paused_dig_lab_hides_and_blocks_the_missions(session):
    tok = join("alice")
    switch(dig=False)
    body = call("GET", "/state", token=tok)[1]
    assert body["activities"]["dig"] is False
    assert all(q["locked"] == "paused" and not q["title"] and not q["parts"] for q in body["questions"])
    assert "prompt" not in str(body["questions"])
    assert call("POST", "/answer", {"qid": "w1", "part": "a", "value": "ok"}, tok)[0] == 403
    assert call("POST", "/hint", {"qid": "w1", "part": "a"}, tok)[0] == 403
    assert call("POST", "/dig", {"names": "example.com"}, tok)[0] == 403
    switch(dig=True)
    assert call("POST", "/answer", {"qid": "w1", "part": "a", "value": "ok"}, tok)[1]["correct"] is True


def test_paused_advanced_missions_leave_the_main_ones_running(session):
    tok = warmed("alice")
    switch(advanced=False)
    assert call("POST", "/answer", {"qid": "q02", "part": "a", "value": "Imperva"}, tok)[0] == 200
    solve_all(tok)
    status, body = call("POST", "/answer", {"qid": "a01", "part": "a", "value": "deep"}, tok)
    assert status == 403 and "advanced" in body["error"]
    adv = [q for q in call("GET", "/state", token=tok)[1]["questions"] if q["stage"] == "advanced"]
    assert adv and all(q["locked"] == "paused" for q in adv)


def test_the_quiz_runs_whatever_the_switches(session):
    tok = join("alice")
    switch(dig=False, advanced=False)
    call("POST", "/admin/quiz/CLS1", {"action": "open", "qid": "k1"}, admin="adm")
    assert call("POST", "/quiz/answer", {"qid": "k1", "value": 0}, tok) == (200, {"saved": True})


def test_advanced_for_everyone_skips_the_share_rule(session):
    tok = warmed("alice")
    assert call("POST", "/answer", {"qid": "a01", "part": "a", "value": "deep"}, tok)[0] == 403
    switch(advancedForAll=True)
    assert call("GET", "/state", token=tok)[1]["advOpen"] is True
    assert call("POST", "/answer", {"qid": "a01", "part": "a", "value": "deep"}, tok)[1]["correct"] is True
    assert [r["nick"] for r in call("GET", "/leaderboard", query={"session": "CLS1"})[1]["advanced"]] == ["alice"]
    switch(advancedForAll=True, advanced=False)  # the pause still wins
    adv = [q for q in call("GET", "/state", token=tok)[1]["questions"] if q["stage"] == "advanced"]
    assert all(q["locked"] == "paused" for q in adv)
