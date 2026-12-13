# Lessons: teaching MiniMac to talk about what its robot senses

Claude, acting as the teacher, writes the wording. The simulator supplies every
fact. `src/teach` joins the two, checks the result, builds a held-out exam and
scores the model. Everything runs locally on the CPU. Building the lessons and
the exam loads no language model.

The owner set two safeguards. Text the model generates never starts the robot
moving: motion needs a typed confirmation on screen. The model must not claim
senses the robot lacks. The bank loader enforces both on every template, and
the checker enforces both again on every lesson it emits.

## Facts come only from the simulator

A scene is one moment of the simulated robot (`src/teach/scene.py`). It
records a layout seed, the pose, the previous pose and a mode. All of its
facts are recomputed from those fields with `robot_world` calls:

| Fact | Definition in code |
| --- | --- |
| Sector ranges | Minimum `scan` reading over the beams within ±45° of ahead, right, behind and left. A beam exactly on a 45° line (beams 3, 9, 15, 21) counts for both sectors. |
| Left and right | `move()` action 1 is "left" and subtracts yaw, and beam angle grows with the beam index, so beam 18 (−90°) is left and beam 6 (+90°) is right. A test pins this behaviourally. |
| Dock bearing | Eight 45° sectors of `remainder(atan2 − yaw)`. A negative bearing is left. Boundaries round clockwise. |
| Dock distance | Distance to the goal. "Docked" means the robot is within `DOCK_RADIUS` (0.42 m). |
| Last move | Classified from the pose change: forward; curve left or right (a turn of up to 22.5°); sharp curve (more than 22.5°); turn left, turn right or sharp turn right in place; or none. A test pins every `PLANS` code. |
| Status | Docked, else blocked (a forward move was refused and the ahead sector reads half), else driving (mid-route on a planned route), else idle. |

Lengths are quantised once, to half a metre below 0.75 m and to whole metres
from there (rounding halves up). Scan ranges stop at five metres. Every answer
is derived from the printed state line, never from the raw floats, so two
scenes with the same line always get the same answer.

### Thresholds (`scene.py`, `facts.py`)

- **Clear:** a sector that prints two metres or more. **Blocked:** one that prints one metre or less, so raw readings under 1.5 m.
- **Drive test:** a sector counts only when the physical check agrees with what the line prints. Blocked needs the robot's body (radius 0.32 m) to fail to travel a full metre that way; clear needs it to succeed. Scenes where the two disagree are not used for that question. In the 1.1 m maze corridors the 45° beams hit the side walls at about 0.8 m, so "something is in the way" would be false there; those scenes are skipped for that question.
- **Same on both sides:** left and right print the same value.
- **Nearest and most open:** these need a single sector holding the lowest or highest printed value. Ties are skipped.
- **Can drive straight to the dock:** the dock bearing must be "ahead", the ahead sector must print farther than the dock, and a swept-disc check of the straight segment must agree. When the dock is not ahead the answer is `not_ahead`.
- **`go_dock`:** a plan is offered only while the robot is idle, because the templates say it has not moved. A docked robot gives the docked answer.
- **`nearest/none` cannot occur.** The room is 10 m by 8 m and the scan reaches 5 m, so some sector always reports a wall. The bank's `none` templates are validated but never used.

### Layouts and seeds

Training scenes use layout seeds 300000 and above. Exam scenes use seeds 2000
to 2999. A test enforces that the two ranges never meet, and the checker
rejects any lesson whose seed falls outside the training range.

Each seed picks a family: half the seeds use `warehouse`, the other half
cycle through the four `robot_scenarios`. The generated scenarios are 1.1 m
grid corridors, and in them almost every sector reads one metre or less: a
sample of 660 scenes had a clear ahead sector in 22. `warehouse` places the
lab's seven crates at seeded positions under the same rules as `World.edit`,
and places the dock under the rules of `World.set_goal`, so clear readings
and longer ranges occur.

Each seed provides these scenes:

- the start pose;
- up to four poses on the planned `glide` route, either driving or paused;
- the docked end of the route, when the route reaches the dock;
- three random free poses, half of them after one feasible move;
- up to two blocked poses, where the robot drove forward until it was refused.

## Transcript format (`src/teach/transcript.py`)

```
Ahead two, left one, right half, behind four. Dock six ahead left. Last curve left. Driving.
Person: Is the way ahead clear?
Robot: Yes, it is clear ahead for about two metres.
```

