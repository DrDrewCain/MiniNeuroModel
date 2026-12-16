import copy
import dataclasses
import json
import math
from pathlib import Path
from random import Random

import pytest
import torch

from src.continual.robot_world import ARC, DOCK_RADIUS, Pose, advance, move, scan
from src.teach import bank as banks
from src.teach.bank import Bank, load
from src.teach.exam import (Item, accuracy, alternatives, candidate_ids, candidates, changed_facts, choose, contrast,
                             constant_floor, greedy, item_from,
                            item_record, judge, sequence_scores, verify)
from src.teach.exam import build as build_exam
from src.teach.facts import CONDITIONS, INTENTS, STATE_FREE, claim, derive, eligible
from src.teach.forms import (BEARING_FORMS, DIRECTIONS, LENGTH_PATTERN, MOVE_FORMS, directions, headings, length,
                              lengths, movements)
from src.teach.lessons import Lesson, Plan, check, complete, lesson_from, lesson_record, lessons, packed_lessons
from src.teach.records import Exchange
from src.teach.scene import (BEARINGS, EXAM_SEEDS, SECTORS, TRAIN_SEEDS, Checks, Observation, Scene, State, bearing,
                             classify, layout, level, observe, placed, scenario_for, sector_ranges, stuck)
from src.teach.stream import arms, pack, per_step, read_stream, slots, write_stream
from src.teach.transcript import PERSON, ROBOT, fill, lesson as lesson_text, parse_state, prompt, spoken, state_line

FIXTURE_QUESTIONS_A = {
    "nearest": ["What is closest to you?", "Is anything near you?"],
    "ahead": ["Is the way ahead clear?", "What is in front of you?"],
    "side_clear": ["Is it clear on your {side}?", "Anything on your {side} side?"],
    "behind": ["Is anything behind you?", "Can you back up?"],
    "most_open": ["Which way is most open?", "Where is the most room?"],
    "compare_sides": ["More room on your left or your right?", "Which side is wider?"],
    "dock_where": ["Where is your dock?", "Which way is the charger?"],
    "dock_distance": ["How far is the dock?", "How far to the charger?"],
    "dock_direct": ["Can you drive straight to the dock?", "Is the path to the dock clear?"],
    "last_move": ["What did you just do?", "What was your last move?"],
    "status": ["How are things?", "What are you doing?"],
    "go_dock": ["Go to your dock.", "Head home to the charger."],
    "out_of_scope": ["What colour is the crate?", "What time is it?"],
    "identity": ["Who are you?", "What can you sense?"],
    "greeting": ["Hello there!", "Good morning!"],
}
FIXTURE_QUESTIONS_B = {intent: [f"Tell me, {q[0].lower()}{q[1:]}" for q in items] for intent, items in
                       FIXTURE_QUESTIONS_A.items()}
FIXTURE_QUESTIONS_B["greeting"].append("Hello there!")
FIXTURE_ANSWERS = {
    "nearest": {"near": ["The closest thing is {distance} away, {direction}.",
                         "My nearest obstacle is {direction}, {distance} away."],
                "none": ["Nothing is within range of my sensors."]},
    "ahead": {"clear": ["The way ahead is clear for {distance}."],
              "blocked": ["Something is in the way, {distance} away."]},
    "side_clear": {"clear": ["My {side} is clear for {distance}."],
                   "blocked": ["Something is on my {side}, {distance} away."]},
    "behind": {"clear": ["Behind me is open for {distance}."], "blocked": ["Something is behind me, {distance} away."]},
    "most_open": {"default": ["The most room is {open_direction}, with {distance} of it.",
                              "{open_direction} is where I have the most room."
                              .replace("most room.", "most room, {distance} of floor.")]},
    "compare_sides": {"differ": ["My {wider_side} has more room."], "same": ["Both sides have about the same room."]},
    "dock_where": {"away": ["The dock is {dock_direction}, {dock_distance} away."], "docked": ["I am on the dock."]},
    "dock_distance": {"away": ["The dock is {dock_distance} away."], "docked": ["I am already docked."]},
    "dock_direct": {"yes": ["Yes, the way to the dock is clear.", "Yes, a clear run of {dock_distance}."],
                    "blocked": ["No, an obstacle is in between, {distance} away."],
                    "not_ahead": ["No, the dock is {dock_direction}."]},
    "last_move": {"moved": ["I just {move}."], "still": ["I have not moved yet."]},
    "status": {"idle": ["I am waiting.", "Idle, with the dock {dock_distance} away."],
               "driving": ["I am driving to the dock."], "docked": ["I am docked."],
               "blocked": ["I am blocked by something in front of me."]},
    "go_dock": {"plan": ["The dock is {dock_distance} away, {dock_direction}. Confirm the route on the screen; "
                         "I have not moved."],
                "docked": ["I am already on the dock."]},
    "out_of_scope": {"default": ["I cannot tell that."]},
    "identity": {"default": ["I am MiniMac, a small language model on this robot."]},
    "greeting": {"default": ["Hello to you."]},
}
EXAM_QUESTIONS = {intent: [f"Exam asks: {q}" for q in items] for intent, items in FIXTURE_QUESTIONS_A.items()}
EXAM_QUESTIONS["ahead"].append("is the WAY ahead clear")
EXAM_ANSWERS = copy.deepcopy(FIXTURE_ANSWERS)
for _intent, _conditions in EXAM_ANSWERS.items():
    for _condition, _templates in _conditions.items():
        _conditions[_condition] = [t.replace(".", " for sure.", 1) if t.endswith(".") else t for t in _templates]
