"""The graded evaluation: students answer on their own, without feedback, and the export turns answers into marks.

The questions live in secret/exam.json, in the quiz's question format (quiz.py) without rounds or timers:

  {"title": "...",
   "questions": [{"id": "e01", "type": "mcq", "section": "cours", "points": 2, "text": "...",
                  "options": [...], "answer": 1, "explain": "..."}]}

Types: mcq, multi (partial credit), static (short text; with a `check` it is graded against a live DNS lookup)
and open (free text, marked by hand). `points` (1 by default) is what a full answer is worth, and marks are
summed per `section`. `explain` is the answer key: students never see it.

While the teacher's "exam" switch is on, students see the exam instead of the missions and may change their
answers until the switch goes off. Nothing is graded before the export, so no answer ever tells a student
whether it is right.
"""
import json
import os
import re

import quiz

OPEN_MAX = 1000  # an open answer is a short paragraph, not one line

_spec = None


def load(secret_dir):
    global _spec
    if _spec is None:
        path = os.path.join(secret_dir, "exam.json")
        if os.path.isfile(path):
            with open(path, encoding="utf-8") as fh:
                _spec = json.load(fh)
        else:
            _spec = {"title": "", "questions": []}
    return _spec


def find(spec, qid):
    return next((q for q in spec["questions"] if q["id"] == qid), None)


def public(q):
    """What a student sees: never the answer, the patterns, the check or the key."""
    out = {"id": q["id"], "type": q["type"], "text": q["text"], "points": q.get("points", 1)}
    if q["type"] in quiz.CHOICE:
        out["options"] = q["options"]
    return out


def clean(q, value):
    """The answer as stored, like the quiz, with room for a paragraph in open answers. ValueError if malformed."""
    if q["type"] == "open":
        text = str(value or "").strip()
        if not text:
            raise ValueError("écrivez une réponse")
        return text[:OPEN_MAX]
    return quiz.clean(q, value)


def mark(q, value, cache=None):
    """(credit from 0 to 1, mark) of an answer; (None, None) for open answers, marked by hand.
    A live check that fails raises checkers.CheckError: the export says so rather than give 0."""
    if q["type"] not in quiz.GRADED:
        return None, None
    given = quiz.credit(q, value, cache)
    return given, round(given * q.get("points", 1), 2)


def keyword_hints(q, value):
    """For open questions with a keywords list, return which keywords the answer matches."""
    keywords = q.get("keywords")
    if not keywords or not value:
        return None
    matched, missed = [], []
    for kw in keywords:
        if re.search(kw["term"], str(value), re.IGNORECASE):
            matched.append(kw["label"])
        else:
            missed.append(kw["label"])
    return {"matched": matched, "missed": missed}


def check(spec):
    """Problems in an exam spec, as a list of messages: the quiz's checks, on one implicit round."""
    questions = spec.get("questions", [])
    errors = quiz.check({"rounds": [{"id": 0, "title": "exam"}] if questions else [],
                         "questions": [{**q, "round": 0} for q in questions]})
    for q in questions:
        if q.get("type") not in ("mcq", "multi", "static", "open"):
            errors.append(f"{q.get('id', '?')}: the exam takes mcq, multi, static or open")
    return errors


if __name__ == "__main__":
    # python backend/exam.py check secret/exam.json
    import sys

    with open(sys.argv[2], encoding="utf-8") as fh:
        spec = json.load(fh)
    problems = check(spec)
    for p in problems:
        print(p)
    by_section = {}
    for q in spec["questions"]:
        by_section[q.get("section", "")] = by_section.get(q.get("section", ""), 0) + q.get("points", 1)
    print(f"{len(spec['questions'])} questions, points {by_section}: {'errors' if problems else 'ok'}")
    sys.exit(1 if problems else 0)