`state_line(state)` renders the line and `parse_state(line)` reads it back.
`prompt(line, question, history)` builds the runtime prompt, which ends in
`Robot:`, and the model continues after that tag. The lab should print its
real state with `state_line`.

Each lesson is encoded with an end-of-text token. On real scenes the state
line costs about 25 tokens on average, at most 29.

These alternatives were measured on the same 360 scenes (mean / max tokens):

| Form | Mean | Max |
| --- | --- | --- |
| Chosen: number words, whole metres and "half", commas | 25.3 | 29 |
| Same, lower case with semicolons | 25.2 | 29 |
| Same, with a `State:` prefix | 28.3 | 32 |
| Same, without commas between sectors (ambiguous: "two left one right") | 22.3 | 26 |
| Digits for whole metres, `0.5` for half | 34.2 | 42 |
| Words at half-metre resolution ("one and a half") | 28.6 | 40 |
| Digits at half-metre resolution (`1.5`) | 36.4 | 44 |
| Decimals with `m`, as in the measured 51-token example | 56.2 | 60 |

Number words are a single token each, while digits cost a space token plus
one token per digit. The comma-free form is cheaper, but it can be grouped as
"two left, one right". The speaker tags are `Person:` (3 tokens) and `Robot:`
(4 tokens). `Q:`/`A:` would save three tokens per exchange, but those tags
read as a generic quiz, and `Robot:` keeps the reply first-person.

## Bank (`src/teach/bank.py`)

`load(root)` validates all five files strictly and reports every problem with
its file, intent, condition and index. It rejects:

- unknown intents, conditions or slots;
- a missing required slot, or a slot not allowed for that condition;
- repeated slots and unbalanced braces;
- empty, over-long or whitespace-damaged strings;
- duplicates within a file;
- direction words in questions, except `compare_sides`, where both sides must appear together;
- `side_clear` questions without exactly one `{side}`;
- any claim of sight, smell or a camera;
- motion-start claims in `go_dock` and the fact-free intents;
- `go_dock/plan` templates that do not ask for on-screen confirmation and say the robot has not started.

`questions-a` and `questions-b` are deduplicated against each other. Exam
entries that normalise to a training entry are removed and reported. The
written report is `data/lessons-01/bank-report.json`.

Slot values are rendered in several verbal forms (`src/teach/forms.py`).
`forms.py` also parses those forms back out of free text.

## Lessons, checker and streams

`scripts/build_lessons.py` balances intents first, then conditions within
each intent, and draws scenes evenly. A share of person lines (30%) is
converted to the hearing's spoken form, `src.speech.text.normalise`. 40% of
lessons have two or three exchanges about the same scene.

Every lesson record carries:

- its scene fields and the claim (condition and facts) used;
- the bank question and template;
- the verbal form index.

`check()` regenerates the scene from the simulator and re-derives the claim
from the printed line. It re-fills the template, then reads the facts back
out of the answer text: lengths, directions, bearings, moves and sides. It
also repeats the safety rules. The build stops if any emitted lesson fails.

Two stream folders carry the exact `train_stream` layout: `batches.pt` holds
`stream`, an int32 tensor of shape (steps, 8, 257), plus stream 08's
`validation` and `validation_wide` rows, unchanged. `manifest.json` holds the
file's `sha256`.

- `stream-control` holds the last `steps × 8` rows of `data/stream-08` in order.
- `stream-lessons` is identical except for its lesson slots (rows 3 and 7 of every step at a share of 1/4), which hold lesson rows. `lesson_rows` in its manifest lists each one by flat index, step and row, together with the lessons it contains.

Every lesson row starts at the beginning of a lesson. When the last lesson in
a row does not fit, it is cut at the end of the row, and the cut is recorded.
The balancer then stops counting the cut exchanges, so the balance holds for
the exchanges that are complete in the rows. The manifest gives those counts
under `per_condition_complete_in_rows`.
Lesson rows pass `prepare_fresh.screen` with the guard rebuilt exactly as the
stream builder builds it. Its window and word-span counts must equal stream
08's manifest. Duplicates are checked against every row of streams 06, 07
and 08.

## Exam (`src/teach/exam.py`, `scripts/score_lessons.py`)