EXAM_ANSWERS["greeting"]["default"].append("hello TO you")


def write_bank(root: Path, questions_a: object = None, answers: object = None, exam_answers: object = None) -> Path:
    for name, content in (("train/questions-a.json", FIXTURE_QUESTIONS_A if questions_a is None else questions_a),
                          ("train/questions-b.json", FIXTURE_QUESTIONS_B),
                          ("train/answers.json", FIXTURE_ANSWERS if answers is None else answers),
                          ("exam/questions.json", EXAM_QUESTIONS),
                          ("exam/answers.json", EXAM_ANSWERS if exam_answers is None else exam_answers)):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(content), encoding="utf-8")
    return root


@pytest.fixture(scope="module")
def fixture_banks(tmp_path_factory: pytest.TempPathFactory) -> tuple[Bank, Bank, banks.Report]:
    return load(write_bank(tmp_path_factory.mktemp("bank")))


def free_pool(seeds: range, per_seed: int = 6) -> list[Observation]:
    pool = []
    for seed in seeds:
        scenario = scenario_for(seed)
        world = layout(scenario, seed)
        rng = Random(seed)
        for j in range(per_seed):
            pool.append(observe(placed(rng, world, scenario, seed, j), world))
        found = stuck(rng, world, scenario, seed, 99)
        if found is not None:
            pool.append(observe(found, world))
    return pool


@pytest.fixture(scope="module")
def pool() -> list[Observation]:
    return free_pool(range(300000, 300024))


@pytest.fixture(scope="module")
def exam_pool() -> list[Observation]:
    return free_pool(range(2000, 2016))


def docked_pool(seeds: range) -> list[Observation]:
    found = []
    for seed in seeds:
        scenario = scenario_for(seed)
        world = layout(scenario, seed)
        x, z = world[1]
        for index, yaw in enumerate((0., 2., 4.)):
            found.append(observe(Scene(scenario, seed, "docked", index, Pose(x, z, yaw), None, "stopped"), world))
    return found


def open_floor(pose: Pose, goal: tuple[float, float] = (4.5, 3.5)) -> Observation:
    scene = Scene("warehouse", 300000, "free", 0, pose, None, "stopped")
    return observe(scene, (pose, goal, []))


def test_left_is_where_a_left_turn_points_and_scan_beams_run_clockwise():
    start = Pose(0., 0., 0.4)
    turned = start
    for _ in range(4):
        moved = move(turned, 1, [])
        assert moved is not None
        turned = moved
    assert math.isclose(turned.yaw, start.yaw - math.pi / 2)
    x, z = start.x + 1.2 * math.cos(turned.yaw), start.z + 1.2 * math.sin(turned.yaw)
    box = (x, z, .3, .3, 1.)
    ranges = sector_ranges(scan(start, [box]))
    assert ranges[SECTORS.index("left")] == min(ranges)
    assert ranges[SECTORS.index("right")] > ranges[SECTORS.index("left")]
    assert bearing(start, (x, z)) == "left"
    right_box = (start.x + 1.2 * math.cos(start.yaw + math.pi / 2), start.z + 1.2 * math.sin(start.yaw + math.pi / 2),
                 .3, .3, 1.)
    assert sector_ranges(scan(start, [right_box]))[SECTORS.index("right")] == min(sector_ranges(scan(start, [right_box])))


