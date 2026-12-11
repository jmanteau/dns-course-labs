#!/usr/bin/env python3
"""Teacher CLI for Dig Quest.

    python admin.py list                 # every session: code, status, players, name
    python admin.py create CLASS-A "IUT Blagnac A"
    python admin.py close CLASS-A        # also unlocks every explanation
    python admin.py reopen CLASS-A
    python admin.py lab CLASS-A dig off          # pause the dig lab (students see a waiting screen)
    python admin.py lab CLASS-A advanced on      # open the advanced missions
    python admin.py dump CLASS-A > class-a.json  # every stat of the session (players, quiz answers)
    python admin.py default-pin CLASS-A [1111]   # a PIN for every student who has none (chosen PINs are kept)
    python admin.py default-pin all [1111]       # the same in every session
    python admin.py reset CLASS-A lab            # start over: lab, quiz or all (every player removed)
    python admin.py quiz CLASS-A list            # the quiz rounds and question ids
    python admin.py quiz CLASS-A open r1q01      # put a question on every screen
    python admin.py quiz CLASS-A reveal          # show the answer and add the points
    python admin.py quiz CLASS-A close           # back to the leaderboards
    python admin.py exam CLASS-A on              # the exam replaces the missions (off: back to the lab)
    python admin.py exam CLASS-A marks > marks.csv   # the exam graded now, one row per student

Needs QUEST_API (the ApiUrl output) and the admin token, either in QUEST_ADMIN_TOKEN
or read from Secrets Manager with QUEST_ADMIN_SECRET_ARN (the AdminSecretArn output).
"""
import csv
import json
import os
import sys
import urllib.error
import urllib.request


def admin_token():
    if os.environ.get("QUEST_ADMIN_TOKEN"):
        return os.environ["QUEST_ADMIN_TOKEN"]
    arn = os.environ.get("QUEST_ADMIN_SECRET_ARN")
    if not arn:
        sys.exit("set QUEST_ADMIN_TOKEN or QUEST_ADMIN_SECRET_ARN")
    import boto3

    return boto3.client("secretsmanager").get_secret_value(SecretId=arn)["SecretString"]


def post(path, body):
    api = os.environ.get("QUEST_API") or sys.exit("set QUEST_API to the ApiUrl output")
    req = urllib.request.Request(
        api.rstrip("/") + path, data=json.dumps(body).encode(), method="POST",
        headers={"content-type": "application/json", "x-admin-token": admin_token()},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as exc:
        sys.exit(f"{exc.code}: {exc.read().decode()}")


def get(path):
    api = os.environ.get("QUEST_API") or sys.exit("set QUEST_API to the ApiUrl output")
    req = urllib.request.Request(api.rstrip("/") + path, headers={"x-admin-token": admin_token()})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as exc:
        sys.exit(f"{exc.code}: {exc.read().decode()}")


def quiz(code, action, qid=None):
    if action == "list":
        board = get(f"/quiz/board?session={code}")
        for r in board.get("rounds", []):
            print(r["title"])
            for q in r["questions"]:
                print(f"  {q['id']}  {q['type']:<6} {q['text']}")
        live = board.get("live")
        print(f"live: {live['question']['id']} ({live['phase']})" if live else "live: nothing")
    elif action == "open" and qid:
        print(post(f"/admin/quiz/{code}", {"action": "open", "qid": qid}))
    elif action in ("reveal", "close"):
        print(post(f"/admin/quiz/{code}", {"action": action}))
    else:
        sys.exit(__doc__)


def marks(data):
    """CSV on stdout: per question the answer and the mark, then the total of each section. The mark is empty
    for open answers (to mark by hand) and is "?" when the live DNS check failed (run it again)."""
    questions = data["questions"]
    sections = sorted({q["section"] for q in questions})
    out = csv.writer(sys.stdout)
    head = ["nick"]
    for q in questions:
        head += [f"{q['id']} answer", f"{q['id']} /{q['points']:g}"]
    out.writerow(head + [f"total {s or 'all'} /{sum(q['points'] for q in questions if q['section'] == s):g}"
                         for s in sections])
    for p in data["players"]:
        row = [p["nick"]]
        for q in questions:
            a = p["answers"].get(q["id"], {})
            value = a.get("value", "")
            row += [json.dumps(value) if isinstance(value, list) else value,
                    "?" if a.get("checkFailed") else "" if a.get("mark") is None else a["mark"]]
        out.writerow(row + [p["totals"].get(s, 0) for s in sections])


def main(argv):
    if argv == ["list"]:
        for s in get("/admin/sessions")["sessions"]:
            print(f'{s["code"]:<12} {s["status"]:<7} {s["players"]:>4} players  {"quiz live  " if s["quizLive"] else ""}{s["name"]}')
    elif len(argv) >= 2 and argv[0] == "create":
        print(post("/admin/session", {"code": argv[1], "name": " ".join(argv[2:]) or argv[1]}))
    elif len(argv) == 2 and argv[0] in ("close", "reopen"):
        print(post(f"/admin/session/{argv[1]}/status", {"status": "open" if argv[0] == "reopen" else "closed"}))
    elif len(argv) == 4 and argv[0] == "lab" and argv[2] in ("dig", "advanced") and argv[3] in ("on", "off"):
        print(post(f"/admin/session/{argv[1].upper()}/activities", {argv[2]: argv[3] == "on"}))
    elif len(argv) in (2, 3) and argv[0] == "default-pin":
        codes = [s["code"] for s in get("/admin/sessions")["sessions"]] if argv[1] == "all" else [argv[1].upper()]
        pin = argv[2] if len(argv) == 3 else "1111"
        for code in codes:
            done = post(f"/admin/session/{code}/default-pin", {"pin": pin})["pinSet"]
            print(f"{code:<12} {len(done):>4} players got the PIN  {' '.join(done)}")
    elif len(argv) == 2 and argv[0] == "dump":
        print(json.dumps(get(f"/admin/session/{argv[1].upper()}/export"), indent=2))
    elif len(argv) == 3 and argv[0] == "reset" and argv[2] in ("lab", "quiz", "all"):
        print(post(f"/admin/session/{argv[1].upper()}/reset", {"scope": argv[2]}))
    elif len(argv) == 3 and argv[0] == "exam" and argv[2] in ("on", "off"):
        print(post(f"/admin/session/{argv[1].upper()}/activities", {"exam": argv[2] == "on"}))
    elif len(argv) == 3 and argv[0] == "exam" and argv[2] == "marks":
        marks(get(f"/admin/session/{argv[1].upper()}/exam"))
    elif len(argv) >= 3 and argv[0] == "quiz":
        quiz(argv[1].upper(), argv[2], argv[3] if len(argv) > 3 else None)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