The exam uses only exam seeds and exam wording: 48 items per intent, with
conditions balanced inside each intent and the truth spread evenly over its
main fact. The file is `data/lessons-01/exam.json`, and its items are hashed.
`score_lessons.py` refuses an exam whose hash, tokenizer or simulator facts
have changed.

Candidates are rendered with one verbal form per item. A distractor changes
exactly one fact relative to the truth: a direction, a distance, the outcome
or the status. It uses the same template when its condition is the same as
the truth's. When the condition changes, it uses the template of that
condition closest in length. Each item has the same set of candidate shapes
whichever condition is true.

That alone does not hold a state-blind model to chance. Where a candidate set
has one candidate of a kind (docked, still, the same on both sides) and the
conditions are balanced, always picking that candidate scores 50%. Checkpoint
07 does exactly that on `dock_where`, `go_dock` and `last_move`. Each intent
in the report therefore carries a `constant_floor`: the best score from always
picking candidates of one intent and condition, computed from the exam alone.
For the fact-free intents the question decides the answer, so their floor is
1.0. Read the results as with-state minus blanked-state (`state_effect` in the
report) and as accuracy within each condition, not as distance from chance.

| Intents | Candidates |
| --- | --- |
| nearest, most_open | 4: two other directions, one other distance |
| ahead, behind, side_clear | 4: one other value in the same condition, two in the opposite condition |
| compare_sides | 3: left, right, same |
| dock_where, go_dock | 4: docked, plus three away (one other bearing, one other distance) |
| dock_distance | 4: docked, plus three away (two other distances) |
| dock_direct | 3: yes, blocked, not ahead |
| last_move | 4: still, plus three moves |
| status | 4: the four statuses |
| out_of_scope, identity, greeting | 3: one answer from each of the three |

The model chooses the candidate with the highest total log-probability over
its tokens plus the end-of-text token. The blanked control scores the same
candidates with the state line removed, and it is reported separately for
state-dependent and state-free intents. `state_effect` puts the two side by
side, for each intent and each condition. Free generation is greedy, stops at
a newline, and is read back with the same verbal forms. The replies are kept.

`score_lessons --from-scores REPORT --output NEW` recomputes these summaries
from the scores stored in an earlier report without loading a model.

## Commands

Run from the project root. Building and scoring use the CPU (4 threads).
Training uses MLX, which lives in `../training-mlx`.

```sh
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 /opt/anaconda3/bin/python3 -m pytest -q tests/unit/test_lessons.py
PYTHONPATH=. /opt/anaconda3/bin/python3 -m scripts.build_lessons --part all     # exam.json, lessons, both streams
PYTHONPATH=. /opt/anaconda3/bin/python3 -m scripts.score_lessons \
  --checkpoint checkpoints/general-next-token-07/model.pt --output data/lessons-01/baseline-07.json

BASE=checkpoints/general-next-token-07/model.pt
for ARM in control lessons; do
  PYTHONPATH=../training-mlx:. /opt/anaconda3/bin/python3 -m scripts.train_stream --checkpoint "$BASE" \
    --stream data/lessons-01/stream-$ARM --output checkpoints/lessons-01-$ARM \
    --lr 0.000026 --steps 40 --interval 40
done
for ARM in control lessons; do
  OUT=checkpoints/lessons-01-$ARM
  CKPT=$OUT/model.pt; [ -f "$CKPT" ] || CKPT=$OUT/last.pt
  PYTHONPATH=. /opt/anaconda3/bin/python3 -m scripts.score_lessons --checkpoint "$CKPT" --output "$OUT/lesson-exam.json"
  PYTHONPATH=. /opt/anaconda3/bin/python3 -m scripts.score_language --data-root $HOME/Custom_ML_Agent/data \
    --before "$BASE" --after "$CKPT" --recall checkpoints/prefix-recall-01/recall.pt --output "$OUT/comparison.json"
done
```

With `--interval` equal to `--steps`, each arm is evaluated once, at its final
step. `train_stream` writes `model.pt` only when stream 08's validation loss
beats the parent's. Otherwise it writes `last.pt` and exits with status 1,
printing "no weights were exported", which only means that no `model.pt` was
written. Either file holds the step-40 weights, so both arms are compared at
the same step. Without `--warmup`, a 40-step run warms up for 1 step (1/32
of the run). The winning sweep arm used 32 of 256 steps; `--warmup 5` keeps
that share. The fixed 16,384-target test is the `heldout` group in
`comparison.json` (2 sources × 32 rows × 256 targets).