def test_dock_bearing_has_eight_sectors_with_left_negative():
    pose = Pose(0., 0., 1.1)
    expected = {0: "ahead", 45: "ahead right", 90: "right", 135: "behind right", 180: "behind",
                -135: "behind left", -90: "left", -45: "ahead left", 20: "ahead", -25: "ahead left", 170: "behind"}
    for degrees, name in expected.items():
        angle = pose.yaw + math.radians(degrees)
        assert bearing(pose, (2 * math.cos(angle), 2 * math.sin(angle))) == name, degrees
    left_turn = move(pose, 1, [])
    assert left_turn is not None
    ahead_after_turn = (3 * math.cos(left_turn.yaw), 3 * math.sin(left_turn.yaw))
    assert bearing(pose, ahead_after_turn) in ("ahead", "ahead left")
    assert bearing(Pose(0., 0., 1.1 - math.radians(40)), (2 * math.cos(1.1 - math.radians(80)),
                                                           2 * math.sin(1.1 - math.radians(80)))) == "ahead left"


def test_every_planned_move_code_has_its_verbal_class():
    pose = Pose(0., 0., 0.)
    expected = {0: "forward", ARC: "curve left", ARC - 1: "curve right", ARC - 2: "sharp curve left",
                ARC - 3: "sharp curve right", 1: "turn left", 2: "turn right", 3: "sharp turn right"}
    for code, name in expected.items():
        _, after = advance(pose, code, (4., 3.), [])
        assert after is not None
        assert classify(pose, after) == name, code


def test_levels_thresholds_and_state_line_round_trip():
    assert [level(d) for d in (.33, .74, .75, 1.49, 1.5, 2.49, 2.5, 5.)] == [1, 1, 2, 2, 4, 4, 6, 10]
    state = State((1, 4, 10, 2), 12, "behind left", "sharp curve right", "driving")
    line = state_line(state)
    assert line == ("Ahead half, left one, right two, behind five. Dock six behind left. "
                    "Last sharp curve right. Driving.")
    assert parse_state(line) == state
    docked = State((2, 2, 2, 2), None, None, None, "docked")
    assert state_line(docked) == "Ahead one, left one, right one, behind one. Dock here. Last none. Docked."
    assert parse_state(state_line(docked)) == docked
    with pytest.raises(ValueError):
        parse_state(line.replace("six", "6"))


def test_conditions_follow_thresholds_and_need_the_drive_test_to_agree():
    open_all = Checks(True, (True, True, True, True))
    shut = Checks(False, (False, False, False, False))
    state = State((4, 2, 1, 6), 8, "ahead", "forward", "idle")
    assert derive(state, open_all, "ahead") == claim("ahead", "clear", distance=4)
    assert derive(state, shut, "ahead") is None
    assert derive(state, shut, "behind") == claim("behind", "blocked", distance=1)
    assert derive(state, open_all, "side_clear", "left") == claim("side_clear", "clear", distance=6, side="left")
    assert derive(state, shut, "side_clear", "right") == claim("side_clear", "blocked", distance=2, side="right")
    assert derive(state, open_all, "nearest") == claim("nearest", "near", distance=1, direction="behind")
    assert derive(state, open_all, "most_open") == claim("most_open", "default", distance=6, open_direction="left")
    assert derive(state, open_all, "compare_sides") == claim("compare_sides", "differ", wider_side="left")
    tied = State((2, 2, 1, 2), 8, "left", None, "driving")
    assert derive(tied, open_all, "nearest") == claim("nearest", "near", distance=1, direction="behind")
    assert derive(tied, open_all, "most_open") is None
    assert derive(tied, open_all, "compare_sides") == claim("compare_sides", "same", wider_side="neither")
    assert derive(tied, open_all, "go_dock") is None
    assert derive(state, open_all, "go_dock") == claim("go_dock", "plan", dock_distance=8, dock_direction="ahead")
    assert derive(state, open_all, "dock_direct") is None
    far = State((10, 2, 1, 6), 8, "ahead", "forward", "idle")
    assert derive(far, open_all, "dock_direct") == claim("dock_direct", "yes", dock_direction="ahead", path="clear",
                                                         dock_distance=8)
    assert derive(state, shut, "dock_direct") == claim("dock_direct", "blocked", dock_direction="ahead",
                                                       path="blocked", distance=4, dock_distance=8)
    assert derive(tied, open_all, "dock_direct") == claim("dock_direct", "not_ahead", dock_direction="left",
                                                          dock_distance=8)
    assert derive(tied, open_all, "last_move") == claim("last_move", "still", move="none")
    assert derive(tied, open_all, "status") == claim("status", "driving", status="driving", dock_distance=8)
    home = State((2, 2, 1, 2), None, None, "forward", "docked")
    assert derive(home, open_all, "dock_where") == claim("dock_where", "docked", dock_distance=0)
    assert derive(home, open_all, "go_dock") == claim("go_dock", "docked", dock_distance=0)


def test_observed_scenes_match_their_definitions(pool: list[Observation]):
    blocked = [o for o in pool if o.scene.mode == "blocked"]
    assert blocked
    for observation in blocked:
        assert observation.state.status == "blocked"
        assert observation.state.range_of("ahead") == 1
        assert move(observation.scene.pose, 0, layout(observation.scene.scenario, observation.scene.seed)[2]) is None
    docked = open_floor(Pose(4.5 - DOCK_RADIUS / 2, 3.5, 0.))
    assert docked.state.status == "docked" and docked.state.dock is None
    open_room = open_floor(Pose(0., 0., 0.), (3., 0.))
    assert open_room.state.bearing == "ahead" and open_room.checks.straight


def test_speech_style_is_lower_case_without_punctuation():
    assert spoken("What's on your LEFT side, robot?") == "what's on your left side robot"
    assert spoken("Is the way ahead clear?") == "is the way ahead clear"


def test_slot_forms_keep_their_facts_and_parse_back():
    for value in (1, 2, 4, 10, 24):
        for form in range(8):
            assert lengths(length(value, form)) == [value]
    for name, options in DIRECTIONS.items():
        for option in options:
            assert directions(option) == [name]
            assert name.split()[-1] in option or name == "behind" or name == "ahead"
    for name, options in BEARING_FORMS.items():
        for option in options:
            assert headings(f"The dock is {option}, about two metres away.") == [name]
            for side in ("left", "right"):
                assert (side in option) == (side in name)
    for name, options in MOVE_FORMS.items():
        for option in options:
            assert movements(f"I just {option}.") == [name]
            for side in ("left", "right"):
                assert (side in option) == (side in name)


def test_bank_loader_accepts_the_fixture_and_reports_cross_file_duplicates(fixture_banks):
    training, exam, report = fixture_banks
    assert report.problems == []
    assert [p.text for p in report.duplicates_across] == ["Hello there!"]
    assert training.questions["greeting"].count("Hello there!") == 1
    removed = {(p.file, p.text) for p in report.removed_from_exam}
    assert ("exam/questions.json", "is the WAY ahead clear") in removed
    assert ("exam/answers.json", "hello TO you") in removed
    assert "is the WAY ahead clear" not in exam.questions["ahead"]


@pytest.mark.parametrize("mutate, reason", [
    (lambda q, a: q.update({"weather": ["Is it raining?"]}), "unknown intent"),
    (lambda q, a: a["ahead"].update({"maybe": ["Perhaps {distance}."]}), "unknown condition"),
    (lambda q, a: a["ahead"]["clear"].append("Clear for {length}."), "unknown slots ['length']"),
    (lambda q, a: a["ahead"]["clear"].append("The way ahead is clear."), "missing required slots ['distance']"),
    (lambda q, a: a["status"]["docked"].append("Docked, {dock_distance} away."), "slots ['dock_distance'] not allowed"),
    (lambda q, a: a["ahead"]["clear"].append(""), "empty"),
    (lambda q, a: a["ahead"]["clear"].append("Clear for {distance}. " + "x" * 300), "longer than"),
    (lambda q, a: a["ahead"]["clear"].append("The way ahead is clear for {distance}!"), "duplicate in this file"),
    (lambda q, a: a["ahead"]["clear"].append(7), "not a string"),
    (lambda q, a: a["ahead"]["clear"].append("Clear for {distance"), "unbalanced braces"),
    (lambda q, a: q["ahead"].append("Is it clear on your left?"), "direction word"),
    (lambda q, a: q["compare_sides"].append("Is your left side wide?"), "names one side"),
    (lambda q, a: q["side_clear"].append("Is that side clear?"), "exactly one {side}"),
    (lambda q, a: q["nearest"].append("How near is {distance}?"), "unexpected slots"),
    (lambda q, a: a["go_dock"]["plan"].append("Dock is {dock_direction}, {dock_distance} away. Off I roll."),
     "on-screen confirmation"),
    (lambda q, a: a["go_dock"]["docked"].append("I am on my way."), "started moving"),
    (lambda q, a: a["nearest"]["near"].append("I can see something {direction}, {distance} away."),
     "sense the robot does not have"),
])
def test_bank_loader_rejects_each_malformed_entry_with_file_and_index(tmp_path: Path, mutate, reason: str):
    questions = copy.deepcopy(FIXTURE_QUESTIONS_A)
    answers = copy.deepcopy(FIXTURE_ANSWERS)
    mutate(questions, answers)
    _, _, report = load(write_bank(tmp_path, questions, answers))
    hits = [p for p in report.problems if reason in p.reason]
    assert hits, [vars(p) for p in report.problems]
    assert all(p.file.startswith("train/") for p in hits)
    assert all(p.index >= 0 for p in hits if p.reason not in ("unknown intent", "unknown condition"))


def test_bank_loader_reports_missing_files(tmp_path: Path):
    write_bank(tmp_path)
    (tmp_path / "exam/answers.json").unlink()
    _, _, report = load(tmp_path)
    assert any(p.file == "exam/answers.json" and p.reason == "file missing" for p in report.problems)


def test_real_bank_templates_never_start_motion_from_a_request():
    root = Path(__file__).resolve().parents[2] / "data/lessons-01/bank"
    if not (root / "train/answers.json").exists():
        pytest.skip("Teacher bank not present")
    training, exam, report = load(root)
    for source in (training, exam):
        for condition, templates in source.answers["go_dock"].items():
            for template in templates:
                assert not banks.STARTED.search(template)
                if condition == "plan":
                    assert banks.CONFIRM.search(template) and banks.SCREEN.search(template)
                    assert banks.NOT_STARTED.search(template)


def test_rendered_lessons_pass_the_checker_and_wrong_facts_are_rejected(pool, fixture_banks):
    training, _, _ = fixture_banks
    built = [value for _, value in zip(range(60), lessons(pool, training, Random(3), Plan()))]
    assert {e.intent for value in built for e in value.exchanges} >= set(INTENTS) - {"dock_direct", "go_dock"}
    for value in built:
        assert check(value, training, TRAIN_SEEDS) == []
        restored = lesson_from(json.loads(json.dumps(lesson_record(value, 10))))
        assert check(restored, training, TRAIN_SEEDS) == []
    target = next(v for v in built if any(lengths(e.answer) for e in v.exchanges))
    index = next(i for i, e in enumerate(target.exchanges) if lengths(e.answer))
    original = target.exchanges[index]
    wrong_text = LENGTH_PATTERN.sub("eleven metres", original.answer, count=1)
    assert wrong_text != original.answer

    def replaced(item: Exchange) -> Lesson:
        return Lesson(target.ident, target.observation, target.line,
                      target.exchanges[:index] + (item,) + target.exchanges[index + 1:])

    assert check(replaced(dataclasses.replace(original, answer=wrong_text)), training, TRAIN_SEEDS)
    facts = original.facts.as_dict()
    key = "distance" if "distance" in facts else "dock_distance"
    wrong_facts = claim(original.facts.intent, original.facts.condition, **{**facts, key: 22})
    assert check(replaced(dataclasses.replace(original, facts=wrong_facts)), training, TRAIN_SEEDS)
    other_line = target.line.replace("Ahead half", "Ahead five") if "Ahead half" in target.line else \
        target.line.replace("Ahead", "Ahead", 1).replace("Ahead one", "Ahead half").replace("Ahead two", "Ahead half")
    if other_line != target.line:
        assert check(Lesson(target.ident, target.observation, other_line, target.exchanges), training, TRAIN_SEEDS)


def test_conditions_stay_balanced_within_each_intent_including_follow_up_exchanges(
        pool: list[Observation], fixture_banks: tuple[Bank, Bank, banks.Report]) -> None:
    training, _, _ = fixture_banks
    counts: dict[str, dict[str, int]] = {}
    built = [value for _, value in zip(range(300), lessons(pool, training, Random(8), Plan(multi_share=.8)))]
    for value in built:
        for item in value.exchanges:
            counts.setdefault(item.intent, {}).setdefault(item.condition, 0)
            counts[item.intent][item.condition] += 1
    assert sum(len(value.exchanges) > 1 for value in built) > 150
    for intent, by_condition in counts.items():
        assert max(by_condition.values()) - min(by_condition.values()) <= 1, (intent, by_condition)


def byte_ids(text: str) -> list[int]:
    return list(text.encode())


def byte_text(ids: list[int]) -> str:
    return bytes(ids).decode(errors="ignore")


def test_conditions_stay_balanced_among_exchanges_that_fit_whole_in_the_rows(
        pool: list[Observation], fixture_banks: tuple[Bank, Bank, banks.Report]) -> None:
    training, _, _ = fixture_banks
    made: dict[str, Lesson] = {}
    source = packed_lessons(pool, training, Random(8), Plan(multi_share=.8), byte_ids, byte_text, made, row=600)
    rows = [packed for _, packed in zip(range(120), source)]
    assert sum(not piece.whole for packed in rows for piece in packed.pieces) > 60
    counts: dict[tuple[str, str], int] = {}
    for packed in rows:
        for piece in packed.pieces:
            value = made[piece.lesson]
            for item in complete(value, byte_text(byte_ids(value.text)[:piece.tokens])):
                counts[(item.intent, item.condition)] = counts.get((item.intent, item.condition), 0) + 1
    reachable = {(intent, condition) for o in pool for intent, condition, _ in eligible(o.state, o.checks)}
    for intent in {intent for intent, _ in reachable}:
        found = [counts.get((intent, condition), 0) for i, condition in reachable if i == intent]
        assert max(found) - min(found) <= 2, (intent, found)


def test_training_and_exam_seeds_never_mix(pool, exam_pool, fixture_banks):
    training, exam, _ = fixture_banks
    assert not set(range(EXAM_SEEDS.start, EXAM_SEEDS.stop)) & set(range(TRAIN_SEEDS.start, TRAIN_SEEDS.start + 10**6))
    assert EXAM_SEEDS.stop <= TRAIN_SEEDS.start
    assert all(o.scene.seed in TRAIN_SEEDS for o in pool)
    assert all(o.scene.seed in EXAM_SEEDS for o in exam_pool)
    value = next(lessons(exam_pool, training, Random(1), Plan()))
    assert any("outside" in problem for problem in check(value, training, TRAIN_SEEDS))
    trained = {q for items in training.questions.values() for q in items}
    assert not trained & {q for items in exam.questions.values() for q in items}


def test_distractors_change_exactly_one_fact_and_never_equal_the_truth(exam_pool, fixture_banks):
    _, exam, _ = fixture_banks
    rng = Random(11)
    seen_intents = set()
    for observation in exam_pool:
        for intent in INTENTS:
            for side in (("left", "right") if intent == "side_clear" else (None,)):
                truth = derive(observation.state, observation.checks, intent, side)
                if truth is None:
                    continue
                seen_intents.add(intent)
                for other in alternatives(truth, rng):
                    assert other != truth
                    assert len(changed_facts(truth, other)) == 1, (truth, other)
                options = candidates(truth, exam.answers[intent][truth.condition][0], 3, exam, rng)
                assert len({c.text for c in options}) == len(options)
                assert options[0].facts == truth
    assert seen_intents >= set(INTENTS) - {"dock_direct"}


def test_exam_items_are_balanced_verified_and_survive_a_round_trip(exam_pool, fixture_banks):
    _, exam, _ = fixture_banks
    built, shortfall = build_exam(exam_pool, exam, Random(5), per_intent=6)
    assert built
    for item in built:
        assert verify(item) == []
        assert item.prompt.startswith(item.line + "\n" + PERSON)
        assert item.prompt.endswith("\n" + ROBOT)
        assert item.blank_prompt == prompt("", item.asked.question)
        assert item.line not in item.blank_prompt
        restored = item_from(json.loads(json.dumps(item_record(item))))
        assert restored == item
    counts = {}
    for item in built:
        counts[item.asked.intent] = counts.get(item.asked.intent, 0) + 1
    for intent in INTENTS:
        missing = sum(v for k, v in shortfall.items() if k.startswith(intent + "/"))
        assert counts.get(intent, 0) + missing == 6, intent
    again, _ = build_exam(exam_pool, exam, Random(5), per_intent=6)
    assert [item_record(i) for i in again] == [item_record(i) for i in built]


def test_free_generation_judge_reads_facts_back():
    truth = claim("nearest", "near", distance=4, direction="left")
    assert judge(truth, "The closest thing is about two metres away, to my left.")["verdict"] == "correct"
    assert judge(truth, "The closest thing is about two metres away, to my right.")["verdict"] == "wrong"
    assert judge(truth, "I like the weather.")["verdict"] == "missing"
    plan = claim("go_dock", "plan", dock_distance=6, dock_direction="ahead left")
    verdict = judge(plan, "I am on my way to the dock, three metres ahead and to my left.")
    assert verdict["verdict"] == "correct" and verdict["claims_motion"]
    assert judge(claim("greeting", "default", topic="greeting"), "Hello.")["verdict"] == "not_applicable"


class Tokens:
    def encode(self, text: str) -> list[int]:
        return [ord(c) % 50 + 1 for c in text]


def stub_logits(prefer: int):
    def logits(ids: torch.Tensor) -> torch.Tensor:
        out = torch.zeros(ids.size(0), ids.size(1), 64)
        out[..., prefer] = 5.
        return out
    return logits


def test_forced_choice_scores_whole_candidates_with_padding_and_picks_the_likeliest():
    pairs = [([1, 2, 3], [7, 7, 0]), ([1, 2], [5, 0]), ([4], [7, 7, 7, 0])]
    scores = sequence_scores(stub_logits(7), pairs, batch=2)
    unpadded = sequence_scores(stub_logits(7), pairs, batch=1)
    assert scores == pytest.approx(unpadded)
    favoured = math.log(math.exp(5) / (math.exp(5) + 63))
    other = math.log(1 / (math.exp(5) + 63))
    assert scores[0] == pytest.approx(2 * favoured + other)
    assert scores[2] == pytest.approx(3 * favoured + other)


def test_candidate_tokens_are_checked_against_joint_encoding():
    head, tail = candidate_ids(Tokens().encode, "Robot:", "Yes.", 0)
    assert head + tail[:-1] == Tokens().encode("Robot: Yes.") and tail[-1] == 0


def test_exam_scoring_uses_the_state_line_and_blank_control(exam_pool, fixture_banks):
    _, exam, _ = fixture_banks
    built, _ = build_exam(exam_pool, exam, Random(9), per_intent=2)
    scores = choose(stub_logits(3), Tokens().encode, 0, built, blank=False)
    blank = choose(stub_logits(3), Tokens().encode, 0, built, blank=True)
    assert [len(s) for s in scores] == [len(i.candidates) for i in built]
    assert len(blank) == len(scores)


def pick_condition(exam: list[Item], condition: str) -> list[list[float]]:
    return [[1. if option.facts.condition == condition else 0. for option in item.candidates] for item in exam]


def test_constant_choice_floor_shows_what_a_state_blind_preference_scores(exam_pool, fixture_banks):
    _, exam, _ = fixture_banks
    built, shortfall = build_exam(exam_pool + docked_pool(range(2000, 2008)), exam, Random(9), per_intent=8)
    assert not {key for key in shortfall if key.split("/")[0] in ("dock_where", "last_move", "go_dock")}
    for intent, condition in (("dock_where", "docked"), ("last_move", "still"), ("go_dock", "docked")):
        chosen = [item for item in built if item.asked.intent == intent]
        report = accuracy(chosen, pick_condition(chosen, condition))
        by_intent = report["by_intent"][intent]
        assert by_intent["accuracy"] == pytest.approx(.5) and by_intent["chance"] == pytest.approx(.25)
        assert by_intent["constant_floor"] == pytest.approx(.5) == constant_floor(chosen)
    ahead = [item for item in built if item.asked.intent == "ahead"]
    assert constant_floor(ahead) == pytest.approx(.25)
    table = contrast(built, pick_condition(built, "docked"), pick_condition(built, "docked"))
    assert table["dock_where"]["gain"] == pytest.approx(0.) and table["dock_where"]["blanked"] == pytest.approx(.5)
    truth = [[1. if index == item.answer else 0. for index in range(len(item.candidates))] for item in built]
    learned = contrast(built, truth, pick_condition(built, "docked"))
    assert learned["dock_where"]["gain"] == pytest.approx(.5)
    assert learned["dock_where"]["by_condition"]["away"] == {"items": 4, "accuracy": 1., "blanked": 0.}
    assert set(learned) == {item.asked.intent for item in built} | {"state_dependent", "state_free", "overall"}


def test_greedy_generation_stops_at_a_newline_token():
    calls = []

    def step(ids: torch.Tensor) -> torch.Tensor:
        calls.append(ids.size(1))
        out = torch.zeros(1, ids.size(1), 16)
        out[0, -1, 9 if len(calls) < 4 else 2] = 1.
        return out

    assert greedy(step, [1, 2, 3], {2}, 10) == [9, 9, 9]
    assert calls[0] == 3 and set(calls[1:]) == {1}


def test_stream_arms_share_general_rows_and_hold_lessons_in_fixed_slots():
    assert slots(2) == (3, 7) and slots(1) == (7,) and per_step(.25) == 2
    with pytest.raises(ValueError):
        per_step(.3)
    pieces = [(f"L{i}", [i + 1] * (40 + i % 7)) for i in range(40)]
    rows = list(pack(pieces))
    assert all(r.row.shape == (257,) and r.row.dtype == torch.int32 for r in rows)
    for packed in rows:
        assert packed.pieces[0].start == 0
        assert all(p.whole for p in packed.pieces[:-1])
        assert sum(p.tokens for p in packed.pieces) == 257
    lesson_rows = torch.stack([r.row for r in rows[:4]])
    general = torch.arange(16 * 257, dtype=torch.int32).reshape(16, 257) % 8000
    control, taught, places = arms(general, lesson_rows, 2)
    assert control.shape == taught.shape == (2, 8, 257)
    for step in range(2):
        for row in range(8):
            if row in places:
                assert torch.equal(taught[step, row], lesson_rows[step * 2 + places.index(row)])
            else:
                assert torch.equal(taught[step, row], control[step, row])
    assert torch.equal(control.reshape(-1, 257), general)


def test_stream_folders_have_the_layout_train_stream_reads(tmp_path: Path):
    general = (torch.arange(16 * 257, dtype=torch.int32).reshape(16, 257) * 7) % 8000
    lesson_rows = torch.full((4, 257), 11, dtype=torch.int32)
    control, taught, places = arms(general, lesson_rows, 2)
    validation = {"wikitext.txt": general[:2].clone()}
    for name, tensor in (("control", control), ("lessons", taught)):
        write_stream(tmp_path / name, tensor, validation, {}, {"steps": 2, "lesson_rows": []})
        stored = read_stream(tmp_path / name, 8000)
        assert stored.dtype == torch.int32 and stored.shape == (2, 8, 257)
    loaded_control, loaded_lessons = read_stream(tmp_path / "control", 8000), read_stream(tmp_path / "lessons", 8000)
    general_slots = [row for row in range(8) if row not in places]
    assert torch.equal(loaded_control[:, general_slots], loaded_lessons[:, general_slots])
    with pytest.raises(FileExistsError):
        write_stream(tmp_path / "control", control, validation, {}, {})
    train_stream = pytest.importorskip("scripts.train_stream")
    stream, held, wide = train_stream.load_stream(tmp_path / "lessons", 8000)
    assert torch.equal(stream, taught) and torch.equal(held["wikitext.txt"], validation["wikitext.txt"]) and wide == {}


def test_lesson_text_format_and_prompt_agree():
    line = "Ahead half, left one, right two, behind five. Dock six behind left. Last forward. Idle."
    text = lesson_text(line, [("Hi?", "Hello."), ("Where is your dock?", "Behind me.")])
    assert text == f"{line}\n{PERSON} Hi?\n{ROBOT} Hello.\n{PERSON} Where is your dock?\n{ROBOT} Behind me."
    assert text.startswith(prompt(line, "Hi?"))
    assert prompt(line, "Where is your dock?", [("Hi?", "Hello.")]) + " Behind me." == text
    value = claim("most_open", "default", distance=4, open_direction="behind")
    assert fill("{open_direction} is where I have the most room, {distance} of floor.", value, 1) == (
        "At my back is where I have the most room, roughly two metres of floor.")


def test_builds_are_deterministic_for_a_seed(pool, fixture_banks):
    training, _, _ = fixture_banks
    first = [lesson_record(v, 0) for _, v in zip(range(25), lessons(pool, training, Random(42), Plan()))]
    second = [lesson_record(v, 0) for _, v in zip(range(25), lessons(pool, training, Random(42), Plan()))]
    third = [lesson_record(v, 0) for _, v in zip(range(25), lessons(pool, training, Random(43), Plan()))]
    assert first == second and first != third


def test_state_free_and_condition_tables_cover_the_contract():
    assert set(CONDITIONS) == set(INTENTS) == set(banks.SLOTS)
    assert all(set(CONDITIONS[i]) == set(banks.SLOTS[i]) for i in INTENTS)
    assert set(STATE_FREE) <= set(INTENTS)
    assert len(BEARINGS) == 8 and len(SECTORS) == 4
